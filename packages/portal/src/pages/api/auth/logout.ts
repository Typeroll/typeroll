import type { APIRoute } from 'astro';
import { clearSession, revokeCurrentSession } from '../../../lib/auth';
import { getPortalAuth, oidcSignInConfig, signInMode } from '../../../lib/identity/portal-auth';
import { providerSignOutUrl, SIGNED_OUT_PATH } from '../../../lib/identity/oidc-logout';
import { AFTER_SIGN_OUT_COOKIE } from '../../../lib/identity/provider-only';
import { safeReturnPath } from '../../../lib/return-path';

// Sign-out deletes this browser's session on the server, so a copy of the
// cookie stops working as well, then deletes the cookie. Other devices and
// OAuth/MCP connections stay signed in. A session that began at the OpenID
// Connect provider continues to the provider's end_session_endpoint
// (RP-Initiated Logout, with the session's ID token as id_token_hint), which
// signs the person out there too and returns to "You are signed out".
// Otherwise, with provider-only sign-in the person lands on "You are signed
// out": /login itself would continue to the provider, which may sign them in
// again at once.
//
// POST only: a GET has no handler (404), so a link, an image or a top-level
// navigation from another site cannot sign anyone out. The middleware's
// origin check (csrf.ts) refuses a POST whose Origin is not the portal's, or
// that has none, before this runs; SameSite=Lax session cookies are not sent
// with a cross-site POST either.
//
// `next` in the form is the page to come back to, to sign in there as someone
// else (an invitation, a connection to approve). The provider's sign-out
// returns to one fixed address, so a short-lived cookie carries it over.
export const POST: APIRoute = async ({ request, cookies, redirect, url }) => {
  const form = request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded') ? await request.formData().catch(() => null) : null;
  const next = safeReturnPath(form?.get('next'));
  let ended: Awaited<ReturnType<typeof revokeCurrentSession>> = null;
  try {
    ended = await revokeCurrentSession(cookies);
  } catch (error) {
    // The browser is still signed out; only copies of the cookie stay valid
    // until they expire. Log without cookie or identity details.
    console.error('[logout] session revocation failed:', error instanceof Error ? error.message : 'unknown error');
  }
  clearSession(cookies);
  const atProvider = await providerSignOutUrl(ended, { auth: getPortalAuth(), oidc: readOidc() }).catch(error => {
    console.error('[logout] provider sign-out unavailable:', error instanceof Error ? error.message : 'unknown error');
    return null;
  });
  const standard = signInMode().kind === 'standard';
  if (next && (atProvider || !standard)) {
    cookies.set(AFTER_SIGN_OUT_COOKIE, next, { path: '/login', maxAge: 15 * 60, httpOnly: true, sameSite: 'lax', secure: url.protocol === 'https:' });
  }
  if (atProvider) return redirect(atProvider, 303);
  return redirect(standard ? next ?? '/' : SIGNED_OUT_PATH, 303);
};

function readOidc() {
  try { return oidcSignInConfig(); } catch { return null; }
}
