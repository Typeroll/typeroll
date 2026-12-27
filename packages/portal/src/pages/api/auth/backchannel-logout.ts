// OpenID Connect Back-Channel Logout 1.0 (lib/identity/oidc-logout.ts): the
// sign-in provider posts a logout token here when the person signs out at the
// provider or in another application; it ends sessions and the devices of the
// Typeroll app signed in through them. Server to server: no cookie, no Origin
// (exempt from the CSRF check in lib/csrf.ts); the token's signature is the
// authorization. Register `<portal>/api/auth/backchannel-logout` at the
// provider as the client's backchannel_logout_uri.
import type { APIRoute } from 'astro';
import { getStore } from '../../../lib/datastore';
import { getPortalAuth, oidcSignInConfig } from '../../../lib/identity/portal-auth';
import { receiveBackchannelLogout } from '../../../lib/identity/oidc-logout';
import { revokeMobileDevices } from '../../../lib/api-keys';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  let oidc: ReturnType<typeof oidcSignInConfig> = null;
  try { oidc = oidcSignInConfig(); } catch { oidc = null; }
  const auth = getPortalAuth();
  if (!auth || !oidc) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  // Signing out at the provider also signs out the devices of the Typeroll app (lib/mobile-app.ts).
  return receiveBackchannelLogout(request, { auth, oidc, store: getStore, revokeDevices: revokeMobileDevices });
};
