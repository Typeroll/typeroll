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
import { patternOf, valuesOf, type Pattern } from '../../i18n/message-patterns';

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
//
// A refusal that names the file or its type (image-content.ts, the shared
// unsupportedUploadReason(), client-upload.ts) has no one English text. It is
// said from `media.said.*`: the catalog's English with `{placeholders}` where
// the writer interpolates (i18n/message-patterns). What stood in a placeholder
// is put back as it was, unless it is itself one of these texts (the HEIC
// warning after a renamed file, a server's reason before "The file was not
// added."). Nothing is guessed: any other text stays as it is.
const SAID = (Object.entries(english) as Array<[MediaKey, string]>).filter(([key]) => key.startsWith('media.known.') || key.startsWith('media.said.'));
const KNOWN = new Map<string, MediaKey>(SAID.filter(([, text]) => !patternOf('', text)).map(([key, text]) => [text, key]));
const PATTERNS: Pattern[] = SAID.flatMap(([key, text]) => patternOf(key, text) ?? []).sort((a, b) => b.weight - a.weight);

function said(message: string, t: MediaTranslator, depth: number): string {
  const key = KNOWN.get(message);
  if (key) return t(key);
  for (const pattern of PATTERNS) {
    const values = valuesOf(pattern, message);
    if (!values) continue;
    // A name or a type is one word and stays; a sentence in a placeholder may be a text of its own.
    return t(pattern.key as MediaKey, Object.fromEntries(pattern.names.map((name, index) => [name, depth < 2 && values[index]!.includes(' ') ? said(values[index]!, t, depth + 1) : values[index]!])));
  }
  return message;
}

/** A text from shared code in the person's language; any other text as it is. */
export function knownText(message: string, t?: MediaTranslator): string;
export function knownText(message: string | null | undefined, t?: MediaTranslator): string | null;
export function knownText(message: string | null | undefined, t: MediaTranslator = mediaT): string | null {
  if (message == null) return null;
  return said(message, t, 0);
}

if (typeof document !== 'undefined') void loadMediaWords();
