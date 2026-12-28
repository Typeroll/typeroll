// GET /api/v1/organization/access-groups — the access groups of the
// Organization (the key's, or the one Typeroll-Organization names for a
// personal connection) that new Sites can be created in and Sites moved
// between: { managed_by: "core" | "provider", label: { singular, plural },
// groups: [{ id, name, default, internal, can_create_sites, can_move_sites }] }.
// `label` is what people call an access group here: the provider's word (for
// example "workspace"), else "access group".
//
// Without an external access provider (`managed_by: "core"`) there is one
// group, the default (`id: null`). With one, the caller's groups as the
// provider answers them; an Organization API key carries no person and sees
// only the default group. Rules: lib/access-provider/site-groups.ts.
//
// A personal connection of an owner or administrator, or of any other member
// who may create a Site in the Organization (as the portal's New site page
// decides, authorizeSiteCreation): the route exists to choose `access_group`
// for a new Site. Another member is refused with 403 site_create_not_allowed.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireAnyApiKey } from '../../../../lib/api-auth';
import { authorizeSiteCreation } from '../../../../lib/access-provider/site-creation';
import { organizationAccessGroups } from '../../../../lib/access-provider/site-groups';

export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAnyApiKey(request);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.tokenSiteId !== null) return apiError('Access groups belong to the Organization: use an organization API key or a personal connection. This key is bound to a single site.', 403, ctx);
  if (ctx.personalUserId && ctx.organizationAdmin === false) {
    const creation = await authorizeSiteCreation(ctx.personalUserId, ctx.tokenOrgId);
    if (!creation.ok) return creation.response;
  }
  const response = apiResponse(ctx, await organizationAccessGroups(ctx.personalUserId ?? null, ctx.tokenOrgId));
  response.headers.set('Cache-Control', 'no-store');
  return response;
};
