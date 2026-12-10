// PATCH  /api/v1/sites/{siteId}/members/{userId} — change a site member's
//        role and/or capabilities. Body: { role?, capabilities? }.
// DELETE /api/v1/sites/{siteId}/members/{userId} — remove a site member; a
//        site member's own personal connection may remove itself (leave).

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { removeSiteMember, updateSiteMember } from '../../../../../../lib/site-members';
import { apiSiteMemberActor, noStore, siteMemberErrorResponse } from '../../../../../../lib/site-member-routes';

export const PATCH: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const actor = await apiSiteMemberActor(ctx);
  if (!actor.ok) return actor.response;
  const body = await request.json().catch(() => null);
  try {
    const member = await updateSiteMember({ ref: { orgId: ctx.orgId, siteId: ctx.siteId }, actor: actor.value, via: 'api', userId: params.userId ?? '', body });
    return noStore(apiResponse(ctx, { member }, 200, body));
  } catch (error) { return siteMemberErrorResponse(error, ctx); }
};

export const DELETE: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId, { allowArchivedWrites: true, siteMemberSelfService: true });
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const actor = await apiSiteMemberActor(ctx);
  if (!actor.ok) return actor.response;
  try {
    return noStore(apiResponse(ctx, await removeSiteMember({ ref: { orgId: ctx.orgId, siteId: ctx.siteId }, actor: actor.value, via: 'api', userId: params.userId ?? '' })));
  } catch (error) { return siteMemberErrorResponse(error, ctx); }
};
