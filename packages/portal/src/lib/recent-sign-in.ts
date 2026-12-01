// Credentials that outlive the session (personal API tokens, MCP connections)
// are created only shortly after the person signed in. Development and E2E
// identities have no account to sign in to again; every other session must
// carry its sign-in time.

import type { Session } from './auth';

export const RECENT_SIGN_IN_MS = 10 * 60 * 1000;
export const REAUTHENTICATION_REQUIRED = 'reauthentication_required';

export function hasRecentSignIn(session: Pick<Session, 'authSource' | 'signedInAtMs'>, now = Date.now()): boolean {
  if (session.authSource === 'dev' || session.authSource === 'e2e') return true;
  const signedInAt = session.signedInAtMs;
  return typeof signedInAt === 'number' && Number.isFinite(signedInAt) && signedInAt <= now && now - signedInAt < RECENT_SIGN_IN_MS;
}

/** The sign-in page that returns to `next` after the person signs in again. */
export function reauthenticationPath(next: string): string {
  return `/login?reauth=1&next=${encodeURIComponent(next)}`;
}
