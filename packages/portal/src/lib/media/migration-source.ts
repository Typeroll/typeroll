// Where a media file was kept before it moved to the Organization's storage.
//
// media-migration.ts records it on the record as `migration_source` when it
// switches the record to the verified copy. Two times on it belong to the
// removal of that earlier copy (publishing/platform-leftovers.ts):
//
//   recorded_at  when the record was switched. For a file moved before Core
//                0.3.171, when the removal first saw it. The earlier copy in
//                the platform's draft storage is removed a grace period later.
//   removed_at   the earlier copy was removed: it is no longer an object, and
//                nothing looks for it or deletes it again.

import type { Media } from '@typeroll/shared';

export type MigrationSource = NonNullable<Media['migration_source']> & { recorded_at?: string; removed_at?: string };

/** The earlier copy a record still has in storage, or null when it has none or it was removed. */
export function earlierCopy(media: Pick<Media, 'migration_source'>): MigrationSource | null {
  const source = media.migration_source as MigrationSource | null | undefined;
  return source?.bucket && source.key && !source.removed_at ? source : null;
}
