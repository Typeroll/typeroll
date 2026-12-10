// GET /api/sites/{siteId}/members — the site's people: site members and
// invites. Owners and administrators of the owning organization only.
// The public-API equivalent is GET /api/v1/sites/{siteId}/members; both use
// lib/site-members.

import type { APIRoute } from 'astro';
import { json, requireSiteAccess } from '../../../../../lib/access';
import { listSiteAccess } from '../../../../../lib/site-members';
import { isSiteMemberManager, managerRequired, noStore, sessionSiteMemberActor } from '../../../../../lib/site-member-routes';

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const actor = await sessionSiteMemberActor(guard.value);
  if (!actor.ok) return actor.response;
  if (!isSiteMemberManager(actor.value)) return managerRequired();
  return noStore(json(await listSiteAccess({ orgId: guard.value.owner_org_id, siteId: guard.value.site.id })));
};
