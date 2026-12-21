/** Do not reveal provider internals or whether a sign-in address exists. */
export function authErrorMessage(error: unknown): string {
  const { code, status } = (error ?? {}) as { code?: string; status?: number };
  if (status === 429 || code === 'TOO_MANY_REQUESTS') return 'Too many attempts. Please wait a few minutes and try again.';
  if (code === 'NETWORK') return 'Could not connect. Check your connection and try again.';
  if (code === 'PASSWORD_TOO_SHORT' || code === 'PASSWORD_TOO_LONG') return 'Choose a password with 12 to 128 characters.';
  if (code === 'USER_ALREADY_EXISTS' || code === 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL') return 'Could not create an account with these details. Try signing in or resetting your password.';
  if (code === 'INVALID_TOKEN' || code === 'invalid_token') return 'This link has expired or was already used. Request a new one.';
  if (status === 503) return 'Sign-in is currently unavailable. Please try again later.';
  return 'Could not sign in with these details. Check your email and password, or reset your password.';
}

/** The address is another person's account here: they sign in with a different account at the same provider. */
export const ADDRESS_BELONGS_TO_ANOTHER_ACCOUNT = 'address_belongs_to_another_account';


/**
 * The browser's sign-in state is gone or does not match the provider's return: the sign-in already finished
 * (often in another tab), the page was reloaded or opened again from history or a bookmark, it took longer than
 * ten minutes, or the browser dropped the sign-in cookie. Better Auth reports all of these as `state_mismatch`
 * (`state_security_mismatch` internally); older releases said `please_restart_the_process`.
 */
const INTERRUPTED_SIGN_IN = new Set([
  'state_mismatch', 'state_security_mismatch', 'state_not_found', 'state_invalid', 'please_restart_the_process', 'invalid_callback_request', 'no_callback_url',
]);
/** The provider's return could not be completed: an expired or reused code, or the provider asked the person for something first. */
const UNFINISHED_AT_PROVIDER = new Set(['invalid_code', 'no_code', 'invalid_grant', 'login_required', 'interaction_required', 'consent_required', 'account_selection_required']);
/** Sign-in errors that describe the person's situation, not a fault here: a warning in the log, not an error. */
const EXPECTED_SIGN_IN_ERRORS = new Set([
  ...INTERRUPTED_SIGN_IN, ...UNFINISHED_AT_PROVIDER, 'access_denied', 'unable_to_link_account', 'account_not_linked', ADDRESS_BELONGS_TO_ANOTHER_ACCOUNT,
  'email_not_verified', 'email_not_found', 'account_already_linked_to_different_user', 'access_sign_in_required', 'sign_in_managed_externally', 'sign_in_not_completed',
]);

/** Whether a provider sign-in's error code is the person's situation (true) or a fault to look into (false). */
export function isExpectedSignInError(code: string): boolean {
  return EXPECTED_SIGN_IN_ERRORS.has(code);
}

/** The code to show as a small reference for support: a code of the shape Better Auth uses, else null. */
export function signInErrorReference(code: string | null | undefined): string | null {
  return code && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : null;
}

/**
 * Copy for `?error=` after a provider sign-in returns to /login. `provider`
 * names the provider (GitHub unless the OIDC button said otherwise);
 * `passwordSignIn` is false when the deployment has no password sign-in.
 */
export function oauthErrorMessage(code: string | null, { provider = 'GitHub', passwordSignIn = true }: { provider?: string; passwordSignIn?: boolean } = {}): string | null {
  if (!code) return null;
  // Nothing went wrong with the account: names no provider, since a lost state does not say which one it was.
  if (INTERRUPTED_SIGN_IN.has(code)) return 'This sign-in has expired or was already used, for example in another tab. Please sign in again.';
  if (UNFINISHED_AT_PROVIDER.has(code)) return `Signing in with ${provider} did not finish. Please sign in again.`;
  if (code === 'access_sign_in_required') return 'Sign in again to continue: your access could not be checked with your current sign-in.';
  if (code === 'access_provider_unavailable') return 'Your access cannot be checked right now. Please try again in a moment.';
  const github = provider === 'GitHub';
  if (code === 'unable_to_link_account' || code === 'account_not_linked') {
    if (github) return `An account already uses this email address, and GitHub has not verified it. Verify the address in your GitHub email settings${passwordSignIn ? ', or sign in with your email and password' : ' and try again'}.`;
    return `An account already uses this email address, and ${provider} has not confirmed that the address is verified. Verify it with ${provider}${passwordSignIn ? ', or sign in with your email and password' : ' and try again'}.`;
  }
  if (code === ADDRESS_BELONGS_TO_ANOTHER_ACCOUNT) {
    return `Your email address already belongs to another Typeroll account, with a different ${provider} account. If that was yours, sign in with it. Otherwise ask whoever runs this Typeroll to free the address.`;
  }
  if (code === 'email_not_verified') return `${provider} has not verified your email address, so no account was created. Verify the address with ${provider} and try again.`;
  if (code === 'account_already_linked_to_different_user') return `This ${provider} account is already linked to another Typeroll account.`;
  if (code === 'email_not_found') return github ? 'GitHub did not share an email address. Add a verified email address on GitHub and try again.' : `${provider} did not share an email address. Try again, and allow access to your email address.`;
  if (code === 'access_denied') return `${provider} sign-in was cancelled.`;
  if (code === 'provider_sign_in_unavailable') return `Sign-in with ${provider} could not be started. Please try again in a moment.`;
  // Provider-only sign-in (identity/provider-only.ts): an old link or another provider's return.
  if (code === 'sign_in_managed_externally') return `Sign in with ${provider}. Other ways to sign in are turned off here.`;
  if (code === 'sign_in_not_completed') return `Signing in with ${provider} did not complete here. Check that your browser allows cookies for this site, then try again.`;
  if (code === 'sign_in_not_configured') return 'Sign-in is currently unavailable. Please try again later.';
  if (code === 'provider_sign_up_unavailable') return `Account creation with ${provider} could not be started. Please try again in a moment.`;
  return `Could not sign in with ${provider}. Please try again${passwordSignIn ? ' or use your email and password' : ''}.`;
}
