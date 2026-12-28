import { limitAuthRequest } from '../../../../lib/auth-request';
import type { APIRoute } from 'astro';
import { json, requireSession } from '../../../../lib/access';
import { joinOrganization } from '../../../../lib/organization-onboarding';
import { rememberOrganization, selectOrganization } from '../../../../lib/organization-session';

export const POST: APIRoute = async ({ request, cookies }) => {
  const guard = await requireSession(cookies);
  if (!guard.ok) return guard.response;
  const session = guard.value;
  const limited = await limitAuthRequest(`join-org:${session.userId}`, 20, 600_000);
  if (limited) return limited;

  let rawToken: string;
  try {
    const body = (await request.json()) as { token?: unknown };
    rawToken = typeof body.token === 'string' ? body.token.trim() : '';
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  const result = await joinOrganization(session, rawToken);
  if (result.orgId) {
    if (session.orgId) await rememberOrganization(session.userId, session.orgId);
    selectOrganization(cookies, session.userId, result.orgId);
  }
  return json(result.body, result.status);
};
