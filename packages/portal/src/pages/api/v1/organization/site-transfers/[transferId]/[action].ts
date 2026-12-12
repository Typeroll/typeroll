// POST /api/v1/organization/site-transfers/{transferId}/accept   — receiving side:
//      { confirm_digest, new_site_id?, hosting_group_id? }. Starts the move and
//      runs its first bounded slice: 200 when finished, 202 while under way.
// POST /api/v1/organization/site-transfers/{transferId}/decline  — receiving side: { reason? }
// POST /api/v1/organization/site-transfers/{transferId}/cancel   — either side: { reason? }. Pending: ends it.
//      Executing, until access is revoked after the verification: the target's copy
//      is removed and the source unfrozen (202 while that runs); later: refused
// POST /api/v1/organization/site-transfers/{transferId}/continue — either side: the next slice now
//      (Typeroll also continues by itself); on a completed transfer, the upkeep
//      that removes what is left in the source
// POST /api/v1/organization/site-transfers/{transferId}/confirm_domain_moved — sending side:
//      { confirm: true, domain, reason? } once its custom domain points elsewhere
//
// A personal connection of an owner or administrator (lib/site-transfer/api-guard.ts).

import type { APIRoute } from 'astro';
import { apiResponse } from '../../../../../../lib/api-auth';
import { runTransferAction } from '../../../../../../lib/site-transfer/routes';
import { requireTransferManager } from '../../../../../../lib/site-transfer/api-guard';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireTransferManager(request);
  if (!guard.ok) return guard.response;
  const { ctx, person } = guard.value;
  const body = await request.json().catch(() => ({}));
  const outcome = await runTransferAction({ action: params.action, transferId: params.transferId ?? '', orgId: ctx.tokenOrgId, person, via: 'api', body });
  return apiResponse(ctx, outcome.body, outcome.status, body);
};
