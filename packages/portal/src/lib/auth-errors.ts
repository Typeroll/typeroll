import { words, type Words } from '../i18n/model-words';
import { OAUTH_ENGLISH } from '../i18n/shared/oauth';

/** The words of a provider sign-in's messages; a page's translator fits. English without one. */
export type OauthT = Words<typeof OAUTH_ENGLISH>;
const ENGLISH: OauthT = words(OAUTH_ENGLISH);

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
export function oauthErrorMessage(code: string | null, { provider = 'GitHub', passwordSignIn = true, t = ENGLISH }: { provider?: string; passwordSignIn?: boolean; t?: OauthT } = {}): string | null {
  if (!code) return null;
  // Nothing went wrong with the account: names no provider, since a lost state does not say which one it was.
  if (INTERRUPTED_SIGN_IN.has(code)) return t('core.shared.oauth.interrupted');
  if (UNFINISHED_AT_PROVIDER.has(code)) return t('core.shared.oauth.unfinished', { provider });
  if (code === 'access_sign_in_required') return t('core.shared.oauth.access_sign_in_required');
  if (code === 'access_provider_unavailable') return t('core.shared.oauth.access_provider_unavailable');
  const github = provider === 'GitHub';
  if (code === 'unable_to_link_account' || code === 'account_not_linked') {
    if (github) return passwordSignIn ? t('core.shared.oauth.not_linked_github') : t('core.shared.oauth.not_linked_github_retry');
    return passwordSignIn ? t('core.shared.oauth.not_linked', { provider }) : t('core.shared.oauth.not_linked_retry', { provider });
  }
  if (code === ADDRESS_BELONGS_TO_ANOTHER_ACCOUNT) {
    return t('core.shared.oauth.address_taken', { provider });
  }
  if (code === 'email_not_verified') return t('core.shared.oauth.email_not_verified', { provider });
  if (code === 'account_already_linked_to_different_user') return t('core.shared.oauth.already_linked', { provider });
  if (code === 'email_not_found') return github ? t('core.shared.oauth.email_not_found_github') : t('core.shared.oauth.email_not_found', { provider });
  if (code === 'access_denied') return t('core.shared.oauth.cancelled', { provider });
  if (code === 'provider_sign_in_unavailable') return t('core.shared.oauth.start_failed', { provider });
  // Provider-only sign-in (identity/provider-only.ts): an old link or another provider's return.
  if (code === 'sign_in_managed_externally') return t('core.shared.oauth.managed_externally', { provider });
  if (code === 'sign_in_not_completed') return t('core.shared.oauth.not_completed', { provider });
  if (code === 'sign_in_not_configured') return t('core.shared.oauth.not_configured');
  if (code === 'provider_sign_up_unavailable') return t('core.shared.oauth.sign_up_failed', { provider });
  return passwordSignIn ? t('core.shared.oauth.failed', { provider }) : t('core.shared.oauth.failed_retry', { provider });
}
