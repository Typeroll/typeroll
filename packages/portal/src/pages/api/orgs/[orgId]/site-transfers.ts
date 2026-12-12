// GET /api/orgs/{orgId}/site-transfers?direction=incoming|outgoing&status=…
// — site transfers this Organization sends or receives, newest first.
// Owners and administrators only. Same records as
// GET /api/v1/organization/site-transfers (lib/site-transfer).

import type { APIRoute } from 'astro';
import { json } from '../../../../lib/access';
import { requireMemberManager } from '../../../../lib/member-routes';
import { noStore } from '../../../../lib/site-member-routes';
import { listSiteTransfers } from '../../../../lib/site-transfer/service';

export const GET: APIRoute = async ({ cookies, params, url }) => {
  const guard = await requireMemberManager(cookies, params.orgId);
  if (!guard.ok) return guard.response;
  const transfers = await listSiteTransfers(guard.value.orgId, { direction: url.searchParams.get('direction'), status: url.searchParams.get('status') });
  return noStore(json({ transfers }));
};
