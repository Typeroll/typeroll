// DELETE /api/sites/{siteId}/members/invites/{inviteId} — revoke an invite;
// its link stops working at once.

import type { APIRoute } from 'astro';
import { json, requireSiteAccess } from '../../../../../../../lib/access';
import { revokeSiteInvite } from '../../../../../../../lib/site-members';
import { noStore, sessionSiteMemberActor, siteMemberErrorResponse } from '../../../../../../../lib/site-member-routes';

export const DELETE: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const actor = await sessionSiteMemberActor(guard.value);
  if (!actor.ok) return actor.response;
  try {
    const invite = await revokeSiteInvite({ ref: { orgId: guard.value.owner_org_id, siteId: guard.value.site.id }, actor: actor.value, via: 'portal', inviteId: params.inviteId ?? '' });
    return noStore(json({ invite }));
  } catch (error) { return siteMemberErrorResponse(error); }
};
