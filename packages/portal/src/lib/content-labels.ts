// The content screens' words on the server: a page's own translator and the
// `labels` it hands the components it mounts (components/content-i18n.tsx).
import type { AstroGlobal } from 'astro';
import type { InterfaceLanguage } from '@typeroll/shared';
import { labelsFor, translator, type Translator } from '../i18n';
import type { Labels } from '../i18n/client';
import { LANGUAGE_COOKIE, requestedInterfaceLanguage } from './interface-language';

/**
 * The groups of the content catalog, each `content.<group>.`. A mounted
 * component gets its own group and those of the components it renders;
 * `common` is always included.
 */
export type ContentGroup =
  | 'editor' | 'fields' | 'html_editor' | 'publish' | 'overview' | 'pages'
  | 'templates' | 'block_types' | 'partials'
  | 'menus' | 'snippets' | 'taxonomies' | 'content_types'
  | 'site_fields' | 'collection';

export interface ContentPage {
  language: InterfaceLanguage;
  t: Translator;
  /** The words of these groups for a component's `labels`; nothing in English, which the component carries itself. */
  labels: (...groups: ContentGroup[]) => Labels | undefined;
}

export function contentPage(astro: Pick<AstroGlobal, 'locals' | 'cookies' | 'request'>): ContentPage {
  const language = astro.locals.interfaceLanguage ?? requestedInterfaceLanguage(astro.cookies.get(LANGUAGE_COOKIE)?.value, astro.request.headers.get('accept-language'));
  return {
    language,
    t: translator(language),
    labels: (...groups) => (language === 'en' ? undefined : labelsFor(language, 'content.common.', ...groups.map(group => `content.${group}.`))),
  };
}
