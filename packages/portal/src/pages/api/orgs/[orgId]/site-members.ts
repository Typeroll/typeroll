// GET /api/orgs/{orgId}/site-members — everyone with access to one of the
// organization's sites as a site member, grouped by person, and the active
// site invites. Owners and administrators only. Organization members are
// listed by GET /api/orgs/{orgId}/members.

import type { APIRoute } from 'astro';
import { json } from '../../../../lib/access';
import { requireMemberManager } from '../../../../lib/member-routes';
import { listOrganizationSiteAccess } from '../../../../lib/site-members';
import { noStore } from '../../../../lib/site-member-routes';

export const GET: APIRoute = async ({ cookies, params }) => {
  const guard = await requireMemberManager(cookies, params.orgId);
  if (!guard.ok) return guard.response;
  return noStore(json(await listOrganizationSiteAccess(guard.value.orgId)));
};
