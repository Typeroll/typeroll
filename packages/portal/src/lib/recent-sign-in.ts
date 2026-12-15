// Credentials that outlive the session (API keys, personal API tokens, MCP
// connections, build agents) are created right after the person signed in, or
// once they confirm their password (password-confirmation.ts). Nobody has to
// sign in again. Development and E2E identities have no password to confirm.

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
