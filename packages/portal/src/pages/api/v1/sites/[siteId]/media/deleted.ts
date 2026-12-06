// GET /api/v1/sites/{siteId}/media/deleted?q=&type=&cursor=
// The site's deleted files, newest first (lib/media/deleted-media.ts). Write permission.
import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { mediaSearch } from '../../../../../../lib/media/media-search';
import { listDeletedMedia } from '../../../../../../lib/media/deleted-media';
import { connectionFailure } from '../../../../../../lib/publishing/http';

const LIMIT = 60;

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission === 'read') return apiError('Listing deleted media requires write permission.', 403, ctx);
  const url = new URL(request.url);
  const search = mediaSearch(url.searchParams);
  if (!search.ok) return apiError(search.error, 400, ctx, { code: search.code });
  try { return apiResponse(ctx, await listDeletedMedia(ctx.orgId, ctx.siteId, search, url.searchParams.get('cursor'), LIMIT)); }
  catch (error) { return connectionFailure(error); }
};
