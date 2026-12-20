// Library records for media addresses in the editors: which file an image
// field points at, for a list item's title and thumbnail without opening it.
// One read per address per page; the pickers seed it with the files they choose.
// Browser-safe.

import type { Media } from '@typeroll/shared';
import { privateMediaReferences } from './readiness';

const known = new Map<string, Media>();
const loading = new Map<string, Promise<Media | null>>();

/** Records a library file the editor already has (chosen, uploaded or loaded). */
export function rememberMedia(item: Media | null | undefined): void {
  if (item?.cdn_url) known.set(item.cdn_url, item);
}

const listeners = new Set<(item: Media) => void>();

/** Records a file whose stored details just changed, and tells the open editor, so its crops and previews follow. */
export function mediaChanged(item: Media): void {
  rememberMedia(item);
  for (const listener of [...listeners]) listener(item);
}

/** Calls `listener` after each change to a library file made in this editor. Returns the unsubscribe function. */
export function onMediaChanged(listener: (item: Media) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The library record for an address, when it is known already. */
export function knownMedia(address: unknown): Media | null {
  return typeof address === 'string' && address ? known.get(address) ?? null : null;
}

/**
 * Loads the record of a library file of this site by its editor address. Only
 * private library addresses (/api/sites/{site}/media/{id}/content) can be
 * resolved; anything else, a deleted file or a failed read gives null.
 */
export function loadMediaRecord(siteId: string, address: string, fetchImpl: typeof fetch = fetch): Promise<Media | null> {
  const [reference] = privateMediaReferences(address);
  if (!reference || reference.siteId !== siteId) return Promise.resolve(null);
  const ready = known.get(address);
  if (ready) return Promise.resolve(ready);
  const pending = loading.get(address);
  if (pending) return pending;
  const request = fetchImpl(`/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(reference.mediaId)}`)
    .then(async (response) => (response.ok ? await response.json() as Media : null))
    .then((item) => {
      if (!item || item.cdn_url !== address) return null;
      known.set(address, item);
      return item;
    })
    .catch(() => null)
    .finally(() => loading.delete(address));
  loading.set(address, request);
  return request;
}

/** The file name at the end of a media address outside the library (https://…/photo.jpg), or null. */
export function mediaAddressName(address: unknown): string | null {
  if (typeof address !== 'string' || !address.trim() || privateMediaReferences(address).length) return null;
  try {
    const segment = new URL(address, 'https://typeroll.invalid').pathname.split('/').pop() ?? '';
    const name = decodeURIComponent(segment);
    return /\.[a-z0-9]{2,5}$/i.test(name) ? name : null;
  } catch { return null; }
}

/** Test hook: forget every record. */
export function forgetMediaRecords(): void { known.clear(); loading.clear(); }
