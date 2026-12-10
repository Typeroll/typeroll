// GET /api/v1/sites/{siteId}/members/audit — who invited, changed and
// removed whom on this site, newest first: { entries: [...] }. Records are
// kept for two years. Same managers as GET …/members.

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { listSiteMemberAudit } from '../../../../../../lib/site-members';
import { apiSiteMemberActor, isSiteMemberManager, managerRequired, noStore } from '../../../../../../lib/site-member-routes';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const actor = await apiSiteMemberActor(guard.value);
  if (!actor.ok) return actor.response;
  if (!isSiteMemberManager(actor.value)) return managerRequired(guard.value);
  const limit = Number(new URL(request.url).searchParams.get('limit') ?? '') || undefined;
  return noStore(apiResponse(guard.value, { entries: await listSiteMemberAudit({ orgId: guard.value.orgId, siteId: guard.value.siteId }, { limit }) }));
};
