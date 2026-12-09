// Turn a demo site into an ordinary site — the portal (session) door behind
// "Make it a website" on the Site overview.
//
// The rules live in lib/site-promotion.ts and are shared with the public API
// route /api/v1/sites/{siteId}/promote (MCP `promote_demo_site`), so this file
// only reads the session credential. The overview's script posts JSON and
// gets JSON; a plain form post (before the script ran) returns to the
// overview with the outcome.

import type { APIRoute } from 'astro';
import { requireSiteAccess, requireSiteLifecycleChange, json } from '../../../../lib/access';
import { promoteDemoSite, promotionReturnUrl } from '../../../../lib/site-promotion';
import { wantsPageAfterLifecycle } from '../../../../lib/site-lifecycle-form';

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const allowed = requireSiteLifecycleChange(guard.value);
  if (!allowed.ok) return allowed.response;
  const { site, owner_org_id } = guard.value;
  const outcome = await promoteDemoSite({ ownerOrgId: owner_org_id, site });
  if (wantsPageAfterLifecycle(request)) return new Response(null, { status: 303, headers: { location: promotionReturnUrl(site.id, outcome.status < 400) } });
  return json(outcome.body, outcome.status);
};
