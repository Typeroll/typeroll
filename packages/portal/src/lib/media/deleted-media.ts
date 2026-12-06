// Deleted media files, after the fact.
//
// Every delete leaves a tombstone (`media_removals/{id}`, public-copies.ts)
// that is never removed: it keeps the file's identity (addresses, public
// paths and their history, name, type) so its published copies stay
// retryable, its old public names stay reserved, and it can still be pointed
// elsewhere later. A file deleted with "nothing for now" can
// therefore be replaced afterwards, the same way a delete with options does it
// at once (lib/media/forwarding.ts).

import { paths, type Media } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';
import { assertNoDanglingPointers, pointerFields, usagesPointer, validateDeleteTargets, type MediaDeleteOptions } from './forwarding';
import { copyScope, countMediaReferences, findMediaReferences, identityUrls, mediaRemovalPath, validMediaId, type MediaRemovalRecord } from './public-copies';
import { decodeMediaCursor, encodeMediaCursor, mediaKind, mediaMatches, type MediaKind } from './media-search';

export interface DeletedMediaSummary {
  id: string;
  filename: string | null;
  mime_type: string | null;
  kind: MediaKind;
  /** When the file was deleted (older tombstones: when the tombstone was written). */
  deleted_at: string;
  forward: MediaRemovalRecord['forward_to'];
  usages: ReturnType<typeof usagesPointer>;
  /** Pages, partials, menus and settings of the main version that still reference the file in saved content. */
  references_total: number;
  /** Whether the file had a public address (published with the site, a chosen public path, or a published PDF). */
  had_public_address: boolean;
  /** Cleanup of its published copies: `pending` means something is left for remove_published_media_copies. */
  removal_state: MediaRemovalRecord['state'];
}

const deletedAt = (removal: MediaRemovalRecord) => removal.deleted_at ?? removal.created_at ?? '';

export function hadPublicAddress(removal: MediaRemovalRecord): boolean {
  const identity = removal.identity ?? {};
  return Boolean(identity.published_url || identity.public_path || identity.public_path_history?.length || identity.file_publication_url);
}

export async function deletedMediaSummaries(orgId: string, siteId: string, removals: MediaRemovalRecord[]): Promise<DeletedMediaSummary[]> {
  const counts = await countMediaReferences(orgId, siteId, removals.map(removal => ({ id: removal.media_id, urls: identityUrls(removal.identity ?? { id: removal.media_id }) })));
  return removals.map(removal => ({
    id: removal.media_id, filename: removal.identity?.filename ?? null, mime_type: removal.identity?.mime_type ?? null,
    kind: mediaKind({ mime_type: removal.identity?.mime_type, filename: removal.identity?.filename ?? '' }),
    deleted_at: deletedAt(removal), forward: removal.forward_to ?? null, usages: usagesPointer(removal),
    references_total: counts.get(removal.media_id) ?? 0, had_public_address: hadPublicAddress(removal), removal_state: removal.state,
  }));
}

/** One page of the site's deleted files, newest first: `q` and `type` filter like the media search. */
export async function listDeletedMedia(orgId: string, siteId: string, search: { words: string[]; kinds: MediaKind[] | null }, cursor: string | null, limit: number) {
  const store = getStore();
  const [removals, library] = await Promise.all([
    store.listDocs<MediaRemovalRecord>(`${paths.site(orgId, siteId)}/media_removals`),
    store.listDocs<Media>(paths.media(orgId, siteId)),
  ]);
  const live = new Set(library.map(item => item.id));
  let found = removals
    .map(removal => ({ ...removal, media_id: removal.media_id ?? (removal as { id?: string }).id! }))
    // A record that exists again under the same id is not deleted.
    .filter(removal => !live.has(removal.media_id))
    .filter(removal => (!search.kinds || search.kinds.includes(mediaKind({ mime_type: removal.identity?.mime_type, filename: removal.identity?.filename ?? '' })))
      && mediaMatches({ filename: removal.identity?.filename ?? '' }, search.words))
    .sort((a, b) => deletedAt(b).localeCompare(deletedAt(a)) || a.media_id.localeCompare(b.media_id));
  const after = decodeMediaCursor(cursor);
  if (after) {
    const index = found.findIndex(removal => removal.media_id === after.after_id);
    found = index >= 0 ? found.slice(index + 1) : found;
  }
  const page = found.slice(0, limit);
  return { media: await deletedMediaSummaries(orgId, siteId, page), next_cursor: found.length > limit ? encodeMediaCursor(page[page.length - 1]!.media_id) : null };
}

/** The tombstone of a deleted file of this site, or null when there is none (never deleted, or exists). */
export async function deletedMedia(orgId: string, siteId: string, mediaId: string): Promise<MediaRemovalRecord | null> {
  if (!validMediaId(mediaId)) return null;
  const store = getStore();
  const [removal, record] = await Promise.all([store.getDoc<MediaRemovalRecord>(mediaRemovalPath(orgId, siteId, mediaId)), store.getDoc(`${paths.media(orgId, siteId)}/${mediaId}`)]);
  return removal && !record ? { ...removal, media_id: removal.media_id ?? mediaId } : null;
}

const pointerState = (removal: MediaRemovalRecord) => JSON.stringify([removal.replacement_media_id ?? null, removal.replacement_url ?? null, removal.forward_to ?? null]);

/**
 * Set, change or clear where a deleted file points (POST …/media/{id}/forward):
 * the same choices and checks as a delete with options. Both null clears them.
 * Written before returning, so a publication started next applies it.
 */
export async function updateDeletedMediaPointers(orgId: string, siteId: string, mediaId: string, options: MediaDeleteOptions) {
  const removal = await deletedMedia(orgId, siteId, mediaId);
  if (!removal) throw new ConnectionError('No deleted file with this id on this site.', 404, 'media_not_found');
  const store = getStore();
  const library = await store.listDocs<Media>(paths.media(orgId, siteId));
  validateDeleteTargets(mediaId, options, library);
  await assertNoDanglingPointers(orgId, siteId, mediaId, options);
  const now = new Date().toISOString();
  const fields = options.forward || options.usages
    ? { ...pointerFields(options, now), deleted_at: removal.deleted_at ?? removal.created_at ?? now }
    : { replacement_media_id: null, replacement_url: null, forward_to: null, points_to: null };
  const saved = await store.compareAndUpdateDoc<MediaRemovalRecord>(mediaRemovalPath(orgId, siteId, mediaId),
    current => pointerState(current) === pointerState(removal), { ...fields, updated_at: now });
  if (!saved) throw new ConnectionError('This deleted file was changed meanwhile. Review it and retry.', 409, 'media_replacement_conflict');
  const [{ pointerReport }, scope, references] = await Promise.all([import('../media-deletion'), copyScope(orgId, siteId),
    findMediaReferences(orgId, siteId, { urls: identityUrls(removal.identity), mediaIds: [mediaId] })]);
  const warnings: string[] = [];
  const report = options.forward || options.usages
    ? await pointerReport(orgId, siteId, { ...removal.identity, id: mediaId } as Media, scope, options, references.content_total, warnings) : {};
  return { ok: true, media_id: mediaId, forward: options.forward, usages: options.usages, ...report, references, warnings,
    publication_required: true };
}
