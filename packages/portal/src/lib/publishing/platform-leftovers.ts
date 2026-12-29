// What an Organization's Sites still keep in the platform's storage, and the
// removal of the copies that are no longer needed.
//
// Platform storage is temporary: a file is uploaded to the platform's private
// draft bucket only while its Organization has no storage of its own. Once the
// Organization connects R2, media-migration.ts copies each file to the
// Organization's bucket, verifies the copy and switches the record, recording
// the earlier place as `migration_source`; fonts follow (fonts/font-migration.ts).
// The earlier copy used to stay in the platform bucket until the record itself
// was deleted. Here it is removed PLATFORM_SOURCE_GRACE_MS after the switch, so
// a bad migration can still be diagnosed or reverted in between.
//
// An earlier copy is removed only when all of this holds, and anything else
// is counted as blocked with its reason:
//
// - the Organization's storage is connected and the record is stored there,
//   ready, in exactly the connected bucket;
// - the earlier copy is in the platform's private draft bucket as this
//   installation is configured now (R2_ACCOUNT_ID and R2_PRIVATE_BUCKET), under
//   the Site's own private prefix, and that bucket is not the Organization's
//   own bucket (a self-hosted portal whose Organization connected the same
//   bucket keeps everything);
// - no record of the Site is stored at that key, every record that names the
//   same earlier copy may lose it too, and no other Site has the same media id
//   (a Site moving to another Organization keeps its id until it has moved).
//   The Site's records are read again immediately before the deletion, and an
//   unfinished upload that would be stored at the key keeps the object too;
// - the grace period is over. A source recorded before Core 0.3.172 has no
//   time: its grace starts when a removing run first sees it;
// - the Organization's copy answers a HEAD with the recorded size, and with
//   the recorded sha256 when the object carries it. No bytes are read.
//
// Nothing is ever deleted from an Organization's bucket here.
//
// An earlier copy in the platform's legacy managed bucket (`legacy_r2`) is
// public: a page published before the migration may still show the file from
// there. The Site's own media chain therefore never removes it
// (`legacy_public_storage`). A platform administrator's review
// (`includeLegacy`) may, when on top of everything above no publication of the
// Site can still show it:
//
// - the bucket is the managed bucket as configured now (R2_BUCKET, with
//   R2_PUBLIC_BASE_URL) and the key is under the Site's public media prefix
//   (`media/<media id>/`, or `orgs/<organization>/sites/<site>/` from before
//   media ids);
// - a published version was built after the switch
//   (`last_deployed_content_at` later than `recorded_at`, or than
//   `storage.grant_expires_at`, which the switch wrote before Core 0.3.172
//   recorded its own time), or, for the main
//   version, its latest publication recorded where it serves the file
//   (`published_url`) and that is not the legacy address; null means it does
//   not use the file. A record without the field is not used either, but only
//   when another record of the Site has an address: that shows the Site was
//   published by a Core that records them.
//
// Anything else is `still_published`: the copy goes when the Site is
// published again, or with the media item (media-deletion.ts).
//
// Removal is idempotent: storage answers a missing object as deleted, and the
// record is marked (`migration_source.removed_at`) only after storage
// confirmed, so a run that stops between the two is finished by the next one.

import { MAIN_VERSION_ID, paths, siteTransferFrozen, type Media, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { HeadObjectCommand, S3ServiceError, type S3Client } from '../net/s3';
import { earlierCopy } from '../media/migration-source';
import { logWarning } from '../runtime/error-log';
import { connectionPath, type Connection } from './connections';
import { storageClient } from './media-storage';

/** How long the platform keeps a file's earlier copy after the record was switched to the Organization's copy. */
export const PLATFORM_SOURCE_GRACE_MS = 7 * 24 * 60 * 60_000;
/** Media records one call evaluates. Each costs at most one HEAD; removals go in DeleteObjects batches. */
export const PLATFORM_LEFTOVER_PAGE = 100;

export type LeftoverProvider = 'draft_r2' | 'legacy_r2';
/**
 * `media_source` and `font_source` are earlier copies of files that moved to
 * the Organization's storage: the ones this module removes. `media` and `font`
 * are files still stored in platform storage; they are only counted.
 */
export type LeftoverKind = 'media_source' | 'font_source' | 'media' | 'font';

export type LeftoverBlock =
  /** The Organization has no connected media storage: platform storage is where its files belong for now. */
  | 'organization_not_connected'
  /** Still stored in platform storage although the Organization is connected; the Site's media migration moves it. */
  | 'not_moved'
  /** The record is not stored, ready, in the Organization's connected bucket. */
  | 'record_not_ready'
  /** The earlier copy is in the Organization's own bucket (the same storage configured twice). */
  | 'same_storage'
  /** The earlier copy is not in the platform's private bucket as configured here, or its credentials are missing. */
  | 'platform_storage_unavailable'
  /** In the platform's legacy managed bucket, which is public; only a platform administrator's review removes it. */
  | 'legacy_public_storage'
  /** A publication of the Site may still show the file from the legacy public bucket, or did not record where it serves it. */
  | 'still_published'
  /** The key is outside the Site's own private prefix, so it cannot be shown to belong to this Site alone. */
  | 'key_outside_site'
  /** Another record, or another Site with the same media id, still uses the object. */
  | 'key_shared'
  | 'grace_not_over'
  | 'destination_missing'
  | 'destination_mismatch'
  /** The Site is moving to another Organization; nothing of it changes until it has moved. */
  | 'site_transfer'
  /** Storage or the datastore did not answer, or the record changed meanwhile; a later run tries again. */
  | 'check_failed';

export interface LeftoverTotals {
  provider: LeftoverProvider;
  kind: LeftoverKind;
  /**
   * Objects found. An object several records name (the same file imported
   * twice) is one leftover, counted with the first of them; so are `eligible`,
   * `blocked`, `removed` and `failed`. Sizes are the ones recorded on the records.
   */
  leftovers: number;
  bytes: number;
  /** May be removed now (a dry run), or were about to be (an applying run: see `removed` and `failed`). */
  eligible: number;
  eligible_bytes: number;
  blocked: number;
  blocked_by: Partial<Record<LeftoverBlock, number>>;
  removed: number;
  removed_bytes: number;
  /** Storage did not confirm the removal; the record is unchanged and a later run tries again. */
  failed: number;
}

export interface SiteLeftovers {
  org_id: string;
  site_id: string;
  totals: LeftoverTotals[];
  /** Sources whose grace period this run started (recorded before Core 0.3.172). */
  grace_started: number;
  /** The earliest time a blocked source's grace period ends, in milliseconds since epoch; null when none is waiting. */
  next_due_at: number | null;
  /** More media records remain: pass it as `after`. Fonts are evaluated with the first page. */
  next: string | null;
}

export interface LeftoverOptions {
  /** Remove what is eligible and start missing grace periods. Without it nothing is written or deleted. */
  apply?: boolean;
  /** Treat every grace period as over. For an explicit administrative run only. */
  ignoreGrace?: boolean;
  /** Also weigh earlier copies in the legacy public bucket for removal. Only a platform administrator's review sets it. */
  includeLegacy?: boolean;
  after?: string | null;
  limit?: number;
  now?: number;
}

type FontRecord = {
  id: string;
  storage?: { provider?: string; account_id?: string; bucket?: string };
  file?: { key?: string; bytes?: number; sha256?: string };
  original?: { key?: string; bytes?: number; sha256?: string };
  migration_source?: { provider: 'draft_r2'; account_id: string; bucket: string; recorded_at?: string; removed_at?: string } | null;
};

type RemovalOutcome = { deleted: string[]; failed: Array<{ key: string; reason: string }> };
type Verdict = { status: 'eligible' } | { status: 'blocked'; reason: LeftoverBlock; due_at?: number; start_grace?: boolean };
const blocked = (reason: LeftoverBlock, extra: { due_at?: number; start_grace?: boolean } = {}): Verdict => ({ status: 'blocked', reason, ...extra });

/** The Organization's connected media storage as stored; read without creating a connection record. */
export async function connectedOrganizationStorage(orgId: string): Promise<{ account_id: string; bucket: string; public_bucket: string | null } | null> {
  const connection = await getStore().getDoc<Connection>(connectionPath(orgId, 'cloudflare'));
  if (!connection || connection.status !== 'connected' || connection.media_ready !== true || !connection.encrypted_credentials
    || !connection.cloudflare?.account_id || !connection.cloudflare.bucket) return null;
  return { account_id: connection.cloudflare.account_id, bucket: connection.cloudflare.bucket, public_bucket: connection.cloudflare.public_bucket ?? null };
}

/** The platform's private draft bucket as this installation is configured now; null when it has none. */
export function platformDraftStorage(): { account_id: string; bucket: string } | null {
  const accountId = process.env.R2_ACCOUNT_ID?.trim(), bucket = process.env.R2_PRIVATE_BUCKET?.trim();
  if (!accountId || !bucket || bucket === process.env.R2_BUCKET?.trim() || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY) return null;
  return { account_id: accountId, bucket };
}

/** The platform's legacy managed bucket and its public address as this installation is configured now; null when it has none. */
export function platformLegacyStorage(): { bucket: string; public_base: string } | null {
  const bucket = process.env.R2_BUCKET?.trim(), base = process.env.R2_PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');
  if (!process.env.R2_ACCOUNT_ID?.trim() || !bucket || !base || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY) return null;
  return { bucket, public_base: base };
}

/** One object: account, bucket and key. The same bucket name in another account is another bucket. */
const objectId = (location: { account_id?: string; bucket?: string }, key: string) => `${location.account_id ?? ''}\n${location.bucket ?? ''}\n${key}`;
/**
 * One earlier copy. The legacy bucket moves with the platform when it changes
 * account, so the account recorded at migration time goes stale: there the
 * bucket and key alone name the object (as in media-deletion.ts).
 */
const sourceId = (source: { provider?: string; account_id?: string; bucket?: string }, key: string) =>
  source.provider === 'legacy_r2' ? `legacy_r2\n${source.bucket ?? ''}\n${key}` : objectId(source, key);
const notFound = (error: unknown) => error instanceof S3ServiceError && (error.$metadata.httpStatusCode === 404 || error.name === 'NoSuchKey' || error.name === 'NotFound');

/**
 * Whether the Organization's copy is there and is the recorded file: a HEAD
 * with the size, and the sha256 when the object carries it as metadata (the
 * migration writes it). No bytes are read.
 */
async function destinationProblem(client: S3Client, bucket: string, key: string, expected: { bytes?: number; sha256?: string }): Promise<LeftoverBlock | null> {
  let head: { ContentLength?: number; Metadata?: Record<string, string> };
  try { head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(15_000) }); }
  catch (error) {
    if (notFound(error)) return 'destination_missing';
    logWarning('platform_leftover_check_failed', error, { bucket, key });
    return 'check_failed';
  }
  // Without a recorded size there is nothing to compare the copy with: it stays.
  if (typeof expected.bytes !== 'number' || head.ContentLength !== expected.bytes) return 'destination_mismatch';
  const sha256 = head.Metadata?.sha256;
  if (sha256 && expected.sha256 && sha256.toLowerCase() !== expected.sha256.toLowerCase()) return 'destination_mismatch';
  return null;
}

/**
 * One bounded page of a Site's leftovers in platform storage: what is there,
 * what may be removed, what is blocked and why. With `apply`, eligible earlier
 * copies are removed and grace periods that never started are started.
 */
export async function reviewSiteLeftovers(orgId: string, siteId: string, options: LeftoverOptions = {}): Promise<SiteLeftovers> {
  const store = getStore(), now = options.now ?? Date.now(), apply = options.apply === true;
  const result: SiteLeftovers = { org_id: orgId, site_id: siteId, totals: [], grace_started: 0, next_due_at: null, next: null };
  const site = await store.getDoc<Site>(paths.site(orgId, siteId));
  if (!site) return result;
  const totals = (provider: LeftoverProvider, kind: LeftoverKind) => {
    let entry = result.totals.find(candidate => candidate.provider === provider && candidate.kind === kind);
    if (!entry) { entry = { provider, kind, leftovers: 0, bytes: 0, eligible: 0, eligible_bytes: 0, blocked: 0, blocked_by: {}, removed: 0, removed_bytes: 0, failed: 0 }; result.totals.push(entry); }
    return entry;
  };
  const count = (entry: LeftoverTotals, bytes: number, verdict: Verdict) => {
    entry.leftovers++; entry.bytes += bytes;
    if (verdict.status === 'eligible') { entry.eligible++; entry.eligible_bytes += bytes; return; }
    entry.blocked++; entry.blocked_by[verdict.reason] = (entry.blocked_by[verdict.reason] ?? 0) + 1;
    if (verdict.due_at !== undefined) result.next_due_at = Math.min(result.next_due_at ?? verdict.due_at, verdict.due_at);
  };

  const frozen = siteTransferFrozen(site);
  const organization = await connectedOrganizationStorage(orgId);
  const platform = platformDraftStorage();
  const legacy = options.includeLegacy ? platformLegacyStorage() : null;
  // Keys from before media ids name the Organization and Site themselves.
  const legacyPrefixes = [...(typeof site.media_id === 'string' && /^[0-9a-z]{10}$/.test(site.media_id) ? [`media/${site.media_id}/`] : []), `orgs/${orgId}/sites/${siteId}/`];
  const prefix = typeof site.media_id === 'string' && /^[0-9a-z]{10}$/.test(site.media_id) ? `private/media/${site.media_id}/` : null;
  const inOrganization = (location: { account_id?: string; bucket?: string }) => Boolean(organization && location.account_id === organization.account_id
    && (location.bucket === organization.bucket || location.bucket === organization.public_bucket));

  // Storage clients are opened when a check first needs them and closed at the end.
  const clients: S3Client[] = [];
  let organizationClient: Promise<S3Client> | null = null, platformClient: Promise<S3Client> | null = null;
  const toOrganization = () => organizationClient ??= storageClient(orgId, { provider: 'organization_r2', account_id: organization!.account_id, bucket: organization!.bucket }).then(client => { clients.push(client); return client; });
  const toPlatform = () => platformClient ??= storageClient(orgId, { provider: 'draft_r2', account_id: platform!.account_id, bucket: platform!.bucket }).then(client => { clients.push(client); return client; });

  // The platform's buckets are shared by every Organization, and a Site that
  // moved keeps its media id. Read once, and only when something could be removed.
  let alone: Promise<Verdict | null> | null = null;
  const aloneOrBlock = () => alone ??= (async (): Promise<Verdict | null> => {
    try {
      const { sitesSharingMediaId } = await import('../media/site-media-sweep');
      return (await sitesSharingMediaId(orgId, siteId, site.media_id!)).length ? blocked('key_shared') : null;
    } catch (error) { logWarning('platform_leftover_check_failed', error, { org_id: orgId, site_id: siteId }); return blocked('check_failed'); }
  })();

  /** Delete keys from the platform's private bucket, and only from there. A request that fails as a whole fails every key. */
  const removeFromPlatform = async (keys: string[]): Promise<RemovalOutcome> => {
    try {
      const { deleteKeys } = await import('../net/s3-batch');
      return await deleteKeys(await toPlatform(), platform!.bucket, keys);
    } catch (error) {
      return { deleted: [], failed: keys.map(key => ({ key, reason: error instanceof Error ? error.message : String(error) })) };
    }
  };

  /** Delete keys from the platform's legacy managed bucket, and only when it is the bucket configured now. */
  const removeFromLegacy = async (keys: string[]): Promise<RemovalOutcome> => {
    try {
      const { managedStorage } = await import('../media-deletion');
      const managed = await managedStorage();
      if (!managed || !legacy || managed.bucket !== legacy.bucket) throw new Error('Managed platform storage is not configured');
      clients.push(managed.client);
      const { deleteKeys } = await import('../net/s3-batch');
      return await deleteKeys(managed.client, managed.bucket, keys);
    } catch (error) {
      return { deleted: [], failed: keys.map(key => ({ key, reason: error instanceof Error ? error.message : String(error) })) };
    }
  };

  // Where the Site is published, read once and only for a legacy copy.
  let versions: Promise<Array<{ id: string; last_deployed_at?: string | null; last_deployed_content_at?: string | null }>> | null = null;
  /** Whether a publication of the Site may still show the file from the legacy public bucket. */
  const publishedBlock = async (media: Media, source: { recorded_at?: string }, records: Media[]): Promise<Verdict | null> => {
    // The migration writes `storage.grant_expires_at` in the same update that switches the record, and nothing
    // rewrites it on a ready record: it is the time of the switch for sources from before `recorded_at` (Core 0.3.172).
    const recorded = Date.parse(source.recorded_at ?? media.storage?.grant_expires_at ?? '');
    const elsewhere = (address: unknown) => typeof address === 'string' && address !== '' && address !== legacy!.public_base && !address.startsWith(`${legacy!.public_base}/`);
    for (const version of await (versions ??= store.listDocs(paths.versions(orgId, siteId)))) {
      if (!version.last_deployed_at) continue;
      const built = version.last_deployed_content_at ? Date.parse(version.last_deployed_content_at) : NaN;
      if (Number.isFinite(recorded) && Number.isFinite(built) && built > recorded) continue;
      if (version.id !== MAIN_VERSION_ID) return blocked('still_published');
      // The latest publication recorded where it serves each file it uses; null: it used this one before and no longer does.
      const address = (media as { published_url?: string | null }).published_url;
      if (address === null || elsewhere(address)) continue;
      // Never recorded: not used, when the Site's publications are known to record (another file has an address).
      if (address === undefined && records.some(other => (other as { published_url?: string | null }).published_url)) continue;
      return blocked('still_published');
    }
    return null;
  };

  /** What every earlier copy must pass before its own destination is looked at. */
  const sourceBlock = (stored: { provider?: string; state?: string; account_id?: string; bucket?: string } | undefined, source: { provider: string; account_id: string; bucket: string; recorded_at?: string }, keys: string[], needsReady: boolean): Verdict | null => {
    if (frozen) return blocked('site_transfer');
    if (!organization) return blocked('organization_not_connected');
    if (stored?.provider !== 'organization_r2' || (needsReady && stored.state !== 'ready') || stored.account_id !== organization.account_id || stored.bucket !== organization.bucket) return blocked('record_not_ready');
    if (source.provider === 'legacy_r2') {
      if (!options.includeLegacy) return blocked('legacy_public_storage');
      // The account is not compared (see sourceId): the same bucket name as the Organization's keeps everything.
      if (source.bucket === organization.bucket || source.bucket === organization.public_bucket) return blocked('same_storage');
      if (!legacy || source.bucket !== legacy.bucket) return blocked('platform_storage_unavailable');
      if (!keys.length || keys.some(key => !legacyPrefixes.some(prefix => key.startsWith(prefix)))) return blocked('key_outside_site');
      return null;
    }
    if (inOrganization(source)) return blocked('same_storage');
    if (source.provider !== 'draft_r2' || !platform || source.account_id !== platform.account_id || source.bucket !== platform.bucket) return blocked('platform_storage_unavailable');
    if (!prefix || !keys.length || keys.some(key => !key.startsWith(prefix))) return blocked('key_outside_site');
    return null;
  };
  const graceBlock = (source: { recorded_at?: string }): Verdict | null => {
    if (options.ignoreGrace) return null;
    const recorded = source.recorded_at ? Date.parse(source.recorded_at) : NaN;
    // Never recorded: the grace period starts now (when applying), not in the past.
    if (!Number.isFinite(recorded)) return blocked('grace_not_over', { due_at: now + PLATFORM_SOURCE_GRACE_MS, start_grace: true });
    if (now < recorded + PLATFORM_SOURCE_GRACE_MS) return blocked('grace_not_over', { due_at: recorded + PLATFORM_SOURCE_GRACE_MS });
    return null;
  };

  /**
   * Whether a record of the Site keeps its file at an object now, or is about
   * to. A file being uploaded is frozen at `originals/<sha256>/<file name>` of
   * its own bucket once verified, which is exactly an earlier copy's key when
   * the same file is uploaded again. Its hash is not known before that, so an
   * unfinished upload with the same file name counts as about to land there.
   */
  const occupancy = (records: Media[]) => {
    const storedAt = new Set<string>(), landing = new Set<string>(), managed = new Set<string>();
    const managedBucket = process.env.R2_BUCKET?.trim();
    for (const media of records) {
      // A record still kept in the managed bucket, whichever account it recorded.
      if (!media.storage || media.storage.bucket === managedBucket) for (const key of [media.r2_key, media.storage?.key]) if (key) managed.add(key);
      if (media.storage?.bucket && media.storage.key) storedAt.add(objectId(media.storage, media.storage.key));
      // A record from before the storage field keeps its file in the platform's managed bucket.
      if (media.r2_key && media.r2_key !== media.storage?.key) storedAt.add(objectId(media.storage ?? { account_id: process.env.R2_ACCOUNT_ID, bucket: process.env.R2_BUCKET }, media.r2_key));
      if (media.storage?.bucket && media.storage.state !== 'ready' && media.filename) landing.add(objectId(media.storage, media.filename.replace(/[^a-zA-Z0-9._-]/g, '_')));
    }
    return (location: { provider?: string; account_id?: string; bucket?: string }, key: string) => location.provider === 'legacy_r2' ? managed.has(key) : storedAt.has(objectId(location, key))
      || (key.includes('/originals/') && landing.has(objectId(location, key.slice(key.lastIndexOf('/') + 1))));
  };
  /**
   * One object's verdict from those of every record that names it: anything
   * other than a grace period blocks it as it is, a grace period lasts until
   * the last of them is over, and only then the other Sites are asked.
   */
  const weigh = async (verdicts: Verdict[]): Promise<Verdict> => {
    const held = verdicts.filter((verdict): verdict is Extract<Verdict, { status: 'blocked' }> => verdict.status === 'blocked');
    const hard = held.find(verdict => verdict.reason !== 'grace_not_over');
    if (hard) return hard;
    if (held.length) return blocked('grace_not_over', { due_at: Math.max(...held.map(verdict => verdict.due_at ?? now)), start_grace: held.some(verdict => verdict.start_grace) });
    return await aloneOrBlock() ?? { status: 'eligible' };
  };

  try {
    // ── Media ──────────────────────────────────────────────────────────────
    const listMedia = () => store.listDocs<Media>(paths.media(orgId, siteId), { omit: ['prepared_image', 'source_aliases', 'public_path_history'] });
    const records = (await listMedia()).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const activeSource = earlierCopy;
    // Which records name the same earlier copy, in id order. One object is one
    // leftover however many records name it: it is counted, and removed, with
    // the first of them.
    const sharing = new Map<string, Media[]>();
    for (const media of records) {
      const source = activeSource(media);
      if (source) sharing.set(sourceId(source, source.key), [...sharing.get(sourceId(source, source.key)) ?? [], media]);
    }
    const occupied = occupancy(records);
    const own = new Map<string, Promise<Verdict>>();
    /** One record's own conditions; the records sharing its earlier copy are weighed in `objectVerdict`. */
    const ownVerdict = (media: Media) => {
      let verdict = own.get(media.id);
      if (!verdict) {
        verdict = (async (): Promise<Verdict> => {
          const source = activeSource(media)!;
          const early = sourceBlock(media.storage, source, [source.key], true);
          if (early) return early;
          if (occupied(source, source.key)) return blocked('key_shared');
          const shown = source.provider === 'legacy_r2' ? await publishedBlock(media, source, records) : null;
          if (shown) return shown;
          const grace = graceBlock(source);
          if (grace) return grace;
          const problem = await destinationProblem(await toOrganization(), media.storage!.bucket, media.storage!.key, { bytes: media.size_bytes, sha256: media.sha256 });
          return problem ? blocked(problem) : { status: 'eligible' };
        })().catch(error => { logWarning('platform_leftover_check_failed', error, { org_id: orgId, site_id: siteId, media_id: media.id }); return blocked('check_failed'); });
        own.set(media.id, verdict);
      }
      return verdict;
    };
    /** The same file imported twice shares one object: it goes only when every record that names it may lose it. */
    const objectVerdict = async (group: Media[]): Promise<Verdict> => {
      const verdicts: Verdict[] = [];
      for (const media of group) verdicts.push(await ownVerdict(media));
      return await weigh(verdicts);
    };

    // Files still stored in platform storage are counted once per object too.
    const storedFirst = new Map<string, string>();
    for (const media of records) {
      if (activeSource(media)) continue;
      const id = objectId(media.storage ?? {}, media.storage?.key ?? media.r2_key ?? media.id);
      if (!storedFirst.has(id)) storedFirst.set(id, media.id);
    }
    const candidates = records.filter(media => {
      const source = activeSource(media);
      if (source) return sharing.get(sourceId(source, source.key))![0].id === media.id;
      return (media.storage ? media.storage.provider !== 'organization_r2' && media.storage.state === 'ready' : Boolean(media.r2_key))
        && storedFirst.get(objectId(media.storage ?? {}, media.storage?.key ?? media.r2_key ?? media.id)) === media.id;
    });
    const after = options.after ?? null;
    const remaining = after === null ? candidates : candidates.filter(media => media.id > after);
    const page = remaining.slice(0, Math.max(1, Math.min(PLATFORM_LEFTOVER_PAGE, Math.floor(options.limit ?? PLATFORM_LEFTOVER_PAGE))));
    if (remaining.length > page.length) result.next = page.at(-1)!.id;

    const removable = new Map<string, { source: { provider: LeftoverProvider; account_id: string; bucket: string }; key: string; bytes: number; group: Media[] }>();
    for (const media of page) {
      const source = activeSource(media);
      if (!source) {
        // Still stored in platform storage: counted, never removed here.
        count(totals(media.storage?.provider === 'draft_r2' ? 'draft_r2' : 'legacy_r2', 'media'), media.size_bytes ?? 0,
          blocked(frozen ? 'site_transfer' : organization ? 'not_moved' : 'organization_not_connected'));
        continue;
      }
      const id = sourceId(source, source.key), group = sharing.get(id)!;
      const verdict = await objectVerdict(group);
      count(totals(source.provider === 'legacy_r2' ? 'legacy_r2' : 'draft_r2', 'media_source'), media.size_bytes ?? 0, verdict);
      if (verdict.status === 'blocked' && verdict.start_grace && apply) {
        // Every record naming the object waits from now, so none of them holds the others back later.
        for (const member of group) {
          const named = activeSource(member)!;
          if (named.recorded_at) continue;
          const started = await store.compareAndUpdateDoc<Media>(`${paths.media(orgId, siteId)}/${member.id}`,
            current => { const copy = earlierCopy(current); return Boolean(copy && copy.key === named.key && copy.bucket === named.bucket && !copy.recorded_at); },
            { migration_source: { ...named, recorded_at: new Date(now).toISOString() } });
          if (started) result.grace_started++;
        }
      }
      if (verdict.status === 'eligible' && apply) removable.set(id, { source, key: source.key, bytes: media.size_bytes ?? 0, group });
    }
    if (removable.size) {
      const entryOf = (target: { source: { provider: LeftoverProvider } }) => totals(target.source.provider, 'media_source');
      // Immediately before deleting, the Site's records are read again. An
      // object stays when a record is stored at its key by now or an upload is
      // about to be (a file with the same bytes and name, finalized while this
      // pass was checking), and when the records naming it are no longer exactly
      // the ones that were weighed.
      const fresh = await listMedia(), occupiedNow = occupancy(fresh);
      const unchanged = new Map<string, typeof removable extends Map<string, infer Target> ? Target : never>();
      for (const [id, target] of removable) {
        const naming = fresh.filter(media => { const copy = activeSource(media); return Boolean(copy && sourceId(copy, copy.key) === id); });
        const same = naming.length === target.group.length && target.group.every(media => {
          const current = naming.find(candidate => candidate.id === media.id);
          return current !== undefined && JSON.stringify(current.storage) === JSON.stringify(media.storage) && JSON.stringify(current.migration_source) === JSON.stringify(media.migration_source);
        });
        if (occupiedNow(target.source, target.key)) moveToBlocked(entryOf(target), target.bytes, 'key_shared');
        else if (!same) moveToBlocked(entryOf(target), target.bytes, 'check_failed');
        else unchanged.set(id, target);
      }
      // Each bucket is asked for its own keys only.
      const failed = new Set<string>(), deleted = new Set<string>();
      for (const provider of ['draft_r2', 'legacy_r2'] as const) {
        const keys = [...unchanged].filter(([, target]) => target.source.provider === provider).map(([id, target]) => ({ id, key: target.key }));
        if (!keys.length) continue;
        const outcome = await (provider === 'legacy_r2' ? removeFromLegacy : removeFromPlatform)(keys.map(item => item.key));
        const gone = new Set(outcome.deleted), kept = new Set(outcome.failed.map(failure => failure.key));
        for (const item of keys) { if (kept.has(item.key)) failed.add(item.id); else if (gone.has(item.key)) deleted.add(item.id); }
        for (const failure of outcome.failed.slice(0, 5)) logWarning('platform_leftover_removal_failed', new Error(failure.reason), { org_id: orgId, site_id: siteId, key: failure.key });
      }
      for (const [id, target] of unchanged) {
        const entry = entryOf(target);
        if (!deleted.has(id) || failed.has(id)) { entry.failed++; continue; }
        // Every record that named the object is marked, also those on other pages.
        for (const media of target.group) {
          await store.compareAndUpdateDoc<Media>(`${paths.media(orgId, siteId)}/${media.id}`,
            current => { const copy = earlierCopy(current); return Boolean(copy && copy.key === target.key && copy.bucket === media.migration_source!.bucket); },
            { migration_source: { ...media.migration_source!, removed_at: new Date().toISOString() } });
        }
        entry.removed++; entry.removed_bytes += target.bytes;
      }
    }

    // ── Fonts (a Site has few: all of them with the first page) ────────────
    if (after === null) {
      const fontPath = (font: FontRecord) => paths.font(orgId, siteId, font.id);
      const fontFiles = (font: FontRecord) => [font.file, font.original].filter((file): file is { key: string; bytes?: number; sha256?: string } => Boolean(file?.key));
      const fontSource = (font: FontRecord) => font.storage?.provider !== 'draft_r2' && font.migration_source && !font.migration_source.removed_at ? font.migration_source : null;
      /** Objects that fonts still stored in platform storage read from there. */
      const fontsStoredAt = (list: FontRecord[]) => new Set(list.filter(font => font.storage?.provider === 'draft_r2' && font.storage.bucket)
        .flatMap(font => fontFiles(font).map(file => objectId(font.storage!, file.key))));
      const fonts = (await store.listDocs<FontRecord>(paths.fonts(orgId, siteId))).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      const fontStoredAt = fontsStoredAt(fonts);
      // Font files are content addressed, so the same file uploaded twice is one object named by two fonts.
      const naming = new Map<string, FontRecord[]>();
      const counted = new Set<string>();
      const ownFont = new Map<string, Verdict>();
      for (const font of fonts) {
        if (font.storage?.provider === 'draft_r2') {
          for (const file of fontFiles(font)) {
            const id = objectId(font.storage, file.key);
            if (counted.has(id)) continue;
            counted.add(id);
            count(totals('draft_r2', 'font'), file.bytes ?? 0, blocked(frozen ? 'site_transfer' : organization ? 'not_moved' : 'organization_not_connected'));
          }
          continue;
        }
        const source = fontSource(font);
        if (!source) continue;
        const files = fontFiles(font);
        for (const file of files) naming.set(objectId(source, file.key), [...naming.get(objectId(source, file.key)) ?? [], font]);
        let verdict: Verdict = sourceBlock(font.storage, source, files.map(file => file.key), false)
          ?? (files.some(file => fontStoredAt.has(objectId(source, file.key))) ? blocked('key_shared') : null)
          ?? graceBlock(source) ?? { status: 'eligible' };
        if (verdict.status === 'eligible') {
          try {
            for (const file of files) {
              const problem = await destinationProblem(await toOrganization(), font.storage!.bucket!, file.key, file);
              if (problem) { verdict = blocked(problem); break; }
            }
          } catch (error) { logWarning('platform_leftover_check_failed', error, { org_id: orgId, site_id: siteId, font_id: font.id }); verdict = blocked('check_failed'); }
        }
        ownFont.set(font.id, verdict);
      }
      const entry = totals('draft_r2', 'font_source');
      const fontRemovable = new Map<string, { key: string; bytes: number; group: FontRecord[] }>();
      for (const [id, group] of naming) {
        // As for media: the object goes only when every font that names it may lose it.
        const verdict = await weigh(group.map(font => ownFont.get(font.id)!));
        const first = group[0], source = fontSource(first)!, file = fontFiles(first).find(candidate => objectId(source, candidate.key) === id)!;
        count(entry, file.bytes ?? 0, verdict);
        if (verdict.status === 'blocked' && verdict.start_grace && apply) {
          for (const font of group) {
            const started = await store.compareAndUpdateDoc<FontRecord>(fontPath(font),
              current => Boolean(current.migration_source && !current.migration_source.recorded_at && !current.migration_source.removed_at),
              { migration_source: { ...font.migration_source!, recorded_at: new Date(now).toISOString() } });
            if (started) result.grace_started++;
          }
        }
        if (verdict.status === 'eligible' && apply) fontRemovable.set(id, { key: file.key, bytes: file.bytes ?? 0, group });
      }
      if (fontRemovable.size) {
        // The same last look as for media, immediately before deleting.
        const fresh = await store.listDocs<FontRecord>(paths.fonts(orgId, siteId)), storedNow = fontsStoredAt(fresh);
        const unchanged = new Map<string, { key: string; bytes: number; group: FontRecord[] }>();
        for (const [id, target] of fontRemovable) {
          const namingNow = fresh.filter(font => { const source = fontSource(font); return Boolean(source && fontFiles(font).some(file => objectId(source, file.key) === id)); });
          const same = namingNow.length === target.group.length && target.group.every(font => {
            const current = namingNow.find(candidate => candidate.id === font.id);
            return current !== undefined && JSON.stringify(current.storage) === JSON.stringify(font.storage) && JSON.stringify(current.migration_source) === JSON.stringify(font.migration_source);
          });
          if (storedNow.has(id)) moveToBlocked(entry, target.bytes, 'key_shared');
          else if (!same) moveToBlocked(entry, target.bytes, 'check_failed');
          else unchanged.set(id, target);
        }
        const keys = [...new Set([...unchanged.values()].map(target => target.key))];
        const outcome: RemovalOutcome = keys.length ? await removeFromPlatform(keys) : { deleted: [], failed: [] };
        const failed = new Set(outcome.failed.map(failure => failure.key)), deleted = new Set(outcome.deleted);
        for (const failure of outcome.failed.slice(0, 5)) logWarning('platform_leftover_removal_failed', new Error(failure.reason), { org_id: orgId, site_id: siteId, key: failure.key });
        const gone = new Set<string>(), kept = new Set<string>();
        for (const [id, target] of unchanged) {
          if (!deleted.has(target.key) || failed.has(target.key)) { entry.failed++; kept.add(id); continue; }
          entry.removed++; entry.removed_bytes += target.bytes; gone.add(id);
        }
        // A font is marked once every one of its files' earlier copies is gone; one that was held back keeps it unmarked for the next run.
        for (const font of new Set([...unchanged.values()].flatMap(target => target.group))) {
          const source = fontSource(font)!;
          if (!fontFiles(font).every(file => gone.has(objectId(source, file.key)))) continue;
          await store.compareAndUpdateDoc<FontRecord>(fontPath(font), current => Boolean(current.migration_source && !current.migration_source.removed_at),
            { migration_source: { ...font.migration_source!, removed_at: new Date().toISOString() } });
        }
      }
    }
    result.totals = result.totals.filter(entry => entry.leftovers > 0);
  } finally { for (const client of clients) client.destroy(); }
  return result;
}

/** An object counted as eligible whose records changed before it was deleted: it is blocked after all. */
function moveToBlocked(entry: LeftoverTotals, bytes: number, reason: LeftoverBlock) {
  entry.eligible--; entry.eligible_bytes -= bytes;
  entry.blocked++; entry.blocked_by[reason] = (entry.blocked_by[reason] ?? 0) + 1;
}

/** Add one Site's totals into a running sum per provider and kind. */
export function addLeftoverTotals(sum: LeftoverTotals[], totals: LeftoverTotals[]): LeftoverTotals[] {
  for (const entry of totals) {
    const target = sum.find(candidate => candidate.provider === entry.provider && candidate.kind === entry.kind);
    if (!target) { sum.push({ ...entry, blocked_by: { ...entry.blocked_by } }); continue; }
    for (const field of ['leftovers', 'bytes', 'eligible', 'eligible_bytes', 'blocked', 'removed', 'removed_bytes', 'failed'] as const) target[field] += entry[field];
    for (const [reason, value] of Object.entries(entry.blocked_by)) target.blocked_by[reason as LeftoverBlock] = (target.blocked_by[reason as LeftoverBlock] ?? 0) + value;
  }
  return sum;
}

/**
 * The removal pass a Site's media chain runs once its migration has nothing
 * left to copy: every page it has time for, applying. Returns where a later
 * pass continues (`next`, when the time ran out) and when the next grace
 * period ends. Never throws for a single record or object: those are counted
 * and logged, and the next pass looks at them again.
 */
export async function runPlatformLeftoverPass(orgId: string, siteId: string, options: { after?: string | null; budgetMs?: number } = {}): Promise<{ next: string | null; due_at: number | null; removed: number; failed: number }> {
  const deadline = Date.now() + (options.budgetMs ?? 20_000);
  let after = options.after ?? null, dueAt: number | null = null, removed = 0, failed = 0;
  for (;;) {
    const page = await reviewSiteLeftovers(orgId, siteId, { apply: true, after });
    // A removal storage did not confirm, or a check that got no answer, is looked at again by a later pass.
    for (const entry of page.totals) { removed += entry.removed; failed += entry.failed + (entry.blocked_by.check_failed ?? 0); }
    if (page.next_due_at !== null) dueAt = Math.min(dueAt ?? page.next_due_at, page.next_due_at);
    after = page.next;
    if (after === null || Date.now() >= deadline) break;
  }
  if (removed || failed) console.info(JSON.stringify({ event: 'platform_leftovers_removed', org_id: orgId, site_id: siteId, removed, failed }));
  return { next: after, due_at: dueAt, removed, failed };
}
