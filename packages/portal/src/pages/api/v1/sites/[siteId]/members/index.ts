// GET /api/v1/sites/{siteId}/members — the site's people:
//     { members: [{ user_id, email, display_name, role, capabilities, added_at, added_by, updated_at }],
//       invites: [{ id, email, role, capabilities, state, created_by, created_at, expires_at, revoked_at, used_at }] }
//
// An organization API key of the owning organization, or a personal
// connection of one of its owners or administrators. Site keys, shares,
// site members and Extension credentials are refused. Same records as
// GET /api/sites/{siteId}/members (lib/site-members).

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { listSiteAccess } from '../../../../../../lib/site-members';
import { apiSiteMemberActor, isSiteMemberManager, managerRequired, noStore } from '../../../../../../lib/site-member-routes';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const actor = await apiSiteMemberActor(guard.value);
  if (!actor.ok) return actor.response;
  if (!isSiteMemberManager(actor.value)) return managerRequired(guard.value);
  return noStore(apiResponse(guard.value, await listSiteAccess({ orgId: guard.value.orgId, siteId: guard.value.siteId })));
};
