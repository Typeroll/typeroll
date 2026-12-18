// The portal session routes for invitations at an external access provider
// (pages/api/orgs/[orgId]/access-invitations). A browser session only: an API
// key or a personal connection never reaches them, and a request without a
// session is refused before the provider is asked anything. The portal's
// origin check for changes (lib/csrf.ts) runs in the middleware.

import type { AstroCookies } from 'astro';
import { json } from './access';
import { InvitationError } from './access-provider/invitations';
import { externalAccessActive } from './access-provider';
import { getSession } from './auth';

const REFUSAL = { 'Cache-Control': 'no-store' };

/** Run `work` for the signed-in person in the Organization they work in, and answer its refusals. */
export async function accessInvitationRoute(cookies: AstroCookies, orgId: string | undefined, work: (person: { userId: string; orgId: string }) => Promise<unknown>): Promise<Response> {
  const answer = (body: unknown, status = 200) => {
    const response = json(body, status);
    for (const [name, value] of Object.entries(REFUSAL)) response.headers.set(name, value);
    return response;
  };
  const session = await getSession(cookies);
  if (!session) return answer({ error: 'Sign in first.', code: 'unauthenticated' }, 401);
  if (!externalAccessActive() || !orgId || session.orgId !== orgId) return answer({ error: 'Organization not found.', code: 'not_found' }, 404);
  try {
    return answer(await work({ userId: session.userId, orgId }));
  } catch (error) {
    if (!(error instanceof InvitationError)) throw error;
    return answer({ error: error.message, code: error.code }, error.status);
  }
}

export async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InvitationError('invalid_request', 'Send a JSON object.');
  return body as Record<string, unknown>;
}

export function siteIdOf(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new InvitationError('invalid_request', 'site_id must be the id of a Site.');
  return value;
}
