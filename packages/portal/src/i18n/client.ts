// A client component's own words in the person's interface language.
//
// A page hands the component the messages it needs as `labels` (labelsFor()
// in ./index); the component reads them through clientTranslator(). English
// is what the component falls back to: pass the English messages of the
// component's area as `english` (import the area file, e.g.
// './catalogs/en/media.json'), so only that area is bundled. No server imports.
import { translate, type Catalog, type InterfaceLanguage } from '@typeroll/shared';

export interface Labels {
  language: InterfaceLanguage;
  messages: Catalog;
}

export type ClientTranslator<Key extends string = string> = (key: Key, values?: Readonly<Record<string, string | number>>) => string;

/** The translator of a client component: the given language, and English for what it lacks or when no labels are given. */
export function clientTranslator<Key extends string = string>(english: Catalog, labels?: Labels | null): ClientTranslator<Key> {
  const language = labels?.language ?? 'en';
  const catalogs = language === 'en' || !labels ? { en: english } : { en: english, [language]: labels.messages };
  return (key, values) => translate(catalogs, language, key, values);
}
