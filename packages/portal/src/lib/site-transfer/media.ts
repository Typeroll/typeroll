// Copying a transferred site's files into the target Organization's storage.
//
// Files uploaded while an Organization had its own R2 storage connected live
// in that Organization's private bucket, beneath the site's own prefix
// (`private/media/{media_id}/…`: originals, prepared variants and fonts). The
// prefix belongs to the site, not the Organization (lib/media-keys.ts), so the
// copy keeps every key; only the bucket changes. Files in platform storage
// (`draft_r2`) or in the datastore need no copy.
//
// Bounded and resumable: one call copies a page of objects, then the records
// are pointed at the target bucket page by page. The source's objects stay
// where they are: the source's published deployment may still read them, and
// the source deletes them when it no longer needs them.

import { paths, type Media } from '@typeroll/shared';
import { getStore } from '../datastore';
import { GetObjectCommand, PutObjectCommand, type S3Client } from '../net/s3';
import { connectionSummary, getConnection, ConnectionError } from '../publishing/connections';
import { storageClient } from '../publishing/media-storage';
import { SiteTransferError } from './core';

type Location = { account_id: string; bucket: string };

export interface MediaCopyState {
  /** `objects:<token>` while copying objects, `records:<last id>` while repointing records. */
  cursor: string | null;
}

export interface MediaCopyResult { done: boolean; cursor: string | null; objects: number; records: number; operations: number }

/** Test seam: how one object travels between two buckets. */
export type ObjectCopier = (source: { client: S3Client; bucket: string }, target: { client: S3Client; bucket: string }, key: string, size: number) => Promise<void>;

const streamCopy: ObjectCopier = async (source, target, key, size) => {
  const object = await source.client.send(new GetObjectCommand({ Bucket: source.bucket, Key: key }));
  if (!object.Body) throw new ConnectionError(`The file ${key} could not be read from the source storage.`, 503, 'media_source_unavailable');
  await target.client.send(new PutObjectCommand({
    Bucket: target.bucket, Key: key, Body: object.Body, ContentLength: object.ContentLength ?? size,
    ...(object.ContentType ? { ContentType: object.ContentType } : {}), CacheControl: object.CacheControl ?? 'private, no-store',
  }));
};
type ClientFactory = (orgId: string, location: Location) => Promise<S3Client>;
const organizationClient: ClientFactory = (orgId, location) => storageClient(orgId, { provider: 'organization_r2', ...location });
let copier: ObjectCopier = streamCopy;
let clients: ClientFactory = organizationClient;

export function _setMediaCopyForTests(overrides: { copier?: ObjectCopier; clients?: ClientFactory } | null): void {
  copier = overrides?.copier ?? streamCopy;
  clients = overrides?.clients ?? organizationClient;
}

async function organizationStorage(orgId: string): Promise<(Location & { revision: string }) | null> {
  const connection = await getConnection(orgId, 'cloudflare');
  if (!connectionSummary(connection).media_ready || !connection.cloudflare?.account_id || !connection.cloudflare.bucket) return null;
  return { account_id: connection.cloudflare.account_id, bucket: connection.cloudflare.bucket, revision: connection.revision };
}

const inSource = (record: { storage?: { provider?: string; account_id?: string; bucket?: string } }, source: Location) =>
  record.storage?.provider === 'organization_r2' && record.storage.account_id === source.account_id && record.storage.bucket === source.bucket;

/**
 * One bounded slice of the copy. `source` is the bucket the confirmed
 * inventory found the files in; null when no file needs a copy.
 */
export async function copySiteMedia(input: {
  fromOrg: string; toOrg: string; toSite: string; mediaId: string | null; source: Location | null; state: MediaCopyState; budget: number;
}): Promise<MediaCopyResult> {
  const { fromOrg, toOrg, toSite, source } = input;
  const result: MediaCopyResult = { done: false, cursor: input.state.cursor, objects: 0, records: 0, operations: 0 };
  if (!source) return { ...result, done: true, cursor: null };
  if (!input.mediaId) throw new SiteTransferError('The site has files in its Organization\'s storage but no media prefix, so they cannot be located for the copy.', 409, 'media_prefix_missing');
  const target = await organizationStorage(toOrg);
  if (!target) throw new SiteTransferError('The target Organization\'s R2 storage is not connected, so the site\'s files cannot be copied. Connect it in Publishing, then continue the transfer.', 409, 'target_media_storage_required');
  const sameBucket = target.account_id === source.account_id && target.bucket === source.bucket;
  let cursor = result.cursor ?? (sameBucket ? 'records:' : 'objects:');

  if (cursor.startsWith('objects:')) {
    let from: S3Client, to: S3Client;
    try {
      [from, to] = await Promise.all([clients(fromOrg, source), clients(toOrg, target)]);
    } catch (error) {
      if (error instanceof ConnectionError) throw new SiteTransferError(`${error.message} The transfer continues once storage is reachable again.`, 503, error.code ?? 'media_storage_unavailable');
      throw error;
    }
    const page = await from.listObjects(source.bucket, `private/media/${input.mediaId}/`, { continuationToken: cursor.slice('objects:'.length) || null, maxKeys: Math.max(1, Math.min(input.budget, 25)) });
    for (const object of page.objects) {
      await copier({ client: from, bucket: source.bucket }, { client: to, bucket: target.bucket }, object.key, object.size);
      result.objects++;
      result.operations++;
    }
    cursor = page.next ? `objects:${page.next}` : 'records:';
    return { ...result, cursor };
  }

  // Point the records at the target bucket, keys unchanged.
  const store = getStore();
  const after = cursor.slice('records:'.length);
  const limit = Math.max(1, Math.min(input.budget, 100));
  const page = await store.listDocs<Media>(paths.media(toOrg, toSite), { startAfterId: after, limit });
  for (const record of page) {
    result.operations++;
    if (!inSource(record, source)) continue;
    await store.compareAndUpdateDoc<Media>(`${paths.media(toOrg, toSite)}/${record.id}`, current => inSource(current, source),
      { storage: { ...record.storage!, account_id: target.account_id, bucket: target.bucket, generation: target.revision } });
    result.records++;
  }
  if (page.length === limit) return { ...result, cursor: `records:${page[page.length - 1]!.id}` };
  // Fonts last: a site has few.
  for (const font of await store.listDocs<{ storage?: { provider?: string; account_id?: string; bucket?: string } }>(paths.fonts(toOrg, toSite))) {
    result.operations++;
    if (!inSource(font, source)) continue;
    await store.compareAndUpdateDoc<{ storage?: Location }>(paths.font(toOrg, toSite, font.id), current => inSource(current as never, source),
      { storage: { ...font.storage, account_id: target.account_id, bucket: target.bucket } });
    result.records++;
  }
  return { ...result, done: true, cursor: null };
}
