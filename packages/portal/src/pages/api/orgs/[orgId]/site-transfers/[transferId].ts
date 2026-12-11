// GET /api/orgs/{orgId}/site-transfers/{transferId} — one transfer as this
// Organization sees it: the inventory both parties confirm, whether the site
// still matches it, what the receiving side must settle, progress and audit.

import type { APIRoute } from 'astro';
import { json } from '../../../../../lib/access';
import { requireMemberManager } from '../../../../../lib/member-routes';
import { noStore } from '../../../../../lib/site-member-routes';
import { readTransferFor } from '../../../../../lib/site-transfer/routes';

export const GET: APIRoute = async ({ cookies, params }) => {
  const guard = await requireMemberManager(cookies, params.orgId);
  if (!guard.ok) return guard.response;
  const outcome = await readTransferFor(params.transferId ?? '', guard.value.orgId);
  return noStore(json(outcome.body, outcome.status));
};
