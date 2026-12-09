// GET  /api/sites/{siteId}/deletion — what deleting this site removes and
//                                     keeps, and what stops it (the dialog)
// POST /api/sites/{siteId}/deletion — { confirm_name, reason?, next? }: one
//                                     bounded step of the one-step deletion
//
// The portal (session) door of Site settings › Advanced › Delete this site.
// The steps are in lib/site-deletion-run.ts; the deletion itself is
// lib/site-deletion.ts, shared with the two-step API route
// /api/v1/sites/{siteId}/deletion (MCP get_site_deletion_inventory and
// delete_site). Same authority as there: an owner of the organization that
// owns the site. A share never qualifies, however privileged.

import type { APIRoute } from 'astro';
import { json, requireSiteAccess, type SiteContext } from '../../../../lib/access';
import { organizationMembership } from '../../../../lib/organization-session';
import { siteDeletionInventory } from '../../../../lib/site-deletion';
import { runSiteDeletionStep, siteDeletionSummary } from '../../../../lib/site-deletion-run';

const OWNER_ONLY = 'Only an owner of the organization that owns this site can delete it.';

async function requireSiteOwner(ctx: SiteContext): Promise<Response | null> {
  if (!ctx.is_owner) return json({ error: OWNER_ONLY, code: 'owner_authority_required' }, 403);
  const membership = await organizationMembership(ctx.session.userId, ctx.owner_org_id);
  if (membership?.role !== 'owner') return json({ error: OWNER_ONLY, code: 'owner_authority_required' }, 403);
  return null;
}

const noStore = (response: Response) => { response.headers.set('Cache-Control', 'no-store'); return response; };

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const refused = await requireSiteOwner(guard.value);
  if (refused) return refused;
  const { site, owner_org_id } = guard.value;
  const inventory = await siteDeletionInventory(owner_org_id, site, `/api/v1/sites/${site.id}/deletion`);
  return noStore(json(siteDeletionSummary(site, inventory)));
};

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const refused = await requireSiteOwner(guard.value);
  if (refused) return refused;
  const { session, site, owner_org_id } = guard.value;
  const body = await request.json().catch(() => null);
  const outcome = await runSiteDeletionStep({ orgId: owner_org_id, site, userId: session.userId, body });
  return noStore(json(outcome.body, outcome.status));
};
