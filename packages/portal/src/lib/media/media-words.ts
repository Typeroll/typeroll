// The words of the media library, its dialogs, the fonts and the styles in
// the person's interface language (catalogs/<language>/media.json).
//
// A React component gets its words from the page (`labels`, see
// components/use-media-words.ts). The dialogs are plain DOM and open from
// many places (editors, app admins), so they read `mediaT`, which follows the
// page's language (<html lang>): its catalog is fetched once, when this module
// loads in a browser. Until then, and wherever no language is set, the words
// are English. No server imports: this module is bundled for the client.
import type { Catalog, InterfaceLanguage } from '@typeroll/shared';
import english from '../../i18n/catalogs/en/media.json' with { type: 'json' };
import { clientTranslator, type ClientTranslator, type Labels } from '../../i18n/client';

type CatalogKey = keyof typeof english;
/** A message's key; a counted message is asked for without its plural form (`media.library.count`, not `.one`). */
export type MediaKey = CatalogKey | (CatalogKey extends infer Key ? Key extends `${infer Counted}.${'one' | 'other'}` ? Counted : never : never);
/** `language`: the language of the words, for what the catalog cannot say (letter case, number formats). */
export type MediaTranslator = ClientTranslator<MediaKey> & { readonly language?: InterfaceLanguage };

/** The English words: what a component without labels shows. */
export const englishMediaWords: MediaTranslator = Object.assign(clientTranslator<MediaKey>(english), { language: 'en' as const });
/** The translator for a component's `labels`; English without them. */
export const mediaWordsFor = (labels?: Labels | null): MediaTranslator => labels ? Object.assign(clientTranslator<MediaKey>(english, labels), { language: labels.language }) : englishMediaWords;

/** A label inside a sentence: lower case, except in German, where nouns keep their capital. */
export const inSentence = (text: string, t: MediaTranslator): string => t.language === 'de' ? text : text.toLocaleLowerCase(t.language);

const LOADERS: Record<Exclude<InterfaceLanguage, 'en'>, () => Promise<{ default: Catalog }>> = {
  sv: () => import('../../i18n/catalogs/sv/media.json'),
  es: () => import('../../i18n/catalogs/es/media.json'),
  de: () => import('../../i18n/catalogs/de/media.json'),
  fr: () => import('../../i18n/catalogs/fr/media.json'),
  nl: () => import('../../i18n/catalogs/nl/media.json'),
};

let current: { labels: Labels | null; say: MediaTranslator } = { labels: null, say: englishMediaWords };
let loading: Promise<Labels | null> | null = null;

/** The dialogs' translator: the page's language once its words are here, English before. */
export const mediaT: MediaTranslator = (key, values) => current.say(key, values);

/** The language dates and numbers are written in; undefined (the browser's own) for English, as before. */
export const mediaLocale = (): string | undefined => current.labels && current.labels.language !== 'en' ? current.labels.language : undefined;

/** Use these words in the dialogs (a page that already has them need not fetch them). Browser only. */
export function setMediaWords(labels: Labels): void {
  if (typeof document === 'undefined' || current.labels?.language === labels.language) return;
  current = { labels, say: mediaWordsFor(labels) };
}

/** The words of the page's language, fetched once. Null for English and outside a browser. */
export function loadMediaWords(): Promise<Labels | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  const wanted = document.documentElement?.lang as Exclude<InterfaceLanguage, 'en'>;
  if (!wanted || !Object.hasOwn(LOADERS, wanted)) return Promise.resolve(null);
  if (current.labels?.language === wanted) return Promise.resolve(current.labels);
  loading ??= LOADERS[wanted]()
    .then((module): Labels => { const labels = { language: wanted, messages: module.default }; setMediaWords(labels); return labels; })
    .catch(() => { loading = null; return null; });
  return loading;
}

// Texts that shared code words in English (a file's readiness, the HEIC
// warning, a kept upload): the library shows them in the person's language.
// `media.known.*` holds each of them; its English is the shared text itself.
const KNOWN = new Map<string, MediaKey>((Object.entries(english) as Array<[MediaKey, string]>).filter(([key]) => key.startsWith('media.known.')).map(([key, text]) => [text, key]));

/** A text from shared code in the person's language; any other text as it is. */
export function knownText(message: string, t?: MediaTranslator): string;
export function knownText(message: string | null | undefined, t?: MediaTranslator): string | null;
export function knownText(message: string | null | undefined, t: MediaTranslator = mediaT): string | null {
  if (message == null) return null;
  const key = KNOWN.get(message);
  return key ? t(key) : message;
}

if (typeof document !== 'undefined') void loadMediaWords();
