// Copying a transferred site's files into the target Organization's storage.
//
// Files uploaded while an Organization had its own R2 storage connected live
// in that Organization's private bucket, mostly beneath the site's own prefix
// (`private/media/{media_id}/…`: originals, prepared variants and fonts). The
// prefix belongs to the site, not the Organization (lib/media-keys.ts), so the
// copy keeps every key; only the bucket changes. Files in platform storage
// (`draft_r2`) or in the datastore need no copy.
//
// The sources are every bucket a record of the site names (media-sources.ts,
// found after the freeze). Per source: everything under the prefix, then every
// file a record names outside it; then the records are pointed at the target
// bucket. Each copied file is recorded with the sha256 of the bytes sent
// (`site_transfers/{id}/copied_objects`), which the verification compares
// with the backup's sha256 of the same file. A file already recorded is not
// copied again, so a call that stops part-way (a byte budget per call, a lost
// lease) continues without counting twice.
//
// The source's objects stay where they are: the source's published deployment
// may still read them, and the upkeep deletes them after the verification.

import { createHash } from 'node:crypto';
import { paths, siteTransferPaths, type Media } from '@typeroll/shared';
import { getStore } from '../datastore';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3ServiceError, type S3Client } from '../net/s3';
import { connectionSummary, getConnection, ConnectionError } from '../publishing/connections';
import { storageClient } from '../publishing/media-storage';
import { SiteTransferError } from './core';
import { locationKey, privatePrefix, recordObjects, sameLocation, type BucketLocation } from './media-sources';

type Location = BucketLocation;

export interface MediaCopyState {
  /** `objects:<source>:<token>`, `outside:<collection>:<last id>`, `records:<last id>`, `fonts:`. */
  cursor: string | null;
}

export interface MediaCopyResult { done: boolean; cursor: string | null; objects: number; records: number; operations: number }

/** Bytes one call copies at most (at least one file); the next call continues. */
export const MEDIA_COPY_BYTES_PER_CALL = 256 * 1024 * 1024;

/** What one copied file was: the key, the size and the sha256 of the bytes sent to the target. */
export interface CopiedObject { key: string; source_bucket: string; target_bucket: string; size: number; sha256: string; copied_at: string }

/** Test seam: how one object travels between two buckets. Returns the sha256 and size of the bytes sent. */
export type ObjectCopier = (source: { client: S3Client; bucket: string }, target: { client: S3Client; bucket: string }, key: string, size: number) => Promise<{ sha256: string; size: number } | void>;

/** Read the source object and send it to the target, hashing the bytes as they pass. */
const streamCopy: ObjectCopier = async (source, target, key, size) => {
  const object = await source.client.send(new GetObjectCommand({ Bucket: source.bucket, Key: key }));
  if (!object.Body) throw new ConnectionError(`The file ${key} could not be read from the source storage.`, 503, 'media_source_unavailable');
  const hash = createHash('sha256');
  let bytes = 0;
  const reader = (object.Body as ReadableStream<Uint8Array>).getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) { controller.close(); return; }
      hash.update(value);
      bytes += value.byteLength;
      controller.enqueue(value);
    },
    async cancel(reason) { await reader.cancel(reason); },
  });
  await target.client.send(new PutObjectCommand({
    Bucket: target.bucket, Key: key, Body: body, ContentLength: object.ContentLength ?? size,
    ...(object.ContentType ? { ContentType: object.ContentType } : {}), CacheControl: object.CacheControl ?? 'private, no-store',
  }));
  return { sha256: hash.digest('hex'), size: bytes };
};
type ClientFactory = (orgId: string, location: Location) => Promise<S3Client>;
const organizationClient: ClientFactory = (orgId, location) => storageClient(orgId, { provider: 'organization_r2', ...location });
let copier: ObjectCopier = streamCopy;
let clients: ClientFactory = organizationClient;

export function _setMediaCopyForTests(overrides: { copier?: ObjectCopier; clients?: ClientFactory } | null): void {
  copier = overrides?.copier ?? streamCopy;
  clients = overrides?.clients ?? organizationClient;
}

/** The client factory in use (shared with the verification and reconciliation). */
export const mediaClient = (orgId: string, location: Location) => clients(orgId, location);

export async function organizationStorage(orgId: string): Promise<(Location & { revision: string }) | null> {
  const connection = await getConnection(orgId, 'cloudflare');
  if (!connectionSummary(connection).media_ready || !connection.cloudflare?.account_id || !connection.cloudflare.bucket) return null;
  return { account_id: connection.cloudflare.account_id, bucket: connection.cloudflare.bucket, revision: connection.revision };
}

const copiedPath = (transferId: string, key: string) => `${siteTransferPaths.copiedObjects(transferId)}/${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;

export async function readCopiedObject(transferId: string, key: string): Promise<CopiedObject | null> {
  return getStore().getDoc<CopiedObject>(copiedPath(transferId, key));
}

/** How many files are recorded as copied: the count of the copy, whatever slices ran again or were lost. */
export async function countCopiedObjects(transferId: string): Promise<number> {
  const store = getStore();
  let count = 0;
  let after: string | undefined;
  for (;;) {
    const page = await store.listDocs(siteTransferPaths.copiedObjects(transferId), { startAfterId: after, limit: 500 });
    count += page.length;
    if (page.length < 500) return count;
    after = page[page.length - 1]!.id;
  }
}

/** Forget that a file was copied, so the next copy sends it again (the verification found it wrong in the target). */
export async function forgetCopiedObject(transferId: string, key: string): Promise<void> {
  await getStore().deleteDoc(copiedPath(transferId, key));
}

/**
 * Copy one file unless it is recorded as copied already. Returns the bytes
 * copied (0 when skipped), or null when the source has no such file.
 */
export async function copyOneObject(input: { transferId: string; from: S3Client; to: S3Client; source: Location; target: Location; key: string; size: number | null }): Promise<number | null> {
  const recorded = await readCopiedObject(input.transferId, input.key);
  if (recorded && recorded.source_bucket === input.source.bucket && recorded.target_bucket === input.target.bucket && (input.size === null || recorded.size === input.size)) return 0;
  let size = input.size;
  if (size === null) {
    try { size = Number((await input.from.send(new HeadObjectCommand({ Bucket: input.source.bucket, Key: input.key })) as { ContentLength?: number }).ContentLength ?? 0); }
    catch (error) { if (error instanceof S3ServiceError && error.$metadata.httpStatusCode === 404) return null; throw error; }
  }
  const sent = await copier({ client: input.from, bucket: input.source.bucket }, { client: input.to, bucket: input.target.bucket }, input.key, size);
  if (!sent) throw new SiteTransferError(`The copy of ${input.key} reported no checksum.`, 503, 'media_copy_unverified', { retryable: true });
  const record: CopiedObject = { key: input.key, source_bucket: input.source.bucket, target_bucket: input.target.bucket, size: sent.size, sha256: sent.sha256, copied_at: new Date().toISOString() };
  await getStore().setDoc(copiedPath(input.transferId, input.key), record as unknown as Record<string, unknown>);
  return sent.size;
}

const inSources = (record: { storage?: { provider?: string; account_id?: string; bucket?: string } }, sources: Location[]) =>
  record.storage?.provider === 'organization_r2' && sources.some(source => sameLocation(source, record.storage as Location));

function unreachable(error: unknown): never {
  if (error instanceof ConnectionError) throw new SiteTransferError(`${error.message} The transfer continues once storage is reachable again.`, 503, error.code ?? 'media_storage_unavailable', { retryable: true });
  throw error;
}

/**
 * One bounded slice of the copy. `sources` are the buckets the records name
 * (found after the freeze); empty when no file needs a copy.
 */
export async function copySiteMedia(input: {
  transferId: string; fromOrg: string; toOrg: string; toSite: string; mediaId: string | null; sources: Location[]; state: MediaCopyState; budget: number;
  byteBudget?: number;
  /** Called after each file, so a long copy keeps its lease. */
  heartbeat?: () => Promise<void>;
}): Promise<MediaCopyResult> {
  const { fromOrg, toOrg, toSite } = input;
  const result: MediaCopyResult = { done: false, cursor: input.state.cursor, objects: 0, records: 0, operations: 0 };
  if (!input.sources.length) return { ...result, done: true, cursor: null };
  const target = await organizationStorage(toOrg);
  if (!target) throw new SiteTransferError('The target Organization\'s R2 storage is not connected, so the site\'s files cannot be copied. Connect it in Publishing, then continue the transfer.', 409, 'target_media_storage_required', { retryable: true });
  const sources = input.sources.filter(source => !sameLocation(source, target));
  const byteBudget = input.byteBudget ?? MEDIA_COPY_BYTES_PER_CALL;
  let bytes = 0;
  let cursor = result.cursor ?? (sources.length ? 'objects:0:' : 'records:');
  const to = await clients(toOrg, target).catch(unreachable);
  const sourceClients = new Map<string, S3Client>();
  const fromClient = async (location: Location) => {
    const key = locationKey(location);
    if (!sourceClients.has(key)) sourceClients.set(key, await clients(fromOrg, location).catch(unreachable));
    return sourceClients.get(key)!;
  };
  const copy = async (source: Location, key: string, size: number | null) => {
    const copied = await copyOneObject({ transferId: input.transferId, from: await fromClient(source), to, source, target, key, size });
    result.operations++;
    if (copied) { result.objects++; bytes += copied; }
    await input.heartbeat?.();
    return copied;
  };

  // Everything under the site's prefix, per source bucket.
  if (cursor.startsWith('objects:')) {
    if (!input.mediaId) throw new SiteTransferError('The site has files in its Organization\'s storage but no media prefix, so they cannot be located for the copy.', 409, 'media_prefix_missing');
    const [indexText, token] = cursor.slice(8).split(/:(.*)/s) as [string, string | undefined];
    const index = Number(indexText) || 0;
    const source = sources[index];
    if (!source) return { ...result, cursor: 'outside:media:' };
    const page = await (await fromClient(source)).listObjects(source.bucket, privatePrefix(input.mediaId), { continuationToken: token || null, maxKeys: Math.max(1, Math.min(input.budget, 25)) });
    result.operations++;
    for (const object of page.objects) {
      // Over the byte budget: the next call lists the same page and skips what is recorded.
      if (bytes >= byteBudget) return { ...result, cursor };
      await copy(source, object.key, object.size);
    }
    return { ...result, cursor: page.next ? `objects:${index}:${page.next}` : `objects:${index + 1}:` };
  }

  // Files records name outside the prefix (imports, migrations): one by one.
  if (cursor.startsWith('outside:')) {
    const [collection, after] = cursor.slice(8).split(/:(.*)/s) as ['media' | 'fonts', string | undefined];
    const store = getStore();
    const limit = Math.max(1, Math.min(input.budget, 50));
    const page = collection === 'media'
      ? await store.listDocs<Record<string, unknown>>(paths.media(toOrg, toSite), { startAfterId: after || undefined, limit })
      : await store.listDocs<Record<string, unknown>>(paths.fonts(toOrg, toSite));
    result.operations++;
    for (const record of page) {
      for (const object of recordObjects(collection, record)) {
        const source = sources.find(location => sameLocation(location, object));
        if (!source || (input.mediaId && object.key.startsWith(privatePrefix(input.mediaId)))) continue;
        if (bytes >= byteBudget) return { ...result, cursor: `outside:${collection}:${after ?? ''}` };
        await copy(source, object.key, null);
      }
    }
    if (collection === 'media' && page.length === limit) return { ...result, cursor: `outside:media:${String(page[page.length - 1]!.id)}` };
    return { ...result, cursor: collection === 'media' ? 'outside:fonts:' : 'records:' };
  }

  // Point the records at the target bucket, keys unchanged.
  const store = getStore();
  if (cursor.startsWith('records:')) {
    const after = cursor.slice('records:'.length);
    const limit = Math.max(1, Math.min(input.budget, 100));
    const page = await store.listDocs<Media>(paths.media(toOrg, toSite), { startAfterId: after || undefined, limit });
    for (const record of page) {
      result.operations++;
      if (!inSources(record, input.sources) || sameLocation(record.storage as Location, target)) continue;
      await store.compareAndUpdateDoc<Media>(`${paths.media(toOrg, toSite)}/${record.id}`, current => inSources(current, input.sources),
        { storage: { ...record.storage!, account_id: target.account_id, bucket: target.bucket, generation: target.revision } });
      result.records++;
    }
    if (page.length === limit) return { ...result, cursor: `records:${page[page.length - 1]!.id}` };
  }
  // Fonts last: a site has few.
  for (const font of await store.listDocs<{ storage?: { provider?: string; account_id?: string; bucket?: string } }>(paths.fonts(toOrg, toSite))) {
    result.operations++;
    if (!inSources(font, input.sources) || sameLocation(font.storage as Location, target)) continue;
    await store.compareAndUpdateDoc<{ storage?: Location }>(paths.font(toOrg, toSite, font.id), current => inSources(current as never, input.sources),
      { storage: { ...font.storage, account_id: target.account_id, bucket: target.bucket } });
    result.records++;
  }
  return { ...result, done: true, cursor: null };
}

/**
 * Make one record's files present in the target bucket (a record the source
 * changed after the verification): copies what is missing. Returns the keys
 * the source does not have either.
 */
export async function ensureRecordObjects(input: { transferId: string; fromOrg: string; toOrg: string; collection: 'media' | 'fonts'; record: Record<string, unknown>; sources: Location[] }): Promise<{ copied: number; missing: string[] }> {
  const target = await organizationStorage(input.toOrg);
  const objects = recordObjects(input.collection, input.record);
  if (!objects.length) return { copied: 0, missing: [] };
  if (!target) throw new SiteTransferError('The target Organization\'s R2 storage is not connected, so a changed file cannot be copied.', 409, 'target_media_storage_required', { retryable: true });
  const to = await clients(input.toOrg, target).catch(unreachable);
  let copied = 0;
  const missing: string[] = [];
  for (const object of objects) {
    const source = input.sources.find(location => sameLocation(location, object)) ?? (sameLocation(object, target) ? null : { account_id: object.account_id, bucket: object.bucket });
    if (!source) continue;
    const from = await clients(input.fromOrg, source).catch(unreachable);
    const result = await copyOneObject({ transferId: input.transferId, from, to, source, target, key: object.key, size: null });
    if (result === null) missing.push(object.key);
    else if (result > 0) copied++;
  }
  return { copied, missing };
}
