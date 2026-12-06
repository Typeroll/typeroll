import type { APIRoute } from 'astro';
import type { Media } from '@typeroll/shared';
import { paths } from '@typeroll/shared';
import { requireSiteAccess, json } from '../../../../../lib/access';
import { getStore } from '../../../../../lib/datastore';
import { mediaPage, mediaSearch } from '../../../../../lib/media/media-search';
import { mediaReadiness } from '../../../../../lib/media/readiness';

const LIMIT = 60;

/**
 * One page of a media library search for the media picker: `q` (every word in
 * the filename, title, alt text or caption), `type` (kinds, separated by
 * commas) and `cursor`. Newest first. The API equivalent is
 * GET /api/v1/sites/{siteId}/media. A file shown as another one (replaced,
 * after it was removed with a replacement) is left out: it is no longer offered.
 */
export const GET: APIRoute = async ({ cookies, params, locals, request }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const url = new URL(request.url);
  const search = mediaSearch(url.searchParams);
  if (!search.ok) return json({ error: search.error, code: search.code }, 400);
  const page = mediaPage((await getStore().listDocs<Media>(paths.media(guard.value.owner_org_id, guard.value.site.id))).filter(item => !item.replacement_media_id), search, url.searchParams.get('cursor'), LIMIT);
  return json({ media: page.media.map(item => ({ ...item, readiness: mediaReadiness(item) })), next_cursor: page.next_cursor });
};
