// Where a transferred site's files are: every media and font record's files
// in an Organization's own R2 bucket.
//
// The buckets are found after the freeze and the drain (nothing writes the
// site's media then), from every record, not from the first one: a site that
// lived through a storage change can have records in more than one bucket,
// and records can name keys outside the site's private prefix (an import, a
// migration). The backup, the copy and the verification all work from these
// records, so a file a record names is never skipped.

import { paths, type Media } from '@typeroll/shared';
import { getStore } from '../datastore';
import { mediaObjects } from '../media-deletion';

export type BucketLocation = { account_id: string; bucket: string };

export interface RecordObject { key: string; account_id: string; bucket: string }

type FontRecord = { storage?: { provider?: string; account_id?: string; bucket?: string }; file?: { key?: string }; original?: { key?: string } };

/** The files of one media or font record that are in an Organization's own bucket. */
export function recordObjects(collection: 'media' | 'fonts', record: Record<string, unknown>): RecordObject[] {
  if (collection === 'fonts') {
    const font = record as FontRecord;
    const storage = font.storage;
    if (storage?.provider !== 'organization_r2' || !storage.account_id || !storage.bucket) return [];
    return [font.file?.key, font.original?.key].filter((key): key is string => typeof key === 'string' && Boolean(key))
      .map(key => ({ key, account_id: storage.account_id!, bucket: storage.bucket! }));
  }
  return mediaObjects(record as unknown as Media)
    .filter(object => object.location?.provider === 'organization_r2' && object.location.bucket)
    .map(object => ({ key: object.key, account_id: object.location!.account_id, bucket: object.location!.bucket }));
}

export const sameLocation = (a: BucketLocation | null | undefined, b: BucketLocation | null | undefined) =>
  Boolean(a && b && a.account_id === b.account_id && a.bucket === b.bucket);

export const locationKey = (location: BucketLocation) => `${location.account_id}/${location.bucket}`;

/** The site's private prefix, under which its own files live. */
export const privatePrefix = (mediaId: string) => `private/media/${mediaId}/`;

export interface SourceScan { storages: BucketLocation[]; records: number; keys_outside_prefix: number }

/**
 * One page of the scan of the site's records (`media:<after>` → `fonts:`).
 * Returns the next position, or null when the scan is complete.
 */
export async function scanSourceStoragesPage(orgId: string, siteId: string, mediaId: string | null, position: string, scan: SourceScan, limit = 200): Promise<string | null> {
  const store = getStore();
  const add = (collection: 'media' | 'fonts', record: Record<string, unknown>) => {
    const objects = recordObjects(collection, record);
    if (!objects.length) return;
    scan.records++;
    for (const object of objects) {
      if (!scan.storages.some(location => sameLocation(location, object))) scan.storages.push({ account_id: object.account_id, bucket: object.bucket });
      if (!mediaId || !object.key.startsWith(privatePrefix(mediaId))) scan.keys_outside_prefix++;
    }
  };
  if (position.startsWith('media:')) {
    const page = await store.listDocs<Record<string, unknown>>(paths.media(orgId, siteId), { startAfterId: position.slice(6) || undefined, limit });
    for (const record of page) add('media', record);
    return page.length === limit ? `media:${page[page.length - 1]!.id}` : 'fonts:';
  }
  for (const record of await store.listDocs<Record<string, unknown>>(paths.fonts(orgId, siteId))) add('fonts', record);
  return null;
}
