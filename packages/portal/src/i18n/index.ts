// The portal's own texts in each interface language. English is the source;
// a text another language lacks reads in English (shared translate()).
// Product terms come from the shared term list, and the catalogs are checked
// against it (__tests__/lib/interface-language.test.ts).
import { translate, type Catalog, type InterfaceLanguage } from '@typeroll/shared';
import en from './catalogs/en.json' with { type: 'json' };
import sv from './catalogs/sv.json' with { type: 'json' };
import es from './catalogs/es.json' with { type: 'json' };
import de from './catalogs/de.json' with { type: 'json' };
import fr from './catalogs/fr.json' with { type: 'json' };
import nl from './catalogs/nl.json' with { type: 'json' };

export type MessageKey = keyof typeof en;
export const PORTAL_CATALOGS: Readonly<Record<InterfaceLanguage, Catalog>> = { en, sv, es, de, fr, nl };

export type Translator = (key: MessageKey, values?: Readonly<Record<string, string | number>>) => string;

export function translator(language: InterfaceLanguage): Translator {
  return (key, values) => translate(PORTAL_CATALOGS, language, key, values);
}

/** The chat's messages in a language, for the chat component's `labels` (./chat.ts). */
export function chatLabels(language: InterfaceLanguage): { language: InterfaceLanguage; messages: Catalog } {
  return { language, messages: Object.fromEntries(Object.entries(PORTAL_CATALOGS[language]).filter(([key]) => key.startsWith('chat.'))) };
}
