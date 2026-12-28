// POST /api/v1/account/organizations  { name } → { organization: { id, name } }
//
// Create an Organization the person owns, as on the portal's onboarding page
// (lib/organization-onboarding.ts). `Idempotency-Key` makes a retry finish the
// same creation. Only a device of the Typeroll app (lib/mobile-account.ts).
// Answers 409 `access_managed_externally` where an external access provider
// decides who belongs to an Organization (lib/access-provider/managed.ts).

import type { APIRoute } from 'astro';
import { limitAuthRequest } from '../../../../lib/auth-request';
import { membershipManagedResponse } from '../../../../lib/access-provider/managed';
import { accountJson, auditAccountChange, requireMobileDevice } from '../../../../lib/mobile-account';
import { createOrganization, organizationNameFrom } from '../../../../lib/organization-onboarding';

export const prerender = false;

export const POST: APIRoute = async ({ request, url }) => {
  const guard = await requireMobileDevice(request);
  if (!guard.ok) return guard.response;
  const managed = await membershipManagedResponse(url);
  if (managed) return managed;
  const limited = await limitAuthRequest(`create-org:${guard.value.userId}`, 5, 3_600_000);
  if (limited) return limited;
  const body = await request.json().catch(() => null) as { name?: unknown } | null;
  if (!body) return accountJson({ error: 'Invalid JSON body' }, 400);
  const name = organizationNameFrom(body.name);
  const result = await createOrganization(guard.value, name, request.headers.get('Idempotency-Key'));
  await auditAccountChange(request, guard.value, { action: 'create_organization', status: result.orgId ? 201 : result.status, orgId: result.orgId, body: { name } });
  return result.orgId ? accountJson({ organization: { id: result.orgId, name }, ...(result.body.reused ? { reused: true } : {}) }, 201) : accountJson(result.body, result.status);
};
