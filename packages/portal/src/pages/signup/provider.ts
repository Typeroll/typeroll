// GET /signup/provider[?next=<portal path>]
//
// A link that starts account creation at the deployment's OpenID Connect
// provider (OIDC_SIGNIN_SIGNUP=on), for example from a marketing site's
// "Get started": it continues straight to the provider's sign-up page, and the
// person returns signed in. Without provider sign-up it opens the login
// page's account creation; someone already signed in goes to the portal.
//
// While an external access provider decides access, a signed-in person who has
// no Organization and no Site here has nothing to open in the portal, so the
// link starts account creation for them too (/onboarding offers it). `?add=1`
// does so for a site member. A failure then returns to /onboarding.
// See lib/identity/provider-sign-up.ts.

import type { APIRoute } from 'astro';
import { getSessionIdentity, isAccountSignInConfigured } from '../../lib/auth';
import { externalAccessActive } from '../../lib/access-provider';
import { AccessProviderFailure } from '../../lib/access-provider/errors';
import { getPortalAuth, oidcSignInConfig } from '../../lib/identity/portal-auth';
import { startProviderSignUp } from '../../lib/identity/provider-sign-up';
import { managedSignUpDestination, onboardingPath } from '../../lib/onboarding';
import { safeReturnPath } from '../../lib/return-path';

export const prerender = false;

export const GET: APIRoute = async ({ cookies, request, url }) => {
  const next = safeReturnPath(url.searchParams.get('next'));
  // A session whose access cannot be checked right now is treated as signed out, as on /login.
  const session = await getSessionIdentity(cookies).catch(error => {
    if (error instanceof AccessProviderFailure) return null;
    throw error;
  });
  const add = url.searchParams.has('add');
  const destination = !session ? null : externalAccessActive() ? await managedSignUpDestination(session, next, add) : next ?? '/app';
  if (destination) return new Response(null, { status: 303, headers: { location: destination, 'cache-control': 'no-store' } });
  const ready = isAccountSignInConfigured();
  const page = session?.emailVerified
    ? (returnTo: string | null, extra: Record<string, string> = {}) => onboardingPath(returnTo, { ...add ? { add: '1' } : {}, ...extra })
    : undefined;
  return startProviderSignUp(ready ? getPortalAuth() : null, ready ? oidcSignInConfig() : null, request, next, page);
};
