import type { APIRoute } from 'astro';
import { paths, type Media } from '@typeroll/shared';
import { requireSiteAccess, json } from '../../../../../../lib/access';
import { getStore } from '../../../../../../lib/datastore';
import { connectionFailure } from '../../../../../../lib/publishing/http';
import { findMediaReferences, identityUrls, mediaIdentity } from '../../../../../../lib/media/public-copies';

/**
 * What still uses a library file, before it is deleted: pages, partials,
 * menus and settings of the main version, redirects to its addresses, and
 * other library files that are shown as this one (`replaced_media`, which
 * blocks deleting it). Nothing is changed.
 */
export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { owner_org_id: orgId, site } = guard.value;
  const store = getStore();
  const media = await store.getDoc<Media>(`${paths.media(orgId, site.id)}/${params.mediaId}`);
  if (!media) return json({ error: 'Not found' }, 404);
  try {
    const [references, replaced] = await Promise.all([
      findMediaReferences(orgId, site.id, { urls: identityUrls(mediaIdentity(media)), mediaIds: [media.id] }),
      store.listDocs<Media>(paths.media(orgId, site.id), { filters: [{ field: 'replacement_media_id', op: '==', value: media.id }] }),
    ]);
    return json({ ...references, replaced_media: replaced.map(item => ({ id: item.id, filename: item.filename })), replacement_media_id: media.replacement_media_id ?? null });
  } catch (error) { return connectionFailure(error); }
};
