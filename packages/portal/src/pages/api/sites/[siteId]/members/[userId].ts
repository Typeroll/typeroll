// PATCH  /api/sites/{siteId}/members/{userId} — change a site member's role
//        and/or capabilities. Body: { role?, capabilities? }.
// DELETE /api/sites/{siteId}/members/{userId} — remove a site member, or
//        leave the site (a site member removing themselves).

import type { APIRoute } from 'astro';
import { json, requireSiteAccess } from '../../../../../lib/access';
import { removeSiteMember, updateSiteMember } from '../../../../../lib/site-members';
import { noStore, sessionSiteMemberActor, siteMemberErrorResponse } from '../../../../../lib/site-member-routes';

export const PATCH: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const actor = await sessionSiteMemberActor(guard.value);
  if (!actor.ok) return actor.response;
  try {
    const member = await updateSiteMember({
      ref: { orgId: guard.value.owner_org_id, siteId: guard.value.site.id }, actor: actor.value, via: 'portal',
      userId: params.userId ?? '', body: await request.json().catch(() => null),
    });
    return noStore(json({ member }));
  } catch (error) { return siteMemberErrorResponse(error); }
};

export const DELETE: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const actor = await sessionSiteMemberActor(guard.value);
  if (!actor.ok) return actor.response;
  try {
    return noStore(json(await removeSiteMember({ ref: { orgId: guard.value.owner_org_id, siteId: guard.value.site.id }, actor: actor.value, via: 'portal', userId: params.userId ?? '' })));
  } catch (error) { return siteMemberErrorResponse(error); }
};
