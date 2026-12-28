import { limitAuthRequest } from '../../../lib/auth-request';
import type { APIRoute } from 'astro';
import { json, requireSession } from '../../../lib/access';
import { createOrganization, organizationNameFrom } from '../../../lib/organization-onboarding';
import { rememberOrganization, selectOrganization } from '../../../lib/organization-session';

export const POST: APIRoute = async ({ request, cookies }) => {
  // requireSession accepts pending sessions (orgId may be undefined).
  const guard = await requireSession(cookies);
  if (!guard.ok) return guard.response;
  const { userId, email, displayName } = guard.value;
  const limited = await limitAuthRequest(`create-org:${userId}`, 5, 3_600_000);
  if (limited) return limited;
  if (guard.value.orgId) await rememberOrganization(userId, guard.value.orgId);

  let name: string;
  try {
    name = organizationNameFrom(((await request.json()) as { name?: unknown }).name);
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  const result = await createOrganization({ userId, email, displayName }, name, request.headers.get('Idempotency-Key'));
  if (result.orgId) selectOrganization(cookies, userId, result.orgId);
  return json(result.body, result.status);
};
