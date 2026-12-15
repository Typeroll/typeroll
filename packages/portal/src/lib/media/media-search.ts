import { isOfficeDocumentType, type Media } from '@typeroll/shared';
import { listedMedia } from './readiness';

/**
 * What a media item is, for its thumbnail, the kind filter, which fields may use
 * it and the media search. Usable in the browser and on the server.
 */
export type MediaKind = 'image' | 'video' | 'pdf' | 'document' | 'audio' | 'other';
export const MEDIA_KINDS: readonly MediaKind[] = ['image', 'video', 'pdf', 'document', 'audio', 'other'];

export function mediaKind(item: Pick<Media, 'mime_type' | 'filename'>): MediaKind {
  const type = (item.mime_type ?? '').toLowerCase();
  const name = (item.filename ?? '').toLowerCase();
  if (type.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|heic|heif|jxl)$/.test(name)) return 'image';
  if (type.startsWith('video/') || /\.(mp4|m4v|webm|mov)$/.test(name)) return 'video';
  if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
  // Word, Excel and PowerPoint files: downloads, like PDFs.
  if (isOfficeDocumentType(type) || /\.(docx?|xlsx|pptx)$/.test(name)) return 'document';
  if (type.startsWith('audio/') || /\.(mp3|wav|ogg|oga|m4a)$/.test(name)) return 'audio';
  return 'other';
}

/** Lower case without accents, so "cafe" finds "Café" and "a" finds "å". */
export const foldText = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('en');

/** The words of a search, folded. */
export const searchWords = (query: string) => foldText(query).split(/\s+/).filter(Boolean);

/** Whether `item` holds every word in its filename, title, alt text or caption. */
export function mediaMatches(item: Pick<Media, 'filename' | 'title' | 'alt_text' | 'caption'>, words: string[]): boolean {
  if (!words.length) return true;
  const text = foldText([item.filename, item.title, item.alt_text, item.caption].filter(value => typeof value === 'string').join(' '));
  return words.every(word => text.includes(word));
}

export const MAX_MEDIA_QUERY = 200;

/** A search from request parameters: `q`, and `type` as one kind or several separated by commas. */
export function mediaSearch(params: URLSearchParams): { ok: true; words: string[]; kinds: MediaKind[] | null } | { ok: false; error: string; code: string } {
  const query = (params.get('q') ?? '').trim();
  if (query.length > MAX_MEDIA_QUERY) return { ok: false, error: `q is at most ${MAX_MEDIA_QUERY} characters.`, code: 'invalid_media_query' };
  const type = params.get('type');
  let kinds: MediaKind[] | null = null;
  if (type !== null) {
    kinds = [...new Set(type.split(','))] as MediaKind[];
    if (!kinds.length || kinds.some(kind => !MEDIA_KINDS.includes(kind)))
      return { ok: false, error: `type is one or more of ${MEDIA_KINDS.join(', ')}, separated by commas.`, code: 'invalid_media_type' };
  }
  return { ok: true, words: searchWords(query), kinds };
}

/** Newest first, then by id: the stable order the cursor walks. */
export const byNewest = (a: Media, b: Media) => (b.created_at ?? '').localeCompare(a.created_at ?? '') || a.id.localeCompare(b.id);

export function encodeMediaCursor(after_id: string): string {
  return Buffer.from(JSON.stringify({ after_id }), 'utf8').toString('base64url');
}
export function decodeMediaCursor(value: string | null): { after_id: string } | null {
  if (!value) return null;
  try {
    const data = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    return typeof data?.after_id === 'string' ? { after_id: data.after_id } : null;
  } catch {
    return null;
  }
}

/** One page of the items that match, after the cursor. */
export function mediaPage(items: Media[], search: { words: string[]; kinds: MediaKind[] | null }, cursor: string | null, limit: number): { media: Media[]; next_cursor: string | null } {
  // A direct upload is listed once finalize has verified it (lib/media/readiness.ts).
  let found = listedMedia(items)
    .filter(item => (!search.kinds || search.kinds.includes(mediaKind(item))) && mediaMatches(item, search.words))
    .sort(byNewest);
  const after = decodeMediaCursor(cursor);
  if (after) {
    const index = found.findIndex(item => item.id === after.after_id);
    found = index >= 0 ? found.slice(index + 1) : found;
  }
  const media = found.slice(0, limit);
  return { media, next_cursor: found.length > limit ? encodeMediaCursor(media[media.length - 1]!.id) : null };
}
