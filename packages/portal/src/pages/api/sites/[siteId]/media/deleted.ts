import type { APIRoute } from 'astro';
import { requireSiteAccess, json, requirePermission } from '../../../../../lib/access';
import { mediaSearch } from '../../../../../lib/media/media-search';
import { listDeletedMedia } from '../../../../../lib/media/deleted-media';
import { connectionFailure } from '../../../../../lib/publishing/http';

const LIMIT = 60;

/**
 * The site's deleted files, newest first, for pointing one elsewhere after
 * the fact (POST …/media/{id}/forward): `q`, `type` and `cursor` as in
 * GET …/media/search. Each has id, filename, mime_type, kind, deleted_at,
 * forward and usages (or null), references_total (places that still use it)
 * and had_public_address. API twin: GET /api/v1/sites/{site}/media/deleted.
 */
export const GET: APIRoute = async ({ cookies, params, locals, request }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const url = new URL(request.url);
  const search = mediaSearch(url.searchParams);
  if (!search.ok) return json({ error: search.error, code: search.code }, 400);
  try { return json(await listDeletedMedia(guard.value.owner_org_id, guard.value.site.id, search, url.searchParams.get('cursor'), LIMIT)); }
  catch (error) { return connectionFailure(error); }
};
