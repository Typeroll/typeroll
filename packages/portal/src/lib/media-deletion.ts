import { fallBack, logSkipped } from './runtime/error-log';
import { mapPublicationParts } from './publishing/parallel';
import { withMediaFileOperation } from './media/file-publication';
// Deleting the bytes behind a media record.
//
// This exists because the previous behaviour, inline in the media DELETE
// route, dropped the document and kept the object in two common cases:
//
//   1. It attempted R2 only when `!media.storage`, so every object in an
//      organization's own R2 — which is where media lands once a customer
//      connects their storage, i.e. the normal case — had its document
//      deleted and its bytes left behind, unreferenced and unfindable.
//   2. It never touched variants. Every image carries webp and avif copies at
//      several widths, so a single delete orphaned up to a dozen objects.
//
// Both were silent: the failure path swallowed everything, and an orphan in
// object storage announces itself to nobody. The comment justifying that
// traded a dangling link in the UI against an orphan object, which was the
// right call for one image and the wrong one as a policy — nothing ever came
// back to collect them.
//
// So: enumerate every key a record points at, delete each from the right
// bucket, and REPORT what failed rather than swallowing it. Callers decide
// whether a failure should block; they cannot decide if they are not told.

//
// Published copies are a second set of objects: the build writes them into
// the organization's PUBLIC bucket for every address a publication served the
// file at, and they outlived every delete until lib/media/public-copies.ts.
// Deleting a media item now removes them too and purges Cloudflare's cache.
// A tombstone (`media_removals/{id}`) replaces the record as the index of what
// is left to remove, so the record goes at once — the owner asked for it to go
// — and a failed removal or an unavailable cache purge stays retryable with
// `remove_published_media_copies`.

import { r2Endpoint } from './r2-endpoint';
import { paths, type Media } from '@typeroll/shared';
import { getStore } from './datastore';
import { storageClient } from './publishing/media-storage';
import { ConnectionError } from './publishing/connections';
import { invalidateMediaDeliveryReceipts } from './publishing/media-delivery-receipt';
import {
  applyCopyRemoval, copyScope, emptySubject, existingClaims, findCopies, findMediaReferences, identityBases, identityUrls, keyForUrl, MAX_PENDING_KEYS,
  mediaIdentity, mediaRemovalPath, plannedKeys, plannedUrls, privateCopiesSummary, publicCopiesSummary, referenceWarnings, removalIncomplete, removeCopies,
  scanPublicationMedia, splitCopyKey, staticCopyBases, unrecognizedWarning, urlsForKey, validMediaId, validScanCursor,
  type Claims, type CopyRemovalResult, type CopyScope, type CopySubject, type MediaIdentity, type MediaRemovalRecord, type PendingKey, type UrlRefusal,
} from './media/public-copies';
import { assertNoDanglingPointers, forwardSources, pointerFields, validateDeleteTargets, type MediaDeleteOptions } from './media/forwarding';
import { getSiteDomains } from './publishing/domain-config';
import { earlierCopy } from './media/migration-source';

/**
 * Where a migrated record's earlier copy sat in the platform's managed bucket,
 * from before organizations had their own storage (media-migration.ts records
 * it as `migration_source` with provider `legacy_r2`). It is removed with the
 * platform's current managed credentials, and only from the bucket the record
 * names; `account_id` is the platform account at migration time.
 */
export interface LegacyPlatformLocation {
  provider: 'legacy_r2';
  account_id: string;
  bucket: string;
}

/** One object to remove, and where it lives. */
export interface MediaObject {
  key: string;
  /**
   * `null` means the platform-managed public bucket, addressed through the
   * R2_* environment. Objects predating the `storage` field live there and
   * carry no location of their own. `legacy_r2` is the same managed storage,
   * recorded explicitly by a migration, and must match the configured bucket.
   */
  location: NonNullable<Media['storage']> | LegacyPlatformLocation | null;
  /** Which field produced this key — surfaced in results so a failure is diagnosable. */
  source: 'storage' | 'r2_key' | 'migration_source' | 'variant';
}

/**
 * Every object key a media record points at.
 *
 * Built from the record rather than from the site's key prefix, because three
 * generations of key coexist — `r2_key` from before the storage field,
 * `storage.key` for current objects, and `migration_source.key` for where an
 * object sat before the organization moved to its own storage. Only the middle
 * one is under `media/{site.media_id}/`, so a prefix sweep silently leaves the
 * other two behind, on exactly the sites old enough to have them.
 *
 * Variant keys come from their `cdn_url` path. Variants are written beside
 * their base object, so they are removed from the same location as the record
 * that owns them.
 */
export function mediaObjects(media: Media): MediaObject[] {
  const out: MediaObject[] = [];
  const seen = new Set<string>();
  const location = media.storage ?? null;
  const add = (key: string | undefined, source: MediaObject['source'], where: MediaObject['location']) => {
    if (!key || seen.has(`${where?.bucket ?? ''}:${key}`)) return;
    seen.add(`${where?.bucket ?? ''}:${key}`);
    out.push({ key, location: where, source });
  };

  add(media.storage?.key, 'storage', media.storage ?? null);
  add(media.r2_key, 'r2_key', media.storage ? location : null);
  // An earlier copy already removed after its grace period (publishing/platform-leftovers.ts) is not an object anymore.
  const source = earlierCopy(media);
  if (source) {
    // A legacy source is the platform's managed bucket, never an organization's
    // own R2: mapping it there made it undeletable (the organization's
    // connection never names the platform bucket), so its record was kept forever.
    add(source.key, 'migration_source', source.provider === 'legacy_r2'
      ? { provider: 'legacy_r2', account_id: source.account_id ?? '', bucket: source.bucket }
      : {
        provider: source.provider === 'draft_r2' ? 'draft_r2' : 'organization_r2',
        account_id: source.account_id ?? '',
        bucket: source.bucket,
        key: source.key,
        generation: '',
        state: 'ready',
        grant_expires_at: '',
      });
  }
  for (const variant of media.variants ?? []) {
    add(variantKey(variant.cdn_url), 'variant', location);
  }
  return out;
}

/**
 * The object key behind a variant's public URL.
 *
 * Variants record a URL, not a key, because that is what the renderer needs.
 * The key is the URL path — the same relationship the publication manifest
 * relies on when it maps a CDN URL back to an object.
 */
export function variantKey(cdnUrl: string | undefined): string | undefined {
  if (!cdnUrl) return undefined;
  try {
    return new URL(cdnUrl).pathname.replace(/^\/+/, '') || undefined;
  } catch {
    return undefined;
  }
}

export interface MediaDeletionResult {
  deleted: number;
  /** Objects that could not be removed. Their records are kept, so they stay findable. */
  failed: Array<{ key: string; source: MediaObject['source']; reason: string }>;
  /** Objects another existing record still points at (the same bytes stored once); left in place. */
  kept: Array<{ key: string; source: MediaObject['source']; referenced_by: string }>;
}

/**
 * A media delivery receipt lets a publication skip byte checks of files a
 * media host served before. A removal changes what it serves, so the Site's
 * receipts are invalidated before anything is removed (a removal that stops
 * midway still counts) and again afterwards, so a publication that verified
 * during the removal cannot leave a receipt that vouches for removed files.
 * The second write is best effort: the first already retired every earlier receipt.
 */
async function invalidateReceiptsAfterRemoval(orgId: string, prefix: string) {
  try { await invalidateMediaDeliveryReceipts(orgId, prefix); }
  catch (error) { console.warn(`[media-deletion] media delivery receipts for ${prefix} were not invalidated again after a removal: ${error instanceof Error ? error.message : String(error)}`); }
}

/** The platform's managed storage, read from the R2_* environment; null when it is not configured. */
export async function managedStorage(): Promise<{ client: import('./net/s3').S3Client; accountId: string; bucket: string } | null> {
  const accountId = process.env.R2_ACCOUNT_ID;
  const bucket = process.env.R2_BUCKET;
  if (!accountId || !bucket || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY) return null;
  const { S3Client } = await import('./net/s3');
  const client = new S3Client({
    region: 'auto',
    endpoint: r2Endpoint(accountId, bucket),
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
  });
  return { client, accountId, bucket };
}

/**
 * The managed client for a `legacy_r2` location, only when the recorded
 * bucket is the one this installation manages. Anything else fails closed:
 * the object is reported, the record kept, and nothing is deleted from a
 * bucket the record does not name.
 *
 * Only the bucket is matched. `legacy_r2` means the platform's legacy managed
 * bucket wherever the platform keeps it now: that bucket moves with the
 * platform when it changes Cloudflare account, while the recorded `account_id`
 * is the R2_ACCOUNT_ID at migration time and goes stale. Nothing is deleted in
 * the recorded account itself; it is no longer the platform's, and the
 * platform holds no credentials there.
 */
async function legacyPlatformStorage(location: LegacyPlatformLocation) {
  const managed = await managedStorage();
  if (!managed) {
    throw new ConnectionError(`This file's earlier copy is in legacy platform storage (bucket "${location.bucket}"), and managed platform storage is not configured here, so it was not removed. The record is kept.`, 409, 'legacy_media_storage_unavailable');
  }
  if (location.bucket !== managed.bucket) {
    throw new ConnectionError(`This file's earlier copy is in legacy platform storage (bucket "${location.bucket}") that is not this installation's managed platform storage, so it was not removed. The record is kept.`, 409, 'legacy_media_storage_unavailable');
  }
  return managed;
}

/** Where an object lives, as one storage client and bucket: objects with the same id are deleted together. */
function locationId(location: MediaObject['location']): string {
  if (!location) return 'managed';
  if (location.provider === 'legacy_r2') return `legacy_r2\n${location.bucket}`;
  return `${location.provider}\n${location.account_id}\n${location.bucket}`;
}

/** The client and bucket for wherever an object lives. */
async function locationClient(orgId: string, location: MediaObject['location']): Promise<{ client: import('./net/s3-batch').BatchDeleteClient; bucket: string }> {
  if (location?.provider === 'legacy_r2') {
    const managed = await legacyPlatformStorage(location);
    return { client: managed.client, bucket: managed.bucket };
  }
  if (location) return { client: await storageClient(orgId, location), bucket: location.bucket };
  const managed = await managedStorage();
  if (!managed) throw new Error('Managed media storage is not configured');
  return { client: managed.client, bucket: managed.bucket };
}

/** Locations resolved and batch-deleted at once. */
const LOCATION_CONCURRENCY = 4;

/**
 * Remove the objects behind several media records at once: their keys are
 * grouped by location (client and bucket) and deleted in DeleteObjects
 * batches (lib/net/s3-batch.ts), never one request per object. A location
 * that cannot be reached fails every key in it, with the reason.
 *
 * A key that is already gone counts as deleted: these calls have to be
 * re-runnable, and R2 answers a missing key with success anyway.
 */
export async function deleteRecordsObjects(orgId: string, records: Media[], options: { claims?: Pick<Claims, 'private_keys'> } = {}): Promise<Map<string, MediaDeletionResult>> {
  const results = new Map<string, MediaDeletionResult>(records.map(media => [media.id, { deleted: 0, failed: [], kept: [] }]));
  const groups = new Map<string, { location: MediaObject['location']; keys: Map<string, Array<{ media: Media; object: MediaObject }>> }>();
  for (const media of records) {
    for (const object of mediaObjects(media)) {
      // Originals are content-addressed (`originals/<sha256>/<name>`): the same
      // file imported twice shares one object, which must outlive this record.
      const referencedBy = options.claims?.private_keys.get(object.key);
      if (referencedBy && referencedBy !== media.id) {
        results.get(media.id)!.kept.push({ key: object.key, source: object.source, referenced_by: referencedBy });
        continue;
      }
      const id = locationId(object.location);
      const group = groups.get(id) ?? { location: object.location, keys: new Map() };
      group.keys.set(object.key, [...group.keys.get(object.key) ?? [], { media, object }]);
      groups.set(id, group);
    }
  }
  const { deleteKeys } = await import('./net/s3-batch');
  await mapPublicationParts([...groups.values()], async group => {
    let outcome: { deleted: string[]; failed: Array<{ key: string; reason: string }> };
    try {
      const { client, bucket } = await locationClient(orgId, group.location);
      outcome = await deleteKeys(client, bucket, group.keys.keys());
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown error';
      outcome = { deleted: [], failed: [...group.keys.keys()].map(key => ({ key, reason })) };
    }
    const failed = new Map(outcome.failed.map(failure => [failure.key, failure.reason]));
    const deleted = new Set(outcome.deleted);
    for (const [key, owners] of group.keys) {
      for (const { media, object } of owners) {
        const result = results.get(media.id)!;
        if (deleted.has(key) && !failed.has(key)) result.deleted += 1;
        else result.failed.push({ key, source: object.source, reason: failed.get(key) ?? 'Storage did not confirm the deletion.' });
      }
    }
  }, LOCATION_CONCURRENCY);
  return results;
}

/** Remove the objects behind one media record (deleteRecordsObjects for one record). */
export async function deleteMediaObjects(orgId: string, media: Media, options: { claims?: Pick<Claims, 'private_keys'> } = {}): Promise<MediaDeletionResult> {
  return (await deleteRecordsObjects(orgId, [media], options)).get(media.id)!;
}

/** The copies to look for of one media identity: its published bases and its prepared variants. */
function identitySubject(identity: MediaIdentity, scope: CopyScope): CopySubject {
  const subject = emptySubject(identity.id);
  for (const base of [...identityBases(identity, scope), ...staticCopyBases(identity, scope)]) subject.bases.add(base);
  if (identity.sha256 && /^[a-f0-9]{64}$/.test(identity.sha256) && identity.storage?.provider === 'organization_r2') subject.prepared_shas.add(identity.sha256);
  return subject;
}

const forMedia = (result: CopyRemovalResult, mediaId: string) => ({
  failed: result.objects.some(object => object.media_id === mediaId && object.status === 'failed') || result.errors.some(error => error.media_id === mediaId),
  unrecognized: result.objects.some(object => object.media_id === mediaId && object.status === 'unrecognized'),
  failedKeys: result.objects.filter(object => object.media_id === mediaId && object.status === 'failed').map(object => ({ bucket: object.bucket, key: object.key })),
  urls: [...new Set(result.objects.filter(object => object.media_id === mediaId && object.status === 'removed').flatMap(object => object.urls ?? []))],
});

/** Counts only, besides the pending keys: the tombstone stays small. */
function resultCounts(result: CopyRemovalResult, privateObjects?: MediaDeletionResult) {
  const count = (bucket: 'public' | 'private', status: string) => result.objects.filter(object => object.bucket === bucket && object.status === status).length;
  return { public_removed: count('public', 'removed'), public_failed: count('public', 'failed') + result.errors.length, public_protected: count('public', 'protected'),
    public_unrecognized: count('public', 'unrecognized'),
    prepared_removed: count('private', 'removed'), prepared_failed: count('private', 'failed'), purge_pending: result.cache.pending_urls.length,
    ...(privateObjects ? { private_deleted: privateObjects.deleted, private_failed: privateObjects.failed.length, private_kept: privateObjects.kept.length } : {}) };
}

function mergeKeys(...lists: Array<PendingKey[] | undefined>): PendingKey[] {
  const out = new Map<string, PendingKey>();
  for (const list of lists) for (const entry of list ?? []) out.set(`${entry.bucket}:${entry.key}`, entry);
  return [...out.values()].slice(0, MAX_PENDING_KEYS);
}

/**
 * The tombstone as a run plans it, written BEFORE anything is deleted: every
 * URL it will purge is `unpurged` and every object it will remove is
 * `pending`, so a run that dies after deleting and before purging leaves a
 * record whose retry purges and removes exactly the rest.
 */
async function planTombstone(orgId: string, siteId: string, tombstone: MediaRemovalRecord, plan: Awaited<ReturnType<typeof findCopies>>, fresh = false): Promise<MediaRemovalRecord> {
  const planned: MediaRemovalRecord = { ...tombstone, state: 'pending', updated_at: new Date().toISOString(),
    unpurged_urls: [...new Set([...tombstone.unpurged_urls, ...plannedUrls(plan, tombstone.media_id)])],
    pending_keys: mergeKeys(tombstone.pending_keys, plannedKeys(plan, tombstone.media_id)) };
  await writeTombstone(orgId, siteId, planned, fresh);
  return planned;
}

/**
 * A new tombstone is written whole. An existing one only gets its cleanup
 * fields, so a retry never undoes forwarding or usages set on it meanwhile
 * (POST …/media/{id}/forward).
 */
async function writeTombstone(orgId: string, siteId: string, next: MediaRemovalRecord, fresh: boolean) {
  const store = getStore(), path = mediaRemovalPath(orgId, siteId, next.media_id);
  if (fresh || !await store.getDoc(path)) { await store.setDoc(path, next); return; }
  const { state, updated_at, unpurged_urls, pending_keys, attempts, last_result } = next;
  await store.updateDoc(path, JSON.parse(JSON.stringify({ state, updated_at, unpurged_urls, pending_keys, attempts, last_result })));
}

/** Shrink a planned tombstone to what is really left after the run. */
async function updateTombstone(orgId: string, siteId: string, tombstone: MediaRemovalRecord, result: CopyRemovalResult, privateObjects?: MediaDeletionResult): Promise<MediaRemovalRecord> {
  const own = forMedia(result, tombstone.media_id);
  const pending = new Set(result.cache.pending_urls);
  // URLs left unpurged earlier (or planned by this run) stay until a purge of them succeeds.
  const unpurged = [...new Set([...tombstone.unpurged_urls, ...own.urls])].filter(url => pending.has(url));
  // Keys this run planned and removed are done; keys it could not remove stay for the retry.
  const pendingKeys = mergeKeys(own.failedKeys);
  const complete = !own.failed && !own.unrecognized && !unpurged.length && !(privateObjects?.failed.length);
  const next: MediaRemovalRecord = { ...tombstone, state: complete ? 'complete' : 'pending', updated_at: new Date().toISOString(),
    attempts: tombstone.attempts + 1, unpurged_urls: unpurged, pending_keys: pendingKeys, last_result: resultCounts(result, privateObjects) };
  await writeTombstone(orgId, siteId, next, false);
  return next;
}

/**
 * Why a removal is not complete. `complete: true` (HTTP 200) means every
 * requested media id and URL was found, every copy was removed and its cache
 * purged; anything else answers 207 with these codes.
 */
export type IncompleteReason =
  | 'media_not_found' | 'media_refused' | 'url_refused' | 'url_absent'
  | 'lookup_failed' | 'objects_failed' | 'objects_protected' | 'objects_unrecognized' | 'private_failed'
  | 'purge_unavailable' | 'purge_failed' | 'publications_unreadable' | 'publications_remaining';

function copyIncompleteReasons(result: CopyRemovalResult, dryRun: boolean, privateResults: MediaDeletionResult[]): Set<IncompleteReason> {
  const reasons = new Set<IncompleteReason>();
  if (result.errors.length) reasons.add('lookup_failed');
  if (result.objects.some(object => object.status === 'failed')) reasons.add('objects_failed');
  if (result.objects.some(object => object.status === 'protected') || privateResults.some(entry => entry.kept.length)) reasons.add('objects_protected');
  if (result.objects.some(object => object.status === 'unrecognized')) reasons.add('objects_unrecognized');
  if (privateResults.some(entry => entry.failed.length)) reasons.add('private_failed');
  if (!dryRun && result.cache.unavailable.length) reasons.add('purge_unavailable');
  if (!dryRun && result.cache.failed.length) reasons.add('purge_failed');
  return reasons;
}

function protectedWarning(result: CopyRemovalResult): string | null {
  const owners = [...new Set(result.objects.filter(object => object.status === 'protected' && object.referenced_by).map(object => object.referenced_by!))];
  if (!owners.length) return null;
  return `${result.objects.filter(object => object.status === 'protected').length} copy(ies) were kept because another media record still uses the same file: ${owners.join(', ')}. They stay public until that record is deleted with delete_media too.`;
}

/** The removal already happened; a failed reference check must not turn it into an error. */
async function referencesOrNote(orgId: string, siteId: string, input: { urls: string[]; mediaIds: string[] }) {
  try { return await findMediaReferences(orgId, siteId, input); }
  catch (error) {
    console.error(`[media-deletion] reference check failed site=${siteId}: ${error instanceof Error ? error.message : 'unknown'}`);
    return { redirects: [], content: [], content_total: 0, unavailable: 'The check for redirects and content that still reference this media failed; review them with list_redirects and search.' };
  }
}

export interface MediaItemDeletion {
  status: 200 | 207;
  body: Record<string, unknown>;
}

/**
 * Delete one media item and everything it left behind: its private objects,
 * its prepared variants, every published copy in the public bucket, and the
 * Cloudflare cache for each URL those copies were served at.
 *
 * The copies are listed first, then a tombstone that already names every URL
 * to purge and every object to remove replaces the record, which is deleted
 * before the cleanup runs, so it is gone whatever storage says. What could not
 * be removed — an object, a key that is not a recognized copy, or a cache
 * purge the connection is not allowed to make — keeps the tombstone
 * `pending`, is reported here (HTTP 207, `complete: false`), and is retried by
 * `remove_published_media_copies` with the same media id. Objects another
 * existing record still points at stay (also 207: the file stays public).
 */
/**
 * `forward` and `usages` (POST …/media/{id}/delete, lib/media/forwarding.ts)
 * keep the tombstone pointing elsewhere: usages show another file or address
 * from now on (preview) and in every publication; forwarding redirects the old
 * public addresses from the next publication. Both are recorded before
 * anything is removed, so a publication started right after the response
 * applies them.
 */
export async function deleteMediaItem(orgId: string, siteId: string, mediaId: string, options: { actor?: string | null } & Partial<MediaDeleteOptions> = {}): Promise<MediaItemDeletion | null> {
  if (!await getStore().getDoc(`${paths.media(orgId, siteId)}/${mediaId}`)) return null;
  return withMediaFileOperation(orgId, siteId, mediaId, () => deleteMediaItemLocked(orgId, siteId, mediaId, options));
}
async function deleteMediaItemLocked(orgId: string, siteId: string, mediaId: string, options: { actor?: string | null } & Partial<MediaDeleteOptions>): Promise<MediaItemDeletion | null> {
  const pointers: MediaDeleteOptions = { forward: options.forward ?? null, usages: options.usages ?? null };
  const store = getStore();
  const docPath = `${paths.media(orgId, siteId)}/${mediaId}`;
  const media = await store.getDoc<Media>(docPath);
  if (!media) return null;
  const record: Media = { ...media, id: mediaId };
  const [scope, records] = await Promise.all([copyScope(orgId, siteId), store.listDocs<Media>(paths.media(orgId, siteId))]);
  if (records.some(item => item.replacement_media_id === mediaId)) throw new ConnectionError('This file is a replacement for another library item. Clear or change those replacements before deleting it.', 409, 'media_replacement_in_use');
  await assertNoDanglingPointers(orgId, siteId, mediaId, pointers);
  validateDeleteTargets(mediaId, pointers, records);
  const claims = existingClaims(records, scope, new Set([mediaId]));
  const identity = mediaIdentity(record);
  const plan = await findCopies(orgId, siteId, { scope, subjects: [identitySubject(identity, scope)], claims });
  const now = new Date().toISOString();
  const tombstone = await planTombstone(orgId, siteId, { media_id: mediaId, state: 'pending', identity, created_at: now, updated_at: now,
    attempts: 0, unpurged_urls: [], deleted_by: options.actor ?? null, deleted_at: now, ...pointerFields(pointers, now) }, plan, true);
  await invalidateMediaDeliveryReceipts(orgId, scope.prefix);
  await store.deleteDoc(docPath);

  const privateObjects = await deleteMediaObjects(orgId, record, { claims });
  const copies = await applyCopyRemoval(orgId, siteId, plan, { dryRun: false });
  await invalidateReceiptsAfterRemoval(orgId, scope.prefix);
  const saved = await updateTombstone(orgId, siteId, tombstone, copies, privateObjects);
  const references = await referencesOrNote(orgId, siteId, { urls: [...identityUrls(identity), ...copies.urls], mediaIds: [mediaId] });
  const publicCopies = publicCopiesSummary(copies);
  const reasons = copyIncompleteReasons(copies, false, [privateObjects]);
  const complete = saved.state === 'complete' && reasons.size === 0;
  // Content that uses the file is handled by usages, or keeps the forwarded old address: no removal is asked of anyone.
  const pointed = pointers.usages || pointers.forward;
  const warnings = [...referenceWarnings(pointed ? { ...references, content: [], content_total: 0 } : references, publicCopies.removed.length), ...('unavailable' in references ? [references.unavailable] : []), ...copies.cache.unavailable.map(entry => entry.message)];
  for (const note of [unrecognizedWarning(copies), protectedWarning(copies)]) if (note) warnings.push(note);
  if (saved.state === 'pending') warnings.push(`Some copies of this media were not removed${saved.unpurged_urls.length ? ' or their cache was not purged' : ''}. The record is deleted; run remove_published_media_copies with media_ids ["${mediaId}"] to retry exactly what is left.`);
  const pointing = pointed ? await pointerReport(orgId, siteId, record, scope, pointers, 'content_total' in references ? references.content_total : 0, warnings) : {};
  return {
    status: complete ? 200 : 207,
    body: {
      ok: true, media_id: mediaId, complete, incomplete_reasons: [...reasons], objects_deleted: privateObjects.deleted,
      private_objects: { deleted: privateObjects.deleted, failed: privateObjects.failed, kept: privateObjects.kept },
      protection: {
        reason: reasons.has('objects_protected') ? 'referenced_by_other_media' : null,
        referenced_by_media_ids: [...new Set([...copies.objects.filter(object => object.status === 'protected').map(object => object.referenced_by), ...privateObjects.kept.map(object => object.referenced_by)].filter(Boolean))],
        public_urls_retained: [...new Set(copies.objects.filter(object => object.status === 'protected' && object.bucket === 'public').flatMap(object => object.urls ?? []))],
        next_step: reasons.has('objects_protected') ? 'These files belong to another media record too. Keep that record to keep its files public. After deleting the remaining record, retry remove_published_media_copies with this deleted media id.' : null,
      },
      private_copies: privateCopiesSummary(copies),
      public_copies: publicCopies,
      removal: { state: saved.state, unpurged_urls: saved.unpurged_urls },
      references, warnings, ...pointing,
    },
  };
}

/** What a delete pointed elsewhere: the `usages` and `forward` of the response, and warnings for what cannot be forwarded. */
export async function pointerReport(orgId: string, siteId: string, record: Media, scope: CopyScope, pointers: MediaDeleteOptions, used: number, warnings: string[]) {
  const out: Record<string, unknown> = {};
  if (pointers.usages) out.usages = { ...pointers.usages, content_total: used, applies: 'preview_now_and_every_publication', saved_content_changed: false, preserves_alt_text: true };
  else if (pointers.forward && used) warnings.push(`${used} page(s), partial(s), menus or settings still use this file and were left alone. From the next publication they use its old address, which forwards to the chosen address where it can be redirected.`);
  if (!pointers.forward) return out;
  let domains: Awaited<ReturnType<typeof getSiteDomains>> | null = null;
  try { domains = await getSiteDomains(orgId, siteId); } catch (error) { logSkipped('media-deletion/pointerReport/getSiteDomains', error); /* Addresses on the website host are then not listed. */ }
  const websiteHosts = new Set([domains?.desired?.website_host, domains?.active?.website_host, ...(domains?.media_aliases ?? []).map(alias => alias.website_host)].filter((host): host is string => !!host));
  const sources = forwardSources(mediaIdentity(record), scope, websiteHosts);
  const access = sources.media.length ? await import('./publishing/hosting-groups').then(({ siteHostingGroup }) => siteHostingGroup(orgId, siteId)).then(group => import('./publishing/cloudflare-capabilities')
    .then(({ cloudflareCapabilityAccess }) => cloudflareCapabilityAccess(orgId, group.id, 'bulk_redirects'))).catch(fallBack('media-deletion/pointerReport/then', 'unknown' as const)) : 'unknown';
  out.forward = { ...pointers.forward, applies_from: 'next_publication', status_code: 301,
    addresses: { website: sources.website.map(url => url.href), media_hosts: sources.media.map(url => url.href) },
    media_hosts_need: sources.media.length ? 'bulk_redirects' : null };
  if (sources.media.length && access === 'missing') {
    warnings.push(`${sources.media.length} old address(es) of this file are on a media host (${[...new Set(sources.media.map(url => url.hostname))].join(', ')}). They forward only through Cloudflare Bulk Redirects, which the hosting account's connection does not allow yet: approve Bulk Redirect access in Publishing → Cloudflare before publishing, or they answer 404.`);
  }
  return out;
}

export interface SiteMediaPurgeResult {
  /** Records handled by this call (at most the batch size). */
  records: number;
  /** Records the site had when this call started. */
  records_total: number;
  objects_deleted: number;
  records_removed: number;
  /** Records deliberately kept because their objects could not be removed. */
  records_retained: number;
  /** Records after this batch, not handled yet: call again (with `after: next`) to continue. */
  remaining: number;
  /** The last record id handled when records remain; pass it as `after` to move past records that keep failing. */
  next: string | null;
  /** True when nothing is left: no failure, no unrecognized key, no pending cache purge, no remaining record. */
  complete: boolean;
  failed: Array<{ media_id: string; key: string; source: MediaObject['source'] | 'public_copy'; reason: string }>;
  /** Published copies in the public bucket and the cache purge of their URLs. */
  public_copies: ReturnType<typeof publicCopiesSummary>;
  warnings: string[];
}

/**
 * Records one purge call handles. Deletes are batched (DeleteObjects, 1000
 * keys per request, per bucket), so what a record costs is its listings:
 * about one per published name on each media host key, one more for its
 * website-host copies, and three for its prepared variants, at most six in
 * flight. At 50 records that is about 300–400 storage requests, a few cache
 * purges and one datastore delete per record — under half of a Worker's
 * 1000-subrequest budget, and a few seconds of wall time
 * (media-deletion-batching.test.ts counts them).
 */
export const SITE_MEDIA_PURGE_BATCH = 50;

export function validPurgeCursor(value: unknown): value is string {
  return typeof value === 'string' && validMediaId(value);
}

/**
 * Remove every media object a site owns, then the records that pointed at them.
 *
 * Objects first, record second, and the record is kept when any of its objects
 * survive. That is the opposite of the single-item route's old trade-off, and
 * deliberately so: there, a user wanted the name freed and an orphan was an
 * acceptable price. Here the record is the only remaining index of those
 * bytes, so dropping it while the bytes survive converts a retryable failure
 * into storage nobody can find, bill correctly, or clean up.
 *
 * Published copies count as the record's objects: a record whose copies could
 * not be removed is kept too. Every record goes, so no record protects another.
 *
 * Re-runnable by construction — a second call retries exactly the records
 * whose objects did not go.
 *
 * `limit` bounds the records one call handles, in id order (the routes pass
 * SITE_MEDIA_PURGE_BATCH); `remaining` > 0 means call again. Removed records
 * are gone, so the next call continues with the rest; `after` (the previous
 * `next`) moves past records that keep failing. Unrecognized keys under a
 * record's published name are reported, never removed, and do not keep the
 * record (the site is being retired; the report is the review list).
 */
export async function purgeSiteMedia(orgId: string, siteId: string, options: { limit?: number; after?: string | null } = {}): Promise<SiteMediaPurgeResult> {
  const store = getStore();
  const all = (await store.listDocs<Media>(paths.media(orgId, siteId))).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const after = options.after ?? null;
  const start = after === null ? 0 : (() => { const index = all.findIndex(media => media.id > after); return index < 0 ? all.length : index; })();
  const limit = Math.max(1, options.limit ?? Number.POSITIVE_INFINITY);
  const records = all.slice(start, start + limit);
  const remaining = all.length - start - records.length;
  const scope = await copyScope(orgId, siteId);
  const noClaims = existingClaims([], scope, new Set());
  const failedPrivate = new Map<string, MediaDeletionResult['failed']>();
  let objectsDeleted = 0;
  await invalidateMediaDeliveryReceipts(orgId, scope.prefix);
  // Every record of the batch in one go: grouped per storage location, batch-deleted.
  for (const [mediaId, outcome] of await deleteRecordsObjects(orgId, records)) {
    objectsDeleted += outcome.deleted;
    if (outcome.failed.length > 0) failedPrivate.set(mediaId, outcome.failed);
  }
  // The site is archived and all of its media goes, so the cache is purged per media host by the site's prefix.
  const copies = await removeCopies(orgId, siteId, { scope, subjects: records.map(media => identitySubject(mediaIdentity(media), scope)), claims: noClaims, dryRun: false, siteScope: scope });
  await invalidateReceiptsAfterRemoval(orgId, scope.prefix);
  const warnings = [...copies.cache.unavailable.map(entry => entry.message)];
  const stray = unrecognizedWarning(copies);
  if (stray) warnings.push(stray);
  if (remaining > 0) warnings.push(`${remaining} more media record(s) were not handled in this call (at most ${records.length} per call). Call again to continue.`);
  const result: SiteMediaPurgeResult = {
    records: records.length,
    records_total: all.length,
    objects_deleted: objectsDeleted,
    records_removed: 0,
    records_retained: 0,
    remaining,
    next: remaining > 0 && records.length ? records[records.length - 1]!.id : null,
    complete: false,
    failed: [],
    public_copies: publicCopiesSummary(copies),
    warnings,
  };
  for (const media of records) {
    const privateFailures = failedPrivate.get(media.id) ?? [];
    const publicFailures = [...copies.objects.filter(object => object.media_id === media.id && object.status === 'failed').map(object => ({ key: object.key, reason: object.reason ?? 'Unknown error' })),
      ...copies.errors.filter(error => error.media_id === media.id).map(error => ({ key: error.key, reason: error.reason }))];
    if (privateFailures.length || publicFailures.length) {
      result.records_retained += 1;
      for (const failure of privateFailures) result.failed.push({ media_id: media.id, ...failure });
      for (const failure of publicFailures) result.failed.push({ media_id: media.id, source: 'public_copy', ...failure });
      continue;
    }
    await store.deleteDoc(`${paths.media(orgId, siteId)}/${media.id}`);
    result.records_removed += 1;
  }
  // Records before `after` were skipped, not handled: any that still exist keep the purge incomplete.
  result.complete = start === 0 && remaining === 0 && result.failed.length === 0 && !removalIncomplete(copies);
  return result;
}

export interface PublishedCopyRemovalInput {
  media_ids?: unknown;
  urls?: unknown;
  dry_run?: unknown;
  scan_publications?: unknown;
  publications_after?: unknown;
  purge_prefixes?: unknown;
}

const MAX_REMOVAL_MEDIA_IDS = 100;
const MAX_REMOVAL_URLS = 500;

const URL_REFUSALS: Record<UrlRefusal | 'not_a_media_copy', string> = {
  invalid_url: 'Not an absolute http(s) URL without credentials, port, query or fragment.',
  foreign_host: 'The host is not one of this site\'s media hosts.',
  website_host: 'This host serves media from the website deployment, not from the public bucket; the next publication removes it.',
  unsafe_path: 'The path is not a valid media path.',
  foreign_prefix: 'The path is outside this site\'s media prefix.',
  reserved_path: 'The path is not a media copy (live files, publication markers and preparations are never removed here).',
  not_a_media_copy: 'The file name is not a published media copy of this site.',
};

/**
 * Remove published copies of media that is already deleted, by media id
 * and/or exact public URL: the API and MCP door for cleanup that the delete
 * of a record did not do (records deleted before deletion removed copies), or
 * could not finish (a tombstone left `pending`).
 *
 * Copies are found from the tombstones of deleted records and from the media
 * manifests of this site's publications, read PUBLICATION_SCAN_BATCH
 * snapshots per call (`publications.next` continues with
 * `publications_after`). A URL must be on one of this site's media hosts,
 * under its media prefix, and be a media copy (or a key listed under a base of
 * a media id in the same call, which is how an `unrecognized` key is removed
 * after review). Nothing an existing media record still claims is touched —
 * refer to it with delete_media instead; copies used only by publications are
 * removed, which is the point. `dry_run` lists exactly what would be removed.
 *
 * Before anything is deleted, each media id's tombstone is written with every
 * URL to purge and every object to remove; it shrinks after the run. A run
 * that dies mid-way therefore leaves a record a retry finishes.
 *
 * `complete` (HTTP 200) only when every requested media id and URL was found,
 * every copy was removed and its cache purged, and every publication was read;
 * otherwise 207 with `incomplete_reasons`. Calling again with the same input
 * retries what is left.
 */
export async function removePublishedMediaCopies(orgId: string, siteId: string, input: PublishedCopyRemovalInput, options: { actor?: string | null } = {}): Promise<MediaItemDeletion> {
  const ids = input.media_ids === undefined ? [] : input.media_ids;
  const urls = input.urls === undefined ? [] : input.urls;
  if (!Array.isArray(ids) || !ids.every(validMediaId) || ids.length > MAX_REMOVAL_MEDIA_IDS) throw new ConnectionError(`media_ids must be an array of at most ${MAX_REMOVAL_MEDIA_IDS} media ids.`, 400, 'invalid_media_ids');
  if (!Array.isArray(urls) || !urls.every(url => typeof url === 'string' && url.length <= 2048) || urls.length > MAX_REMOVAL_URLS) throw new ConnectionError(`urls must be an array of at most ${MAX_REMOVAL_URLS} absolute URLs.`, 400, 'invalid_urls');
  if (!ids.length && !urls.length) throw new ConnectionError('Name the deleted media: media_ids, urls, or both.', 400, 'removal_target_required');
  if (input.dry_run !== undefined && typeof input.dry_run !== 'boolean') throw new ConnectionError('dry_run must be true or false.', 400);
  if (input.scan_publications !== undefined && typeof input.scan_publications !== 'boolean') throw new ConnectionError('scan_publications must be true or false.', 400);
  if (input.purge_prefixes !== undefined && typeof input.purge_prefixes !== 'boolean') throw new ConnectionError('purge_prefixes must be true or false.', 400);
  if (input.publications_after !== undefined && input.publications_after !== null && !validScanCursor(input.publications_after)) {
    throw new ConnectionError('publications_after must be the publications.next value of a previous call.', 400, 'invalid_publications_cursor');
  }
  const dryRun = input.dry_run === true;
  const store = getStore();
  const [scope, records] = await Promise.all([copyScope(orgId, siteId), store.listDocs<Media>(paths.media(orgId, siteId))]);
  const existing = new Set(records.map(record => record.id));
  const mediaReport: Array<{ media_id: string; status: 'found' | 'not_found' | 'refused'; found_in?: string[]; code?: string; message?: string; state?: string }> = [];
  const deleted = [...new Set(ids as string[])].filter(id => {
    if (!existing.has(id)) return true;
    mediaReport.push({ media_id: id, status: 'refused', code: 'media_exists', message: 'This media record still exists. Delete it with delete_media, which removes its copies too.' });
    return false;
  });
  const tombstones = new Map<string, MediaRemovalRecord>();
  for (const id of deleted) {
    const tombstone = await store.getDoc<MediaRemovalRecord>(mediaRemovalPath(orgId, siteId, id));
    if (tombstone) tombstones.set(id, tombstone);
  }
  const scan = input.scan_publications === false
    ? { hits: new Map(), scanned: 0, unreadable: 0, remaining: 0, next: null }
    : await scanPublicationMedia(orgId, siteId, new Set(deleted), scope, { after: (input.publications_after as string | null | undefined) ?? null });
  // Every existing record is protected; none is being removed here. Claimed after
  // the scan, which may add media hosts the records' addresses are on.
  const claims = existingClaims(records, scope, new Set());

  const subjects: CopySubject[] = [];
  const knownBases = new Set<string>();
  const identities = new Map<string, MediaIdentity>();
  for (const id of deleted) {
    const tombstone = tombstones.get(id);
    const hits = scan.hits.get(id) ?? [];
    const subject = tombstone ? identitySubject(tombstone.identity, scope) : emptySubject(id);
    // Objects a previous run planned and did not confirm, looked up exactly.
    for (const pending of tombstone?.pending_keys ?? []) (pending.bucket === 'public' ? subject.public_keys : subject.private_keys).add(pending.key);
    const aliases = new Set<string>(tombstone ? identityUrls(tombstone.identity) : []);
    let sha256 = tombstone?.identity.sha256;
    for (const hit of hits) {
      for (const key of hit.public_keys) subject.bases.add(splitCopyKey(key).base);
      for (const url of hit.urls) aliases.add(url);
      if (hit.source_key) subject.private_keys.add(hit.source_key);
      if (hit.sha256) { subject.prepared_shas.add(hit.sha256); sha256 ??= hit.sha256; }
    }
    for (const base of subject.bases) knownBases.add(base);
    const foundIn = [...(tombstone ? ['tombstone'] : []), ...(hits.length ? ['publications'] : [])];
    mediaReport.push({ media_id: id, status: foundIn.length ? 'found' : 'not_found', found_in: foundIn,
      ...(foundIn.length ? {} : { message: scan.remaining
        ? 'No tombstone and none of the publications read so far lists this media id. Call again with publications_after set to publications.next to read older publications.'
        : 'No tombstone and no publication of this site lists this media id. Remove its copies by URL.' }) });
    if (!foundIn.length) continue;
    subjects.push(subject);
    identities.set(id, tombstone?.identity ?? { id, ...(sha256 ? { sha256 } : {}), source_aliases: [...aliases] });
  }

  const urlReport: Array<{ url: string; status: string; key?: string; code?: string; message?: string; referenced_by?: string }> = [];
  const urlSubject = emptySubject(null);
  const explicit = new Map<string, string>();
  for (const url of [...new Set(urls as string[])]) {
    const mapped = keyForUrl(url, scope);
    if ('refused' in mapped) { urlReport.push({ url, status: 'refused', code: mapped.refused, message: URL_REFUSALS[mapped.refused] }); continue; }
    const base = splitCopyKey(mapped.key).base;
    // A key listed under a known base (an `unrecognized` key a person reviewed) may be named explicitly.
    const underKnownBase = [...knownBases].some(known => mapped.key.startsWith(known));
    if (!underKnownBase && !/^[a-f0-9]{16}-[A-Za-z0-9._-]+$/.test(base.split('/').pop() ?? '')) {
      urlReport.push({ url, status: 'refused', key: mapped.key, code: 'not_a_media_copy', message: URL_REFUSALS.not_a_media_copy });
      continue;
    }
    explicit.set(url, mapped.key);
    urlSubject.public_keys.add(mapped.key);
  }
  if (urlSubject.public_keys.size) subjects.push(urlSubject);

  const claimedUrl = (key: string) => claims.bases.get(splitCopyKey(key).base);
  // Explicit URLs are purged on every media host whether or not the object is still there,
  // so a retry clears the cache everywhere after an earlier run removed the object.
  const alwaysPurge = [...[...explicit].filter(([, key]) => !claimedUrl(key)).flatMap(([url, key]) => [url, ...urlsForKey(key, scope)]),
    ...[...tombstones.values()].flatMap(tombstone => tombstone.unpurged_urls)];
  const plan = await findCopies(orgId, siteId, { scope, subjects, claims, purgePrefixes: input.purge_prefixes === true });

  // Record the plan before deleting anything (also for ids found only through publications).
  const planned = new Map<string, MediaRemovalRecord>();
  if (!dryRun) {
    for (const [id, identity] of identities) {
      const now = new Date().toISOString();
      const base: MediaRemovalRecord = tombstones.get(id) ?? { media_id: id, state: 'pending', identity, created_at: now, updated_at: now, attempts: 0, unpurged_urls: [], deleted_by: options.actor ?? null };
      planned.set(id, await planTombstone(orgId, siteId, base, plan));
    }
  }
  if (!dryRun) await invalidateMediaDeliveryReceipts(orgId, scope.prefix);
  const copies = await applyCopyRemoval(orgId, siteId, plan, { dryRun, alwaysPurge });

  // Private objects a tombstone still points at (the record's own storage keys).
  const privateObjects: Record<string, MediaDeletionResult | { would_remove: string[] }> = {};
  for (const [id, tombstone] of tombstones) {
    privateObjects[id] = dryRun ? { would_remove: mediaObjects(tombstone.identity as Media).filter(object => !claims.private_keys.has(object.key)).map(object => object.key) }
      : await deleteMediaObjects(orgId, tombstone.identity as Media, { claims });
  }
  if (!dryRun) await invalidateReceiptsAfterRemoval(orgId, scope.prefix);

  for (const [url, key] of explicit) {
    const object = copies.objects.find(candidate => candidate.bucket === 'public' && candidate.key === key);
    const failure = copies.errors.find(error => error.key === key);
    urlReport.push({ url, key, status: failure ? 'failed' : object ? object.status : 'absent',
      ...(object?.referenced_by ? { referenced_by: object.referenced_by, message: 'An existing media record still uses this file; it was kept.' } : {}),
      ...(object?.reason || failure ? { message: object?.reason ?? failure!.reason } : {}),
      ...(!failure && !object ? { message: 'No object at this address now (already removed, or never there). Its cache was purged anyway; check the address if you expected a file.' } : {}) });
  }
  if (!dryRun) {
    for (const [id, tombstone] of planned) {
      const privateResult = privateObjects[id];
      const saved = await updateTombstone(orgId, siteId, tombstone, copies, privateResult && 'deleted' in privateResult ? privateResult : undefined);
      const entry = mediaReport.find(item => item.media_id === id);
      if (entry) entry.state = saved.state;
    }
  }

  const referenceUrls = [...copies.urls, ...explicit.keys(), ...[...identities.values()].flatMap(identityUrls)];
  const references = await referencesOrNote(orgId, siteId, { urls: referenceUrls, mediaIds: deleted });
  const publicCopies = publicCopiesSummary(copies, dryRun);
  const touched = dryRun ? publicCopies.would_remove!.length : publicCopies.removed.length;
  const warnings = [...referenceWarnings(references, touched, dryRun), ...('unavailable' in references ? [references.unavailable] : []), ...copies.cache.unavailable.map(entry => entry.message)];
  for (const note of [unrecognizedWarning(copies), protectedWarning(copies)]) if (note) warnings.push(note);
  if (scan.unreadable) warnings.push(`${scan.unreadable} publication snapshot(s) could not be read; copies only they listed were not found. Name those copies by URL.`);
  if (scan.remaining) warnings.push(`${scan.remaining} older publication(s) were not read yet (at most ${scan.scanned + scan.unreadable} per call). Call again with the same media_ids and publications_after: "${scan.next}" to continue.`);
  const prefixFallback = copies.cache.prefixes.filter(entry => entry.method !== 'prefix');
  if (prefixFallback.length) warnings.push(`The cache could not be purged by prefix for ${prefixFallback.map(entry => `${entry.host} (${entry.reason ?? entry.method})`).join(', ')}; every known URL was purged file by file instead.`);

  const privateResults = Object.values(privateObjects).filter((result): result is MediaDeletionResult => 'deleted' in result);
  const reasons = copyIncompleteReasons(copies, dryRun, privateResults);
  if (mediaReport.some(item => item.status === 'not_found')) reasons.add('media_not_found');
  if (mediaReport.some(item => item.status === 'refused')) reasons.add('media_refused');
  if (urlReport.some(item => item.status === 'refused')) reasons.add('url_refused');
  if (urlReport.some(item => item.status === 'absent')) reasons.add('url_absent');
  if (scan.unreadable) reasons.add('publications_unreadable');
  if (scan.remaining) reasons.add('publications_remaining');
  const complete = reasons.size === 0;
  return {
    status: complete ? 200 : 207,
    body: {
      dry_run: dryRun, complete, incomplete_reasons: [...reasons], media_prefix: scope.prefix, media_hosts: [...scope.hosts.keys()],
      publications: { scanned: scan.scanned, unreadable: scan.unreadable, remaining: scan.remaining, next: scan.next },
      media: mediaReport, urls: urlReport, objects: copies.objects,
      public_copies: publicCopies, private_copies: privateCopiesSummary(copies, dryRun), private_objects: privateObjects,
      cache: copies.cache, references, warnings,
    },
  };
}
