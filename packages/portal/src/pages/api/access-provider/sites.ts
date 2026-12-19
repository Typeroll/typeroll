// The external access provider asks which Sites one of its Organizations or
// groups still has, before it lets someone delete it
// (lib/access-provider/organization-sites.ts). Server to server: no cookie, no
// Origin (exempt from the CSRF check in lib/csrf.ts); a token signed by the
// sign-in provider is the authorization. 404 without a bound provider that
// supports it, or without OpenID Connect sign-in.
import type { APIRoute } from 'astro';
import { linkedAccessProvider } from '../../../lib/access-provider';
import { receiveOrganizationSites } from '../../../lib/access-provider/organization-sites';
import { getPortalAuth, oidcSignInConfig } from '../../../lib/identity/portal-auth';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  let oidc: ReturnType<typeof oidcSignInConfig> = null;
  try { oidc = oidcSignInConfig(); } catch { oidc = null; }
  const auth = getPortalAuth();
  const service = linkedAccessProvider();
  if (!auth || !oidc || typeof service?.organizationFor !== 'function') return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return receiveOrganizationSites(request, { auth, oidc, service });
};
