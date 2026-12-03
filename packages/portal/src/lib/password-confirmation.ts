// Before a credential that outlives the session is created, a person whose
// sign-in is more than ten minutes old confirms their password in the same
// form. An account without a password (GitHub sign-in only) has nothing to
// confirm and continues. Attempts are limited per person, so a stolen session
// cannot guess the password here.

import type { Session } from './auth';
import { limitAuthRequest } from './auth-request';
import { getPortalAuth, verifyAccountPassword } from './identity/portal-auth';
import { hasRecentSignIn, PASSWORD_INCORRECT, PASSWORD_REQUIRED } from './recent-sign-in';

type ConfirmingSession = Pick<Session, 'userId' | 'authSource' | 'signedInAtMs'>;
const MAX_PASSWORD_LENGTH = 128;
const ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;

/** The account's password hash; null when it has none. Throws when accounts cannot be read. */
async function passwordHash(userId: string): Promise<string | null> {
  const auth = getPortalAuth();
  if (!auth) throw new Error('Sign-in is not configured');
  const accounts = await (await auth.$context).internalAdapter.findAccounts(userId);
  return accounts.find(account => account.providerId === 'credential')?.password ?? null;
}

/** Whether a form must show its password field. */
export async function needsPassword(session: ConfirmingSession): Promise<boolean> {
  return !hasRecentSignIn(session) && await passwordHash(session.userId) !== null;
}

const refuse = (status: number, error: string, code: string) =>
  Response.json({ error, code }, { status, headers: { 'Cache-Control': 'no-store' } });

/** Null when the person may continue, otherwise the refusal to answer with. */
export async function confirmPassword(session: ConfirmingSession, password: unknown): Promise<Response | null> {
  if (hasRecentSignIn(session)) return null;
  let hash: string | null;
  try { hash = await passwordHash(session.userId); }
  catch { return refuse(503, 'Your password cannot be checked right now. Please try again shortly.', 'password_unavailable'); }
  if (hash === null) return null;
  if (typeof password !== 'string' || !password) return refuse(403, 'Confirm your password to continue.', PASSWORD_REQUIRED);
  const limited = await limitAuthRequest(`confirm-password:${session.userId}`, ATTEMPTS, ATTEMPT_WINDOW_MS);
  if (limited) return limited;
  if (password.length > MAX_PASSWORD_LENGTH || !await verifyAccountPassword({ hash, password })) {
    return refuse(403, 'That password is not correct.', PASSWORD_INCORRECT);
  }
  return null;
}
