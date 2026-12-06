import type { APIRoute } from 'astro';
import { paths, type Media } from '@typeroll/shared';
import { requireSiteAccess, json } from '../../../../../../lib/access';
import { getStore } from '../../../../../../lib/datastore';
import { connectionFailure } from '../../../../../../lib/publishing/http';
import { findMediaReferences, identityUrls, mediaIdentity } from '../../../../../../lib/media/public-copies';
import { removalPointers, usagesPointer } from '../../../../../../lib/media/forwarding';
import { deletedMedia, hadPublicAddress } from '../../../../../../lib/media/deleted-media';

/**
 * What still uses a library file, before it is deleted: pages, partials,
 * menus and settings of the main version, redirects to its addresses, and
 * other library files that are shown as this one (`replaced_media`, which
 * blocks deleting it). `pointing_media` lists deleted files whose usages or
 * forwarding lead to this one: deleting it then needs the same choice.
 *
 * For a deleted file (its tombstone) the same, from its last known
 * addresses, with `deleted: true` and its current `forward` and `usages`.
 * Nothing is changed.
 */
export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { owner_org_id: orgId, site } = guard.value;
  const store = getStore();
  const media = await store.getDoc<Media>(`${paths.media(orgId, site.id)}/${params.mediaId}`);
  try {
    const pointing = async (id: string) => (await removalPointers(orgId, site.id)).filter(removal => removal.replacement_media_id === id ||
      (removal.forward_to && 'media_id' in removal.forward_to && removal.forward_to.media_id === id))
      .map(removal => ({ id: removal.media_id, filename: removal.identity?.filename ?? null,
        usages: removal.replacement_media_id === id, forward: Boolean(removal.forward_to && 'media_id' in removal.forward_to && removal.forward_to.media_id === id) }));
    if (!media) {
      const removal = await deletedMedia(orgId, site.id, params.mediaId!);
      if (!removal) return json({ error: 'Not found' }, 404);
      const [references, pointingMedia] = await Promise.all([
        findMediaReferences(orgId, site.id, { urls: identityUrls(removal.identity), mediaIds: [removal.media_id] }), pointing(removal.media_id)]);
      return json({ ...references, deleted: true, deleted_at: removal.deleted_at ?? removal.created_at, filename: removal.identity?.filename ?? null,
        had_public_address: hadPublicAddress(removal), forward: removal.forward_to ?? null, usages: usagesPointer(removal),
        replaced_media: [], replacement_media_id: null, pointing_media: pointingMedia });
    }
    const [references, replaced, pointingMedia] = await Promise.all([
      findMediaReferences(orgId, site.id, { urls: identityUrls(mediaIdentity(media)), mediaIds: [media.id] }),
      store.listDocs<Media>(paths.media(orgId, site.id), { filters: [{ field: 'replacement_media_id', op: '==', value: media.id }] }),
      pointing(media.id),
    ]);
    return json({ ...references, replaced_media: replaced.map(item => ({ id: item.id, filename: item.filename })), replacement_media_id: media.replacement_media_id ?? null,
      pointing_media: pointingMedia });
  } catch (error) { return connectionFailure(error); }
};
