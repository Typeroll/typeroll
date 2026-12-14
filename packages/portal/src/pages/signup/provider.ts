// GET /signup/provider[?next=<portal path>]
//
// A link that starts account creation at the deployment's OpenID Connect
// provider (OIDC_SIGNIN_SIGNUP=on), for example from a marketing site's
// "Get started": it continues straight to the provider's sign-up page, and the
// person returns signed in. Without provider sign-up it opens the login
// page's account creation; someone already signed in goes to the portal.
// See lib/identity/provider-sign-up.ts.

import type { APIRoute } from 'astro';
import { getSessionIdentity, isAccountSignInConfigured } from '../../lib/auth';
import { AccessProviderFailure } from '../../lib/access-provider/errors';
import { getPortalAuth, oidcSignInConfig } from '../../lib/identity/portal-auth';
import { startProviderSignUp } from '../../lib/identity/provider-sign-up';
import { safeReturnPath } from '../../lib/return-path';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, request, url }) => {
  const next = safeReturnPath(url.searchParams.get('next'));
  // A session whose access cannot be checked right now is treated as signed out, as on /login.
  const session = await getSessionIdentity(cookies).catch(error => {
    if (error instanceof AccessProviderFailure) return null;
    throw error;
  });
  if (session) return new Response(null, { status: 303, headers: { location: next ?? '/app', 'cache-control': 'no-store' } });
  const ready = isAccountSignInConfigured();
  return startProviderSignUp(ready ? getPortalAuth() : null, ready ? oidcSignInConfig() : null, request, next);
};
