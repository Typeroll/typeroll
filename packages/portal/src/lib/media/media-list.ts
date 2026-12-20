import { paths, type Media } from '@typeroll/shared';
import { getDocuments, getStore } from '../datastore';
import { libraryFiles, mediaCounts, type MediaCounts } from './library-status';
import { mediaPage } from './media-search';

/** What only a file's own view, its preparation or a publication needs. Two thirds of a library with prepared images. */
const DETAIL_FIELDS = ['prepared_image', 'preparation', 'source_aliases', 'public_path_allocation', 'public_path_history',
  'file_publication', 'file_operation', 'migration_source'] as const;

/**
 * Every media record of a site without DETAIL_FIELDS: enough to search, sort, count and look up names, sizes and
 * descriptions. Not for showing files: a thumbnail needs `prepared_image`, so read those with mediaRecords.
 */
export function mediaSummaries(orgId: string, siteId: string): Promise<Media[]> {
  return getStore().listDocs<Media>(paths.media(orgId, siteId), { omit: DETAIL_FIELDS });
}

/** The whole records of these files, in the same order. A file deleted meanwhile is left out. */
export async function mediaRecords(orgId: string, siteId: string, items: ReadonlyArray<Pick<Media, 'id'>>): Promise<Media[]> {
  const records = await getDocuments<Media>(items.map(item => `${paths.media(orgId, siteId)}/${item.id}`));
  return records.filter(record => record !== null);
}

/** How many files the media library and the media picker show at a time. */
export const MEDIA_PAGE_SIZE = 60;

/** The media library as it opens: its newest files, where the next ones start, and how many there are in all. */
export async function mediaLibraryStart(orgId: string, siteId: string): Promise<{ items: Media[]; cursor: string | null; counts: MediaCounts }> {
  const files = libraryFiles(await mediaSummaries(orgId, siteId));
  const page = mediaPage(files, { words: [], kinds: null }, null, MEDIA_PAGE_SIZE);
  return { items: await mediaRecords(orgId, siteId, page.media), cursor: page.next_cursor, counts: mediaCounts(files) };
}
