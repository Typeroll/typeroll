// GET /api/v1/sites/{siteId}/notebook
//
// The notebook at a glance, for an editor's agent right after it selects the
// Site: an index of every document and entry kind with its count, size and
// last change, the active rules (up to 200; `active_rules_truncated` says
// when to page through GET .../records/notebook/rule) and the voice
// document. Everyone with access to the Site reads it. The notebook is never
// published. Entries are read and written through
// /api/v1/sites/{siteId}/records/notebook/{kind}; documents through
// /api/v1/sites/{siteId}/notebook/documents/{kind}.

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { notebookSummary } from '../../../../../../lib/site-records/notebook';
import { recordFailure } from '../../../../../../lib/site-records/api';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  try {
    return apiResponse(ctx, await notebookSummary(ctx, ctx.permission));
  } catch (error) { return recordFailure(error, ctx); }
};
