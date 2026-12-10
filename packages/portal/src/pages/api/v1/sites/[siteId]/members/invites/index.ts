// POST /api/v1/sites/{siteId}/members/invites — invite a person to this site.
// Body: { email, role?: 'viewer' | 'editor' | 'builder' (editor), capabilities?: ('publish' | 'dns' | 'forms')[],
//         ttl_days?: 1–30 (7), send_email?: boolean (true) }.
// Returns 201 { invite, invite_url, mail }. The invite is bound to the email
// address and used once. Same rules as the portal (lib/site-members).

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey } from '../../../../../../../lib/api-auth';
import { createSiteInvite } from '../../../../../../../lib/site-members';
import { apiSiteMemberActor, noStore, siteMemberErrorResponse } from '../../../../../../../lib/site-member-routes';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const actor = await apiSiteMemberActor(ctx);
  if (!actor.ok) return actor.response;
  const body = await request.json().catch(() => null);
  try {
    const created = await createSiteInvite({
      ref: { orgId: ctx.orgId, siteId: ctx.siteId }, actor: actor.value, via: 'api',
      body, send: (body as { send_email?: unknown } | null)?.send_email !== false,
    });
    return noStore(apiResponse(ctx, created, 201, body));
  } catch (error) { return siteMemberErrorResponse(error, ctx); }
};
