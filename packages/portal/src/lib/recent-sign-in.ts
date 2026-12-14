// Credentials that outlive the session (API keys, personal API tokens, MCP
// connections, build agents) are created right after the person signed in, or
// once they confirm their password (password-confirmation.ts). Nobody has to
// sign in again, except with provider-only sign-in, which has no password: the
// person signs in again at the provider. Development and E2E identities have
// no password to confirm.

import type { Session } from './auth';

export const RECENT_SIGN_IN_MS = 10 * 60 * 1000;
/** The refusal codes a form answers with its password field. */
export const PASSWORD_REQUIRED = 'password_required';
export const PASSWORD_INCORRECT = 'password_incorrect';

export function hasRecentSignIn(session: Pick<Session, 'authSource' | 'signedInAtMs'>, now = Date.now()): boolean {
  if (session.authSource === 'dev' || session.authSource === 'e2e') return true;
  const signedInAt = session.signedInAtMs;
  return typeof signedInAt === 'number' && Number.isFinite(signedInAt) && signedInAt <= now && now - signedInAt < RECENT_SIGN_IN_MS;
}

export function asksForPassword(code: unknown): boolean {
  return code === PASSWORD_REQUIRED || code === PASSWORD_INCORRECT;
}

/**
 * Provider-only sign-in (identity/provider-only.ts) has no password to confirm: after an older sign-in the
 * server answers this code instead, and the form sends the person to sign in again at the provider
 * (`prompt=login`), back to the same page.
 */
export const SIGN_IN_AGAIN = 'sign_in_again_required';

export function signInAgainPath(next: string): string {
  return `/login?reauthenticate=1&next=${encodeURIComponent(next)}`;
}

/** In a form: when the server asked for a new sign-in, go there (back to this page) and answer true. */
export function signInAgainIfAsked(code: unknown): boolean {
  if (code !== SIGN_IN_AGAIN || typeof window === 'undefined') return false;
  window.location.assign(signInAgainPath(window.location.pathname + window.location.search));
  return true;
}
