// POST /api/v1/account/organization-invitations  { token } → { organization: { id } }
//
// Accept an invitation to an Organization as the signed-in person; `token` is
// the token or the whole invitation link (lib/organization-onboarding.ts).
// Only a device of the Typeroll app (lib/mobile-account.ts). Answers 409
// `access_managed_externally` where an external access provider decides who
// belongs to an Organization.

import type { APIRoute } from 'astro';
import { limitAuthRequest } from '../../../../lib/auth-request';
import { membershipManagedResponse } from '../../../../lib/access-provider/managed';
import { accountJson, auditAccountChange, requireMobileDevice } from '../../../../lib/mobile-account';
import { joinOrganization } from '../../../../lib/organization-onboarding';

export const prerender = false;

export const POST: APIRoute = async ({ request, url }) => {
  const guard = await requireMobileDevice(request);
  if (!guard.ok) return guard.response;
  const managed = await membershipManagedResponse(url);
  if (managed) return managed;
  const limited = await limitAuthRequest(`join-org:${guard.value.userId}`, 20, 600_000);
  if (limited) return limited;
  const body = await request.json().catch(() => null) as { token?: unknown } | null;
  if (!body) return accountJson({ error: 'Invalid JSON body' }, 400);
  const result = await joinOrganization(guard.value, typeof body.token === 'string' ? body.token.trim() : '');
  await auditAccountChange(request, guard.value, { action: 'accept_organization_invitation', status: result.orgId ? 200 : result.status, orgId: result.orgId });
  return result.orgId ? accountJson({ organization: { id: result.orgId } }) : accountJson(result.body, result.status);
};
