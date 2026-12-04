// GET /api/v1/sites/{siteId}/media/upload-links/{linkId}
//
// Whether the file has come through an upload link, and its media item.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../lib/api-auth';
import { readUploadLink } from '../../../../../../../lib/media/upload-links';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const link = await readUploadLink(ctx.orgId, ctx.siteId, params.linkId ?? '');
  return link ? apiResponse(ctx, link) : apiError('Upload link not found.', 404, ctx);
};
