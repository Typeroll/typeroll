// POST /api/v1/sites/{siteId}/promote — turn a demo site into an ordinary site.
//
// Same rules as the portal's "Make it a website" on the Site overview
// (lib/site-promotion.ts): owner-organization admins only, as for archiving;
// idempotent, so an ordinary site answers 200 with `promoted: false`; an
// archived demo is refused until it is restored. No body is needed.
// Answers { site, kind: "site", promoted }.

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey, requireApiSiteLifecycleChange } from '../../../../../lib/api-auth';
import { promoteDemoSite } from '../../../../../lib/site-promotion';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const allowed = await requireApiSiteLifecycleChange(guard.value);
  if (!allowed.ok) return allowed.response;
  const ctx = allowed.value;
  const outcome = await promoteDemoSite({ ownerOrgId: ctx.orgId, site: ctx.site });
  return apiResponse(ctx, outcome.body, outcome.status, { action: 'promote' });
};
