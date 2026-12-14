// Account creation at the OpenID Connect sign-in provider (OIDC_SIGNIN_SIGNUP=on).
//
// "Create an account with <name>" starts the ordinary provider sign-in, with
// state, PKCE and nonce, and adds `prompt=create` (OpenID Connect Prompt
// Create): the provider shows its sign-up page instead of its sign-in page and
// returns to the same callback. The login form posts that request itself;
// `GET /signup/provider` starts it from a plain link, for example on a
// marketing site. Provider-only sign-in (provider-only.ts) starts the same
// flow, without `prompt=create`, from /login itself (startProviderSignIn).

import { PROVIDER_REAUTHENTICATION_PARAMS, PROVIDER_SIGN_UP_PARAMS, type OidcSignInConfig, type PortalAuth } from './portal-auth';

/** Where the login page opens account creation, with `next` kept. */
export function signUpPagePath(next: string | null, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams({ mode: 'signup', ...extra });
  if (next) params.set('next', next);
  return `/login?${params}`;
}

/**
 * Start account creation at the provider for the browser of `request`: Better Auth's own `/sign-in/social`
 * request with `prompt=create`, answered with a redirect to the provider that sets the flow's cookies. Without
 * provider sign-up the login page opens account creation instead; a refusal returns there with its error.
 */
export async function startProviderSignUp(
  auth: PortalAuth | null,
  oidc: OidcSignInConfig | null,
  request: Request,
  next: string | null,
): Promise<Response> {
  if (!auth || !oidc?.signUp) return redirect(signUpPagePath(next));
  return startProviderFlow(auth, oidc, request, next, PROVIDER_SIGN_UP_PARAMS, signUpPagePath(next, { provider: oidc.providerId }), signUpPagePath(next, { provider: oidc.providerId, error: 'provider_sign_up_unavailable' }));
}

/** Where the sign-in page shows a provider's error, with `next` kept (provider-only sign-in's fallback). */
export function signInPagePath(next: string | null, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams(extra);
  if (next) params.set('next', next);
  const query = params.toString();
  return `/login${query ? `?${query}` : ''}`;
}

/**
 * Provider-only sign-in (provider-only.ts): send the browser of `request` straight to the OpenID Connect
 * provider, the same redirect flow as "Continue with <name>" (state, PKCE, nonce), returning to `next`.
 * `signUp` asks the provider for its sign-up page (prompt=create) when OIDC_SIGNIN_SIGNUP is on;
 * `reauthenticate` asks the person to sign in again (prompt=login). A failure returns to the sign-in page
 * with the error (keeping `mode=signup`), which then offers "Try again" instead of starting again.
 */
export async function startProviderSignIn(
  auth: PortalAuth,
  oidc: OidcSignInConfig,
  request: Request,
  next: string | null,
  { signUp = false, reauthenticate = false }: { signUp?: boolean; reauthenticate?: boolean } = {},
): Promise<Response> {
  const page = { ...signUp ? { mode: 'signup' } : {}, provider: oidc.providerId };
  const params = reauthenticate ? PROVIDER_REAUTHENTICATION_PARAMS : signUp && oidc.signUp === true ? PROVIDER_SIGN_UP_PARAMS : null;
  return startProviderFlow(auth, oidc, request, next, params, signInPagePath(next, page), signInPagePath(next, { ...page, error: 'provider_sign_in_unavailable' }));
}

async function startProviderFlow(
  auth: PortalAuth,
  oidc: OidcSignInConfig,
  request: Request,
  next: string | null,
  additionalParams: Readonly<Record<string, string>> | null,
  errorCallbackURL: string,
  notStarted: string,
): Promise<Response> {
  const origin = new URL(String(auth.options.baseURL ?? request.url)).origin;
  const headers = new Headers({ origin, 'content-type': 'application/json' });
  for (const name of ['cookie', 'cf-connecting-ip', 'user-agent']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const started = await auth.handler(new Request(`${origin}/api/auth/sign-in/social`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      provider: oidc.providerId,
      callbackURL: next ?? '/app',
      errorCallbackURL,
      ...additionalParams ? { additionalParams } : {},
    }),
  }));
  const body = await started.json().catch(() => null) as { url?: unknown; code?: unknown } | null;
  const url = started.ok && typeof body?.url === 'string' ? body.url : null;
  if (!url) {
    console.warn(JSON.stringify({ event: additionalParams === PROVIDER_SIGN_UP_PARAMS ? 'provider_sign_up_not_started' : 'provider_sign_in_not_started', status: started.status, code: typeof body?.code === 'string' ? body.code.slice(0, 80) : null }));
    return redirect(notStarted);
  }
  const response = redirect(url);
  for (const cookie of started.headers.getSetCookie()) response.headers.append('set-cookie', cookie);
  return response;
}

function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store' } });
}
