import type { APIRoute } from 'astro';
import { requireSiteAccess, json } from '../../../../../lib/access';
import { MEDIA_PAGE_SIZE, mediaRecords, mediaSummaries } from '../../../../../lib/media/media-list';
import { mediaPage, mediaSearch } from '../../../../../lib/media/media-search';
import { mediaReadiness } from '../../../../../lib/media/readiness';

/**
 * One page of a media library search for the media library and picker: `q` (every word in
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
  const { owner_org_id, site } = guard.value;
  const page = mediaPage((await mediaSummaries(owner_org_id, site.id)).filter(item => !item.replacement_media_id), search, url.searchParams.get('cursor'), MEDIA_PAGE_SIZE);
  return json({ media: (await mediaRecords(owner_org_id, site.id, page.media)).map(item => ({ ...item, readiness: mediaReadiness(item) })), next_cursor: page.next_cursor });
};
