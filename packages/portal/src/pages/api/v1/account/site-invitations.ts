// POST /api/v1/account/site-invitations  { token } → { site: { id, organization_id } }
//
// Accept an invitation to a single Site as the signed-in person; `token` is the
// token or the whole invitation link. The rules are the portal's
// (lib/site-members.ts): the invited address, and not already a member of the
// Site's Organization. Only a device of the Typeroll app
// (lib/mobile-account.ts). Answers 409 `access_managed_externally` where an
// external access provider decides access.

import type { APIRoute } from 'astro';
import { limitAuthRequest } from '../../../../lib/auth-request';
import { membershipManagedResponse } from '../../../../lib/access-provider/managed';
import { accountJson, auditAccountChange, requireMobileDevice } from '../../../../lib/mobile-account';
import { acceptSiteInvite, siteInviteTokenFromInput } from '../../../../lib/site-members';
import { noStore, siteMemberErrorResponse } from '../../../../lib/site-member-routes';

export const prerender = false;

export const POST: APIRoute = async ({ request, url }) => {
  const guard = await requireMobileDevice(request);
  if (!guard.ok) return guard.response;
  const managed = await membershipManagedResponse(url);
  if (managed) return managed;
  const person = guard.value;
  const limited = await limitAuthRequest(`accept-site-invite:${person.userId}`, 20, 600_000);
  if (limited) return limited;
  const body = await request.json().catch(() => null) as { token?: unknown } | null;
  const token = typeof body?.token === 'string' ? siteInviteTokenFromInput(body.token) : '';
  if (!token) return accountJson({ error: 'Token is required', code: 'invite_invalid' }, 400);
  try {
    const ref = await acceptSiteInvite(token, { userId: person.userId, email: person.email, displayName: person.displayName });
    await auditAccountChange(request, person, { action: 'accept_site_invitation', status: 200, orgId: ref.orgId, siteId: ref.siteId });
    return accountJson({ site: { id: ref.siteId, organization_id: ref.orgId } });
  } catch (error) {
    const refused = noStore(siteMemberErrorResponse(error));
    await auditAccountChange(request, person, { action: 'accept_site_invitation', status: refused.status });
    return refused;
  }
};
