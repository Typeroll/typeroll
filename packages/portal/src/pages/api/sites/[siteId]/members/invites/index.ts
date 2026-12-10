// POST /api/sites/{siteId}/members/invites — invite a person to this site.
// Body: { email, role?: 'viewer' | 'editor' | 'builder', capabilities?: ('publish' | 'dns' | 'forms')[],
//         ttl_days?: 1–30, send_email?: boolean }.
// Returns { invite, invite_url, mail }. Owners and administrators of the
// owning organization only (lib/site-members).

import type { APIRoute } from 'astro';
import { json, requireSiteAccess } from '../../../../../../lib/access';
import { createSiteInvite } from '../../../../../../lib/site-members';
import { noStore, sessionSiteMemberActor, siteMemberErrorResponse } from '../../../../../../lib/site-member-routes';

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const actor = await sessionSiteMemberActor(guard.value);
  if (!actor.ok) return actor.response;
  const body = await request.json().catch(() => null);
  try {
    const created = await createSiteInvite({
      ref: { orgId: guard.value.owner_org_id, siteId: guard.value.site.id }, actor: actor.value, via: 'portal',
      body, send: (body as { send_email?: unknown } | null)?.send_email !== false,
    });
    return noStore(json(created, 201));
  } catch (error) { return siteMemberErrorResponse(error); }
};
