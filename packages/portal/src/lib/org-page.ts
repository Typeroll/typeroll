// The words of the Organization settings pages (/app/settings/**) in the
// person's interface language: `t` for the page itself and `labels` for its
// client components (components/org-i18n.ts).
import type { AstroGlobal } from 'astro';
import type { InterfaceLanguage } from '@typeroll/shared';
import { labelsFor, translator, type Translator } from '../i18n';
import type { Labels } from '../i18n/client';
import { LANGUAGE_COOKIE, requestedInterfaceLanguage } from './interface-language';

export interface OrgPage {
  language: InterfaceLanguage;
  t: Translator;
  /** The area's words for a component's `labels`; nothing in English, which the component carries itself. */
  labels: Labels | undefined;
  /** The locale dates and numbers are written in; English keeps the day-first form used before. */
  locale: string;
}

/**
 * `shared` names the other key prefixes the page's components read: the shared components inside them
 * (`'core.hosting.'`, `'core.common.'`) take their words from the same `labels`.
 */
export function orgPage(astro: Pick<AstroGlobal, 'locals' | 'cookies' | 'request'>, ...shared: string[]): OrgPage {
  const language = astro.locals.interfaceLanguage ?? requestedInterfaceLanguage(astro.cookies.get(LANGUAGE_COOKIE)?.value, astro.request.headers.get('accept-language'));
  return { language, t: translator(language), labels: language === 'en' ? undefined : labelsFor(language, 'org.', ...shared), locale: language === 'en' ? 'en-GB' : language };
}
