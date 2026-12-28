// The language and translator of a page outside the app layout (sign-in,
// onboarding, invitations): the signed-in person's choice when the middleware
// resolved one, otherwise the language cookie, then the browser's languages.
import type { AstroCookies } from 'astro';
import type { InterfaceLanguage } from '@typeroll/shared';
import { LANGUAGE_COOKIE, requestedInterfaceLanguage } from '../lib/interface-language';
import { translator, type MessageKey } from './index';

type PluralBase<Key> = Key extends `${infer Base}.${'one' | 'other'}` ? Base : never;
/** A page's translator: every message key, and a plural message by its base key (with a numeric `count`). */
export type PageTranslator = (key: MessageKey | PluralBase<MessageKey>, values?: Readonly<Record<string, string | number>>) => string;

/** The portal's messages in a language, plural messages included by their base key. */
export const pageTranslator = (language: InterfaceLanguage): PageTranslator => translator(language) as PageTranslator;

interface PageContext {
  locals: { interfaceLanguage?: InterfaceLanguage };
  cookies: AstroCookies;
  request: Request;
}

export function corePage(astro: PageContext): { language: InterfaceLanguage; t: PageTranslator } {
  const language = astro.locals.interfaceLanguage ?? requestedInterfaceLanguage(astro.cookies.get(LANGUAGE_COOKIE)?.value, astro.request.headers.get('accept-language'));
  return { language, t: pageTranslator(language) };
}
