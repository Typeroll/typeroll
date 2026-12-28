// The language a person reads the portal in. It is the person's own choice
// and has nothing to do with a Site's language, which decides what visitors
// read.
//
// The choice is stored with the person and mirrored in a cookie, so a page
// needs no read to know it and the sign-in page can already follow it. Without
// a choice the browser's language decides, and English when none is offered.
//
// With an external access provider whose account owns the language, the
// stored choice and the cookie mirror that account (./account-language.ts).
import type { AstroCookies } from 'astro';
import { DEFAULT_INTERFACE_LANGUAGE, interfaceLanguage, interfaceLanguageFromHeader, isInterfaceLanguage, type InterfaceLanguage } from '@typeroll/shared';
import { getStore } from './datastore';
import { logSkipped } from './runtime/error-log';

export const LANGUAGE_COOKIE = 'typeroll_language';
export const LANGUAGE_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

const preferencePath = (userId: string) => `account_preferences/${encodeURIComponent(userId)}`;
interface AccountPreferences { language?: string; updated_at?: string }

export async function storedInterfaceLanguage(userId: string): Promise<InterfaceLanguage | null> {
  const stored = (await getStore().getDoc<AccountPreferences>(preferencePath(userId)))?.language;
  return isInterfaceLanguage(stored) ? stored : null;
}

export async function saveInterfaceLanguage(userId: string, language: InterfaceLanguage): Promise<void> {
  await getStore().setDoc(preferencePath(userId), { language, updated_at: new Date().toISOString() } satisfies AccountPreferences);
}

export function rememberInterfaceLanguage(cookies: AstroCookies, language: InterfaceLanguage, secure: boolean): void {
  // Readable by the page's own scripts: it names a language, nothing else.
  cookies.set(LANGUAGE_COOKIE, language, { path: '/', maxAge: LANGUAGE_COOKIE_MAX_AGE_SECONDS, sameSite: 'lax', secure, httpOnly: false });
}

/** The language of a request that carries no stored choice: the cookie, then the browser's languages. */
export function requestedInterfaceLanguage(cookie: string | undefined, acceptLanguage: string | null): InterfaceLanguage {
  return interfaceLanguage(cookie) ?? interfaceLanguageFromHeader(acceptLanguage) ?? DEFAULT_INTERFACE_LANGUAGE;
}

/**
 * The language to render a page in. A signed-in person without the cookie (a
 * new browser) gets their stored choice, and the cookie is set so the next
 * page reads nothing.
 */
export async function pageInterfaceLanguage(context: { cookies: AstroCookies; request: Request; url: URL }, userId?: string | null): Promise<InterfaceLanguage> {
  const cookie = interfaceLanguage(context.cookies.get(LANGUAGE_COOKIE)?.value);
  if (cookie) return cookie;
  if (userId) {
    try {
      const stored = await storedInterfaceLanguage(userId);
      if (stored) {
        rememberInterfaceLanguage(context.cookies, stored, context.url.protocol === 'https:');
        return stored;
      }
    } catch (error) { logSkipped('interface-language/pageInterfaceLanguage/stored', error); /* the browser's language still applies */ }
  }
  return requestedInterfaceLanguage(undefined, context.request.headers.get('accept-language'));
}
