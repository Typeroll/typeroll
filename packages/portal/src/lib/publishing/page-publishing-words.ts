// The publishing words for plain-DOM code that no page hands a translator (the media dialogs): they follow
// the page's language (<html lang>, the person's interface language). The catalog is fetched only when a
// question is about to be asked, so nothing is added to the pages that never ask it. English until then,
// for a page without a language and when the fetch fails. Browser only; no server imports.
import type { Catalog, InterfaceLanguage } from '@typeroll/shared';
import { coreT, ENGLISH, type CoreT } from '../../components/publishing-text';

const LOADERS: Record<Exclude<InterfaceLanguage, 'en'>, () => Promise<{ default: Catalog }>> = {
  sv: () => import('../../i18n/catalogs/sv/core.json'),
  es: () => import('../../i18n/catalogs/es/core.json'),
  de: () => import('../../i18n/catalogs/de/core.json'),
  fr: () => import('../../i18n/catalogs/fr/core.json'),
  nl: () => import('../../i18n/catalogs/nl/core.json'),
};

const loaded = new Map<string, Promise<CoreT>>();

/** The publishing words in the page's language. */
export function pagePublishingWords(): Promise<CoreT> {
  if (typeof document === 'undefined') return Promise.resolve(ENGLISH);
  const wanted = (document.documentElement?.lang ?? '').toLowerCase().split('-')[0] as Exclude<InterfaceLanguage, 'en'>;
  if (!wanted || !Object.hasOwn(LOADERS, wanted)) return Promise.resolve(ENGLISH);
  let words = loaded.get(wanted);
  if (!words) {
    words = LOADERS[wanted]().then(module => coreT({ language: wanted, messages: module.default })).catch(() => { loaded.delete(wanted); return ENGLISH; });
    loaded.set(wanted, words);
  }
  return words;
}
