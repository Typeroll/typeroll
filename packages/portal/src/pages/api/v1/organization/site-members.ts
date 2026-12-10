// GET /api/v1/organization/site-members — everyone with access to one of the
// organization's sites as a site member, grouped by person, and the active
// site invites: { people: [{ user_id, email, display_name, sites: [...] }], invites: [...] }.
//
// An organization API key, or a personal connection of an owner or
// administrator in the organization named by Typeroll-Organization. Same
// records as GET /api/orgs/{orgId}/site-members.

import type { APIRoute } from 'astro';
import { apiError, apiResponse } from '../../../../lib/api-auth';
import { requireApiMemberActor } from '../../../../lib/member-api';
import { listOrganizationSiteAccess } from '../../../../lib/site-members';

export const GET: APIRoute = async ({ request }) => {
  const guard = await requireApiMemberActor(request);
  if (!guard.ok) return guard.response;
  const { ctx, actor } = guard.value;
  if (actor.role !== 'owner' && actor.role !== 'admin') return apiError('Only organization owners and administrators can see who has access to the sites.', 403, ctx, { code: 'site_member_permission' });
  const response = apiResponse(ctx, await listOrganizationSiteAccess(ctx.tokenOrgId));
  response.headers.set('Cache-Control', 'no-store');
  return response;
};
