import { deleteMediaBatch, MAX_MEDIA_DELETE_BATCH } from '../../../../../../lib/media-batch-deletion';
import { validMediaId } from '../../../../../../lib/media/public-copies';
// GET /api/v1/sites/{siteId}/media
//
// Lists uploaded media items (CDN URLs + metadata). Pagination via ?limit=
// + ?cursor=. Cap 200. ?q= keeps items whose filename, title, alt text or
// caption contain every word; ?type= keeps kinds of file (image, video, pdf,
// audio, other; several separated by commas). Both apply before the cursor.

import { mediaPreparationStatus } from '../../../../../../lib/media/preparation';
import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { mediaRecords, mediaSummaries } from '../../../../../../lib/media/media-list';
import { importStatus, type ImportingMedia } from '../../../../../../lib/media/import-retry';
import { mediaReadiness } from '../../../../../../lib/media/readiness';
import { originalAddress } from '../../../../../../lib/media/presentation';
import { mediaPage, mediaSearch } from '../../../../../../lib/media/media-search';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const url = new URL(request.url);
  const limitRaw = Number(url.searchParams.get('limit') ?? DEFAULT_LIMIT);
  const limit = Math.max(1, Math.min(MAX_LIMIT, Number.isFinite(limitRaw) ? limitRaw : DEFAULT_LIMIT));
  const search = mediaSearch(url.searchParams);
  if (!search.ok) return apiError(search.error, 400, ctx, { code: search.code });
  const page = mediaPage(await mediaSummaries(ctx.orgId, ctx.siteId), search, url.searchParams.get('cursor'), limit);
  const media = await mediaRecords(ctx.orgId, ctx.siteId, page.media);
  return apiResponse(ctx, { media: media.map(media => ({ ...media, ...originalAddress(media), import: importStatus(media as ImportingMedia), readiness: mediaReadiness(media) })),
    next_cursor: page.next_cursor, preparation: await mediaPreparationStatus(ctx.orgId, ctx.siteId) });
};

/** DELETE with an explicit bounded list; never a whole-library deletion. */
export const DELETE: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.extensionIdentity) return apiError('Extension installation credentials cannot delete media.', 403, ctx, { code: 'extension_media_delete_refused' });
  if (ctx.permission === 'read') return apiError('Media changes require write permission.', 403, ctx);
  let body: any;
  try { body = await request.json(); } catch { return apiError('Provide a JSON object with media_ids.', 400, ctx); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'media_ids') ||
    !Array.isArray(body.media_ids) || !body.media_ids.length || body.media_ids.length > MAX_MEDIA_DELETE_BATCH ||
    body.media_ids.some((id: unknown) => !validMediaId(id)) || new Set(body.media_ids).size !== body.media_ids.length)
    return apiError(`media_ids must contain 1–${MAX_MEDIA_DELETE_BATCH} distinct media ids.`, 400, ctx);
  const result = await deleteMediaBatch(ctx.orgId, ctx.siteId, body.media_ids, ctx.personalUserId ?? ctx.keyPrefix ?? null);
  return apiResponse(ctx, result, result.complete ? 200 : 207);
};
