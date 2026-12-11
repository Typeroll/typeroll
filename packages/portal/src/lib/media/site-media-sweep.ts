// Emptying a deleted site's own storage prefixes.
//
// Record-based removal (purge_site_media) deletes what media records and
// publication manifests name. It cannot see objects no record names: copies a
// website-host build wrote at `media/<id>/media/…`, keys an older build wrote
// that Typeroll no longer recognizes, uploads whose record never finished,
// fonts and prepared variants. When a site was deleted, thousands of such
// objects were left behind in its organization's buckets.
//
// Everything under `media/<media_id>/` (public objects) and
// `private/media/<media_id>/` (private objects) belongs to that one site:
// media_id is a random id generated for the site (lib/media-keys.ts). So site
// deletion — and only site deletion — lists those prefixes and deletes what is
// there in DeleteObjects batches (lib/net/s3-batch.ts), in every bucket the
// site's media can be in:
//
//   organization_public   the organization's public R2 bucket (published copies)
//   organization_private  the organization's private R2 bucket (originals, uploads, prepared variants, fonts)
//   draft                 the platform's private bucket, for files uploaded before the organization connected R2
//   managed               the platform's managed bucket, for media from before private storage
//
// Guards, each failing closed (nothing deleted):
// - the media_id must have the shape Typeroll generates, and each prefix must
//   be exactly `media/<id>/` or `private/media/<id>/`;
// - no other site in the store may have the same media_id (checked when the
//   inventory is read and again before every sweep call): the platform's
//   draft and managed buckets are shared by every organization;
// - storage may only list keys under the prefix (lib/net/s3-batch.ts).
//
// The inventory lists the prefixes (`also_removed`, kind `media_storage_prefix`),
// so the digest an owner confirms covers them; the deletion sweeps exactly the
// confirmed plan. After the public bucket is swept, the cache of the site's
// whole media namespace is purged on each media host, as purge_site_media does.

import { paths, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { connectionPath, ConnectionError, type Connection } from '../publishing/connections';
import { getOrganizationDomains, getSiteDomains } from '../publishing/domain-config';
import { mapPublicationParts } from '../publishing/parallel';
import { S3ServiceError } from '../net/s3';
import { sweepPrefix, sweepPrefixRefusal, SweepRefused, type BatchDeleteClient } from '../net/s3-batch';
import { purgeSitePrefixes, scopeFromDomains, urlsForKey, type CachePurgeReport } from './public-copies';

export type SweepStorage = 'organization_public' | 'organization_private' | 'draft' | 'managed';

export interface SweepTarget {
  storage: SweepStorage;
  account_id: string;
  bucket: string;
  prefix: string;
}

export interface SiteMediaSweepPlan {
  media_id: string;
  targets: SweepTarget[];
}

/** What the inventory decided: a plan, or why the site's prefixes are not emptied. */
export type SweepDecision =
  | { planned: true; plan: SiteMediaSweepPlan; notes: Array<{ storage: SweepStorage | 'organization'; message: string }> }
  | { planned: false; media_id: string | null; code: 'no_media_id' | 'invalid_media_id' | 'media_id_shared' | 'no_storage'; message: string };

export interface SweepTargetProgress extends SweepTarget {
  deleted: number;
  failed: number;
  done: boolean;
  /** Why this target was given up: it is listed as left, not removed. */
  left?: string;
}

export interface SiteMediaSweepProgress {
  status: 'in_progress' | 'done' | 'left';
  targets: SweepTargetProgress[];
  /** Calls that ended with keys storage did not delete. */
  attempts: number;
  cache?: { purged_hosts: string[]; pending_urls: number; unavailable: string[] };
  /** Why the sweep as a whole was given up. */
  left?: string;
  updated_at: string;
}

/** Keys one sweep call lists and deletes across all targets; the deletion answers 202 and continues. */
export const SITE_MEDIA_SWEEP_KEYS_PER_CALL = 2000;
/** Calls that may end with undeleted keys before the sweep reports them as left. */
export const SITE_MEDIA_SWEEP_ATTEMPTS = 3;

/** The shape randomMediaId generates (lib/media-keys.ts). */
const SWEEPABLE_MEDIA_ID = /^[0-9a-z]{6,64}$/;

/** The exact prefixes a site's media lives under. */
export function siteSweepPrefixes(mediaId: string): { public: string; private: string } {
  if (!SWEEPABLE_MEDIA_ID.test(mediaId)) throw new SweepRefused(`The media id "${mediaId}" is not one Typeroll generates, so its prefixes are not swept.`);
  return { public: `media/${mediaId}/`, private: `private/media/${mediaId}/` };
}

/** Why a target may not be swept for this media id, or null. */
export function sweepTargetRefusal(target: SweepTarget, mediaId: string): string | null {
  let prefixes: { public: string; private: string };
  try { prefixes = siteSweepPrefixes(mediaId); } catch (error) { return (error as Error).message; }
  const expected = target.storage === 'organization_public' || target.storage === 'managed' ? prefixes.public : prefixes.private;
  if (target.prefix !== expected) return `The prefix "${target.prefix}" is not this site's own prefix "${expected}".`;
  return sweepPrefixRefusal(target.prefix);
}

/**
 * Other sites in the store whose media_id is `mediaId` (any organization:
 * the platform's draft and managed buckets are shared). One listing per
 * organization, filtered on media_id.
 */
export async function sitesSharingMediaId(orgId: string, siteId: string, mediaId: string): Promise<Array<{ org_id: string; site_id: string }>> {
  const store = getStore();
  const organizations = await store.listDocs<{ id: string }>('organizations');
  const found = await mapPublicationParts(organizations, async organization => (await store.listDocs<Site>(paths.sites(organization.id), {
    filters: [{ field: 'media_id', op: '==', value: mediaId }], limit: 3,
  })).filter(site => site.media_id === mediaId && !(organization.id === orgId && site.id === siteId)).map(site => ({ org_id: organization.id, site_id: site.id })), 8);
  return found.flat();
}

const managedEnv = () => {
  const accountId = process.env.R2_ACCOUNT_ID?.trim(), bucket = process.env.R2_BUCKET?.trim(), privateBucket = process.env.R2_PRIVATE_BUCKET?.trim();
  const keys = Boolean(process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY);
  return { accountId, bucket, privateBucket, keys };
};

/** The organization's storage connection as stored; read without creating one (the inventory writes nothing). */
async function storedConnection(orgId: string): Promise<Connection | null> {
  return getStore().getDoc<Connection>(connectionPath(orgId, 'cloudflare'));
}

const connectedMedia = (connection: Connection | null) => Boolean(connection && connection.status === 'connected' && connection.media_ready === true
  && connection.encrypted_credentials && connection.cloudflare?.account_id && connection.cloudflare.bucket && connection.cloudflare.public_bucket);

/**
 * Which of the site's prefixes deletion would empty, and in which buckets.
 * Read-only: used by the inventory, whose digest the owner confirms.
 */
export async function siteMediaSweepDecision(orgId: string, site: Site & { id: string }): Promise<SweepDecision> {
  const mediaId = typeof site.media_id === 'string' ? site.media_id : null;
  if (!mediaId) return { planned: false, media_id: null, code: 'no_media_id', message: 'The site never stored media, so there is no media prefix to empty.' };
  let prefixes: { public: string; private: string };
  try { prefixes = siteSweepPrefixes(mediaId); } catch (error) { return { planned: false, media_id: mediaId, code: 'invalid_media_id', message: (error as Error).message }; }
  const shared = await sitesSharingMediaId(orgId, site.id, mediaId);
  if (shared.length) {
    const sameOrganization = shared.filter(entry => entry.org_id === orgId).map(entry => entry.site_id);
    return { planned: false, media_id: mediaId, code: 'media_id_shared', message: `${shared.length} other site(s)${sameOrganization.length ? ` (${sameOrganization.join(', ')})` : ''} use the same media id "${mediaId}", so files under media/${mediaId}/ may be theirs. Deletion removes only what this site's records name and leaves those prefixes as they are.` };
  }
  const targets: SweepTarget[] = [];
  const notes: Array<{ storage: SweepStorage | 'organization'; message: string }> = [];
  const connection = await storedConnection(orgId);
  if (connectedMedia(connection)) {
    const cf = connection!.cloudflare!;
    targets.push({ storage: 'organization_public', account_id: cf.account_id, bucket: cf.public_bucket!, prefix: prefixes.public });
    targets.push({ storage: 'organization_private', account_id: cf.account_id, bucket: cf.bucket, prefix: prefixes.private });
  } else if (connection?.cloudflare?.bucket) {
    notes.push({ storage: 'organization', message: `The organization's media storage (${connection.cloudflare.bucket}${connection.cloudflare.public_bucket ? `, ${connection.cloudflare.public_bucket}` : ''}) is not connected, so anything left under ${prefixes.public} and ${prefixes.private} there is not removed. Reconnect storage under Publishing and read the inventory again to have it emptied, or delete those prefixes in your Cloudflare account.` });
  }
  const env = managedEnv();
  if (env.accountId && env.keys && env.privateBucket && env.privateBucket !== env.bucket) {
    targets.push({ storage: 'draft', account_id: env.accountId, bucket: env.privateBucket, prefix: prefixes.private });
  }
  if (env.accountId && env.keys && env.bucket) {
    targets.push({ storage: 'managed', account_id: env.accountId, bucket: env.bucket, prefix: prefixes.public });
  }
  // The same bucket configured twice (a self-hosted portal whose organization uses the platform bucket) is swept once.
  const unique = [...new Map(targets.map(target => [`${target.account_id}\n${target.bucket}\n${target.prefix}`, target])).values()];
  if (!unique.length) return { planned: false, media_id: mediaId, code: 'no_storage', message: notes[0]?.message ?? 'No media storage is configured, so there is no media prefix to empty.' };
  return { planned: true, plan: { media_id: mediaId, targets: unique }, notes };
}

/** Replaceable in offline tests: the storage client of a target. */
export const siteMediaSweepRuntime = {
  client: async (orgId: string, target: SweepTarget): Promise<BatchDeleteClient> => {
    if (target.storage === 'managed') {
      const { managedStorage } = await import('../media-deletion');
      const managed = await managedStorage();
      if (!managed || managed.bucket !== target.bucket) throw new ConnectionError(`The platform's managed bucket "${target.bucket}" is no longer configured here.`, 409, 'media_storage_unavailable');
      return managed.client;
    }
    const { storageClient } = await import('../publishing/media-storage');
    if (target.storage === 'draft') return storageClient(orgId, { provider: 'draft_r2', account_id: target.account_id, bucket: target.bucket });
    const connection = await storedConnection(orgId);
    if (!connectedMedia(connection) || connection!.cloudflare!.account_id !== target.account_id
      || ![connection!.cloudflare!.bucket, connection!.cloudflare!.public_bucket].includes(target.bucket)) {
      throw new ConnectionError('The organization\'s media storage is no longer the connected storage the confirmed inventory named.', 409, 'media_storage_unavailable');
    }
    return storageClient(orgId, { provider: 'organization_r2', account_id: target.account_id, bucket: connection!.cloudflare!.bucket });
  },
};

/** A storage answer that will not change by retrying: the target is reported as left. */
function permanentFailure(error: unknown): boolean {
  if (error instanceof SweepRefused) return true;
  if (error instanceof ConnectionError) return error.status === 409 || error.status === 503 || error.status === 403;
  if (error instanceof S3ServiceError) return [401, 403, 404].includes(error.$metadata.httpStatusCode) || ['AccessDenied', 'NoSuchBucket', 'InvalidAccessKeyId', 'SignatureDoesNotMatch'].includes(error.name);
  return false;
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * One bounded call of emptying the planned prefixes. Throws only for a
 * transient failure (storage did not answer): nothing of the plan is lost,
 * the caller answers "retry". Everything else is recorded in the progress.
 */
export async function sweepSiteMedia(orgId: string, site: Site & { id: string }, plan: SiteMediaSweepPlan, previous: SiteMediaSweepProgress | null,
  options: { maxKeys?: number } = {}): Promise<SiteMediaSweepProgress> {
  const now = () => new Date().toISOString();
  const progress: SiteMediaSweepProgress = previous ? { ...previous, targets: previous.targets.map(target => ({ ...target })) }
    : { status: 'in_progress', targets: plan.targets.map(target => ({ ...target, deleted: 0, failed: 0, done: false })), attempts: 0, updated_at: now() };
  if (progress.status !== 'in_progress') return progress;
  // Checked again before anything is deleted: a site created or moved meanwhile with the same media id stops the sweep.
  if (site.media_id !== plan.media_id) return { ...progress, status: 'left', left: 'The site\'s media id changed after the inventory was confirmed, so its media prefixes were not swept.', updated_at: now() };
  const shared = await sitesSharingMediaId(orgId, site.id, plan.media_id);
  if (shared.length) return { ...progress, status: 'left', left: `Another site now uses the media id "${plan.media_id}", so its media prefixes were not swept.`, updated_at: now() };

  let budget = Math.max(1, options.maxKeys ?? SITE_MEDIA_SWEEP_KEYS_PER_CALL);
  const removedPublic: string[] = [];
  let failedNow = 0;
  for (const target of progress.targets) {
    if (target.done || target.left) continue;
    if (budget <= 0) break;
    const refusal = sweepTargetRefusal(target, plan.media_id);
    if (refusal) { target.left = refusal; continue; }
    let result;
    try {
      const client = await siteMediaSweepRuntime.client(orgId, target);
      result = await sweepPrefix(client, target.bucket, target.prefix, { maxKeys: budget });
    } catch (error) {
      if (permanentFailure(error)) { target.left = errorText(error); continue; }
      progress.updated_at = now();
      throw error;
    }
    budget -= result.listed;
    target.deleted += result.deleted.length;
    target.failed = result.failed.length;
    failedNow += result.failed.length;
    if (target.storage === 'organization_public') removedPublic.push(...result.deleted);
    // Done when the listing ended and nothing failed; failed keys are listed again by the next call.
    target.done = !result.truncated && result.failed.length === 0;
  }
  if (removedPublic.length) {
    const [organization, domains] = await Promise.all([getOrganizationDomains(orgId), getSiteDomains(orgId, site.id)]);
    const scope = scopeFromDomains(`media/${plan.media_id}`, organization, domains);
    const report: CachePurgeReport = await purgeSitePrefixes(orgId, site.id, scope, removedPublic.flatMap(key => urlsForKey(key, scope)));
    const previousHosts = new Set(progress.cache?.purged_hosts ?? []);
    for (const entry of report.prefixes) if (entry.method !== 'skipped') previousHosts.add(entry.host);
    progress.cache = { purged_hosts: [...previousHosts], pending_urls: (progress.cache?.pending_urls ?? 0) + report.pending_urls.length,
      unavailable: [...new Set([...(progress.cache?.unavailable ?? []), ...report.unavailable.map(entry => entry.message), ...report.failed.map(entry => `${entry.host}: ${entry.reason}`)])] };
  }
  if (failedNow) progress.attempts += 1;
  const open = progress.targets.filter(target => !target.done && !target.left);
  if (open.length && progress.attempts >= SITE_MEDIA_SWEEP_ATTEMPTS) {
    for (const target of open) target.left = `${target.failed} object(s) under ${target.prefix} in ${target.bucket} could not be deleted after ${SITE_MEDIA_SWEEP_ATTEMPTS} attempts.`;
  }
  const remaining = progress.targets.some(target => !target.done && !target.left);
  progress.status = remaining ? 'in_progress' : progress.targets.some(target => target.left) ? 'left' : 'done';
  progress.updated_at = now();
  return progress;
}
