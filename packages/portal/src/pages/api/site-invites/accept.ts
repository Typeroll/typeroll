// POST /api/site-invites/accept — accept a site invite as the signed-in
// person. Body: { token } (the token or the whole invite link). The person
// needs a confirmed email address equal to the invited one, and no
// organization: a site member is not a member of the site's organization.

import type { APIRoute } from 'astro';
import { json, requireSession } from '../../../lib/access';
import { limitAuthRequest } from '../../../lib/auth-request';
import { acceptSiteInvite, siteInviteTokenFromInput } from '../../../lib/site-members';
import { noStore, siteMemberErrorResponse } from '../../../lib/site-member-routes';

export const POST: APIRoute = async ({ request, cookies }) => {
  const guard = await requireSession(cookies);
  if (!guard.ok) return guard.response;
  const session = guard.value;
  const limited = await limitAuthRequest(`accept-site-invite:${session.userId}`, 20, 600_000);
  if (limited) return limited;
  const body = await request.json().catch(() => null) as { token?: unknown } | null;
  const token = typeof body?.token === 'string' ? siteInviteTokenFromInput(body.token) : '';
  if (!token) return json({ error: 'Token is required', code: 'invite_invalid' }, 400);
  try {
    const ref = await acceptSiteInvite(token, { userId: session.userId, email: session.email, displayName: session.displayName ?? null });
    return noStore(json({ ok: true, org_id: ref.orgId, site_id: ref.siteId, url: `/app/sites/${encodeURIComponent(ref.siteId)}` }));
  } catch (error) { return siteMemberErrorResponse(error); }
};
