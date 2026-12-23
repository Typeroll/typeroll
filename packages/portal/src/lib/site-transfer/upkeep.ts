// Removing everything the transfer left in the source Organization, after the
// target was verified — and keeping the backup only as long as promised.
//
// The plan is recorded at verification (`planSourceCleanup`), while the
// source site still exists, so the removal acts on exactly what the source
// held. Removal happens in two phases:
//
//   after verification   the site's documents and indexes (remove_source and
//                        finalize, during the execution), and the original
//                        files under the site's private media prefix in the
//                        source's own bucket (the target has its copies);
//   after the target serves  everything the source's published site still
//                        needs to answer visitors: the public copies of its
//                        media, the Cloudflare Pages project Typeroll created
//                        for the site (with its generated addresses and their
//                        DNS records), the generated Git repository, the
//                        site's domain host claims and its Bulk Redirect
//                        entries. "Serves" means the target published the site
//                        to production and serves every custom host the source
//                        served (website, redirect and media hosts), or an
//                        owner or administrator of the source confirmed they
//                        moved elsewhere, and a live check found none of them
//                        still reaching the source's deployment. Until then
//                        the forwarding hold keeps what that deployment serves
//                        owned by the source (Bulk Redirect entries, host claims).
//
// The forwarding alias (forms, analytics and apps in the source's published
// pages) lasts while the source's deployment serves the site, and is retired
// at the later of SITE_TRANSFER_FORWARDING_GRACE_DAYS after the target first
// published and SITE_TRANSFER_FORWARDING_RELEASE_MARGIN_DAYS after the serving
// resources were released (forwarding.ts `forwardingEnds`); the id stays reserved
// in the source, holding no data. The backup is deleted
// SITE_TRANSFER_BACKUP_RETENTION_DAYS after the transfer completed, or after
// it was cancelled (a cancelled transfer's upkeep only does that, and delivers
// any form post still held to the source). Form posts held after the
// unfreeze (a request that saw the site frozen) are delivered by the upkeep.
// When storage deletions are held on the installation
// (TYPEROLL_SCHEDULED_WORK=hold), no file is deleted and the items wait.
//
// Each item records its status. Removal Typeroll cannot do (a connection the
// source no longer has, a permission it was never given, a resource it cannot
// prove it created) is `remaining`, with what to do, and is tried again on
// every upkeep run; the report is `clean` only when nothing is left. The
// upkeep runs right after the transfer completes, on a schedule
// (SITE_TRANSFER_UPKEEP_INTERVAL_HOURS), and whenever either party continues
// the transfer.

import { fallBack, ignoreError } from '../runtime/error-log';
import { randomUUID } from 'node:crypto';
import {
  SITE_TRANSFER_FORWARDING_GRACE_DAYS, SITE_TRANSFER_FORWARDING_RELEASE_MARGIN_DAYS, SITE_TRANSFER_UPKEEP_INTERVAL_HOURS, paths, siteTransferPaths,
  type Site, type SiteTransfer, type SiteTransferActor, type SiteTransferCleanup, type SiteTransferCleanupItem, type SiteTransferDomainMedia, type SiteTransferHold,
} from '@typeroll/shared';
import { getStore } from '../datastore';
import { S3ServiceError, type S3Client } from '../net/s3';
import { SweepRefused, storageDeletesHeld, sweepPrefix } from '../net/s3-batch';
import { ConnectionError, connectionPath, type Connection } from '../publishing/connections';
import { storageClient } from '../publishing/media-storage';
import { siteDomainConfigPath, getOrganizationDomains, type DomainConfiguration } from '../publishing/domain-config';
import { generatedCloudflareNames } from '../publishing/cloudflare-account-claims';
import { ProviderError, type ProviderClient } from '../publishing/providers.mjs';
import { removeSitePagesProject, retryableProviderFailure, sitePagesProject, type PagesProjectRemoval } from '../publishing/site-unpublish';
import { generatedRepositoryDescription } from '../publishing/site-repository';
import { isGeneratedSiteAddress } from '../site-lifecycle';
import { siteSweepPrefixes, sitesSharingMediaId } from '../media/site-media-sweep';
import { purgeSitePrefixes, scopeFromDomains, urlsForKey } from '../media/public-copies';
import { SiteTransferError, readTransfer, recordTransferAudit, type StoredTransfer } from './core';
import { deleteBackupParts } from './backup';
import { firstPublicationAfter, forwardingEnds } from './forwarding';
import { privatePrefix, sameLocation as sameRecordLocation, type BucketLocation } from './media-sources';
import { checkDomainReleaseSnapshot, snapshotDomainRelease, type DomainReleaseSnapshot } from '../publishing/domain-release';
import type { TransferIds } from './transform';
import { observeWebsiteHost } from '../publishing/serving-host';
import { wwwCounterpart } from '../publishing/www-redirect';
import { detachMediaHosts, proveMediaHosts } from '../publishing/media-host-move';

const HOUR = 3_600_000;
const SOON = 5 * 60_000;
/** Keys one upkeep run deletes in one prefix. */
const SWEEP_KEYS = 2000;
const UPKEEP_LEASE_MS = 120_000;

/** Replaceable in tests: the outside services the cleanup talks to. */
export const siteTransferCleanupRuntime = {
  bucketClient: async (orgId: string, location: { account_id: string; bucket: string }): Promise<Pick<S3Client, 'send' | 'listObjects'>> => {
    // One connection reaches both of the Organization's buckets; storageClient knows it by the private one.
    const cloudflare = (await getStore().getDoc<Connection>(connectionPath(orgId, 'cloudflare')))?.cloudflare;
    const bucket = cloudflare?.account_id === location.account_id && cloudflare.public_bucket === location.bucket ? cloudflare.bucket : location.bucket;
    return storageClient(orgId, { provider: 'organization_r2', account_id: location.account_id, bucket });
  },
  github: async (orgId: string): Promise<{ owner: string; client: ProviderClient }> => {
    const connection = await getStore().getDoc<Connection>(connectionPath(orgId, 'github'));
    const identity = connection?.github;
    if (connection?.status !== 'connected' || !identity?.installation_id) {
      throw new ConnectionError('The Organization\'s GitHub connection is not connected.', 409, 'github_not_connected');
    }
    const { githubConfiguration } = await import('../publishing/github-config');
    const { githubInstallationClient } = await import('../publishing/providers.mjs');
    const config = githubConfiguration();
    return { owner: identity.owner, client: await githubInstallationClient({ appId: config.appId, installationId: identity.installation_id, owner: identity.owner, privateKey: config.privateKey }) };
  },
  pages: undefined as ((orgId: string, hostingGroupId: string) => Promise<ProviderClient>) | undefined,
  pruneBulkRedirects: async (orgId: string): Promise<boolean> => (await import('../publishing/bulk-redirects')).pruneBulkRedirects(orgId),
  /** The target's own account, for its media hosts. */
  targetAccount: undefined as ((orgId: string) => Promise<ProviderClient>) | undefined,
  /** Which publication answers a public host now (a transfer whose domain moved first). */
  serving: (host: string, publication: string) => observeWebsiteHost(host, publication),
  /** The live check behind confirm_domain_moved (publishing/domain-release.ts). */
  domainMoved: (orgId: string, snapshot: DomainReleaseSnapshot) => checkDomainReleaseSnapshot(orgId, snapshot),
};

const item = (kind: SiteTransferCleanupItem['kind'], phase: SiteTransferCleanupItem['phase'], status: SiteTransferCleanupItem['status'], message: string, now: string, name?: string | null): SiteTransferCleanupItem =>
  ({ kind, phase, status, message, instruction: null, attempts: 0, updated_at: now, ...(name ? { name } : {}) });

async function mediaBuckets(orgId: string): Promise<{ private: { account_id: string; bucket: string } | null; public: { account_id: string; bucket: string } | null }> {
  const connection = await getStore().getDoc<Connection>(connectionPath(orgId, 'cloudflare'));
  const cf = connection?.cloudflare;
  if (!cf?.account_id || !cf.bucket) return { private: null, public: null };
  return { private: { account_id: cf.account_id, bucket: cf.bucket }, public: cf.public_bucket ? { account_id: cf.account_id, bucket: cf.public_bucket } : null };
}

const sameBucket = (a: { account_id: string; bucket: string } | null, b: { account_id: string; bucket: string } | null) => Boolean(a && b && a.account_id === b.account_id && a.bucket === b.bucket);

/**
 * What to remove from the source, read before its site document goes.
 * Read-only: it must not write beneath the source site (the verification
 * compared exactly what is there).
 */
export async function planSourceCleanup(transfer: Pick<SiteTransfer, 'source_storage' | 'media_sources'>, ids: TransferIds, source: Site & { id: string }, now: number): Promise<SiteTransferCleanup> {
  const at = new Date(now).toISOString();
  const store = getStore();
  const [sourceBuckets, targetBuckets, domains, deploys, githubConnection] = await Promise.all([
    mediaBuckets(ids.fromOrg), mediaBuckets(ids.toOrg),
    store.getDoc<DomainConfiguration>(siteDomainConfigPath(ids.fromOrg, ids.fromSite)),
    store.listDocs(paths.deploys(ids.fromOrg, ids.fromSite), { limit: 1 }),
    store.getDoc<Connection>(connectionPath(ids.fromOrg, 'github')),
  ]);
  let mediaId: string | null = null;
  try { mediaId = typeof source.media_id === 'string' ? (siteSweepPrefixes(source.media_id), source.media_id) : null; } catch { mediaId = null; }
  const items: SiteTransferCleanupItem[] = [
    item('source_documents', 'after_verification', 'pending', 'The site\'s documents, indexes, publishing state and DNS binding in this Organization are deleted once the target is verified.', at),
  ];

  // Original files: in the source's bucket only when they were copied out of it.
  const privateMedia = mediaId && transfer.source_storage && !sameBucket(sourceBuckets.private, targetBuckets.private) && sameBucket(sourceBuckets.private, { account_id: transfer.source_storage.account_id, bucket: transfer.source_storage.bucket })
    ? sourceBuckets.private : null;
  const outside = transfer.media_sources?.keys_outside_prefix ?? 0;
  items.push(privateMedia
    ? item('private_media', 'after_verification', 'pending', `The site's original files under private/media/${mediaId}/ in ${privateMedia.bucket} are deleted once the target is verified; the target has its own copies.${outside ? ` ${outside} file(s) its records named outside that prefix were copied too and stay in this Organization's bucket, because other sites may use them.` : ''}`, at, privateMedia.bucket)
    : item('private_media', 'after_verification', 'not_applicable', transfer.source_storage ? 'The target uses the same bucket, so the files stay where they are (now the target\'s).' : 'The site\'s files are in platform storage, which the target uses with the same keys; nothing of them stays with this Organization.', at));

  const hosted = source.publishing_mode === 'hosted';
  const published = !hosted && Boolean(source.git_repository || source.publishing_migration || deploys.length || source.hosting_config?.pages_project);
  const publicMedia = mediaId && published && sourceBuckets.public && !sameBucket(sourceBuckets.public, targetBuckets.public) ? sourceBuckets.public : null;
  items.push(publicMedia
    ? item('public_media', 'after_target_serves', 'waiting', `The public copies of the site's files under media/${mediaId}/ in ${publicMedia.bucket}, which the published site still serves, are deleted (and purged from the cache) once the target serves the site.`, at, publicMedia.bucket)
    : item('public_media', 'after_target_serves', 'not_applicable', hosted ? 'The site is hosted by Typeroll\'s hosting service, which moved with it.' : 'This Organization holds no public copies of the site\'s files.', at));

  // The Pages project Typeroll created for exactly this site.
  let pagesProject: SiteTransferCleanup['plan']['pages_project'] = null;
  let pagesRecheck: SiteTransferCleanup['plan']['pages_recheck'] = null;
  const hostingGroupId = source.hosting_group_id ?? 'default';
  const hosting = published ? await store.getDoc<Connection>(connectionPath(ids.fromOrg, 'cloudflare', hostingGroupId)).catch(fallBack('upkeep/planSourceCleanup/getDoc', null)) : null;
  let decision: Awaited<ReturnType<typeof sitePagesProject>> | undefined;
  if (published) decision = await sitePagesProject(ids.fromOrg, source).catch(ignoreError('upkeep/planSourceCleanup/sitePagesProject'));
  if (published && decision === null && hosting?.cloudflare?.account_id) {
    // Typeroll's record of the projects it created names none for this site.
    items.push(item('pages_project', 'after_target_serves', 'not_applicable', 'Typeroll created no Cloudflare Pages project for the site in this Organization\'s hosting account.', at));
  } else if (published) {
    const name = decision ? decision.removable ? decision.target.project : decision.project : source.publishing_migration?.project ?? (source.hosting_config?.pages_project as string | undefined) ?? generatedCloudflareNames(ids.fromOrg, ids.fromSite).pages_project!;
    if (decision && !decision.removable && decision.reason === 'disconnected') pagesRecheck = { hosting_group_id: hostingGroupId };
    if (decision?.removable) {
      pagesProject = decision.target;
      items.push(item('pages_project', 'after_target_serves', 'waiting', `The Cloudflare Pages project ${name}, which serves the published site, is deleted with its deployments, the generated addresses and the DNS records Typeroll made for them once the target serves the site.`, at, name));
    } else {
      const remaining = item('pages_project', 'after_target_serves', 'waiting', `The Cloudflare Pages project ${name} serves the published site until the target serves it.`, at, name);
      remaining.instruction = pagesRecheck
        ? `Reconnect this Organization's Cloudflare hosting under Publishing so Typeroll can delete ${name}, or delete the project in your Cloudflare account once the target serves the site.`
        : !hosting?.cloudflare?.account_id
          ? `This Organization has no Cloudflare hosting connection, so Typeroll cannot check for ${name}. Delete the project in your Cloudflare account if it exists, once the target serves the site.`
          : `Typeroll cannot prove it created ${name} for this site alone${decision && !decision.removable ? ` (${decision.reason})` : ''}. Delete the project in your Cloudflare account once the target serves the site.`;
      items.push(remaining);
    }
  } else {
    items.push(item('pages_project', 'after_target_serves', 'not_applicable', hosted ? 'The site is hosted by Typeroll\'s hosting service, which moved with it.' : 'The site was never published from this Organization.', at));
  }

  // The generated Git repository.
  let repository: SiteTransferCleanup['plan']['git_repository'] = null;
  if (published && !source.publishing_migration) {
    const name = source.git_repository ?? generatedCloudflareNames(ids.fromOrg, ids.fromSite).pages_project!;
    const owner = githubConnection?.github?.owner ?? null;
    repository = owner ? { owner, name, installation_id: githubConnection?.github?.installation_id ?? null } : null;
    const entry = item('git_repository', 'after_target_serves', 'waiting', `The repository ${owner ? `${owner}/` : ''}${name} with the generated source is deleted once the target serves the site.`, at, owner ? `${owner}/${name}` : name);
    if (!owner) entry.instruction = `This Organization has no GitHub connection that names the repository's owner. Delete the repository ${name} in GitHub if it exists.`;
    items.push(entry);
  } else {
    items.push(item('git_repository', 'after_target_serves', 'not_applicable', source.publishing_migration ? 'The site publishes from a migrated project; its repository is not Typeroll\'s.' : 'There is no generated repository for the site.', at));
  }

  const claims = await store.listDocs<{ holders?: Array<{ site_id: string }> }>(`${paths.org(ids.fromOrg)}/domain_host_claims`);
  const held = claims.filter(claim => claim.holders?.some(holder => holder.site_id === ids.fromSite)).map(claim => claim.id);
  items.push(held.length
    ? item('domain_host_claims', 'after_target_serves', 'waiting', `This Organization's claims on ${held.join(', ')} for the site are released once the target serves the site.`, at, held.join(', '))
    : item('domain_host_claims', 'after_target_serves', 'not_applicable', 'The site claimed no host in this Organization.', at));
  items.push(published
    ? item('bulk_redirects', 'after_target_serves', 'waiting', 'Typeroll\'s Bulk Redirect entries for the site in this Organization\'s hosting account are removed once the target serves the site.', at)
    : item('bulk_redirects', 'after_target_serves', 'not_applicable', 'The site published no redirects from this Organization.', at));
  items.push(item('forwarding_alias', 'after_forwarding', 'waiting', `Forms, analytics and apps in pages the source still serves are forwarded to the target while they are served, and until ${SITE_TRANSFER_FORWARDING_GRACE_DAYS} days after the target first publishes (at least ${SITE_TRANSFER_FORWARDING_RELEASE_MARGIN_DAYS} days after the source's deployment stops serving the site); then the alias is removed. The site id stays reserved here, holding no data.`, at));
  items.push(item('backup', 'after_retention', 'waiting', 'The backup taken before the move is deleted when its retention ends.', at));

  const liveHost = [domains?.active?.website_host, source.domain_status === 'live' || source.domain_status === 'verified' ? source.domain : null]
    .find((host): host is string => typeof host === 'string' && Boolean(host) && !isGeneratedSiteAddress(ids.fromOrg, ids.fromSite, host)) ?? null;
  // Every custom host the source served: all of them must reach the target (or be confirmed moved) before what serves them goes.
  const served = new Set<string>();
  for (const host of [liveHost, domains?.active?.website_host, ...(domains?.active?.redirect_hosts ?? []), ...(domains?.media_aliases ?? []).map(alias => (alias as { host?: string }).host),
    source.domain_status === 'live' || source.domain_status === 'verified' ? source.domain_alias : null]) {
    if (typeof host === 'string' && host && !host.endsWith('.pages.dev') && !isGeneratedSiteAddress(ids.fromOrg, ids.fromSite, host)) served.add(host.toLowerCase());
  }
  // What a later live check of the move needs. A site published before domain configurations existed has none: its hosts then come from the site document.
  const fallback = served.size ? { desired: null, active: { website_host: liveHost ?? [...served][0]!, redirect_hosts: [...served].filter(host => host !== (liveHost ?? [...served][0])) }, media_aliases: [] } as unknown as DomainConfiguration : null;
  const releaseConfig = domains ?? fallback;
  const releaseSnapshot = published && releaseConfig ? await snapshotDomainRelease(ids.fromOrg, ids.fromSite, source, releaseConfig).catch(fallBack('upkeep/planSourceCleanup/snapshotDomainRelease', null)) : null;
  return {
    status: 'in_progress',
    items,
    plan: {
      media_id: mediaId, private_media: privateMedia, public_media: publicMedia, pages_project: pagesProject, pages_recheck: pagesRecheck, git_repository: repository,
      live_custom_host: liveHost?.toLowerCase() ?? null, served_hosts: [...served].sort(), release_snapshot: releaseSnapshot as Record<string, unknown> | null, published,
      site_domains: domains ? { desired: domains.desired, active: domains.active, published: domains.published ?? null, media_aliases: domains.media_aliases ?? [] } : null,
    },
    serving_released: null,
    domain_moved_confirmed: null,
    next_run_at: null,
    updated_at: at,
  };
}

/** True when a failure needs a person (a missing connection or permission), not another try. */
function needsPerson(error: unknown): boolean {
  if (error instanceof SiteTransferError) return error.status < 500;
  if (error instanceof ConnectionError) return error.status < 500;
  if (error instanceof ProviderError) return !retryableProviderFailure(error);
  if (error instanceof S3ServiceError) return [401, 403, 404].includes(error.$metadata.httpStatusCode) || ['AccessDenied', 'NoSuchBucket', 'InvalidAccessKeyId', 'SignatureDoesNotMatch'].includes(error.name);
  return false;
}
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

interface UpkeepRun { transfer: StoredTransfer; ids: TransferIds; cleanup: SiteTransferCleanup; now: number; audit: Array<{ event: 'serving_released' | 'cleanup' | 'backup_deleted'; detail: string; actor?: SiteTransferActor | null }> }

function update(run: UpkeepRun, entry: SiteTransferCleanupItem, status: SiteTransferCleanupItem['status'], message: string, instruction: string | null = null): void {
  const changed = entry.status !== status;
  entry.status = status;
  entry.message = message;
  entry.instruction = instruction;
  entry.updated_at = new Date(run.now).toISOString();
  if (changed && (status === 'removed' || status === 'remaining')) run.audit.push({ event: 'cleanup', detail: `${entry.kind}${entry.name ? ` ${entry.name}` : ''}: ${status}. ${status === 'remaining' ? instruction ?? message : message}` });
}

/** Try one removal; record `remaining` (with what to do) or keep it pending for the next run. */
async function attempt(run: UpkeepRun, entry: SiteTransferCleanupItem, work: () => Promise<{ status: 'removed' | 'pending' | 'remaining'; message: string; instruction?: string | null }>, instruction: (error: unknown) => string): Promise<void> {
  entry.attempts++;
  try {
    const outcome = await work();
    update(run, entry, outcome.status, outcome.message, outcome.instruction ?? null);
  } catch (error) {
    if (needsPerson(error)) update(run, entry, 'remaining', `Typeroll could not remove it: ${errorText(error)}`, instruction(error));
    else update(run, entry, entry.status === 'remaining' ? 'remaining' : 'pending', `Not removed yet (${errorText(error)}); Typeroll tries again.`, entry.instruction ?? null);
  }
}

/** Empty one of the site's prefixes in a bucket of the source, guarded like site deletion's sweep. */
async function sweep(run: UpkeepRun, location: { account_id: string; bucket: string }, prefix: string, targetLocation: { account_id: string; bucket: string } | null): Promise<{ status: 'removed' | 'pending' | 'remaining'; message: string; instruction?: string | null; deleted: string[] }> {
  if (sameBucket(location, targetLocation)) return { status: 'remaining', message: `The target now uses ${location.bucket} too, so ${prefix} there is the target's and was not deleted.`, instruction: `Leave ${prefix} in ${location.bucket} as it is: the target site uses it.`, deleted: [] };
  const mediaId = run.cleanup.plan.media_id!;
  const others = (await sitesSharingMediaId(run.ids.fromOrg, run.ids.fromSite, mediaId)).filter(site => !(site.org_id === run.ids.toOrg && site.site_id === run.ids.toSite));
  if (others.length) return { status: 'remaining', message: `Other sites (${others.map(site => `${site.org_id}/${site.site_id}`).join(', ')}) use the media id ${mediaId}, so ${prefix} was not emptied.`, instruction: `Check which files under ${prefix} in ${location.bucket} still belong to another site before deleting them in your Cloudflare account.`, deleted: [] };
  const client = await siteTransferCleanupRuntime.bucketClient(run.ids.fromOrg, location);
  let result;
  try { result = await sweepPrefix(client as never, location.bucket, prefix, { maxKeys: SWEEP_KEYS }); }
  catch (error) {
    // Refused (a prefix the guard does not accept, or deletions held on this installation): nothing was deleted.
    if (error instanceof SweepRefused) return { status: 'pending', message: `Not deleted yet: ${error.message}`, deleted: [] };
    throw error;
  }
  if (result.failed.length) return { status: 'pending', message: `${result.deleted.length} files deleted, ${result.failed.length} not yet; Typeroll tries again.`, deleted: result.deleted };
  // Only a listing after the deletes that found nothing counts as removed.
  if (!result.empty) return { status: 'pending', message: `${result.deleted.length} files deleted so far; Typeroll continues.`, deleted: result.deleted };
  return { status: 'removed', message: `Everything under ${prefix} in ${location.bucket} was deleted.`, deleted: result.deleted };
}

const storageInstruction = (location: { bucket: string } | null, prefix: string) => `Reconnect this Organization's Cloudflare storage under Publishing so Typeroll can finish, or delete ${prefix} in the bucket ${location?.bucket ?? ''} in your Cloudflare account.`;

/** Every custom host the source served (older plans recorded only the website host). */
export const servedHosts = (cleanup: SiteTransferCleanup): string[] =>
  cleanup.plan.served_hosts?.length ? cleanup.plan.served_hosts : cleanup.plan.live_custom_host ? [cleanup.plan.live_custom_host] : [];

/** The publication the target made itself, now its main one; null while it still serves the copied one. */
async function targetPublication(run: UpkeepRun): Promise<string | null> {
  const main = await getStore().getDoc<{ last_publication?: { publication_id?: string } | null }>(`${paths.site(run.ids.toOrg, run.ids.toSite)}/publishing_targets/main`);
  return main?.last_publication?.publication_id ?? null;
}

/** The site's own hosts that the moved domain covers: website, redirect hosts and the www counterpart. */
function movedHosts(moved: NonNullable<NonNullable<SiteTransfer['domain']>['result']>): string[] {
  const www = moved.www_redirect ? wwwCounterpart(moved.website_host, moved.zone_name) : null;
  return [moved.website_host, ...moved.redirect_hosts, ...(www ? [www] : [])].map(host => host.toLowerCase());
}

/**
 * The domain moved first, so the source's project still lists the site's hosts and would be left for them. It gives
 * them up once the target's publication answers; the next run checks the address again before the project goes, and
 * attaches them again when it does not answer. Null when nothing stands in the way of the removal.
 */
async function releaseMovedHosts(run: UpkeepRun, target: { account_id: string; project: string }, pages: ProviderClient): Promise<{ status: 'pending'; message: string } | null> {
  const moved = run.transfer.domain?.result;
  if (!moved || moved.source.project !== target.project || moved.source.account_id !== target.account_id) return null;
  const root = `/accounts/${target.account_id}/pages/projects/${target.project}/domains`;
  const own = await targetPublication(run);
  const served = await movedDomainLeft(run) || (Boolean(own) && own !== moved.publication_id && (await siteTransferCleanupRuntime.serving(moved.website_host, own!)).status === 'serving');
  const released = (run.cleanup.progress?.released_hosts as string[] | undefined) ?? [];
  if (!served) {
    for (const host of released) await pages(root, { method: 'POST', body: { name: host } }).catch(ignoreError('upkeep/releaseMovedHosts/attach'));
    run.cleanup.progress = { ...run.cleanup.progress, released_hosts: [] };
    return { status: 'pending', message: `${moved.website_host} did not answer with the target's own publication, so ${target.project} was kept${released.length ? ` and ${released.join(', ')} attached to it again` : ''}. Typeroll tries again.` };
  }
  const listed: Array<{ name?: string }> | null = await pages(root, { missing: true });
  const attached = (listed ?? []).map(domain => String(domain.name ?? '').toLowerCase()).filter(host => movedHosts(moved).includes(host));
  if (!attached.length) return null;
  for (const host of attached) await pages(`${root}/${encodeURIComponent(host)}`, { method: 'DELETE', missing: true });
  run.cleanup.progress = { ...run.cleanup.progress, released_hosts: [...new Set([...released, ...attached])] };
  return { status: 'pending', message: `${attached.join(', ')} ${attached.length === 1 ? 'was' : 'were'} removed from ${target.project}. Typeroll checks the public address again before it deletes the project.` };
}

/** The target's account, which holds the moved media hosts. */
async function targetCloudflare(run: UpkeepRun): Promise<ProviderClient> {
  if (siteTransferCleanupRuntime.targetAccount) return siteTransferCleanupRuntime.targetAccount(run.ids.toOrg);
  return (await import('../publishing/cloudflare-oauth')).cloudflareClient(run.ids.toOrg, fetch, undefined, 'default');
}

/**
 * The site's own media hosts moved with the zone: the source's bucket is
 * emptied only while they are proven to be served from the target's, first
 * with the source's R2 domain still there and, on a later run, without it.
 */
async function releaseMovedMedia(run: UpkeepRun, media: SiteTransferDomainMedia): Promise<{ status: 'pending'; message: string } | null> {
  const names = media.hosts.map(item => item.host).join(', ');
  const proofs = await proveMediaHosts(await targetCloudflare(run), { hosts: media.hosts, prefix: media.prefix, target: { org_id: run.ids.toOrg, ...media.target! } });
  const failed = proofs.find(proof => !proof.ok);
  if (failed) return { status: 'pending', message: `The public files are kept: ${failed.message}` };
  if (run.cleanup.progress?.released_media) return null;
  const pages = siteTransferCleanupRuntime.pages ? await siteTransferCleanupRuntime.pages(run.ids.fromOrg, 'default') : await (await import('../publishing/cloudflare-oauth')).cloudflareClient(run.ids.fromOrg, fetch, undefined, 'default');
  await detachMediaHosts(pages, media, { org_id: run.ids.fromOrg, ...media.source! });
  run.cleanup.progress = { ...run.cleanup.progress, released_media: true };
  return { status: 'pending', message: `${names} was removed from ${media.source!.bucket}. Typeroll checks the address again before it deletes the files.` };
}

/** The source confirmed that the domain the transfer moved is not used for the site any more, and its copied publication still does not answer there. */
async function movedDomainLeft(run: UpkeepRun): Promise<boolean> {
  const moved = run.transfer.domain?.result;
  if (!moved || !run.cleanup.domain_moved_confirmed) return false;
  const own = await targetPublication(run);
  for (const publication of new Set([moved.publication_id, ...own ? [own] : []])) {
    if ((await siteTransferCleanupRuntime.serving(moved.website_host, publication)).status === 'serving') return false;
  }
  return true;
}

async function servingReleased(run: UpkeepRun): Promise<SiteTransferCleanup['serving_released']> {
  if (run.cleanup.serving_released) return run.cleanup.serving_released;
  const completed = Date.parse(run.transfer.completed_at ?? run.transfer.accepted_at ?? run.transfer.created_at);
  const published = await firstPublicationAfter(run.ids.toOrg, run.ids.toSite, completed);
  const hosts = servedHosts(run.cleanup);
  // Confirmed and checked: the moved domain no longer reaches the publication both accounts served. Then nothing
  // depends on the source's deployment, also when the target never publishes the site or uses the domain elsewhere.
  if (await movedDomainLeft(run)) {
    const { actor, detail } = run.cleanup.domain_moved_confirmed!;
    return { at: new Date(run.now).toISOString(), reason: 'confirmed', actor, detail: `${hosts.join(', ')} no longer serves the site, as confirmed and checked${detail ? `: ${detail}` : '.'}` };
  }
  if (published === null) return null;
  if (!hosts.length) return { at: new Date(run.now).toISOString(), reason: 'target_serves', detail: 'The target published the site.' };
  const domains = await getStore().getDoc<DomainConfiguration>(siteDomainConfigPath(run.ids.toOrg, run.ids.toSite));
  const targetHosts = new Set([domains?.active?.website_host, ...(domains?.active?.redirect_hosts ?? []), ...(domains?.media_aliases ?? []).map(alias => (alias as { host?: string }).host)]
    .filter((value): value is string => typeof value === 'string').map(value => value.toLowerCase()));
  const moved = run.transfer.domain?.result;
  if (moved) {
    // The domain moved before the site: both accounts served the same copied publication. Only an answer with the
    // target's own publication shows that nothing depends on the source's deployment any more.
    const own = await targetPublication(run);
    if (!own || own === moved.publication_id || (await siteTransferCleanupRuntime.serving(moved.website_host, own)).status !== 'serving') return null;
    for (const host of movedHosts(moved)) targetHosts.add(host);
  }
  const missing = hosts.filter(host => !targetHosts.has(host));
  if (!missing.length) return { at: new Date(run.now).toISOString(), reason: 'target_serves', detail: `The target published the site and serves ${hosts.join(', ')}.` };
  const confirmed = run.cleanup.domain_moved_confirmed;
  if (confirmed) return { at: new Date(run.now).toISOString(), reason: 'confirmed', actor: confirmed.actor, detail: `The target published the site; ${missing.join(', ')} moved, as confirmed and checked${confirmed.detail ? `: ${confirmed.detail}` : '.'}` };
  return null;
}

async function removePagesProject(run: UpkeepRun, entry: SiteTransferCleanupItem): Promise<void> {
  if (!run.cleanup.plan.pages_project && run.cleanup.plan.pages_recheck) {
    // Disconnected at verification: once reconnected, Typeroll's record decides again.
    const decision = await sitePagesProject(run.ids.fromOrg, { id: run.ids.fromSite, hosting_group_id: run.cleanup.plan.pages_recheck.hosting_group_id } as Site & { id: string }).catch(ignoreError('upkeep/removePagesProject/sitePagesProject'));
    if (decision === null) { update(run, entry, 'removed', 'Typeroll\'s record names no Pages project for the site any more.'); return; }
    if (decision?.removable) { run.cleanup.plan.pages_project = decision.target; run.cleanup.plan.pages_recheck = null; }
  }
  const target = run.cleanup.plan.pages_project;
  if (!target) { if (entry.instruction) update(run, entry, 'remaining', entry.message, entry.instruction); return; }
  await attempt(run, entry, async () => {
    const previous = (run.cleanup.progress?.pages_project as PagesProjectRemoval | undefined) ?? null;
    const pages = siteTransferCleanupRuntime.pages ? await siteTransferCleanupRuntime.pages(run.ids.fromOrg, target.hosting_group_id) : undefined;
    if (run.transfer.domain?.result) {
      const { cloudflareClient } = await import('../publishing/cloudflare-oauth');
      const waiting = await releaseMovedHosts(run, target, pages ?? await cloudflareClient(run.ids.fromOrg, fetch, undefined, target.hosting_group_id));
      if (waiting) return waiting;
    }
    const removal = await removeSitePagesProject(run.ids.fromOrg, target, previous, pages ? { pages } : {});
    run.cleanup.progress = { ...run.cleanup.progress, pages_project: removal };
    if (removal.status === 'in_progress') return { status: 'pending', message: `Removing the project ${target.project}: ${removal.removed.length} item(s) removed so far.` };
    if (removal.status === 'left') return { status: 'remaining', message: `The project ${target.project} was not deleted.`, instruction: removal.left.join(' ') };
    return { status: 'removed', message: `The Cloudflare Pages project ${target.project} was deleted${removal.removed.length ? ` with ${removal.removed.join(', ')}` : ''}.` };
  }, () => `Reconnect this Organization's Cloudflare hosting under Publishing so Typeroll can finish, or delete the Pages project ${target.project} in your Cloudflare account.`);
}

async function removeRepository(run: UpkeepRun, entry: SiteTransferCleanupItem): Promise<void> {
  const plan = run.cleanup.plan.git_repository;
  if (!plan) { update(run, entry, 'remaining', entry.message, entry.instruction ?? 'Delete the generated repository in GitHub if it exists.'); return; }
  const where = `${plan.owner}/${plan.name}`;
  await attempt(run, entry, async () => {
    const github = await siteTransferCleanupRuntime.github(run.ids.fromOrg);
    if (github.owner.toLowerCase() !== plan.owner.toLowerCase()) {
      return { status: 'remaining', message: `This Organization's GitHub connection now names ${github.owner}, not ${plan.owner}.`, instruction: `Delete the repository ${where} in GitHub (Settings › Danger Zone › Delete this repository), or connect ${plan.owner} again.` };
    }
    const repository = await github.client(`/repos/${encodeURIComponent(plan.owner)}/${encodeURIComponent(plan.name)}`, { missing: true });
    if (!repository) {
      // With "Only select repositories" GitHub answers 404 for a repository outside the selection too.
      const access = await github.client('/installation/repositories?per_page=1', { missing: true });
      if (access?.repository_selection === 'selected') {
        return { status: 'remaining', message: `Typeroll cannot reach ${where}: it was deleted, or it is not among the repositories Typeroll can access in ${plan.owner}.`,
          instruction: `Delete ${where} in GitHub if it still exists, or add it to the repositories Typeroll can access so Typeroll can delete it.` };
      }
      return { status: 'removed', message: `The repository ${where} no longer exists.` };
    }
    if (repository.description !== generatedRepositoryDescription(run.ids.fromOrg, run.ids.fromSite)) {
      return { status: 'remaining', message: `${where} does not carry the description Typeroll gives the repository it generates for this site, so Typeroll does not delete it.`, instruction: `Delete ${where} in GitHub yourself if it only held this site's generated source.` };
    }
    await github.client(`/repos/${encodeURIComponent(plan.owner)}/${encodeURIComponent(plan.name)}`, { method: 'DELETE', missing: true });
    return { status: 'removed', message: `The repository ${where} was deleted.` };
  }, error => error instanceof ProviderError && error.status === 403
    ? `Typeroll's GitHub App may not delete repositories in ${plan.owner}. Delete ${where} in GitHub: Settings › Danger Zone › Delete this repository.`
    : `Reconnect GitHub under Publishing so Typeroll can finish, or delete ${where} in GitHub: Settings › Danger Zone › Delete this repository.`);
}

async function releaseHostClaims(run: UpkeepRun, entry: SiteTransferCleanupItem): Promise<void> {
  await attempt(run, entry, async () => {
    const store = getStore();
    const collection = `${paths.org(run.ids.fromOrg)}/domain_host_claims`;
    const released: string[] = [];
    for (const claim of await store.listDocs<{ holders?: Array<{ site_id: string }> }>(collection)) {
      if (!claim.holders?.some(holder => holder.site_id === run.ids.fromSite)) continue;
      const path = `${collection}/${claim.id}`;
      const holders = claim.holders.filter(holder => holder.site_id !== run.ids.fromSite);
      if (holders.length) await store.compareAndUpdateDoc<{ holders?: Array<{ site_id: string }> }>(path, current => Boolean(current.holders?.some(holder => holder.site_id === run.ids.fromSite)), { holders });
      else await store.deleteDoc(path);
      released.push(claim.id);
    }
    return { status: 'removed', message: released.length ? `Released this Organization's claims on ${released.join(', ')}.` : 'No host claim of the site was left.' };
  }, () => 'Try again later.');
}

async function retireForwarding(run: UpkeepRun, entry: SiteTransferCleanupItem): Promise<void> {
  const store = getStore();
  const path = siteTransferPaths.hold(run.ids.fromOrg, run.ids.fromSite);
  const hold = await store.getDoc<SiteTransferHold>(path);
  if (!hold || hold.kind !== 'forwarding' || hold.transfer_id !== run.transfer.id) { update(run, entry, 'removed', 'The forwarding alias was removed.'); return; }
  const published = await firstPublicationAfter(run.ids.toOrg, run.ids.toSite, Date.parse(hold.completed_at ?? hold.created_at));
  if (published === null && !(hold.serving && run.cleanup.serving_released)) { update(run, entry, 'waiting', `Forwarding continues until the target first publishes the site, for ${SITE_TRANSFER_FORWARDING_GRACE_DAYS} days after, and while this Organization's deployment still serves it.`); return; }
  // The hold also keeps what the source's deployment serves owned; forwarding lasts while it serves.
  if (!run.cleanup.serving_released) { update(run, entry, 'waiting', 'Forwarding continues while this Organization\'s deployment still serves the site, and for a while after it stops.'); return; }
  let current = hold;
  if (hold.serving && !hold.serving_released_at) {
    // The release was not written to the forwarding record (a write that failed): write it now.
    await store.compareAndUpdateDoc<SiteTransferHold>(path, value => value.transfer_id === run.transfer.id && !value.serving_released_at, { serving_released_at: run.cleanup.serving_released.at })
      .catch(error => console.error(`[site-transfer] recording the serving release of ${run.transfer.id} failed:`, error));
    current = await store.getDoc<SiteTransferHold>(path) ?? hold;
  }
  // No end yet (the release is still not recorded) is "not yet", never "ended".
  const ends = forwardingEnds(current, published);
  if (ends === null) { update(run, entry, 'waiting', 'Forwarding continues while this Organization\'s deployment still serves the site, and for a while after it stops.'); return; }
  if (ends > run.now) { update(run, entry, 'waiting', `Forwarding ends on ${new Date(ends).toISOString().slice(0, 10)}: ${SITE_TRANSFER_FORWARDING_GRACE_DAYS} days after ${published === null ? 'the domain stopped serving the site' : 'the target first published'}, and at least ${SITE_TRANSFER_FORWARDING_RELEASE_MARGIN_DAYS} days after this Organization's deployment stopped serving the site.`); return; }
  const retired: SiteTransferHold = { kind: 'retired', transfer_id: hold.transfer_id, org_id: hold.org_id, site_id: hold.site_id, created_at: hold.created_at, completed_at: hold.completed_at, retire_after: new Date(ends).toISOString(), serving_released_at: current.serving_released_at ?? new Date(run.now).toISOString() };
  // Replaced whole: the reservation keeps no forwarding fields.
  await store.setDoc(path, retired as unknown as Record<string, unknown>);
  update(run, entry, 'removed', 'The forwarding alias was removed. The site id stays reserved in this Organization, holding no data.');
}

async function expireBackup(run: UpkeepRun, entry: SiteTransferCleanupItem): Promise<void> {
  const backup = run.transfer.backup;
  if (!backup || backup.status === 'deleted') { update(run, entry, 'removed', 'The backup was deleted.'); return; }
  if (Date.parse(backup.expires_at) > run.now) { update(run, entry, 'waiting', `The backup is kept until ${backup.expires_at.slice(0, 10)} and then deleted.`); return; }
  await attempt(run, entry, async () => {
    const done = await deleteBackupParts(run.ids.fromOrg, run.transfer.id);
    if (!done) return { status: 'pending', message: 'Deleting the backup; Typeroll continues.' };
    run.audit.push({ event: 'backup_deleted', detail: 'The backup reached the end of its retention and was deleted.' });
    return { status: 'removed', message: 'The backup was deleted at the end of its retention.' };
  }, () => `Reconnect this Organization's Cloudflare storage so Typeroll can delete the backup, or delete ${siteTransferPaths.backupKeyPrefix(run.transfer.id)} in your bucket.`);
}

async function deliverLateHeldPosts(run: UpkeepRun): Promise<void> {
  const { replayHeldFormPosts } = await import('./held-posts');
  const result = await replayHeldFormPosts(run.transfer.id, { orgId: run.ids.toOrg, siteId: run.ids.toSite }, { now: run.now }).catch(fallBack('upkeep/deliverLateHeldPosts/replayHeldFormPosts', null));
  if (result && (result.delivered || result.failed)) {
    const counts = run.transfer.held_posts ?? { held: 0, delivered: 0, failed: 0 };
    await getStore().updateDoc(siteTransferPaths.transfer(run.transfer.id), { held_posts: { ...counts, delivered: counts.delivered + result.delivered, failed: counts.failed + result.failed } });
  }
}

/**
 * Form posts of the transfer that still wait for delivery to `destination`.
 * When that site no longer exists they can never be delivered: the transfer
 * records `attention` (needs an operator, audited once) and they no longer
 * bring the upkeep back every few minutes. They stay with the transfer.
 */
async function heldPostsLeft(transfer: StoredTransfer, destination: { orgId: string; siteId: string }, now: number): Promise<number> {
  const { countHeldFormPosts } = await import('./held-posts');
  const left = await countHeldFormPosts(transfer.id);
  if (!left) return 0;
  const store = getStore();
  if (await store.getDoc(paths.site(destination.orgId, destination.siteId))) return left;
  const message = `${left} form post(s) received while the site was frozen cannot be delivered: ${destination.orgId}/${destination.siteId} no longer exists. They are kept with the transfer.`;
  const attention = { code: 'held_posts_undeliverable', message, since: new Date(now).toISOString(), attempts: 1, needs_operator: true };
  const won = await store.compareAndUpdateDoc<StoredTransfer>(siteTransferPaths.transfer(transfer.id), current => current.attention?.code !== 'held_posts_undeliverable', { attention });
  if (won) {
    console.error(`[site-transfer] transfer ${transfer.id} needs an operator: ${message}`);
    await recordTransferAudit([transfer.source_org_id, transfer.target_org_id], { transfer_id: transfer.id, event: 'needs_operator', detail: message }, now);
  }
  return 0;
}

/**
 * A cancelled transfer keeps its backup for SITE_TRANSFER_BACKUP_RETENTION_DAYS
 * after the cancellation, then deletes it; form posts still held reach the source.
 */
async function cancelledUpkeep(transfer: StoredTransfer, now: number, schedule: boolean): Promise<StoredTransfer> {
  const store = getStore();
  const { replayHeldFormPosts } = await import('./held-posts');
  const replayed = await replayHeldFormPosts(transfer.id, { orgId: transfer.source_org_id, siteId: transfer.source_site_id }, { now }).catch(fallBack('upkeep/cancelledUpkeep/replayHeldFormPosts', null));
  if (replayed && (replayed.delivered || replayed.failed)) {
    const counts = transfer.held_posts ?? { held: 0, delivered: 0, failed: 0 };
    await store.updateDoc(siteTransferPaths.transfer(transfer.id), { held_posts: { ...counts, delivered: counts.delivered + replayed.delivered, failed: counts.failed + replayed.failed } });
  }
  // Until no post waits, the upkeep comes back soon, whether or not there is a backup.
  const waiting = replayed?.done ? 0 : await heldPostsLeft(transfer, { orgId: transfer.source_org_id, siteId: transfer.source_site_id }, now).catch(fallBack('upkeep/cancelledUpkeep/heldPostsLeft', 1));
  if (schedule && waiting) await scheduleSiteTransferUpkeep(transfer, now + SOON).catch(ignoreError('upkeep/cancelledUpkeep/scheduleSiteTransferUpkeep'));
  const backup = transfer.backup;
  if (!backup || backup.status === 'deleted') return transfer;
  const expiry = Date.parse(backup.expires_at);
  if (expiry > now || storageDeletesHeld()) {
    if (schedule && !waiting) await scheduleSiteTransferUpkeep(transfer, Math.max(expiry, now + SITE_TRANSFER_UPKEEP_INTERVAL_HOURS * HOUR)).catch(ignoreError('upkeep/cancelledUpkeep/scheduleSiteTransferUpkeep'));
    return transfer;
  }
  const done = await deleteBackupParts(transfer.source_org_id, transfer.id).catch(fallBack('upkeep/cancelledUpkeep/deleteBackupParts', false));
  if (!done) {
    if (schedule) await scheduleSiteTransferUpkeep(transfer, now + SOON).catch(ignoreError('upkeep/cancelledUpkeep/scheduleSiteTransferUpkeep'));
    return transfer;
  }
  await store.compareAndUpdateDoc<StoredTransfer>(siteTransferPaths.transfer(transfer.id), current => current.status === 'cancelled',
    { backup: { ...backup, status: 'deleted', deleted_at: new Date(now).toISOString() } });
  await recordTransferAudit([transfer.source_org_id, transfer.target_org_id], { transfer_id: transfer.id, event: 'backup_deleted', detail: 'The backup of the cancelled transfer reached the end of its retention and was deleted.' }, now);
  return readTransfer(transfer.id);
}

function overall(cleanup: SiteTransferCleanup): SiteTransferCleanup['status'] {
  const leftovers = cleanup.items.filter(entry => entry.kind !== 'backup');
  if (leftovers.some(entry => entry.status === 'remaining')) return 'remaining';
  if (leftovers.some(entry => entry.status === 'pending')) return 'in_progress';
  if (leftovers.some(entry => entry.status === 'waiting')) return 'waiting_for_target';
  return 'clean';
}

/** Put (or move) the next scheduled upkeep run. */
export async function scheduleSiteTransferUpkeep(transfer: Pick<StoredTransfer, 'id' | 'source_org_id'>, dueAt: number): Promise<void> {
  const { putScheduledWork } = await import('../scheduling/index');
  await putScheduledWork({ kind: 'site_transfer_upkeep', source: siteTransferPaths.upkeep(transfer.source_org_id, transfer.id), due_at: dueAt, payload: { transfer_id: transfer.id } });
}

/**
 * One upkeep run of a completed transfer: remove what is due in the source,
 * record what is left and schedule the next run. Returns the stored transfer.
 */
export async function runSiteTransferUpkeep(transferId: string, options: { now?: number; schedule?: boolean } = {}): Promise<StoredTransfer> {
  const now = options.now ?? Date.now();
  const store = getStore();
  const path = siteTransferPaths.transfer(transferId);
  const transfer = await readTransfer(transferId);
  if (transfer.status === 'cancelled') return cancelledUpkeep(transfer, now, options.schedule !== false);
  if (transfer.status !== 'completed' || !transfer.cleanup || !transfer.target_site_id) return transfer;
  const lease = randomUUID();
  const held = await store.compareAndUpdateDoc<StoredTransfer & { upkeep_lease?: { id: string; until: number } | null }>(path,
    current => current.status === 'completed' && !((current.upkeep_lease?.until ?? 0) > now), { upkeep_lease: { id: lease, until: now + UPKEEP_LEASE_MS } });
  if (!held) return transfer;
  const run: UpkeepRun = {
    transfer, now, audit: [],
    ids: { fromOrg: transfer.source_org_id, fromSite: transfer.source_site_id, toOrg: transfer.target_org_id, toSite: transfer.target_site_id },
    cleanup: structuredClone(transfer.cleanup),
  };
  const find = (kind: SiteTransferCleanupItem['kind']) => run.cleanup.items.find(entry => entry.kind === kind);
  const due = (entry: SiteTransferCleanupItem | undefined): entry is SiteTransferCleanupItem => Boolean(entry && (entry.status === 'pending' || entry.status === 'remaining'));
  const targetBuckets = await mediaBuckets(run.ids.toOrg);
  try {
    // Sites moved before the marker stayed with the sender still carry it, and cannot publish.
    await store.compareAndUpdateDoc<Site>(paths.site(run.ids.toOrg, run.ids.toSite), site => site.hosting_migration?.id === transferId, { hosting_migration: null });
    const documents = find('source_documents');
    if (documents && documents.status !== 'removed') {
      // Checked, never assumed: anything still beneath the source site is a leftover.
      const left = typeof store.listTree === 'function' ? await store.listTree(paths.site(run.ids.fromOrg, run.ids.fromSite), { limit: 5 }) : [];
      const siteDoc = await store.getDoc(paths.site(run.ids.fromOrg, run.ids.fromSite));
      if (left.length || siteDoc) update(run, documents, 'remaining', `${siteDoc ? 'The site document' : ''}${siteDoc && left.length ? ' and ' : ''}${left.length ? `documents beneath it (${left.slice(0, 3).join(', ')})` : ''} are still in this Organization.`, 'Continue the transfer from Settings › Transfers, or contact support with the transfer id.');
      else update(run, documents, 'removed', 'The site\'s documents, indexes, publishing state and DNS binding in this Organization were deleted after the target was verified.');
    }

    // Posts a request held after the unfreeze (it saw the site frozen) reach the target now.
    await deliverLateHeldPosts(run);
    const held = storageDeletesHeld();
    const privateMedia = find('private_media');
    if (held) for (const entry of run.cleanup.items) if (due(entry) && ['private_media', 'public_media', 'backup'].includes(entry.kind)) update(run, entry, 'pending', `Waiting: ${held}`, entry.instruction ?? null);
    if (!held && due(privateMedia) && run.cleanup.plan.private_media && run.cleanup.plan.media_id) {
      const location = run.cleanup.plan.private_media, prefix = `private/media/${run.cleanup.plan.media_id}/`;
      await attempt(run, privateMedia, () => sweep(run, location, prefix, targetBuckets.private), () => storageInstruction(location, prefix));
    }

    // Serving resources wait for the target.
    if (!run.cleanup.serving_released) {
      const released = await servingReleased(run);
      if (released) {
        run.cleanup.serving_released = released;
        // From now on the source no longer owns what its deployment served.
        const holdPath = siteTransferPaths.hold(run.ids.fromOrg, run.ids.fromSite);
        // A failed write is written again by retireForwarding, which ends nothing before it is.
        await store.compareAndUpdateDoc<SiteTransferHold>(holdPath, current => current.transfer_id === run.transfer.id && !current.serving_released_at, { serving_released_at: released.at })
          .catch(error => console.error(`[site-transfer] recording the serving release of ${run.transfer.id} failed:`, error));
        run.audit.push({ event: 'serving_released', detail: released.detail ?? 'The target serves the site.', actor: released.actor ?? null });
        for (const entry of run.cleanup.items) if (entry.phase === 'after_target_serves' && entry.status === 'waiting') update(run, entry, 'pending', entry.message, entry.instruction ?? null);
      }
    }
    if (run.cleanup.serving_released) {
      const publicMedia = find('public_media');
      if (!held && due(publicMedia) && run.cleanup.plan.public_media && run.cleanup.plan.media_id) {
        const media = run.transfer.domain?.result?.media ?? null;
        const location = run.cleanup.plan.public_media, prefix = `media/${run.cleanup.plan.media_id}/`, mediaId = run.cleanup.plan.media_id;
        if (media && !media.moved && media.hosts.length) {
          // The zone stayed with the source, and with it the site's own media host.
          update(run, publicMedia, 'not_applicable', `The public files are kept: ${media.hosts.map(item => item.host).join(', ')} stays in this Organization's zone and still answers old image addresses and subscriptions from ${location.bucket}. Remove the custom domain and ${prefix} in Cloudflare R2 when they are no longer needed.`);
        } else await attempt(run, publicMedia, async () => {
          const waiting = media?.moved ? await releaseMovedMedia(run, media) : null;
          if (waiting) return waiting;
          const result = await sweep(run, location, prefix, targetBuckets.public);
          if (result.deleted.length && run.cleanup.plan.site_domains) {
            const scope = scopeFromDomains(`media/${mediaId}`, await getOrganizationDomains(run.ids.fromOrg), run.cleanup.plan.site_domains as never);
            const report = await purgeSitePrefixes(run.ids.fromOrg, run.ids.fromSite, scope, result.deleted.flatMap(key => urlsForKey(key, scope)));
            // A media host that moved left this account with its zone; nothing of it is cached here.
            const unpurged = [...report.unavailable.map(entry => entry.host), ...report.failed.map(entry => entry.host)].filter(host => !media?.moved || !media.hosts.some(item => item.host === host));
            if (unpurged.length && result.status === 'removed') {
              return { status: 'remaining', message: `The files were deleted, but the cache of ${unpurged.join(', ')} could not be purged.`, instruction: `Purge the cache of ${unpurged.join(', ')} for media/${mediaId}/ in Cloudflare, or wait until it expires.` };
            }
          }
          return result;
        }, () => storageInstruction(location, prefix));
      }
      const pages = find('pages_project');
      if (due(pages)) await removePagesProject(run, pages);
      const repository = find('git_repository');
      if (due(repository)) await removeRepository(run, repository);
      const claims = find('domain_host_claims');
      if (due(claims)) await releaseHostClaims(run, claims);
      const redirects = find('bulk_redirects');
      if (due(redirects)) {
        await attempt(run, redirects, async () => await siteTransferCleanupRuntime.pruneBulkRedirects(run.ids.fromOrg)
          ? { status: 'removed', message: 'Typeroll\'s Bulk Redirect entries for the site were removed.' }
          : { status: 'remaining', message: 'The Bulk Redirect list could not be pruned: no connected hosting account to act through.', instruction: 'Reconnect this Organization\'s Cloudflare hosting under Publishing, or remove the site\'s entries from the Typeroll Bulk Redirect list in Cloudflare.' },
        () => 'Reconnect this Organization\'s Cloudflare hosting under Publishing, or remove the site\'s entries from the Typeroll Bulk Redirect list in Cloudflare.');
      }
    }
    const forwarding = find('forwarding_alias');
    if (forwarding && forwarding.status !== 'removed') await retireForwarding(run, forwarding);
    const backup = find('backup');
    if (!held && backup && backup.status !== 'removed') await expireBackup(run, backup);
  } finally {
    run.cleanup.status = overall(run.cleanup);
    const backupItem = find('backup');
    const busy = run.cleanup.items.some(entry => entry.status === 'pending');
    const open = run.cleanup.items.some(entry => entry.status !== 'removed' && entry.status !== 'not_applicable');
    const expiry = transfer.backup && transfer.backup.status !== 'deleted' ? Date.parse(transfer.backup.expires_at) : Infinity;
    // Form posts still held (one a request held after the unfreeze, or one whose claim was busy) are delivered soon.
    const heldLeft = await heldPostsLeft(transfer, { orgId: run.ids.toOrg, siteId: run.ids.toSite }, now).catch(fallBack('upkeep/runSiteTransferUpkeep/heldPostsLeft', 0));
    let next: number | null = !open ? null : Math.min(busy ? now + SOON : now + SITE_TRANSFER_UPKEEP_INTERVAL_HOURS * HOUR, backupItem?.status === 'waiting' && Number.isFinite(expiry) ? Math.max(expiry, now + 60_000) : Infinity);
    if (heldLeft) next = Math.min(next ?? Infinity, now + SOON);
    run.cleanup.updated_at = new Date(now).toISOString();
    const backupPatch = backupItem?.status === 'removed' && transfer.backup && transfer.backup.status !== 'deleted' ? { backup: { ...transfer.backup, status: 'deleted' as const, deleted_at: new Date(now).toISOString() } } : {};
    // Written only over the cleanup this run read; a confirmation that the
    // domain moved, written meanwhile, is kept and acted on soon.
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await store.getDoc<StoredTransfer & { upkeep_lease?: { id: string } | null }>(path);
      if (current?.upkeep_lease?.id !== lease) break;
      const seen = current.cleanup?.updated_at ?? null;
      const confirmed = current.cleanup?.domain_moved_confirmed ?? run.cleanup.domain_moved_confirmed ?? null;
      if (confirmed && !run.cleanup.domain_moved_confirmed && !run.cleanup.serving_released) next = Math.min(next ?? Infinity, now + 60_000);
      const cleanup = { ...run.cleanup, domain_moved_confirmed: confirmed, next_run_at: next === null ? null : new Date(next).toISOString() };
      const won = await store.compareAndUpdateDoc<StoredTransfer & { upkeep_lease?: { id: string } | null }>(path,
        value => value.upkeep_lease?.id === lease && (value.cleanup?.updated_at ?? null) === seen, { cleanup, upkeep_lease: null, ...backupPatch });
      if (won) { run.cleanup = cleanup; break; }
    }
    for (const entry of run.audit) await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: transfer.id, event: entry.event, detail: entry.detail, actor: entry.actor ?? null }, now);
    if (next !== null && options.schedule !== false) await scheduleSiteTransferUpkeep(transfer, next).catch(error => console.error(`[site-transfer] scheduling the upkeep of ${transfer.id} failed:`, error));
  }
  return readTransfer(transferId);
}

/** One scheduled upkeep run; the next due time, or null when nothing is left to do. */
export async function runScheduledSiteTransferUpkeep(transferId: string, now = Date.now()): Promise<number | null> {
  if (!transferId) return null;
  let transfer: StoredTransfer;
  try { transfer = await runSiteTransferUpkeep(transferId, { now, schedule: false }); } catch (error) {
    if (error instanceof SiteTransferError && error.status === 404) return null;
    throw error;
  }
  const held = (transfer as StoredTransfer & { upkeep_lease?: { until: number } | null }).upkeep_lease;
  if (held && held.until > now) return held.until + 1000;
  if (transfer.status === 'cancelled') {
    if (await heldPostsLeft(transfer, { orgId: transfer.source_org_id, siteId: transfer.source_site_id }, now).catch(fallBack('upkeep/runScheduledSiteTransferUpkeep/heldPostsLeft', 0))) return now + SOON;
    if (!transfer.backup || transfer.backup.status === 'deleted') return null;
    return Math.max(Date.parse(transfer.backup.expires_at), now + (storageDeletesHeld() ? SITE_TRANSFER_UPKEEP_INTERVAL_HOURS * HOUR : 60_000));
  }
  return transfer.cleanup?.next_run_at ? Date.parse(transfer.cleanup.next_run_at) : null;
}

/**
 * The source confirms its custom domains no longer point at its hosting.
 * Checked live first (the same checks as releasing a domain,
 * publishing/domain-release.ts): refused while any of them still reaches the
 * source's deployment. Serving resources may then go once the target has
 * published. Written conditionally on the cleanup read, so a concurrent
 * upkeep's record is never overwritten with an older one.
 */
export async function confirmDomainMoved(transfer: StoredTransfer, actor: SiteTransferActor, detail: string | null, now = Date.now()): Promise<void> {
  if (transfer.status !== 'completed' || !transfer.cleanup) throw new SiteTransferError('The transfer has not completed.', 409, 'site_transfer_not_completed');
  const hosts = servedHosts(transfer.cleanup);
  if (!hosts.length) throw new SiteTransferError('The site served no custom domain from this Organization; nothing to confirm.', 409, 'no_custom_domain');
  const snapshot = transfer.cleanup.plan.release_snapshot as DomainReleaseSnapshot | null | undefined;
  if (!snapshot) throw new SiteTransferError(`Typeroll has no record of what ${hosts.join(', ')} served from this Organization, so it cannot check that the domain moved. Contact support with the transfer id.`, 409, 'domain_move_unverifiable');
  const moved = transfer.domain?.result;
  const decision = await siteTransferCleanupRuntime.domainMoved(transfer.source_org_id, moved ? { ...snapshot, moved_hosts: movedHosts(moved) } : snapshot);
  if (!decision.allowed) throw new SiteTransferError(`${decision.message} Confirm again once it no longer does.`, decision.status, decision.code, { ...(decision.host ? { host: decision.host } : {}), retryable: true });
  const store = getStore();
  const path = siteTransferPaths.transfer(transfer.id);
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readTransfer(transfer.id);
    if (current.status !== 'completed' || !current.cleanup) throw new SiteTransferError('The transfer has not completed.', 409, 'site_transfer_not_completed');
    const seen = current.cleanup.updated_at;
    // A new updated_at, so an upkeep that read the cleanup before keeps this confirmation instead of writing over it.
    const won = await store.compareAndUpdateDoc<StoredTransfer>(path, value => value.status === 'completed' && value.cleanup?.updated_at === seen,
      { cleanup: { ...current.cleanup, domain_moved_confirmed: { at: new Date(now).toISOString(), actor, detail }, updated_at: new Date(Math.max(now, Date.parse(seen ?? '') + 1 || now)).toISOString() } });
    if (won) return;
  }
  throw new SiteTransferError('The transfer\'s cleanup changed meanwhile. Confirm again.', 409, 'site_transfer_changed', { retryable: true });
}
