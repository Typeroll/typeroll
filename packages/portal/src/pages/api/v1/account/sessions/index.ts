// GET /api/v1/account/sessions → { sessions }: the browsers the person is signed in on. Never a session token.
// Only a device of the Typeroll app (lib/mobile-account.ts).

import type { APIRoute } from 'astro';
import { listBrowserSessions } from '../../../../../lib/account-security';
import { accountJson, requireMobileDevice } from '../../../../../lib/mobile-account';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  const guard = await requireMobileDevice(request);
  if (!guard.ok) return guard.response;
  return accountJson({ sessions: (await listBrowserSessions(guard.value.userId)).map(({ current: _current, ...session }) => session) });
};
