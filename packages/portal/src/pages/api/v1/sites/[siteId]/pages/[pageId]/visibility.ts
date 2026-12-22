// GET  /api/v1/sites/{siteId}/pages/{pageId}/visibility
// POST /api/v1/sites/{siteId}/pages/{pageId}/visibility
//
// What visitors see of a page or record now, and what waits for a
// publication (lib/page-visibility.ts): the outcome of a write that answered
// `settled: false`. POST writes again what did not reach the live site; it
// publishes nothing and changes no content.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../lib/api-auth';
import { readPageVisibility, retryPageVisibility } from '../../../../../../../lib/page-visibility';
import { pathParam } from '../../../../../../../lib/path-param';

const answer = (look: typeof readPageVisibility): APIRoute => async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value, pageId = pathParam(params.pageId);
  if (!pageId) return apiError('Missing pageId', 400, ctx);
  const visibility = await look(ctx, pageId);
  return visibility ? apiResponse(ctx, { page_id: pageId, visibility }) : apiError('Not found', 404, ctx);
};

export const GET = answer(readPageVisibility);
export const POST = answer(retryPageVisibility);
