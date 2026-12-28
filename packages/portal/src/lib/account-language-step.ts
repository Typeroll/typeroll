// What a page does with the interface language an access provider's account
// names (./account-language.ts). Pure and free of server code: the layout's
// script runs it in the browser, so nothing is imported here. The values come
// from the server, which has checked them against the offered languages; here
// a language is only told from a missing or malformed value.
const isLanguage = (value: unknown): value is string => typeof value === 'string' && /^[a-z]{2,3}$/.test(value);

/** The browser's hold: `<language>.saved` or `<language>.pending` (./account-language.ts). */
export const LANGUAGE_HOLD_COOKIE = 'typeroll_language_hold';

export type LanguageHold = { language: string; state: 'saved' | 'pending' };

export function parseLanguageHold(value: string | null | undefined): LanguageHold | null {
  const [language, state, ...rest] = String(value ?? '').split('.');
  return isLanguage(language) && (state === 'saved' || state === 'pending') && !rest.length ? { language, state } : null;
}

/**
 * What a page does with the language the provider's account names (`account`, null when the answer names none),
 * given the language the page is shown in and the browser's hold.
 *
 * - `adopt`: the account's language differs and nothing holds the page's: take it and read the page again.
 * - `offer`: a choice the provider did not take is still this browser's language: save it at the provider again.
 * - `release`: the account agrees with the page, so a hold has done its work.
 * - `none`: nothing to do (no language named, agreement without a hold, or a saved choice the answer may predate).
 */
export function accountLanguageStep(input: { account: string | null | undefined; shown: string | null | undefined; hold: string | null | undefined }):
  { step: 'none' | 'release' } | { step: 'adopt' | 'offer'; language: string } {
  const { account, shown } = input;
  if (!isLanguage(account) || !isLanguage(shown)) return { step: 'none' };
  const hold = parseLanguageHold(input.hold);
  if (account === shown) return { step: hold ? 'release' : 'none' };
  if (!hold || hold.language !== shown) return { step: 'adopt', language: account };
  return hold.state === 'pending' ? { step: 'offer', language: shown } : { step: 'none' };
}
