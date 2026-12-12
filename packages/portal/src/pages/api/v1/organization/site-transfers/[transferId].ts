// GET /api/v1/organization/site-transfers/{transferId} — one transfer as this
// Organization sees it: the inventory and digest both parties confirm,
// whether the site still matches it, for the receiving side what it must
// settle (site id, Hosting Group, media storage) and the exact accept
// request, progress while executing, and the audit trail.

import type { APIRoute } from 'astro';
import { apiResponse } from '../../../../../lib/api-auth';
import { readTransferFor } from '../../../../../lib/site-transfer/routes';
import { requireTransferManager } from '../../../../../lib/site-transfer/api-guard';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireTransferManager(request);
  if (!guard.ok) return guard.response;
  const { ctx } = guard.value;
  const outcome = await readTransferFor(params.transferId ?? '', ctx.tokenOrgId);
  const response = apiResponse(ctx, outcome.body, outcome.status);
  response.headers.set('Cache-Control', 'no-store');
  return response;
};
