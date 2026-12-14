import type { APIRoute } from 'astro';
import { clearSession, revokeCurrentSession } from '../../../lib/auth';
import { signInMode } from '../../../lib/identity/portal-auth';

// Sign-out deletes this browser's session on the server, so a copy of the
// cookie stops working as well, then deletes the cookie. Other devices and
// OAuth/MCP connections stay signed in. With provider-only sign-in the person
// lands on "You are signed out": /login itself would continue to the provider,
// which may sign them in again at once.
export const POST: APIRoute = async ({ cookies, redirect }) => {
  try {
    await revokeCurrentSession(cookies);
  } catch (error) {
    // The browser is still signed out; only copies of the cookie stay valid
    // until they expire. Log without cookie or identity details.
    console.error('[logout] session revocation failed:', error instanceof Error ? error.message : 'unknown error');
  }
  clearSession(cookies);
  return redirect(signInMode().kind === 'provider_only' ? '/login?signed_out=1' : '/');
};
