// Provider-only sign-in.
//
// When an external access provider decides access (ACCESS_PROVIDER bound in
// the mode `enforce`, lib/access-provider), signing in through the
// deployment's OpenID Connect provider is the only way in: the provider knows
// who works where, so a Typeroll password must not open a session beside it.
// /login then continues straight to the provider, and every Better Auth route
// that could start a session or add a way in other than that provider's
// redirect flow is closed (403 `sign_in_managed_externally`): password
// sign-in and sign-up, email confirmation links (they sign in), password
// reset and change, other providers (GitHub) and linking them.
//
// Existing sessions keep working (no forced sign-out), and so do API keys and
// MCP/OAuth connections, which are not interactive sign-ins.
//
// An access provider in `enforce` without OpenID Connect sign-in is a
// misconfiguration: sign-in fails closed (503 `sign_in_not_configured`)
// instead of falling back to passwords. In the mode `link`, or without a
// provider, nothing here applies.
//
// Imports nothing that imports lib/identity/portal-auth.ts, which uses this module.

import { ACCESS_SIGN_IN_REQUIRED } from '../access-provider/errors';
import { oauthErrorMessage } from '../auth-errors';
import type { OauthT } from '../auth-errors';
import { words } from '../../i18n/model-words';
import { OAUTH_ENGLISH } from '../../i18n/shared/oauth';
import { safeReturnPath } from '../return-path';

export const SIGN_IN_MANAGED_EXTERNALLY = 'sign_in_managed_externally';
export const SIGN_IN_NOT_CONFIGURED = 'sign_in_not_configured';

export const SIGN_IN_NOT_CONFIGURED_MESSAGE = 'Sign-in is unavailable: an external access provider decides access on this deployment (ACCESS_PROVIDER_MODE=enforce), '
  + 'but OpenID Connect sign-in is not configured (OIDC_SIGNIN_ISSUER, OIDC_SIGNIN_CLIENT_ID and OIDC_SIGNIN_CLIENT_SECRET).';

export type SignInMode =
  /** No external provider decides access: the deployment's own switches (passwords, GitHub, OIDC) apply. */
  | { kind: 'standard' }
  /** Sign-in goes through the OpenID Connect provider only. */
  | { kind: 'provider_only'; providerId: string; name: string }
  /** An external provider decides access but sign-in through it is not configured: no sign-in at all. */
  | { kind: 'misconfigured'; message: string };

/** The mode for a deployment where an external provider does (or does not) decide access, with its OIDC provider. */
export function signInModeFor(providerDecidesAccess: boolean, oidc: { providerId: string; name: string } | null | undefined): SignInMode {
  if (!providerDecidesAccess) return { kind: 'standard' };
  if (!oidc) return { kind: 'misconfigured', message: SIGN_IN_NOT_CONFIGURED_MESSAGE };
  return { kind: 'provider_only', providerId: oidc.providerId, name: oidc.name };
}

/**
 * Better Auth routes that stay open in provider-only sign-in, whatever the provider: they read or end
 * existing sessions, or change an existing account's name, and start no session. Every other route is
 * closed unless it is the OpenID Connect provider's own redirect flow (PROVIDER_FLOW_PATHS); a route a
 * later Better Auth release adds is closed too.
 */
const OPEN_PATHS = new Set([
  '/get-session',
  '/sign-out',
  '/list-sessions',
  '/revoke-session',
  '/revoke-sessions',
  '/revoke-other-sessions',
  '/list-accounts',
  '/account-info',
  // Refuses to remove the person's last provider login (portal-auth.ts).
  '/unlink-account',
  '/update-user',
  '/ok',
  '/error',
]);

/** The redirect flow of the OpenID Connect provider: start (or link), and the provider's return. */
const PROVIDER_FLOW_PATHS = new Set(['/sign-in/social', '/link-social', '/callback/:id']);

/** Routes a browser opens from a link or a provider's redirect; a refusal sends it to /login instead of JSON. */
const NAVIGATION_PATHS = new Set(['/callback/:id', '/verify-email', '/reset-password/:token', '/delete-user/callback']);

export interface AuthRouteRefusal {
  status: 403 | 503;
  code: typeof SIGN_IN_MANAGED_EXTERNALLY | typeof SIGN_IN_NOT_CONFIGURED;
  message: string;
  /** For a browser navigation: where to send it instead (the sign-in page shows the error). */
  redirect: string | null;
}

/**
 * Whether a Better Auth request may run in this sign-in mode: null when it may, otherwise why not.
 * `path` is the route's pattern (`/callback/:id`), `provider` the provider the request names (the body's
 * `provider`, or the callback's `:id`), `callbackURL` the page a link would have returned to, kept as the
 * sign-in page's `next` when it is a safe portal path.
 */
export function closedAuthRoute(mode: SignInMode, request: { path: string; provider?: unknown; callbackURL?: unknown }): AuthRouteRefusal | null {
  if (mode.kind === 'standard' || OPEN_PATHS.has(request.path)) return null;
  if (mode.kind === 'provider_only' && PROVIDER_FLOW_PATHS.has(request.path) && request.provider === mode.providerId) return null;
  const code = mode.kind === 'misconfigured' ? SIGN_IN_NOT_CONFIGURED : SIGN_IN_MANAGED_EXTERNALLY;
  return {
    status: mode.kind === 'misconfigured' ? 503 : 403,
    code,
    message: mode.kind === 'misconfigured' ? mode.message : `Sign in with ${mode.name}. Other ways to sign in are turned off on this deployment.`,
    redirect: NAVIGATION_PATHS.has(request.path) ? loginPath({ error: code }, safeReturnPath(request.callbackURL)) : null,
  };
}

/** `/login` with `params`, and `next` when there is one. */
export function loginPath(params: Record<string, string>, next: string | null): string {
  const query = new URLSearchParams(params);
  if (next) query.set('next', next);
  const text = query.toString();
  return `/login${text ? `?${text}` : ''}`;
}

/**
 * How many times in a row /login has sent the browser to the provider, sent back only to /login, for a minute
 * after the last time. At SIGN_IN_ATTEMPT_LIMIT without a session, /login shows an error instead of starting
 * again: the sign-in completes at the provider but does not hold here (for example a cookie the browser
 * refused), and a provider that signs in silently would loop the browser. Fewer are ordinary: someone who left
 * the provider's page and came back another way, such as from an invitation after creating their account there,
 * or who followed a link twice.
 */
export const SIGN_IN_ATTEMPT_COOKIE = 'typeroll_sign_in_attempt';
export const SIGN_IN_ATTEMPT_LIMIT = 3;
export const SIGN_IN_NOT_COMPLETED = 'sign_in_not_completed';

/** The page to return to after signing out to change account (pages/api/auth/logout.ts), read by /login?signed_out=1. */
export const AFTER_SIGN_OUT_COOKIE = 'typeroll_after_sign_out';

/** The number in the cookie; anything else counts as none. */
export function signInAttempts(value: string | undefined): number {
  return value && /^[1-9]$/.test(value) ? Number(value) : 0;
}

/** The cookie for the attempt after `attempts` earlier ones. */
export function signInAttemptCookie(secure: boolean, attempts = 0): string {
  return `${SIGN_IN_ATTEMPT_COOKIE}=${Math.min(attempts + 1, SIGN_IN_ATTEMPT_LIMIT)}; Path=/login; Max-Age=60; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** What /login does for someone who is not signed in, when sign-in is not standard. */
export type ProviderOnlyLogin =
  /** Continue straight to the provider (`signUp`: its sign-up page, with OIDC_SIGNIN_SIGNUP on). */
  | { kind: 'start'; signUp: boolean }
  /**
   * A provider sign-in that failed, or a session the provider cannot check: the message and a link that starts
   * the sign-in, never a password field. `action` is the link's text: nothing has been tried yet for the latter.
   */
  | { kind: 'error'; message: string; action: string }
  /** Just signed out: continuing would sign the person in again at the provider at once. */
  | { kind: 'signed_out' }
  /** No sign-in at all (misconfigured). */
  | { kind: 'unavailable'; message: string };

/**
 * The /login decision for `mode` and the page's query; null in standard mode (the sign-in form).
 * `attempts`: how many flows just started here did not end signed in (SIGN_IN_ATTEMPT_COOKIE).
 */
export function providerOnlyLogin(mode: SignInMode, params: URLSearchParams, { attempts = 0, t }: { attempts?: number; t?: OauthT } = {}): ProviderOnlyLogin | null {
  const say: OauthT = t ?? words(OAUTH_ENGLISH);
  if (mode.kind === 'standard') return null;
  if (mode.kind === 'misconfigured') return { kind: 'unavailable', message: mode.message };
  const error = params.get('error') ?? (attempts >= SIGN_IN_ATTEMPT_LIMIT && params.get('signed_out') !== '1' ? SIGN_IN_NOT_COMPLETED : null);
  if (error === ACCESS_SIGN_IN_REQUIRED) {
    return { kind: 'error', message: say('core.shared.oauth.need_provider', { provider: mode.name }), action: say('core.shared.oauth.continue_with', { provider: mode.name }) };
  }
  // An error never starts the provider again by itself, not even once: the commonest lasting cause of a lost
  // sign-in state is a browser that refuses this site's cookies, and then the attempt cookie that would stop a
  // loop is refused too. A signed-in browser never gets here (the page continues to `next` first), so a sign-in
  // that finished in another tab ends signed in without this page.
  if (error) return { kind: 'error', message: oauthErrorMessage(error, { provider: mode.name, passwordSignIn: false, t: say })!, action: say('core.shared.oauth.sign_in_again') };
  if (params.get('signed_out') === '1') return { kind: 'signed_out' };
  return { kind: 'start', signUp: params.get('mode') === 'signup' };
}
