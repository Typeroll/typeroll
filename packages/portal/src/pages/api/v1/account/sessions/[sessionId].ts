// DELETE /api/v1/account/sessions/{id} → { ended: true }: sign out one of the person's own browsers.
// Only a device of the Typeroll app (lib/mobile-account.ts).

import type { APIRoute } from 'astro';
import { endBrowserSession } from '../../../../../lib/account-security';
import { accountJson, auditAccountChange, requireMobileDevice } from '../../../../../lib/mobile-account';

export const prerender = false;

export const DELETE: APIRoute = async ({ request, params }) => {
  const guard = await requireMobileDevice(request);
  if (!guard.ok) return guard.response;
  const id = params.sessionId ?? '';
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !await endBrowserSession(guard.value.userId, id)) return accountJson({ error: 'Session not found', code: 'not_found' }, 404);
  await auditAccountChange(request, guard.value, { action: 'end_session', status: 200 });
  return accountJson({ ended: true, id });
};
