import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../lib/api-auth';
import { connectionFailure } from '../../../../../../../lib/publishing/http';
import { replaceMediaFile } from '../../../../../../../lib/media/replace-file';

/**
 * API sibling of POST /api/sites/{site}/media/{id}/replace-file: move a
 * finalized upload (`upload_media_id`) onto this library item, keeping its
 * id, filename, library address and descriptions. Needs write access.
 */
export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission === 'read') return apiError('Replacing a media file requires write permission.', 403);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'upload_media_id'))
    return apiError('Expected a JSON body with upload_media_id only.', 400, ctx, { code: 'upload_media_id_required' });
  try {
    const { media, cleanup } = await replaceMediaFile(ctx.orgId, ctx.siteId, params.mediaId!, (body as { upload_media_id?: unknown }).upload_media_id);
    return apiResponse(ctx, { ...media, file_replacement: cleanup }, 200, body);
  } catch (error) { return connectionFailure(error); }
};
