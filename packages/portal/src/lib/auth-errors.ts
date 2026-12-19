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
 * Copy for `?error=` after a provider sign-in returns to /login. `provider`
 * names the provider (GitHub unless the OIDC button said otherwise);
 * `passwordSignIn` is false when the deployment has no password sign-in.
 */
export function oauthErrorMessage(code: string | null, { provider = 'GitHub', passwordSignIn = true }: { provider?: string; passwordSignIn?: boolean } = {}): string | null {
  if (!code) return null;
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
