import type { Media } from '@typeroll/shared';

/** Only public locations belong in sharing controls. Editor references stay private. */
export function publicMediaUrl(media: Media): string | null {
  const file = media.file_publication;
  const candidate = file?.state === 'public' && file.sha256 === media.sha256 ? file.url
    : media.published_url || (!media.storage ? media.cdn_url : null);
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.pathname.startsWith('/api/') ? candidate : null;
  } catch { return null; }
}

/**
 * `original_url` of a media answer: the public address of the original file as
 * the latest publication serves it, or null with the reason in plain words.
 * Computed from what publications record on the file, never stored.
 */
export function originalAddress(media: Media): { original_url: string } | { original_url: null; original_url_note: string } {
  const address = publicMediaUrl(media);
  if (address) return { original_url: address };
  const note = media.storage && media.storage.state !== 'ready' ? 'The upload is not finished, so the file has no public address.'
    : media.file_publication?.state === 'pending' ? 'A public copy is waiting to be verified. Publish the file again to verify its address.'
    : media.published_url === null ? 'The latest publication does not use this file, so it has no public address. Use it on the site and publish.'
    : 'The file is not published yet. It gets a public address when the site uses it and is published.';
  return { original_url: null, original_url_note: note };
}

/** Why a submitted `use_original` is refused, or null. */
export function useOriginalError(value: unknown, media: Pick<Media, 'mime_type'>): string | null {
  if (typeof value !== 'boolean') return 'use_original must be true or false';
  return value && media.mime_type && !media.mime_type.startsWith('image/') ? 'use_original is only for pictures; other files are always shown as they are' : null;
}
