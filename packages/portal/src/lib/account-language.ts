// The person's interface language when an external access provider's account
// owns it (lib/access-provider/contract.ts: `describe().language`).
//
// Without such a provider nothing here differs from lib/interface-language.ts:
// the choice is stored with the person and mirrored in the language cookie.
//
// With one, the provider's account is the record and Core's stored choice and
// cookie mirror it:
//
// - Read. A sign-in adopts the ID token's `locale` claim
//   (lib/access-provider/sign-in.ts). Afterwards the navigation answer every
//   page already asks for names the language (`AccessNavigation.language`).
//   The layout renders it beside the navigation, and the page's own script
//   (accountLanguageStep, ./account-language-step.ts) adopts a language that differs: one request
//   that updates the stored choice and the cookie, then the page is read
//   again. The middleware has resolved the language before the layout asks
//   for the navigation, and a page that has begun to stream cannot set a
//   cookie, so the answer cannot change the page it arrives in.
// - Write. A choice made in Core is saved at the provider first
//   (`setLanguage`), then here. A provider that refuses or cannot be reached
//   never fails the choice: the browser keeps it.
//
// The hold cookie says that this browser's language is newer than what the
// provider may answer: `<language>.saved` for two minutes after a saved choice
// (a kept navigation answer may still name the old language for a minute),
// `<language>.pending` after a choice the provider did not take. While it
// names the page's language a differing answer is not adopted; a pending
// choice is offered to the provider again instead. An answer that agrees ends
// the hold.

import type { AstroCookies } from 'astro';
import type { InterfaceLanguage } from '@typeroll/shared';
import { accessProviderDescription, boundAccessProvider } from './access-provider';
import type { AccessProviderMethods } from './access-provider/contract';
import { forgetCachedAccess } from './access-provider/external';
import { forgetNavigation } from './access-provider/navigation-store';
import { LANGUAGE_HOLD_COOKIE, type LanguageHold } from './account-language-step';
import { rememberInterfaceLanguage, saveInterfaceLanguage } from './interface-language';

export { LANGUAGE_HOLD_COOKIE, accountLanguageStep, parseLanguageHold, type LanguageHold } from './account-language-step';

/** Longer than a navigation answer is kept anywhere (NAVIGATION_CACHE_MS and the clock difference between isolates). */
export const SAVED_HOLD_SECONDS = 120;
const PENDING_HOLD_SECONDS = 400 * 24 * 60 * 60;
/** How long a choice waits for the provider before the browser keeps it alone. */
export const PROVIDER_LANGUAGE_TIMEOUT_MS = 8_000;

/** The bound provider when its account owns the person's interface language, else null. Never throws. */
export async function languageProvider(): Promise<AccessProviderMethods | null> {
  const service = boundAccessProvider();
  if (!service) return null;
  try {
    const support = (await accessProviderDescription())?.language;
    return support && typeof support === 'object' ? service : null;
  } catch {
    return null;
  }
}

type Browser = { cookies: AstroCookies; secure: boolean };

function hold(browser: Browser, language: InterfaceLanguage, state: LanguageHold['state']): void {
  // Readable by the page's own script, like the language cookie: it names a language and a state, nothing else.
  browser.cookies.set(LANGUAGE_HOLD_COOKIE, `${language}.${state}`, {
    path: '/', maxAge: state === 'saved' ? SAVED_HOLD_SECONDS : PENDING_HOLD_SECONDS, sameSite: 'lax', secure: browser.secure, httpOnly: false,
  });
}

function release(browser: Browser): void {
  browser.cookies.set(LANGUAGE_HOLD_COOKIE, '', { path: '/', maxAge: 0, sameSite: 'lax', secure: browser.secure, httpOnly: false });
}

type ProviderAnswer = 'saved' | 'not_supported' | 'unlinked' | 'failed';

/** Ask the provider to save the language. Never throws; everything but `saved` and `not_supported` is logged. */
async function saveAtProvider(service: AccessProviderMethods, userId: string, language: InterfaceLanguage): Promise<ProviderAnswer> {
  const refused = (code: string): ProviderAnswer => {
    console.error(JSON.stringify({ event: 'access_provider_language_not_saved', code: code.slice(0, 80), language }));
    return code === 'sign_in_required' || code === 'account_deleted' ? 'unlinked' : 'failed';
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), PROVIDER_LANGUAGE_TIMEOUT_MS); });
    const result = await Promise.race([Promise.resolve().then(() => service.setLanguage!({ user_id: userId, language })), timeout]);
    if (result === 'timeout') return refused('timeout');
    if (result?.ok === true) return result.value?.language === language ? 'saved' : refused('invalid_response');
    const code = result?.ok === false && typeof result.error?.code === 'string' ? result.error.code : 'invalid_response';
    // A provider whose accounts cannot save a language yet: the choice stays here, as without a provider.
    return code === 'not_supported' ? 'not_supported' : refused(code);
  } catch (error) {
    // Also a provider that describes language support and has no `setLanguage`.
    console.error(JSON.stringify({ event: 'access_provider_language_unreachable', language, error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

export interface LanguageChoiceResult {
  language: InterfaceLanguage;
  /**
   * Where the choice is saved besides this browser: `none` (no provider owns the language: stored here, as
   * always), `saved` (at the provider and here) or `pending` (the provider did not take it).
   */
  account: 'none' | 'saved' | 'pending';
}

/**
 * The person chose `language`. With a provider that owns the language it is saved there first, then here; the
 * browser gets it whatever the provider answers. `browser` is absent for a caller without cookies.
 */
export async function chooseInterfaceLanguage(userId: string, language: InterfaceLanguage, browser?: Browser): Promise<LanguageChoiceResult> {
  const service = await languageProvider();
  if (!service) {
    await saveInterfaceLanguage(userId, language);
    if (browser) rememberInterfaceLanguage(browser.cookies, language, browser.secure);
    return { language, account: 'none' };
  }
  const answer = await saveAtProvider(service, userId, language);
  // The stored choice mirrors the account. A provider that cannot save one leaves Core's own as the only record.
  if (answer === 'saved' || answer === 'not_supported') await saveInterfaceLanguage(userId, language);
  if (browser) {
    rememberInterfaceLanguage(browser.cookies, language, browser.secure);
    hold(browser, language, answer === 'saved' ? 'saved' : 'pending');
  }
  if (answer === 'saved') {
    // Kept navigation answers name the old language: the next page asks again.
    await forgetNavigation(userId).catch(error => {
      console.warn(JSON.stringify({ event: 'navigation_answer_not_dropped', error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
    });
  } else if (answer === 'unlinked') {
    // The provider no longer knows the person. Their kept access answer is dropped, so their next request asks
    // `access`, which is where an ended link or a deleted account is acted on (lib/access-provider/unlinked.ts).
    await forgetCachedAccess(userId, 'access_changed').catch(error => {
      console.error(JSON.stringify({ event: 'access_answer_not_dropped', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
    });
  }
  return { language, account: answer === 'saved' ? 'saved' : 'pending' };
}

/**
 * The provider's account names `language` (a navigation answer): Core's stored choice and the browser follow it.
 * Nothing is sent to the provider. Without a provider that owns the language this is an ordinary choice.
 */
export async function adoptAccountLanguage(userId: string, language: InterfaceLanguage, browser?: Browser): Promise<LanguageChoiceResult> {
  if (!await languageProvider()) return chooseInterfaceLanguage(userId, language, browser);
  await saveInterfaceLanguage(userId, language);
  if (browser) {
    rememberInterfaceLanguage(browser.cookies, language, browser.secure);
    release(browser);
  }
  return { language, account: 'saved' };
}
