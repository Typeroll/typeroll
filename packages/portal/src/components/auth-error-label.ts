// The sign-in forms' error messages in the person's interface language.
// lib/auth-errors.ts decides which message an error gets and says it in
// English; each of those messages has a `core.auth_error.` key whose English
// text is the same sentence, so the forms show the key's translation.
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };
import { authErrorMessage } from '../lib/auth-errors';
import type { ClientTranslator } from '../i18n/client';

export type CoreKey = keyof typeof english;

const AUTH_ERROR_KEYS = (Object.keys(english) as CoreKey[]).filter(key => key.startsWith('core.auth_error.'));

/** A message of lib/auth-errors.ts in the translator's language; any other text unchanged. */
export function translatedAuthMessage(t: ClientTranslator<CoreKey>, message: string): string {
  const key = AUTH_ERROR_KEYS.find(candidate => english[candidate] === message);
  return key ? t(key) : message;
}

export function translatedAuthError(t: ClientTranslator<CoreKey>, error: unknown): string {
  return translatedAuthMessage(t, authErrorMessage(error));
}
