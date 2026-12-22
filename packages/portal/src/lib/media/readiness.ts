import type { Media } from '@typeroll/shared';
import type { ImportingMedia } from './import-retry';

export type MediaReadiness = { state: 'ready' | 'pending' | 'failed'; selectable: boolean; message: string | null };

/** What is said about a stored picture whose file cannot be read. */
export const UNREADABLE_PICTURE = 'This picture’s file cannot be read, so the site cannot be published with it. It is probably damaged or incomplete. Upload the picture again, or choose another one.';

/** Whether the current file of this picture was found to be unreadable. */
export const unreadablePicture = (media: Pick<Media, 'preparation' | 'sha256'>): boolean => media.preparation?.state === 'unreadable' && Boolean(media.sha256) && media.preparation.source_sha256 === media.sha256;

/** A reserved media identity is not a file. Keep this check usable in the browser. */
export function mediaReadiness(media: Media): MediaReadiness {
  const item = media as ImportingMedia;
  // A verified copy wins over failure flags left by an earlier migration pass.
  if (item.storage?.state === 'ready' && unreadablePicture(item)) return { state: 'failed', selectable: false, message: UNREADABLE_PICTURE };
  if (item.storage?.state === 'ready') return { state: 'ready', selectable: true, message: null };
  if (item.import_rejected || item.migration_failed) return { state: 'failed', selectable: false,
    message: 'This file could not be imported or copied. Check its source and retry the import, or replace the file.' };
  if (item.import_pending || item.storage) return { state: 'pending', selectable: false,
    message: item.source_url ? 'The source file has not been copied and verified yet. It cannot be selected.' : 'The upload has not been verified yet. It cannot be selected.' };
  if (!item.r2_key && (item.source_url || privateMediaReferences(item.cdn_url).length)) return { state: 'failed', selectable: false,
    message: 'No stored file is available for this media record. Import or upload a replacement file.' };
  // Legacy files predate storage receipts; their existing selection behavior stays intact.
  return { state: 'ready', selectable: true, message: null };
}

/**
 * A direct upload that was never finalized: the record only reserves an
 * identity for a file that was not verified (the PUT may not even have
 * happened). Media lists leave it out until finalize succeeds, so a failed or
 * abandoned upload is never shown as a library item. Finalize, GET and DELETE
 * by id still reach it, so finalize can be retried on the same id. An import
 * in progress (source_url, import_pending) stays listed with its import status.
 */
export function unfinishedUpload(media: Media): boolean {
  const item = media as ImportingMedia;
  return item.storage?.state === 'uploading' && !item.import_pending && !item.source_url;
}
/** The media items a list shows: everything except unfinished direct uploads. */
export function listedMedia<T extends Media>(items: readonly T[]): T[] {
  return items.filter(item => !unfinishedUpload(item));
}

/** Stable private media identities, never signed object addresses. */
export function privateMediaReferences(value: unknown): Array<{ siteId: string; mediaId: string }> {
  const found = new Map<string, { siteId: string; mediaId: string }>();
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  for (const match of (serialized ?? '').matchAll(/\/api\/sites\/([a-zA-Z0-9_%.-]+)\/media\/([a-zA-Z0-9_%.-]+)\/content(?=[?#\s"'<>),\]\\]|$)/g)) {
    try {
      const siteId = decodeURIComponent(match[1]), mediaId = decodeURIComponent(match[2]);
      if (siteId.includes('/') || mediaId.includes('/')) continue;
      found.set(`${siteId}/${mediaId}`, { siteId, mediaId });
    } catch { /* Invalid encoded paths cannot resolve to a stored media identity. */ }
  }
  return [...found.values()];
}
