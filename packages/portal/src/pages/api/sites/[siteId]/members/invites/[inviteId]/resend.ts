// POST /api/sites/{siteId}/members/invites/{inviteId}/resend — mail an
// active invite again. Returns the same link.

import type { APIRoute } from 'astro';
import { json, requireSiteAccess } from '../../../../../../../lib/access';
import { resendSiteInvite } from '../../../../../../../lib/site-members';
import { noStore, sessionSiteMemberActor, siteMemberErrorResponse } from '../../../../../../../lib/site-member-routes';

export const POST: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const actor = await sessionSiteMemberActor(guard.value);
  if (!actor.ok) return actor.response;
  try {
    return noStore(json(await resendSiteInvite({ ref: { orgId: guard.value.owner_org_id, siteId: guard.value.site.id }, actor: actor.value, via: 'portal', inviteId: params.inviteId ?? '' })));
  } catch (error) { return siteMemberErrorResponse(error); }
};
