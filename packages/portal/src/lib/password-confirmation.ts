// Before a credential that outlives the session is created, a person whose
// sign-in is more than ten minutes old confirms their password in the same
// form. An account without a password (GitHub or OIDC sign-in only) has
// nothing to confirm and continues, and so does every account when the
// deployment turned password sign-in off (AUTH_PASSWORD_SIGNIN=off): a
// password it can no longer reset is not asked for. With provider-only sign-in
// (identity/provider-only.ts) the person signs in again at the provider
// instead (SIGN_IN_AGAIN), whatever their account has. Wrong passwords are limited per person, together with
// those for changing the password, so a stolen session cannot guess it here.

import type { Session } from './auth';
import { getStore } from './datastore';
import { reservePasswordAttempt, returnPasswordAttempt } from './identity/password-attempts';
import { getPortalAuth, passwordSignInConfig, signInMode, verifyAccountPassword } from './identity/portal-auth';
import { hasRecentSignIn, PASSWORD_INCORRECT, PASSWORD_REQUIRED, SIGN_IN_AGAIN } from './recent-sign-in';

type ConfirmingSession = Pick<Session, 'userId' | 'authSource' | 'signedInAtMs'>;
const MAX_PASSWORD_LENGTH = 128;

/** The account's password hash; null when it has none or passwords are off. Throws when accounts cannot be read. */
async function passwordHash(userId: string): Promise<string | null> {
  if (!passwordSignInConfig().signIn) return null;
  const auth = getPortalAuth();
  if (!auth) throw new Error('Sign-in is not configured');
  const accounts = await (await auth.$context).internalAdapter.findAccounts(userId);
  return accounts.find(account => account.providerId === 'credential')?.password ?? null;
}

/** Whether a form must show its password field. */
export async function needsPassword(session: ConfirmingSession): Promise<boolean> {
  return !hasRecentSignIn(session) && !needsSignInAgain(session) && await passwordHash(session.userId) !== null;
}

/** Whether the person must sign in again at the provider first (provider-only sign-in after an older sign-in). */
export function needsSignInAgain(session: ConfirmingSession): boolean {
  if (hasRecentSignIn(session)) return false;
  const mode = signInMode();
  return mode.kind === 'provider_only';
}

const refuse = (status: number, error: string, code: string) =>
  Response.json({ error, code }, { status, headers: { 'Cache-Control': 'no-store' } });

/** Null when the person may continue, otherwise the refusal to answer with. */
export async function confirmPassword(session: ConfirmingSession, password: unknown): Promise<Response | null> {
  if (hasRecentSignIn(session)) return null;
  const mode = signInMode();
  if (mode.kind === 'provider_only') return refuse(403, `Sign in again with ${mode.name} to continue.`, SIGN_IN_AGAIN);
  let hash: string | null;
  try { hash = await passwordHash(session.userId); }
  catch { return refuse(503, 'Your password cannot be checked right now. Please try again shortly.', 'password_unavailable'); }
  if (hash === null) return null;
  if (typeof password !== 'string' || !password) return refuse(403, 'Confirm your password to continue.', PASSWORD_REQUIRED);
  let attempt;
  try { attempt = await reservePasswordAttempt(getStore(), session.userId); }
  catch { return refuse(503, 'Your password cannot be checked right now. Please try again shortly.', 'password_unavailable'); }
  if (!attempt.allowed) {
    const limited = refuse(429, 'Too many attempts. Please wait and try again.', 'password_attempts_exceeded');
    limited.headers.set('Retry-After', String(attempt.retryAfterSeconds));
    return limited;
  }
  if (password.length > MAX_PASSWORD_LENGTH || !await verifyAccountPassword({ hash, password })) {
    return refuse(403, 'That password is not correct.', PASSWORD_INCORRECT);
  }
  await returnPasswordAttempt(getStore(), session.userId);
  return null;
}
