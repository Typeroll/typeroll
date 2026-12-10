// POST /api/v1/sites/{siteId}/members/invites/{inviteId}/resend — mail an
// active invite again. Returns { invite, invite_url, mail }.

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey } from '../../../../../../../../lib/api-auth';
import { resendSiteInvite } from '../../../../../../../../lib/site-members';
import { apiSiteMemberActor, noStore, siteMemberErrorResponse } from '../../../../../../../../lib/site-member-routes';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const actor = await apiSiteMemberActor(ctx);
  if (!actor.ok) return actor.response;
  try {
    return noStore(apiResponse(ctx, await resendSiteInvite({ ref: { orgId: ctx.orgId, siteId: ctx.siteId }, actor: actor.value, via: 'api', inviteId: params.inviteId ?? '' })));
  } catch (error) { return siteMemberErrorResponse(error, ctx); }
};
