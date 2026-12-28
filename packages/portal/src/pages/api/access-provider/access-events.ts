// Events from the identity provider: access changed, an account deleted
// (lib/access-provider/access-events.ts). Server to server: no cookie, no
// Origin (exempt from the CSRF check in lib/csrf.ts); a single-use token
// signed by the sign-in provider is the authorization. Only with provider-only
// sign-in and at least one event name configured; 404 otherwise.
import type { APIRoute } from 'astro';
import { getStore } from '../../../lib/datastore';
import { boundAccessProvider } from '../../../lib/access-provider';
import { accessEventNames, receiveAccessEvent, type AccessEventNames } from '../../../lib/access-provider/access-events';
import { getPortalAuth, oidcSignInConfig, signInMode } from '../../../lib/identity/portal-auth';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  let oidc: ReturnType<typeof oidcSignInConfig> = null;
  let names: AccessEventNames | null = null;
  try { oidc = oidcSignInConfig(); names = accessEventNames(); } catch { oidc = null; }
  const auth = getPortalAuth();
  if (!auth || !oidc || !names || (!names.accessChanged && !names.accountDeleted) || signInMode().kind !== 'provider_only') {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  return receiveAccessEvent(request, { auth, oidc, names, service: boundAccessProvider(), store: getStore });
};
