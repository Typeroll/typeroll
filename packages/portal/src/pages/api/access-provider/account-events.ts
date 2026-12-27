// The identity provider reports that a person deleted their account there
// (lib/access-provider/account-events.ts). Server to server: no cookie, no
// Origin (exempt from the CSRF check in lib/csrf.ts); a single-use token
// signed by the sign-in provider is the authorization. Only with provider-only
// sign-in, where the account is the provider's; 404 otherwise.
import type { APIRoute } from 'astro';
import { getStore } from '../../../lib/datastore';
import { receiveAccountEvent } from '../../../lib/access-provider/account-events';
import { getPortalAuth, oidcSignInConfig, signInMode } from '../../../lib/identity/portal-auth';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  let oidc: ReturnType<typeof oidcSignInConfig> = null;
  try { oidc = oidcSignInConfig(); } catch { oidc = null; }
  const auth = getPortalAuth();
  if (!auth || !oidc || signInMode().kind !== 'provider_only') return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return receiveAccountEvent(request, { auth, oidc, store: getStore });
};
