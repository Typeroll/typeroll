// GET /api/v1/organization/shared-sites — the Sites other Organizations share
// with this one: { shared_sites: [...] } are in effect (accepted),
// { pending_shares: [...] } are offered and grant nothing until accepted with
// POST /api/v1/organization/shared-sites/{share_id}.
//
// An organization API key, or a personal connection of an owner or
// administrator in the Organization named by Typeroll-Organization. A key
// bound to one Site is refused. Same records as GET /api/me/shared-sites.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireAnyApiKey } from '../../../../lib/api-auth';
import { hydrateCanonicalSharedSites, listPendingShares } from '../../../../lib/shares';

export const ORG_KEY_REQUIRED = 'An organization API key or a personal connection is required for the Sites shared with the Organization. This key is bound to a single site.';

export const GET: APIRoute = async ({ request }) => {
  const guard = await requireAnyApiKey(request);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.tokenSiteId !== null) return apiError(ORG_KEY_REQUIRED, 403, ctx);
  const [shared, pending] = await Promise.all([hydrateCanonicalSharedSites(ctx.tokenOrgId), listPendingShares(ctx.tokenOrgId)]);
  return apiResponse(ctx, {
    shared_sites: shared.map(({ share, site }) => ({
      share_id: share.id, site_id: site.id, site_name: site.name, owner_org_id: share.owner_org_id,
      permission: share.permission, shared_at: share.created_at,
    })),
    pending_shares: pending,
  });
};
