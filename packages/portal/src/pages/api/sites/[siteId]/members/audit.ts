// GET /api/sites/{siteId}/members/audit — who invited, changed and removed
// whom on this site, newest first. Records are kept for two years.

import type { APIRoute } from 'astro';
import { json, requireSiteAccess } from '../../../../../lib/access';
import { listSiteMemberAudit } from '../../../../../lib/site-members';
import { isSiteMemberManager, managerRequired, noStore, sessionSiteMemberActor } from '../../../../../lib/site-member-routes';

export const GET: APIRoute = async ({ cookies, params, locals, request }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const actor = await sessionSiteMemberActor(guard.value);
  if (!actor.ok) return actor.response;
  if (!isSiteMemberManager(actor.value)) return managerRequired();
  const limit = Number(new URL(request.url).searchParams.get('limit') ?? '') || undefined;
  return noStore(json({ entries: await listSiteMemberAudit({ orgId: guard.value.owner_org_id, siteId: guard.value.site.id }, { limit }) }));
};
