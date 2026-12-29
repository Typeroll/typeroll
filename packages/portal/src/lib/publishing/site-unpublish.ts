// Take a deleted site's test address offline: remove the Cloudflare Pages
// project Core created for exactly this site, with the generated addresses
// attached to it and the DNS records Core made for them.
//
// Permanent deletion (lib/site-deletion.ts) used to leave the project in the
// customer's hosting account, so site-<label>.<sites domain> kept serving the
// last publication of a site that no longer existed in Typeroll. Removing it
// is safe only for a project Core can prove it created for this site:
//
//   - its name is the one Core generates from the Organization and Site
//     identity, or the project a hosting migration created for the site in
//     its current account (never the existing project of a migrated site);
//   - Core's ownership record for it in this Cloudflare account names this
//     Organization AND this site (claimCloudflareResource writes it before the
//     first publication creates the project; see cloudflare-account-claims.ts);
//   - the site's Hosting Group is still connected to that account; and
//   - Cloudflare lists no custom domain on it other than the site's generated
//     addresses (site-<label>.… and preview-site-<label>.…). A project that
//     serves any other hostname is left as it is and reported, whatever the
//     site's own domain settings say.
//
// The site's Git repository, the Organization's build engine, shared media
// storage and DNS records Core did not create are never touched.
//
// Order, each step idempotent so an interrupted deletion repeats it safely:
// DNS records (traffic stops first), then the custom domains, then the
// project. Cloudflare refuses to delete a project with more than 100
// deployments; then a bounded batch of old deployments is deleted per call,
// always keeping the active production deployment, and the caller continues.
//
// The decision whether Core may remove the project (`sitePagesProject`) reads
// only Core's own records, so the deletion inventory and its digest do not
// depend on a provider call. The deletion records the decision of the
// inventory the owner confirmed and acts on that alone; the provider is read
// when removing.

import type { Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { cloudflareClient } from './cloudflare-oauth';
import { cloudflareResourceRecord, generatedCloudflareNames } from './cloudflare-account-claims';
import { ConnectionError, connectionPath, type Connection } from './connections';
import { findZone } from './domain-provider';
import { getHostingGroup } from './hosting-groups';
import { hostingDns } from './hosting-dns';
import { isHostedSite } from './site-hosting';
import { publicationAddressLabel } from './site-preview';
import { ProviderError, ProviderTransportError, type ProviderClient } from './providers.mjs';

/** Deployments one call deletes when Cloudflare refuses to delete a project with many of them. */
export const PAGES_DEPLOYMENT_BATCH = 20;
/** Cloudflare deletes a project only with at most this many deployments (Pages known issues). */
export const PAGES_DELETABLE_DEPLOYMENTS = 100;
/** Calls that may delete deployments before Core stops and leaves the project to the owner. */
export const PAGES_DEPLOYMENT_ROUNDS = 60;

/** The Pages project Core created for this site, and what it needs to remove it. */
export interface SitePagesProject {
  account_id: string;
  project: string;
  hosting_group_id: string;
  dns_mode: 'automatic' | 'external';
  /** The site's generated addresses under the Hosting Group's current sites domain. */
  hosts: string[];
  /** The first DNS label of every address Core generates for this site. */
  labels: string[];
}

export type SitePagesProjectDecision =
  | { removable: true; target: SitePagesProject }
  | { removable: false; project: string; reason: string };

/** Progress of a removal, kept by the caller between calls (the deletion audit record). */
export interface PagesProjectRemoval {
  status: 'removed' | 'left' | 'in_progress';
  account_id: string;
  project: string;
  /** Hostnames and records removed so far, for the owner. */
  removed: string[];
  /** Why the project or a record was left, with what to do. Empty when everything went. */
  left: string[];
  deployment_rounds?: number;
  updated_at: string;
}

function generatedLabels(orgId: string, siteId: string): string[] {
  const label = generatedCloudflareNames(orgId, siteId).site_label!;
  return [publicationAddressLabel(label, 'main'), publicationAddressLabel(label, 'preview')];
}

/** True for an address Core generates for this site (`site-<label>.…`, `preview-site-<label>.…`), under any sites domain. */
export function isGeneratedSiteHost(labels: string[], host: string): boolean {
  return labels.includes(host.toLowerCase().replace(/\.$/, '').split('.')[0] ?? '');
}

/**
 * Whether deletion may remove the site's Pages project, from Core's records
 * only. Null when the site has no Pages project Core would know of (never
 * published through the Organization's Cloudflare account, or hosted).
 */
export async function sitePagesProject(orgId: string, site: Site & { id: string }): Promise<SitePagesProjectDecision | null> {
  if (isHostedSite(site)) return null;
  // A hosting migration publishes the site from its own project in the new account.
  const migrated = site.hosting_project && site.hosting_project.hosting_group_id === (site.hosting_group_id ?? 'default') ? site.hosting_project.project : null;
  const generated = migrated ?? generatedCloudflareNames(orgId, site.id).pages_project!;
  if (site.publishing_migration) {
    return { removable: false, project: site.publishing_migration.project, reason: 'migrated' };
  }
  if (!migrated && typeof site.hosting_config?.pages_project === 'string' && site.hosting_config.pages_project !== generated) {
    return { removable: false, project: site.hosting_config.pages_project, reason: 'not_generated' };
  }
  // Read failures are thrown, never read as "nothing to remove": the caller
  // decides whether to degrade (the inventory) or to retry.
  const groupId = site.hosting_group_id ?? 'default';
  const connection = await getStore().getDoc<Connection>(connectionPath(orgId, 'cloudflare', groupId));
  const accountId = connection?.cloudflare?.account_id;
  if (!accountId) return null;
  const record = await cloudflareResourceRecord(accountId, 'pages_project', generated);
  if (!record) return null;
  if (record.org_id !== orgId || record.site_id !== site.id) return { removable: false, project: generated, reason: 'not_this_site' };
  if (connection?.status !== 'connected') return { removable: false, project: generated, reason: 'disconnected' };
  let group: Awaited<ReturnType<typeof getHostingGroup>>;
  try {
    group = await getHostingGroup(orgId, groupId);
  } catch (error) {
    if (error instanceof ConnectionError && error.code === 'hosting_group_not_found') return { removable: false, project: generated, reason: 'disconnected' };
    throw error;
  }
  const labels = generatedLabels(orgId, site.id);
  return {
    removable: true,
    target: {
      account_id: accountId, project: generated, hosting_group_id: group.id, dns_mode: group.dns_mode,
      hosts: group.sites_domain ? labels.map(label => `${label}.${group.sites_domain}`) : [], labels,
    },
  };
}

/** A failure worth retrying with the same request, as opposed to one that needs the owner. */
export function retryableProviderFailure(error: unknown): boolean {
  if (error instanceof ProviderTransportError) return true;
  if (error instanceof ProviderError) return error.status === 429 || error.status >= 500;
  if (error instanceof ConnectionError) return error.status >= 500;
  return false;
}

const pagesDev = (project: string) => `${project}.pages.dev`;

/** A CNAME that sends a hostname to this project (its production or a branch alias). */
function pointsAtProject(record: { type?: string; content?: string }, project: string): boolean {
  if (record.type !== 'CNAME' || typeof record.content !== 'string') return false;
  const content = record.content.toLowerCase().replace(/\.$/, '');
  return content === pagesDev(project) || content.endsWith(`.${pagesDev(project)}`);
}

/**
 * Remove the DNS records Core made for `host`: CNAMEs to this project only.
 * Returns what was removed, and a note for the person when the records could not be read.
 */
export async function removeTrafficRecords(orgId: string, target: Pick<SitePagesProject, 'dns_mode' | 'hosting_group_id' | 'project'>, host: string): Promise<{ removed: string[]; left: string[] }> {
  if (target.dns_mode !== 'automatic') {
    return { removed: [], left: [`DNS for ${host} is managed outside Typeroll. Remove its CNAME record to ${pagesDev(target.project)} at your DNS provider.`] };
  }
  // A record nobody could read may still exist: the person is told to remove it, as with external DNS.
  const unread = `Typeroll found no DNS zone for ${host} in the connected Cloudflare account, so it could not check its records. If ${host} still has a CNAME record to ${pagesDev(target.project)}, remove it at your DNS provider.`;
  let dns: Awaited<ReturnType<typeof hostingDns>>;
  try {
    dns = await hostingDns(orgId, target.hosting_group_id, host);
  } catch (error) {
    if (error instanceof ConnectionError && error.code === 'domain_zone_required') return { removed: [], left: [unread] };
    throw error;
  }
  const zone = await findZone(dns.provider, dns.accountId, host);
  if (!zone) return { removed: [], left: [unread] };
  const records: Array<{ id: string; type?: string; name?: string; content?: string }> =
    await dns.provider(`/zones/${zone.id}/dns_records?name=${encodeURIComponent(host)}&per_page=100`);
  const removed: string[] = [];
  for (const record of records) {
    if (String(record.name ?? '').toLowerCase().replace(/\.$/, '') !== host || !pointsAtProject(record, target.project)) continue;
    await dns.provider(`/zones/${zone.id}/dns_records/${encodeURIComponent(record.id)}`, { method: 'DELETE', missing: true });
    removed.push(`DNS record CNAME ${host} → ${record.content}`);
  }
  return { removed, left: [] };
}

/**
 * Whether a refused project deletion is Cloudflare's limit on deployments.
 * Cloudflare documents the limit but no error code for it, and Core never
 * reads provider error text, so the project's deployment count decides.
 */
async function tooManyDeployments(pages: ProviderClient, root: string): Promise<boolean> {
  const page = await pages(`${root}/deployments?per_page=1&page=1`, { envelope: true });
  const total = Number(page?.result_info?.total_count);
  return Number.isFinite(total) && total > PAGES_DELETABLE_DEPLOYMENTS;
}

/** Delete up to one batch of the project's deployments, keeping the active production one. Returns how many went. */
async function deleteDeploymentBatch(pages: ProviderClient, root: string, project: any): Promise<number> {
  const keep = new Set([project?.canonical_deployment?.id, project?.latest_deployment?.environment === 'production' ? project.latest_deployment.id : null].filter(Boolean));
  const rows: Array<{ id?: string }> = await pages(`${root}/deployments?per_page=25&page=1`);
  let deleted = 0;
  for (const row of rows) {
    if (deleted >= PAGES_DEPLOYMENT_BATCH) break;
    if (!row.id || keep.has(row.id) || !/^[a-f0-9-]{36}$/i.test(row.id)) continue;
    // `force` lets Cloudflare delete a preview deployment that still has a branch alias.
    await pages(`${root}/deployments/${encodeURIComponent(row.id)}?force=true`, { method: 'DELETE', missing: true });
    deleted += 1;
  }
  return deleted;
}

/**
 * One bounded step of removing the site's Pages project. Pass the progress of
 * a previous call (or null) and keep what it returns; `in_progress` means call
 * again. Throws provider failures; `retryableProviderFailure` tells which ones
 * a repeated request may get past. `pages` replaces the Cloudflare client in tests.
 */
export async function removeSitePagesProject(orgId: string, target: SitePagesProject, previous: PagesProjectRemoval | null,
  options: { pages?: ProviderClient } = {}): Promise<PagesProjectRemoval> {
  const progress: PagesProjectRemoval = previous && previous.status === 'in_progress' && previous.project === target.project
    ? { ...previous, removed: [...previous.removed], left: [...previous.left] }
    : { status: 'in_progress', account_id: target.account_id, project: target.project, removed: [], left: [], updated_at: '' };
  const done = (status: PagesProjectRemoval['status']) => ({ ...progress, status, updated_at: new Date().toISOString() });
  const pages = options.pages ?? await cloudflareClient(orgId, fetch, undefined, target.hosting_group_id);
  const root = `/accounts/${target.account_id}/pages/projects/${target.project}`;

  const project = await pages(root, { missing: true });
  let attached: string[] = [];
  if (project) {
    if (project.name && project.name !== target.project) {
      progress.left.push(`Cloudflare returned another project for ${target.project}, so Typeroll left it.`);
      return done('left');
    }
    const domains: Array<{ name?: string }> = await pages(`${root}/domains`);
    attached = domains.map(domain => String(domain.name ?? '').toLowerCase()).filter(Boolean);
    const foreign = attached.filter(host => !isGeneratedSiteHost(target.labels, host));
    if (foreign.length) {
      progress.left.push(`The Cloudflare Pages project ${target.project} still serves ${foreign.join(', ')}, which Typeroll did not generate for this site, so Typeroll left the project and its addresses as they are. Remove those domains from the project, or delete the project in Cloudflare.`);
      return done('left');
    }
  }

  // DNS first, so visitors stop reaching the project before it goes.
  for (const host of [...new Set([...target.hosts, ...attached])]) {
    const outcome = await removeTrafficRecords(orgId, target, host);
    progress.removed.push(...outcome.removed.filter(item => !progress.removed.includes(item)));
    progress.left.push(...outcome.left.filter(item => !progress.left.includes(item)));
  }
  if (!project) return done('removed');

  for (const host of attached) {
    await pages(`${root}/domains/${encodeURIComponent(host)}`, { method: 'DELETE', missing: true });
    const item = `Custom domain ${host} on ${target.project}`;
    if (!progress.removed.includes(item)) progress.removed.push(item);
  }

  try {
    await pages(root, { method: 'DELETE', missing: true });
  } catch (error) {
    // Cloudflare refuses a project with more than 100 deployments, without a documented code.
    if (!(error instanceof ProviderError) || error.status === 401 || error.status === 403 || error.status === 429 || error.status >= 500) throw error;
    const rounds = (progress.deployment_rounds ?? 0) + 1;
    const deleted = rounds > PAGES_DEPLOYMENT_ROUNDS || !await tooManyDeployments(pages, root) ? 0 : await deleteDeploymentBatch(pages, root, project);
    if (!deleted) {
      progress.left.push(`Cloudflare refused to delete the Pages project ${target.project} (HTTP ${error.status}${error.codes.length ? `, code ${error.codes.join(', ')}` : ''}). Its generated addresses were removed; delete the project in Cloudflare.`);
      return done('left');
    }
    progress.deployment_rounds = rounds;
    return done('in_progress');
  }
  progress.removed.push(`Cloudflare Pages project ${target.project}`);
  return done('removed');
}

/** A removal that did not finish is reported as left, never as still in progress. */
export function finalizedRemoval(removal: PagesProjectRemoval | undefined | null): PagesProjectRemoval | undefined {
  if (!removal || removal.status !== 'in_progress') return removal ?? undefined;
  return {
    ...removal,
    status: 'left',
    left: [...removal.left, `Typeroll did not finish removing the Cloudflare Pages project ${removal.project}. Delete the project in Cloudflare to take the test address down.`],
    updated_at: new Date().toISOString(),
  };
}
