// Permanent deletion of an archived site by an owner of its organization.
//
// Two steps, so neither a person nor an agent deletes the wrong thing by
// accident:
//
//   1. `siteDeletionInventory` lists what deletion would remove (documents per
//      collection, per version), what blocks it, and what it leaves untouched
//      in the customer's own accounts, and fingerprints all of that as a
//      `digest`. Nothing is written.
//   2. `deleteSite` takes the site id and that digest back, re-derives the
//      inventory and refuses unless both still match. The confirmation is
//      therefore of one exact inventory of one site.
//
// What is deleted: every document beneath the site (its versions with pages,
// partials and revisions, extension installations with their credentials and
// launch grants, keys, shares, forms, submissions, deploy history, audit
// trail…) and then the site document itself. The site's API keys are revoked
// first, and index entries other organizations hold for revoked shares are
// removed, so nothing keeps pointing at the site.
//
// What is not: anything in the customer's own accounts that Core cannot prove
// it created for this site alone — the generated Git repository, DNS records
// of the site's own domains, the organization's build engine and media storage
// shared with other sites. They are the customer's; the inventory lists them
// with what to do. The one exception is the Cloudflare Pages project Core
// created for exactly this site (publishing/site-unpublish.ts): when Core's
// ownership record names this site and the project serves only the site's
// generated addresses, deletion removes it with those addresses and the DNS
// records Core made for them, so the test address stops serving the last
// publication. Any other project (a migrated site's, one without a record, one
// serving another hostname) is left and listed. Media objects are
// purged beforehand (`media_present` blocks until `purge_site_media` ran),
// because that purge reports partial failures that need their own retry.
// What no record named is removed by the deletion itself: it empties the
// site's own prefixes (`media/<media_id>/`, `private/media/<media_id>/`) in
// each bucket the inventory lists under `also_removed`
// (lib/media/site-media-sweep.ts), in batches, before any document goes.
// The final answer lists a prefix, the media cache or font files as removed
// only when the progress recorded for the confirmed plan says so; whatever
// the confirmed run did not plan or finish is listed under `untouched`.
// A site in the `hosted` publishing mode is retired on the bound hosting
// service, which Core owns through the binding and whose retirement is
// idempotent.
//
// Interruption: documents are deleted leaf first — each version in one store
// transaction with its content and revisions, then nested documents deepest
// first, then the site's own collections, and the site document last — so a
// stopped run leaves orphans beneath a site that still exists, never a site
// pointing at half its content. A confirmed run records itself on the site
// (`lifecycle.deletion`), and repeating the same request continues from where
// it stopped. One call does a bounded amount of work and answers 202 with what
// remains when there is more.
//
// Every attempt by an owner writes an audit record on the organization
// (`organizations/{org}/site_deletions/{id}`), which outlives the site.

import { eraseVersionConversations } from './chat/conversations';
import { isOpenMigration } from './publishing/hosting-migration-guard';
import { forgetSiteMembers } from './site-members';
import { createHash, randomUUID } from 'node:crypto';
import { isArchivedSite, paths, siteTransferFrozen } from '@typeroll/shared';
import type { DeployJob, ExtensionInstallation, Site, SiteApiKey, SiteShare } from '@typeroll/shared';
import { getStore } from './datastore';
import { cancelTransferOfDeletedSite } from './site-transfer/core';
import { revokeApiKey } from './api-keys';
import { siteLifecycleState, servedCustomDomain, servedDomainRemedy, isGeneratedSiteAddress } from './site-lifecycle';
import { generatedCloudflareNames } from './publishing/cloudflare-account-claims';
import { isHostedSite, retireHostedSite, siteHostingAvailable } from './publishing/site-hosting';
import { ConnectionError } from './publishing/connections';
import { pruneBulkRedirectsAfter } from './publishing/bulk-redirects';
import { forgetRenderCaches } from './builds/render-cache';
import { ProviderError, ProviderTransportError } from './publishing/providers.mjs';
import { findActiveDeploy } from './deploy/in-flight';
import { finalizedRemoval, removeSitePagesProject, retryableProviderFailure, sitePagesProject, type PagesProjectRemoval, type SitePagesProject, type SitePagesProjectDecision } from './publishing/site-unpublish';
import { initialSweepProgress, siteMediaSweepDecision, sweepSiteMedia, type SiteMediaSweepPlan, type SiteMediaSweepProgress, type SweepDecision, type SweepTarget } from './media/site-media-sweep';

/** Store operations one call may spend before answering 202 with what remains. */
export const SITE_DELETION_OPERATION_BUDGET = 400;

export type SiteDeletionBlockerCode =
  | 'not_archived'
  | 'domain_serving'
  | 'shared_with_other_orgs'
  | 'media_present'
  | 'hosting_service_unavailable'
  | 'store_cannot_enumerate'
  | 'hosting_migration_in_progress';

export interface SiteDeletionBlocker {
  code: SiteDeletionBlockerCode;
  message: string;
  details?: Record<string, unknown>;
}

/** Something outside Core's documents that deletion leaves alone, or removes on a service Core owns. */
export interface ExternalResource {
  kind: string;
  name?: string;
  message: string;
}

export interface SiteDeletionCounts {
  /** Every document deletion would remove, the site document included. */
  total: number;
  /** Site-level collections, by path relative to the site (`*` for a document id). */
  collections: Record<string, number>;
  /** Each version: its own document plus its content, by collection path relative to the version. */
  versions: Record<string, { total: number; collections: Record<string, number> }>;
}

export interface SiteDeletionInventory {
  site: string;
  organization_id: string;
  status: 'ready' | 'blocked' | 'in_progress';
  lifecycle: Record<string, unknown>;
  documents: SiteDeletionCounts;
  /** Active site API keys, revoked before anything is deleted. */
  api_keys_to_revoke: string[];
  shares: { live: number; revoked: number };
  blockers: SiteDeletionBlocker[];
  /** Resources deletion does not touch, and what to do about each. */
  untouched: ExternalResource[];
  /** Resources outside the documents that deletion also removes. */
  also_removed: ExternalResource[];
  digest: string;
  deletion?: NonNullable<NonNullable<Site['lifecycle']>['deletion']>;
  /** Exactly what to send to delete, present only when nothing blocks. */
  confirm?: { method: 'POST'; path: string; body: { confirm_site_id: string; confirm_digest: string; reason?: string } };
  message: string;
}

export interface SiteDeletionActor {
  user_id?: string;
  key_prefix: string;
}

export interface SiteDeletionOutcome {
  status: number;
  body: Record<string, unknown>;
}

interface AuditRecord {
  site_id: string;
  org_id: string;
  status: 'started' | 'succeeded' | 'refused' | 'unconfirmed';
  actor: SiteDeletionActor;
  digest?: string;
  reason?: string;
  refusal?: { code: string; blockers?: string[] };
  revoked_api_keys?: string[];
  /** Documents in the confirmed inventory, the site document included. */
  documents_total?: number;
  deleted_documents?: number;
  /**
   * The Pages project the confirmed inventory listed under `also_removed`,
   * recorded when the confirmed run started; null when it listed none. The
   * deletion removes this project and no other, whatever the state later.
   * Absent in records of deletions started before Core removed projects:
   * read as null.
   */
  pages_project_plan?: SitePagesProject | null;
  /** Removal of that project. */
  pages_project?: PagesProjectRemoval;
  /**
   * The media prefixes the confirmed inventory listed under `also_removed`,
   * recorded when the confirmed run started; null when it listed none.
   * Absent in records of deletions started before Core swept them: read as null.
   */
  media_sweep_plan?: SiteMediaSweepPlan | null;
  /** Emptying those prefixes. */
  media_sweep?: SiteMediaSweepProgress;
  /** The confirmed inventory's `untouched` lines about media prefixes (why some were not planned), recorded with the plan. */
  media_untouched?: ExternalResource[];
  /** Where the confirmed inventory's uploaded font files are, recorded with the plan. Absent in older records. */
  font_files_plan?: FontFilesPlan;
  runs?: number;
  started_at: string;
  updated_at: string;
  finished_at?: string;
}

const sitePrefixLength = (orgId: string, siteId: string) => paths.site(orgId, siteId).split('/').length;

/** Every document path beneath the site, in path order; null when the store cannot enumerate a tree. */
export async function siteTree(orgId: string, siteId: string): Promise<string[] | null> {
  const store = getStore();
  if (typeof store.listTree !== 'function') return null;
  const root = paths.site(orgId, siteId);
  const out: string[] = [];
  const limit = 1000;
  let after: string | undefined;
  for (;;) {
    const page = await store.listTree(root, { ...(after ? { after } : {}), limit });
    out.push(...page);
    if (page.length < limit) return out;
    after = page[page.length - 1];
  }
}

/** `a/1/b/2` → `a/*\/b`: a collection path with document ids masked. */
function collectionKey(segments: string[]): string {
  return segments.slice(0, -1).map((segment, index) => (index % 2 === 1 ? '*' : segment)).join('/');
}

export function countTree(orgId: string, siteId: string, tree: string[]): SiteDeletionCounts {
  const depth = sitePrefixLength(orgId, siteId);
  const counts: SiteDeletionCounts = { total: tree.length + 1, collections: {}, versions: {} };
  for (const item of tree) {
    const rel = item.split('/').slice(depth);
    if (rel[0] === 'versions' && rel.length >= 2) {
      const version = (counts.versions[rel[1]!] ??= { total: 0, collections: {} });
      version.total += 1;
      if (rel.length > 2) {
        const key = collectionKey(rel.slice(2));
        version.collections[key] = (version.collections[key] ?? 0) + 1;
      }
      continue;
    }
    const key = collectionKey(rel);
    counts.collections[key] = (counts.collections[key] ?? 0) + 1;
  }
  return counts;
}

/** Deterministic JSON: object keys sorted, so the digest does not depend on read order. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .filter(key => (value as Record<string, unknown>)[key] !== undefined)
      .map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const PAGES_PROJECT_KEPT: Record<string, string> = {
  migrated: 'The Cloudflare Pages project existed before Typeroll published this site, so it is not deleted. It keeps serving the last publication at its pages.dev address and the site\'s generated address. Delete the project in Cloudflare to take the website down.',
  not_generated: 'Typeroll did not create this Cloudflare Pages project, so it is not deleted. It keeps serving the last publication. Delete the project in Cloudflare to take the website down.',
  not_this_site: 'Typeroll\'s records do not show this Cloudflare Pages project as created for this site, so it is not deleted. It keeps serving the last publication. Delete the project in Cloudflare to take the website down.',
  disconnected: 'The site\'s Hosting Group is not connected to the Cloudflare account that holds its Pages project, so Typeroll cannot remove it. It keeps serving the last publication at its pages.dev address and the site\'s generated address. Reconnect the account before deleting, or delete the project in Cloudflare.',
  unreadable: 'Typeroll could not read its records of this Cloudflare Pages project just now, so this inventory does not delete it. Read the inventory again to have it removed with the site; otherwise it keeps serving the last publication until you delete it in Cloudflare.',
  confirmed_kept: 'The confirmed inventory kept this Cloudflare Pages project, so it was not deleted. It keeps serving the last publication. Delete the project in Cloudflare to take the website down.',
  unrecorded: 'The Cloudflare Pages project in your hosting account keeps serving the last publication at its pages.dev address and the site\'s generated address. Typeroll has no record that it created this project for this site, so it does not delete it. Delete the project in Cloudflare to take the website down.',
};

const SWEEP_STORAGE_LABEL: Record<SweepTarget['storage'], string> = {
  organization_public: 'your organization\'s public media bucket',
  organization_private: 'your organization\'s private media bucket',
  draft: 'Typeroll\'s private upload bucket (files uploaded before your organization connected its own storage)',
  managed: 'Typeroll\'s managed media bucket (media from before private storage)',
};

const sweptPrefixMessage = (target: SweepTarget) => `Everything still stored under ${target.prefix} in ${SWEEP_STORAGE_LABEL[target.storage]} is deleted, including files no media record names (older layouts, copies Typeroll does not recognize, unfinished uploads${target.storage === 'organization_private' || target.storage === 'draft' ? ', fonts, prepared variants' : ''}${target.storage === 'organization_private' ? ', originals kept by apps' : ''}). This prefix belongs to this site alone.`;
const MEDIA_CACHE_PURGED = 'The cache of the site\'s media hosts is purged by the site\'s media prefix once its public media prefix is empty, so removed files stop being served.';

/** The inventory lines for the site's media prefixes: what deletion empties, or why it does not. */
function sweepResources(sweep: SweepDecision): { untouched: ExternalResource[]; also_removed: ExternalResource[] } {
  if (!sweep.planned) {
    return sweep.code === 'no_media_id' ? { untouched: [], also_removed: [] }
      : { untouched: [{ kind: 'media_storage_prefix', name: `media/${sweep.media_id}/`, message: sweep.message }], also_removed: [] };
  }
  return {
    also_removed: [
      ...sweep.plan.targets.map(target => ({ kind: 'media_storage_prefix', name: `${target.bucket}/${target.prefix}`, message: sweptPrefixMessage(target) })),
      ...(sweep.plan.targets.some(target => target.storage === 'organization_public') ? [{ kind: 'media_cache', message: MEDIA_CACHE_PURGED }] : []),
    ],
    untouched: sweep.notes.map(note => ({ kind: 'media_storage_prefix', message: note.message })),
  };
}

type StoredFont = { id: string; file?: { key?: string }; original?: { key?: string }; storage?: { provider: string; account_id?: string; bucket?: string } };

/** Where the site's uploaded font files are, as the deletion treats them. */
export interface FontFilesPlan {
  /** Fonts in a bucket and prefix the sweep empties (`name` is the prefix line's name). */
  swept: Array<{ name: string; count: number }>;
  /** Fonts in storage the sweep does not cover, which stay. */
  kept: Array<{ location: string; count: number }>;
  /** Fonts whose bytes are in the datastore beneath the font document, deleted with the site's documents. */
  in_datastore: number;
}

/** Each font goes with the planned prefix of its own recorded storage location, or stays. */
function fontFilesPlan(fonts: StoredFont[], sweep: SweepDecision): FontFilesPlan {
  const plan: FontFilesPlan = { swept: [], kept: [], in_datastore: 0 };
  const swept = new Map<string, number>(), kept = new Map<string, number>();
  for (const font of fonts) {
    const storage = font.storage;
    if (!storage || storage.provider === 'datastore') { plan.in_datastore += 1; continue; }
    const keys = [font.file?.key, font.original?.key].filter((key): key is string => typeof key === 'string' && key.length > 0);
    const target = sweep.planned ? sweep.plan.targets.find(entry => (entry.storage === 'organization_private' || entry.storage === 'draft')
      && entry.account_id === storage.account_id && entry.bucket === storage.bucket && keys.length > 0 && keys.every(key => key.startsWith(entry.prefix))) : undefined;
    if (target) { const name = `${target.bucket}/${target.prefix}`; swept.set(name, (swept.get(name) ?? 0) + 1); }
    else { const location = storage.bucket ?? storage.provider; kept.set(location, (kept.get(location) ?? 0) + 1); }
  }
  plan.swept = [...swept].map(([name, count]) => ({ name, count }));
  plan.kept = [...kept].map(([location, count]) => ({ location, count }));
  return plan;
}

const fontCount = (count: number) => `${count} uploaded font file${count === 1 ? '' : 's'}`;
const fontsKeptMessage = (count: number, location: string) => `${fontCount(count)} stored in ${location} stay there (private, never publicly addressed). Delete fonts with delete_font before deleting the site to remove them.`;

/** The inventory lines for the font files of a plan. */
function fontResources(plan: FontFilesPlan): { untouched: ExternalResource[]; also_removed: ExternalResource[] } {
  return {
    also_removed: [
      ...plan.swept.map(entry => ({ kind: 'font_files', name: entry.name, message: `${fontCount(entry.count)} stored under ${entry.name} are deleted with the site's private media prefix.` })),
      ...(plan.in_datastore ? [{ kind: 'font_files', name: 'datastore', message: `${fontCount(plan.in_datastore)} stored in the datastore are deleted with the site's documents.` }] : []),
    ],
    untouched: plan.kept.map(entry => ({ kind: 'font_files', name: entry.location, message: fontsKeptMessage(entry.count, entry.location) })),
  };
}

function externalResources(orgId: string, site: Site & { id: string }, counts: SiteDeletionCounts, pages: SitePagesProjectDecision | null, sweep: SweepDecision, fonts: FontFilesPlan): { untouched: ExternalResource[]; also_removed: ExternalResource[] } {
  const untouched: ExternalResource[] = [];
  const also_removed: ExternalResource[] = [];
  if (isHostedSite(site)) {
    also_removed.push({
      kind: 'hosted_site',
      ...(site.hosting_config?.fallback_subdomain ? { name: site.hosting_config.fallback_subdomain } : {}),
      message: 'The hosting service removes the site\'s platform address and stored publications, so the website stops answering.',
    });
  } else {
    const generated = generatedCloudflareNames(orgId, site.id);
    const published = Boolean(pages || site.git_repository || site.publishing_migration || (counts.collections.deploys ?? 0) > 0);
    if (published) {
      untouched.push({
        kind: 'git_repository',
        name: site.git_repository ?? generated.pages_project!,
        message: 'The repository with the generated site source in your organization\'s GitHub account is not deleted. Delete or archive it in GitHub when you no longer need it.',
      });
      if (pages?.removable) {
        const hosts = pages.target.hosts.length ? ` (${pages.target.hosts.join(', ')})` : '';
        also_removed.push({
          kind: 'pages_project',
          name: pages.target.project,
          message: `Typeroll created this Cloudflare Pages project for this site in your hosting account and deletes it with its deployments, the site's generated addresses${hosts} and the DNS records Typeroll made for them, so the test address stops answering. If Cloudflare shows any other domain on the project when the deletion runs, the project is left as it is and reported.`,
        });
      } else {
        untouched.push({
          kind: 'pages_project',
          name: pages?.project ?? site.publishing_migration?.project ?? (typeof site.hosting_config?.pages_project === 'string' ? site.hosting_config.pages_project : generated.pages_project!),
          message: PAGES_PROJECT_KEPT[pages && !pages.removable ? pages.reason : 'unrecorded'] ?? PAGES_PROJECT_KEPT.unrecorded!,
        });
      }
      also_removed.push({
        kind: 'bulk_redirect_overflow',
        message: 'If the site published static redirect overflow (redirects beyond the Pages limit), Typeroll removes its own entries from the Organization\'s managed Bulk Redirect list, so the generated address stops answering them. Your other rules are not changed.',
      });
      untouched.push({
        kind: 'build_engine',
        message: 'Your organization\'s build engine is shared by all its sites and is not changed.',
      });
    }
  }
  if (site.domain && !isGeneratedSiteAddress(orgId, site.id, site.domain)) {
    untouched.push({
      kind: 'dns_records',
      name: site.domain,
      message: `Remove any DNS records you created for ${site.domain} at your DNS provider.`,
    });
  }
  const fontLines = fontResources(fonts);
  const prefixes = sweepResources(sweep);
  // Originals apps keep for the site (lib/app-originals) lie beneath its private prefix in the organization's own
  // bucket: gone with that prefix, or left there when it is not emptied. Either way the owner is told before confirming.
  const originals = counts.collections.app_originals ?? 0;
  if (originals > 0) {
    const emptied = sweep.planned && sweep.plan.targets.some(target => target.storage === 'organization_private');
    const many = `${originals} original${originals === 1 ? '' : 's'} that apps keep for this site`;
    (emptied ? also_removed : untouched).push({
      kind: 'app_originals',
      message: emptied
        ? `${many} in your organization's private media bucket ${originals === 1 ? 'is' : 'are'} deleted with the site's private prefix. Download the ones to keep first (GET /api/v1/sites/{siteId}/app-originals).`
        : `${many} stay in your organization's private media bucket beneath the site's private prefix (app-originals/), because that prefix is not emptied. Their records are deleted with the site, so delete the files first (DELETE /api/v1/sites/{siteId}/app-originals/{id}) or remove them in your Cloudflare account.`,
    });
  }
  return { untouched: [...untouched, ...fontLines.untouched, ...prefixes.untouched], also_removed: [...also_removed, ...fontLines.also_removed, ...prefixes.also_removed] };
}

async function installations(orgId: string, siteId: string): Promise<Array<ExtensionInstallation & { id: string }>> {
  return getStore().listDocs<ExtensionInstallation>(paths.extensionInstallations(orgId, siteId));
}

/**
 * The inventory of `site` as deletion would see it now. Read-only. `confirmPath`
 * is the route the caller sends the confirmation to.
 */
export async function siteDeletionInventory(orgId: string, site: Site & { id: string }, confirmPath: string): Promise<SiteDeletionInventory> {
  return (await readInventory(orgId, site, confirmPath)).inventory;
}

/** The inventory, and the Pages project and media sweep decisions it lists, which a confirmed run records. */
async function readInventory(orgId: string, site: Site & { id: string }, confirmPath: string): Promise<{ inventory: SiteDeletionInventory; pages: SitePagesProjectDecision | null; sweep: SweepDecision; fonts: FontFilesPlan }> {
  const store = getStore();
  const tree = await siteTree(orgId, site.id);
  const counts = countTree(orgId, site.id, tree ?? []);
  // A confirmed deletion has its plan recorded; reading the inventory again
  // while it runs need not scan every organization for the media id.
  const running = Boolean(site.lifecycle?.deletion);
  const [keys, shares, apps, pages, sweep, fontDocs] = await Promise.all([
    store.listDocs<SiteApiKey>(paths.apiKeys(orgId, site.id)),
    store.listDocs<SiteShare>(paths.shares(orgId, site.id)),
    installations(orgId, site.id),
    // A failed read degrades to "kept": the inventory never promises a removal it could not decide.
    sitePagesProject(orgId, site).catch((): SitePagesProjectDecision => ({ removable: false, project: generatedCloudflareNames(orgId, site.id).pages_project!, reason: 'unreadable' })),
    // A failed read degrades to "not emptied": the inventory never promises a removal it could not decide.
    siteMediaSweepDecision(orgId, site, { checkSharing: !running }).catch((error): SweepDecision => ({ planned: false, media_id: typeof site.media_id === 'string' ? site.media_id : null, code: 'no_storage',
      message: `Typeroll could not check the site's media storage just now (${error instanceof Error ? error.message : 'unknown error'}), so this inventory does not empty its media prefixes. Read the inventory again to have them emptied with the site.` })),
    store.listDocs<StoredFont>(paths.fonts(orgId, site.id)),
  ]);
  const fonts = fontFilesPlan(fontDocs, sweep);
  const liveShares = shares.filter(share => !share.revoked_at);
  const media = counts.collections.media ?? 0;

  const blockers: SiteDeletionBlocker[] = [];
  if (tree === null) {
    blockers.push({ code: 'store_cannot_enumerate', message: 'This installation\'s datastore cannot list a site\'s documents, so it cannot delete a site completely. Nothing was deleted.' });
  }
  if (!isArchivedSite(site)) {
    blockers.push({ code: 'not_archived', message: 'Archive the site first (archive_site, or POST /api/v1/sites/{siteId}/lifecycle with {"action":"archive"}).' });
  }
  const domain = servedCustomDomain(orgId, site);
  if (domain) {
    blockers.push({ code: 'domain_serving', message: `The site still serves ${domain}. ${servedDomainRemedy(site)}`, details: { domain, domain_status: site.domain_status } });
  }
  if (liveShares.length > 0) {
    blockers.push({
      code: 'shared_with_other_orgs',
      message: 'The site is shared with other organizations. Revoke the shares first (revoke_site_share).',
      details: { shares: liveShares.map(share => ({ id: share.id, shared_with_org_id: share.shared_with_org_id, permission: share.permission })) },
    });
  }
  if (media > 0) {
    blockers.push({ code: 'media_present', message: `The site still has ${media} media record${media === 1 ? '' : 's'}. Run purge_site_media (POST /api/v1/sites/{siteId}/media/purge) first.`, details: { media_records: media } });
  }
  if (isOpenMigration(site.hosting_migration)) {
    blockers.push({ code: 'hosting_migration_in_progress', message: `The site's hosting migration is ${site.hosting_migration!.state}. Finish, roll back or cancel it first (guide_site_hosting_migration).`, details: { migration_id: site.hosting_migration!.id, state: site.hosting_migration!.state } });
  }
  if (isHostedSite(site) && !siteHostingAvailable()) {
    blockers.push({ code: 'hosting_service_unavailable', message: 'The site is served by a hosting service this installation cannot reach, so it cannot be taken off that service. Nothing was deleted.' });
  }

  const external = externalResources(orgId, site, counts, pages, sweep, fonts);
  for (const app of apps) {
    external.untouched.push({
      kind: 'extension_data',
      name: app.extension_id,
      message: `The installation of ${app.extension_id} and its credentials are deleted, so the app can no longer reach this site. Data the app keeps in its own storage is not; ask its provider to delete it.`,
    });
  }

  const apiKeys = keys.filter(key => !key.revoked_at).map(key => key.id).sort();
  const lifecycle = siteLifecycleState(site);
  const fingerprint = {
    organization_id: orgId,
    site: site.id,
    archived_at: site.lifecycle?.archived_at ?? null,
    documents: counts,
    api_keys_to_revoke: apiKeys,
    shares: shares.map(share => `${share.id}:${share.revoked_at ? 'revoked' : 'live'}`).sort(),
    blockers: blockers.map(blocker => blocker.code),
    untouched: external.untouched,
    also_removed: external.also_removed,
  };
  const deletion = site.lifecycle?.deletion;
  const digest = deletion?.digest ?? `sha256:${createHash('sha256').update(canonical(fingerprint)).digest('hex')}`;
  const status: SiteDeletionInventory['status'] = blockers.length ? 'blocked' : deletion ? 'in_progress' : 'ready';

  const inventory: SiteDeletionInventory = {
    site: site.id,
    organization_id: orgId,
    status,
    lifecycle,
    documents: counts,
    api_keys_to_revoke: apiKeys,
    shares: { live: liveShares.length, revoked: shares.length - liveShares.length },
    blockers,
    untouched: external.untouched,
    also_removed: external.also_removed,
    digest,
    ...(deletion ? { deletion } : {}),
    ...(blockers.length ? {} : { confirm: { method: 'POST' as const, path: confirmPath, body: { confirm_site_id: site.id, confirm_digest: digest } } }),
    message: status === 'blocked'
      ? 'Nothing has been deleted. Resolve the blockers, then read this inventory again.'
      : status === 'in_progress'
        ? 'A confirmed deletion of this site was interrupted. Send the confirmation again to finish it; the site cannot be restored.'
        : 'Nothing has been deleted. Deleting is permanent and cannot be undone: show this inventory to an owner of the organization and send the confirmation only after they agree.',
  };
  return { inventory, pages, sweep, fonts };
}

async function writeAudit(orgId: string, id: string, record: AuditRecord): Promise<void> {
  await getStore().setDoc(paths.siteDeletion(orgId, id), record as unknown as Record<string, unknown>);
}

/** An owner's attempt that changed nothing still leaves a record. */
async function recordRefusal(orgId: string, siteId: string, actor: SiteDeletionActor, status: 'refused' | 'unconfirmed', code: string, extra: { digest?: string; reason?: string; blockers?: string[] }): Promise<string> {
  const now = new Date().toISOString();
  const id = randomUUID();
  await writeAudit(orgId, id, {
    site_id: siteId, org_id: orgId, status, actor,
    ...(extra.digest ? { digest: extra.digest } : {}),
    ...(extra.reason ? { reason: extra.reason } : {}),
    refusal: { code, ...(extra.blockers ? { blockers: extra.blockers } : {}) },
    started_at: now, updated_at: now, finished_at: now,
  });
  return id;
}

/**
 * Delete `site` permanently once `input` confirms the current inventory.
 * Authorization (owner authority in the owning organization) is the caller's.
 */
export async function deleteSite(input: {
  orgId: string;
  site: Site & { id: string };
  body: unknown;
  actor: SiteDeletionActor;
  confirmPath: string;
  operationBudget?: number;
}): Promise<SiteDeletionOutcome> {
  const { orgId, site, actor, confirmPath } = input;
  const budget = Math.max(1, input.operationBudget ?? SITE_DELETION_OPERATION_BUDGET);
  const body = input.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { status: 400, body: { error: 'Invalid JSON body', code: 'invalid_body' } };
  }
  const { confirm_site_id: confirmSiteId, confirm_digest: confirmDigest, reason: rawReason } = body as Record<string, unknown>;
  const reason = typeof rawReason === 'string' ? rawReason.trim().slice(0, 500) : '';
  const { inventory, pages: confirmedPages, sweep: confirmedSweep, fonts: confirmedFonts } = await readInventory(orgId, site, confirmPath);

  if (confirmSiteId !== site.id) {
    const audit = await recordRefusal(orgId, site.id, actor, 'unconfirmed', 'confirm_site_id_mismatch', { reason });
    return {
      status: 400,
      body: {
        error: `confirm_site_id must be exactly "${site.id}", the site in the request path. Nothing was deleted.`,
        code: 'confirm_site_id_mismatch',
        details: { site: site.id, organization_id: orgId, audit_id: audit },
      },
    };
  }
  if (typeof confirmDigest !== 'string' || confirmDigest !== inventory.digest) {
    const audit = await recordRefusal(orgId, site.id, actor, 'unconfirmed', 'site_deletion_digest_stale', { reason, ...(typeof confirmDigest === 'string' ? { digest: confirmDigest.slice(0, 100) } : {}) });
    return {
      status: 409,
      body: {
        error: typeof confirmDigest === 'string'
          ? 'The site changed since this inventory was read, or the digest belongs to another inventory. Nothing was deleted. Read the inventory again (GET /api/v1/sites/{siteId}/deletion) and confirm it with the owner.'
          : 'confirm_digest is required: read the inventory (GET /api/v1/sites/{siteId}/deletion) and send its digest. Nothing was deleted.',
        code: typeof confirmDigest === 'string' ? 'site_deletion_digest_stale' : 'confirm_digest_required',
        details: { site: site.id, organization_id: orgId, audit_id: audit },
      },
    };
  }
  if (inventory.blockers.length) {
    const audit = await recordRefusal(orgId, site.id, actor, 'refused', 'site_deletion_blocked', { reason, digest: inventory.digest, blockers: inventory.blockers.map(blocker => blocker.code) });
    return {
      status: 409,
      body: {
        error: 'This site cannot be deleted yet. Nothing was deleted.',
        code: 'site_deletion_blocked',
        details: { site: site.id, organization_id: orgId, blockers: inventory.blockers, audit_id: audit },
      },
    };
  }

  const store = getStore();
  const sitePath = paths.site(orgId, site.id);
  const now = new Date().toISOString();

  // Record the confirmed deletion on the site before anything is removed, so
  // an interrupted run can be resumed (and not restored) from any point.
  let marker = site.lifecycle?.deletion;
  let audit: AuditRecord | null = null;
  // Set when this request read and confirmed the inventory that starts the deletion (its shared media id check just passed).
  let startedNow: string | null = null;
  if (!marker) {
    const started = { status: 'in_progress' as const, started_at: now, started_by: actor.user_id ?? `api-key:${actor.key_prefix}`, audit_id: randomUUID(), digest: inventory.digest };
    // Conditional, so two concurrent confirmations start one deletion.
    const won = await store.compareAndUpdateDoc<Site>(sitePath, current => isArchivedSite(current) && !current.lifecycle?.deletion && !siteTransferFrozen(current),
      { lifecycle: { ...site.lifecycle, deletion: started } });
    if (won) {
      marker = started;
      audit = {
        site_id: site.id, org_id: orgId, status: 'started', actor, digest: inventory.digest,
        // The decision of exactly the inventory whose digest was just confirmed.
        pages_project_plan: confirmedPages?.removable && inventory.also_removed.some(item => item.kind === 'pages_project') ? confirmedPages.target : null,
        media_sweep_plan: confirmedSweep.planned && inventory.also_removed.some(item => item.kind === 'media_storage_prefix') ? confirmedSweep.plan : null,
        media_untouched: inventory.untouched.filter(item => item.kind === 'media_storage_prefix'),
        font_files_plan: confirmedFonts,
        ...(reason ? { reason } : {}), revoked_api_keys: [], documents_total: inventory.documents.total, deleted_documents: 0, runs: 0, started_at: now, updated_at: now,
      };
      await writeAudit(orgId, marker.audit_id, audit);
      startedNow = now;
    } else {
      marker = (await store.getDoc<Site>(sitePath))?.lifecycle?.deletion;
      if (!marker) return { status: 409, body: { error: 'The site changed while the deletion was being confirmed. Nothing was deleted. Read the inventory again.', code: 'site_deletion_digest_stale' } };
    }
  }
  if (!audit) {
    const stored = await store.getDoc<AuditRecord>(paths.siteDeletion(orgId, marker.audit_id));
    if (stored) delete (stored as { id?: string }).id;
    audit = stored ?? {
      site_id: site.id, org_id: orgId, status: 'started', actor, digest: marker.digest, revoked_api_keys: [], documents_total: inventory.documents.total, deleted_documents: 0, runs: 0, started_at: marker.started_at, updated_at: now,
    };
  }
  const auditId = marker.audit_id;
  audit.runs = (audit.runs ?? 0) + 1;

  // 1. Take the site off a hosting service Core owns. Idempotent.
  if (isHostedSite(site)) {
    try {
      await retireHostedSite(orgId, site.id);
    } catch (error) {
      if (!(error instanceof ConnectionError)) throw error;
      audit.updated_at = new Date().toISOString();
      await writeAudit(orgId, auditId, audit);
      return {
        status: error.status >= 500 ? 503 : error.status,
        body: {
          error: `${error.message} The deletion has started and nothing of the site's content was removed yet; send the same request again to continue.`,
          code: error.code ?? 'site_hosting_unreachable',
          details: { site: site.id, organization_id: orgId, audit_id: auditId, retryable: true },
        },
      };
    }
  }

  // 1b. Take the site's own Pages project offline (its test address): the
  //     project the confirmed inventory listed, and only that. Always before
  //     any document goes; idempotent and bounded per call.
  const pagesPlan = audit.pages_project_plan ?? null;
  if (pagesPlan && (!audit.pages_project || audit.pages_project.status === 'in_progress')) {
    if ((audit.deleted_documents ?? 0) > 0) {
      // Never after documents went: report it instead.
      audit.pages_project = finalizedRemoval(audit.pages_project ?? { status: 'in_progress', account_id: pagesPlan.account_id, project: pagesPlan.project, removed: [], left: [], updated_at: '' });
    } else {
      const retryLater = (cause: string): SiteDeletionOutcome => ({
        status: 503,
        body: {
          error: `${cause} The deletion has started and nothing of the site's content was removed yet. Send the same request again later; it continues where it stopped. If this keeps happening, disconnect the Hosting Group's Cloudflare connection in Publishing and delete again: the site is then deleted and the Pages project ${pagesPlan.project} is left in your Cloudflare account and listed under "untouched".`,
          code: 'pages_project_unreachable',
          details: { site: site.id, organization_id: orgId, audit_id: auditId, retryable: true },
        },
      });
      try {
        // A publication still running could deploy to the project again after it
        // is gone. Archiving stops new ones; wait for this one to end.
        const running = findActiveDeploy(await store.listDocs<DeployJob>(paths.deploys(orgId, site.id)));
        if (running) {
          audit.updated_at = new Date().toISOString();
          await writeAudit(orgId, auditId, audit);
          return {
            status: 409,
            body: {
              error: 'A publication of this site is still running. Wait until it has finished, then send the same request again. Nothing of the site\'s content was removed yet.',
              code: 'publication_in_progress',
              details: { site: site.id, organization_id: orgId, audit_id: auditId, job_id: running.id, retryable: true },
            },
          };
        }
        audit.pages_project = await removeSitePagesProject(orgId, pagesPlan, audit.pages_project ?? null);
      } catch (error) {
        const provider = error instanceof ConnectionError || error instanceof ProviderError || error instanceof ProviderTransportError;
        if (!provider || retryableProviderFailure(error)) {
          audit.updated_at = new Date().toISOString();
          await writeAudit(orgId, auditId, audit);
          return retryLater(provider
            ? `Cloudflare did not answer while Typeroll removed the site's Pages project ${pagesPlan.project}.`
            : `Typeroll could not read what it needs to remove the site's Pages project ${pagesPlan.project}.`);
        }
        // Refused for good (permissions, a disconnected or expired connection):
        // the owner removes the project; the deletion itself goes on.
        audit.pages_project = {
          ...(audit.pages_project ?? { account_id: pagesPlan.account_id, project: pagesPlan.project, removed: [] }),
          status: 'left',
          left: [...(audit.pages_project?.left ?? []), `Typeroll could not remove the Cloudflare Pages project ${pagesPlan.project}: ${(error as Error).message} Delete the project in Cloudflare to take the test address down.`],
          updated_at: new Date().toISOString(),
        };
      }
    }
    audit.updated_at = new Date().toISOString();
    await writeAudit(orgId, auditId, audit);
    if (audit.pages_project?.status === 'in_progress') {
      return {
        status: 202,
        body: {
          status: 'in_progress',
          site: site.id,
          organization_id: orgId,
          audit_id: auditId,
          deleted_documents: 0,
          remaining_documents: inventory.documents.total,
          pages_project: audit.pages_project,
          message: `Removing the site's Cloudflare Pages project ${pagesPlan.project} (deleting old deployments Cloudflare requires to go first). Send the same request again to continue; the site cannot be restored.`,
        },
      };
    }
  }

  // 1c. Empty the site's own media prefixes the confirmed inventory listed:
  //     what no record named (older layouts, unrecognized copies, unfinished
  //     uploads, fonts). Before any document goes, because the site document
  //     holds the media id and the domain settings the cache purge needs.
  //     Bounded per call; 202 while there is more.
  const sweepPlan = audit.media_sweep_plan ?? null;
  if (sweepPlan && (!audit.media_sweep || audit.media_sweep.status === 'in_progress')) {
    if ((audit.deleted_documents ?? 0) > 0) {
      const stopped = audit.media_sweep ?? initialSweepProgress(sweepPlan);
      const reason = 'The site\'s documents were already being removed, so its media prefixes were not swept.';
      audit.media_sweep = { ...stopped, status: 'left', left: reason, ...(stopped.cache && stopped.cache.status === 'pending' ? { cache: { ...stopped.cache, status: 'failed' as const, reasons: [reason] } } : {}), updated_at: new Date().toISOString() };
    } else {
      // A publication still running could write to the prefixes again after they are emptied.
      const running = findActiveDeploy(await store.listDocs<DeployJob>(paths.deploys(orgId, site.id)));
      if (running) {
        audit.updated_at = new Date().toISOString();
        await writeAudit(orgId, auditId, audit);
        return {
          status: 409,
          body: {
            error: 'A publication of this site is still running. Wait until it has finished, then send the same request again. Nothing of the site\'s content was removed yet.',
            code: 'publication_in_progress',
            details: { site: site.id, organization_id: orgId, audit_id: auditId, job_id: running.id, retryable: true },
          },
        };
      }
      if (!audit.media_sweep) {
        // Recorded before anything is deleted, so the pending cache purge survives a call that stops mid-way.
        audit.media_sweep = initialSweepProgress(sweepPlan, startedNow ? { sharingCheckedAt: startedNow } : {});
        audit.updated_at = new Date().toISOString();
        await writeAudit(orgId, auditId, audit);
      }
      const { progress, retry } = await sweepSiteMedia(orgId, site, sweepPlan, audit.media_sweep);
      audit.media_sweep = progress;
      if (retry) {
        audit.updated_at = new Date().toISOString();
        await writeAudit(orgId, auditId, audit);
        return {
          status: 503,
          body: {
            error: `Media storage did not answer while Typeroll emptied the site's media prefixes (${retry}). The deletion has started and nothing of the site's content was removed yet. Send the same request again; it continues where it stopped.`,
            code: 'media_storage_unreachable',
            details: { site: site.id, organization_id: orgId, audit_id: auditId, retryable: true, media_sweep: progress },
          },
        };
      }
    }
    audit.updated_at = new Date().toISOString();
    await writeAudit(orgId, auditId, audit);
    if (audit.media_sweep?.status === 'in_progress') {
      const deleted = audit.media_sweep.targets.reduce((sum, target) => sum + target.deleted, 0);
      return {
        status: 202,
        body: {
          status: 'in_progress',
          site: site.id,
          organization_id: orgId,
          audit_id: auditId,
          deleted_documents: 0,
          remaining_documents: inventory.documents.total,
          media_sweep: audit.media_sweep,
          message: `Emptying the site's media storage: ${deleted} file(s) removed so far. Send the same request again to continue; the site cannot be restored.`,
        },
      };
    }
  }

  // 2. Revoke the site's API keys before deleting anything, so no key keeps
  //    working against a half-deleted site.
  const revoked = new Set(audit.revoked_api_keys ?? []);
  for (const prefix of inventory.api_keys_to_revoke) {
    if (await revokeApiKey(orgId, site.id, prefix)) revoked.add(prefix);
  }
  audit.revoked_api_keys = [...revoked].sort();

  // 3. Remove index entries other organizations still hold for this site's
  //    (revoked) shares; live shares block deletion.
  for (const share of await store.listDocs<SiteShare>(paths.shares(orgId, site.id))) {
    const entryPath = paths.sharesWithOrgEntry(share.shared_with_org_id, share.id);
    const entry = await store.getDoc<SiteShare>(entryPath);
    if (entry && entry.site_id === site.id && entry.owner_org_id === orgId) await store.deleteDoc(entryPath);
  }

  // 3b. Remove the index entries of the site's members and invites held by
  //     the people and the organization; the records themselves go with the
  //     site's documents. Readers verify every entry, so a stray one is inert.
  await forgetSiteMembers({ orgId, siteId: site.id });

  // 4. Documents, leaf first.
  const tree = (await siteTree(orgId, site.id)) ?? [];
  const depth = sitePrefixLength(orgId, site.id);
  const rel = (item: string) => item.split('/').slice(depth);
  // The transcripts of the assistant's conversations live in their own objects; erase them while their records still say which exist.
  for (const versionId of new Set(tree.map(rel).filter(r => r[0] === 'versions' && r[2] === 'chat_conversations').map(r => r[1]!))) {
    await eraseVersionConversations(orgId, site.id, versionId);
  }
  const versionDocs = tree.filter(item => { const r = rel(item); return r[0] === 'versions' && r.length === 2; })
    .sort((a, b) => Number(rel(a)[1] === 'main') - Number(rel(b)[1] === 'main'));
  const nested = tree.filter(item => { const r = rel(item); return r[0] !== 'versions' && r.length > 2; })
    .sort((a, b) => rel(b).length - rel(a).length || (a < b ? -1 : 1));
  const own = tree.filter(item => { const r = rel(item); return r[0] !== 'versions' && r.length === 2; });
  // Documents beneath a version that has no version document (orphans of an
  // earlier interruption or of old data) go with the nested ones.
  const versionSet = new Set(versionDocs);
  const orphans = tree.filter(item => { const r = rel(item); return r[0] === 'versions' && r.length > 2 && !versionSet.has(`${paths.site(orgId, site.id)}/versions/${r[1]}`); })
    .sort((a, b) => rel(b).length - rel(a).length || (a < b ? -1 : 1));

  // Each step removes a document and everything beneath it in one store call;
  // a version goes in one transaction with its pages, partials and revisions.
  const plan = [...versionDocs, ...orphans, ...nested, ...own];
  // No step lies beneath an earlier one: versions and the nested documents
  // outside them are disjoint, and nested documents go deepest first.
  for (const item of plan.slice(0, budget)) await store.deleteTree(item);
  const remaining = (await siteTree(orgId, site.id))?.length ?? 0;
  const deletedNow = tree.length - remaining;
  const total = audit.documents_total ?? inventory.documents.total;
  // Counted against the confirmed inventory, so a run that failed half way is accounted for too.
  audit.deleted_documents = Math.max(0, total - remaining - 1);
  audit.updated_at = new Date().toISOString();

  if (remaining > 0) {
    await writeAudit(orgId, auditId, audit);
    return {
      status: 202,
      body: {
        status: 'in_progress',
        site: site.id,
        organization_id: orgId,
        audit_id: auditId,
        deleted_documents: deletedNow,
        remaining_documents: remaining + 1,
        revoked_api_keys: audit.revoked_api_keys,
        message: 'Deletion is under way and not finished. Send the same request again to continue; the site cannot be restored.',
      },
    };
  }

  // 5. The site document last, and a transfer of it still waiting for the receiver.
  await store.deleteDoc(sitePath);
  await cancelTransferOfDeletedSite(orgId, site.id, { kind: 'org_member', id: actor.user_id ?? `api-key:${actor.key_prefix}`, via: actor.user_id ? 'portal' : 'api' })
    .catch(error => console.error(`[site-deletion] closing the pending transfer of ${site.id} failed:`, error));
  // 6. Typeroll's own overflow entries for the site leave the Organization's
  //    managed redirect list. Best effort and bounded: a later publication of
  //    any site in that hosting account finishes what this cannot.
  await pruneBulkRedirectsAfter(orgId, 'site_deleted');
  // 7. The files its next publication would have started from, kept in the Organization's private storage. Best effort.
  await forgetRenderCaches(orgId, site.id);
  audit.deleted_documents = total;
  audit.pages_project = finalizedRemoval(audit.pages_project);
  if (!audit.pages_project) delete audit.pages_project;
  audit.status = 'succeeded';
  audit.finished_at = audit.updated_at = new Date().toISOString();
  await writeAudit(orgId, auditId, audit);
  const outcome = withMediaSweepOutcome(withPagesProjectOutcome(inventory, audit.pages_project), audit);
  return {
    status: 200,
    body: {
      status: 'deleted',
      site: site.id,
      organization_id: orgId,
      audit_id: auditId,
      deleted_documents: audit.deleted_documents,
      revoked_api_keys: audit.revoked_api_keys,
      untouched: outcome.untouched,
      also_removed: outcome.also_removed,
      ...(audit.pages_project ? { pages_project: audit.pages_project } : {}),
      ...(audit.media_sweep ? { media_sweep: audit.media_sweep } : {}),
      message: `Site ${site.id} and its content have been permanently deleted. The resources listed in "untouched" are in your own accounts and were left as they are.`,
    },
  };
}

const MEDIA_KINDS = new Set(['media_storage_prefix', 'media_cache', 'font_files']);

/**
 * The media lines of the final answer, from what the confirmed run recorded
 * and nothing else: a prefix, the cache or font files count as removed only
 * when the recorded progress of the confirmed plan says so. The inventory read
 * again at the end is not used for them; without a recorded plan (one that
 * could not be decided at confirmation, or a deletion started before Core
 * swept prefixes) nothing was swept, and its lines move to `untouched`.
 */
function withMediaSweepOutcome(lists: { untouched: ExternalResource[]; also_removed: ExternalResource[] }, audit: AuditRecord): { untouched: ExternalResource[]; also_removed: ExternalResource[] } {
  const untouched = lists.untouched.filter(item => !MEDIA_KINDS.has(item.kind));
  const also_removed = lists.also_removed.filter(item => !MEDIA_KINDS.has(item.kind));
  const plan = audit.media_sweep_plan ?? null;
  const sweep = audit.media_sweep;
  const progressOf = (name: string) => sweep?.targets.find(target => `${target.bucket}/${target.prefix}` === name);
  const notSwept = 'The confirmed deletion did not empty this prefix, so what is stored under it stays.';
  if (plan) {
    for (const target of plan.targets) {
      const name = `${target.bucket}/${target.prefix}`;
      const progress = progressOf(name);
      if (progress?.done) also_removed.push({ kind: 'media_storage_prefix', name, message: sweptPrefixMessage(target) });
      else untouched.push({ kind: 'media_storage_prefix', name, message: `${progress?.left ?? sweep?.left ?? notSwept} Delete what is left under ${target.prefix} in ${target.bucket} yourself.` });
    }
    if (plan.targets.some(target => target.storage === 'organization_public')) {
      if (sweep?.cache?.status === 'purged') also_removed.push({ kind: 'media_cache', message: MEDIA_CACHE_PURGED });
      else untouched.push({ kind: 'media_cache', message: `The cache of the site's media hosts was not confirmed purged${sweep?.cache?.reasons.length ? ` (${sweep.cache.reasons.join(' ')})` : ''}. Removed files can be served from the cache until it expires; purge the site's media prefix in Cloudflare to stop that.` });
    }
    untouched.push(...(audit.media_untouched ?? []));
  } else if (audit.media_untouched) {
    untouched.push(...audit.media_untouched);
  } else {
    for (const item of [...lists.also_removed, ...lists.untouched]) {
      if (item.kind === 'media_storage_prefix') untouched.push({ ...item, message: lists.also_removed.includes(item) ? notSwept : item.message });
    }
  }
  const fonts = audit.font_files_plan;
  if (fonts) {
    for (const entry of fonts.swept) {
      const progress = progressOf(entry.name);
      if (progress?.done) also_removed.push({ kind: 'font_files', name: entry.name, message: `${fontCount(entry.count)} stored under ${entry.name} are deleted with the site's private media prefix.` });
      else untouched.push({ kind: 'font_files', name: entry.name, message: `${fontCount(entry.count)} stored under ${entry.name} were not deleted: ${progress?.left ?? sweep?.left ?? notSwept} Delete them in the bucket yourself.` });
    }
    if (fonts.in_datastore) also_removed.push({ kind: 'font_files', name: 'datastore', message: `${fontCount(fonts.in_datastore)} stored in the datastore are deleted with the site's documents.` });
    for (const entry of fonts.kept) untouched.push({ kind: 'font_files', name: entry.location, message: fontsKeptMessage(entry.count, entry.location) });
  } else {
    // A deletion recorded before font files were planned: they were never swept.
    for (const item of [...lists.also_removed, ...lists.untouched]) {
      if (item.kind !== 'font_files') continue;
      if (item.name === 'datastore') also_removed.push(item);
      else untouched.push({ ...item, message: lists.also_removed.includes(item) ? `${item.message.replace(/ are deleted with the site's private media prefix\.$/, '')} were not deleted: the confirmed deletion did not plan them. Delete them in the bucket yourself.` : item.message });
    }
  }
  return { untouched, also_removed };
}

/**
 * The inventory's lists as they turned out. A Pages project counts as removed
 * only when the removal says so: one that was left, or that the confirmed
 * inventory kept, is listed under `untouched` with the reason, and DNS
 * records Typeroll could not remove are listed there too.
 */
function withPagesProjectOutcome(inventory: SiteDeletionInventory, removal: PagesProjectRemoval | undefined): { untouched: ExternalResource[]; also_removed: ExternalResource[] } {
  const untouched = [...inventory.untouched];
  let also_removed = inventory.also_removed;
  if (removal?.status !== 'removed') {
    const listed = also_removed.find(item => item.kind === 'pages_project');
    also_removed = also_removed.filter(item => item.kind !== 'pages_project');
    if (removal) untouched.push({ kind: 'pages_project', name: removal.project, message: removal.left.join(' ') });
    else if (listed && !untouched.some(item => item.kind === 'pages_project')) untouched.push({ kind: 'pages_project', ...(listed.name ? { name: listed.name } : {}), message: PAGES_PROJECT_KEPT.confirmed_kept! });
  } else if (removal.left.length) {
    untouched.push({ kind: 'dns_records', name: removal.project, message: removal.left.join(' ') });
  }
  return { untouched, also_removed };
}
