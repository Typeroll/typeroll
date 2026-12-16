import type { APIRoute } from 'astro';
import { clearSession, revokeCurrentSession } from '../../../lib/auth';
import { getPortalAuth, oidcSignInConfig, signInMode } from '../../../lib/identity/portal-auth';
import { providerSignOutUrl, SIGNED_OUT_PATH } from '../../../lib/identity/oidc-logout';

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
export const POST: APIRoute = async ({ cookies, redirect }) => {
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
  if (atProvider) return redirect(atProvider, 303);
  return redirect(signInMode().kind === 'provider_only' ? SIGNED_OUT_PATH : '/');
};

function readOidc() {
  try { return oidcSignInConfig(); } catch { return null; }
}
