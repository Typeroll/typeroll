// GET /api/v1/sites/{siteId}/pages/{pageId}/appearances
//
// Where a record without a page of its own is shown: the pages, page
// templates, header and footer whose lists include it, and the records that
// refer to it. The same answer as the record's form in the portal.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../lib/api-auth';
import { recordAppearancesAnswer } from '../../../../../../../lib/record-appearances';
import { pathParam } from '../../../../../../../lib/path-param';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const pageId = pathParam(params.pageId);
  if (!pageId) return apiError('Missing pageId', 400, ctx);
  const answer = await recordAppearancesAnswer(ctx, pageId);
  return 'error' in answer ? apiError(answer.error, answer.status, ctx, { code: answer.code }) : apiResponse(ctx, answer.value);
};
