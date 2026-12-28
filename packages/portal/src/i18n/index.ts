// The portal's own texts in each interface language. English is the source;
// a text another language lacks reads in English (shared translate()).
// Product terms come from the shared term list, and the catalogs are checked
// against it (__tests__/lib/interface-language.test.ts).
import { translate, type Catalog, type InterfaceLanguage } from '@typeroll/shared';
// One file per area and language (catalogs/<language>/<area>.json), so areas are edited apart. Keys are unique across areas.
import en_core from './catalogs/en/core.json' with { type: 'json' };
import en_chat from './catalogs/en/chat.json' with { type: 'json' };
import en_content from './catalogs/en/content.json' with { type: 'json' };
import en_blocks from './catalogs/en/blocks.json' with { type: 'json' };
import en_media from './catalogs/en/media.json' with { type: 'json' };
import en_forms from './catalogs/en/forms.json' with { type: 'json' };
import en_site from './catalogs/en/site.json' with { type: 'json' };
import en_org from './catalogs/en/org.json' with { type: 'json' };
import en_system from './catalogs/en/system.json' with { type: 'json' };
import sv_core from './catalogs/sv/core.json' with { type: 'json' };
import sv_chat from './catalogs/sv/chat.json' with { type: 'json' };
import sv_content from './catalogs/sv/content.json' with { type: 'json' };
import sv_blocks from './catalogs/sv/blocks.json' with { type: 'json' };
import sv_media from './catalogs/sv/media.json' with { type: 'json' };
import sv_forms from './catalogs/sv/forms.json' with { type: 'json' };
import sv_site from './catalogs/sv/site.json' with { type: 'json' };
import sv_org from './catalogs/sv/org.json' with { type: 'json' };
import sv_system from './catalogs/sv/system.json' with { type: 'json' };
import es_core from './catalogs/es/core.json' with { type: 'json' };
import es_chat from './catalogs/es/chat.json' with { type: 'json' };
import es_content from './catalogs/es/content.json' with { type: 'json' };
import es_blocks from './catalogs/es/blocks.json' with { type: 'json' };
import es_media from './catalogs/es/media.json' with { type: 'json' };
import es_forms from './catalogs/es/forms.json' with { type: 'json' };
import es_site from './catalogs/es/site.json' with { type: 'json' };
import es_org from './catalogs/es/org.json' with { type: 'json' };
import es_system from './catalogs/es/system.json' with { type: 'json' };
import de_core from './catalogs/de/core.json' with { type: 'json' };
import de_chat from './catalogs/de/chat.json' with { type: 'json' };
import de_content from './catalogs/de/content.json' with { type: 'json' };
import de_blocks from './catalogs/de/blocks.json' with { type: 'json' };
import de_media from './catalogs/de/media.json' with { type: 'json' };
import de_forms from './catalogs/de/forms.json' with { type: 'json' };
import de_site from './catalogs/de/site.json' with { type: 'json' };
import de_org from './catalogs/de/org.json' with { type: 'json' };
import de_system from './catalogs/de/system.json' with { type: 'json' };
import fr_core from './catalogs/fr/core.json' with { type: 'json' };
import fr_chat from './catalogs/fr/chat.json' with { type: 'json' };
import fr_content from './catalogs/fr/content.json' with { type: 'json' };
import fr_blocks from './catalogs/fr/blocks.json' with { type: 'json' };
import fr_media from './catalogs/fr/media.json' with { type: 'json' };
import fr_forms from './catalogs/fr/forms.json' with { type: 'json' };
import fr_site from './catalogs/fr/site.json' with { type: 'json' };
import fr_org from './catalogs/fr/org.json' with { type: 'json' };
import fr_system from './catalogs/fr/system.json' with { type: 'json' };
import nl_core from './catalogs/nl/core.json' with { type: 'json' };
import nl_chat from './catalogs/nl/chat.json' with { type: 'json' };
import nl_content from './catalogs/nl/content.json' with { type: 'json' };
import nl_blocks from './catalogs/nl/blocks.json' with { type: 'json' };
import nl_media from './catalogs/nl/media.json' with { type: 'json' };
import nl_forms from './catalogs/nl/forms.json' with { type: 'json' };
import nl_site from './catalogs/nl/site.json' with { type: 'json' };
import nl_org from './catalogs/nl/org.json' with { type: 'json' };
import nl_system from './catalogs/nl/system.json' with { type: 'json' };

const en = { ...en_core, ...en_chat, ...en_content, ...en_blocks, ...en_media, ...en_forms, ...en_site, ...en_org, ...en_system };
const sv = { ...sv_core, ...sv_chat, ...sv_content, ...sv_blocks, ...sv_media, ...sv_forms, ...sv_site, ...sv_org, ...sv_system };
const es = { ...es_core, ...es_chat, ...es_content, ...es_blocks, ...es_media, ...es_forms, ...es_site, ...es_org, ...es_system };
const de = { ...de_core, ...de_chat, ...de_content, ...de_blocks, ...de_media, ...de_forms, ...de_site, ...de_org, ...de_system };
const fr = { ...fr_core, ...fr_chat, ...fr_content, ...fr_blocks, ...fr_media, ...fr_forms, ...fr_site, ...fr_org, ...fr_system };
const nl = { ...nl_core, ...nl_chat, ...nl_content, ...nl_blocks, ...nl_media, ...nl_forms, ...nl_site, ...nl_org, ...nl_system };

type CatalogKey = keyof typeof en;
type PluralBase<Key> = Key extends `${infer Base}.${'one' | 'other'}` ? Base : never;
/** A catalog key, or the base of a plural pair (`key.one` / `key.other`), which translate() chooses between by a numeric `count`. */
export type MessageKey = CatalogKey | PluralBase<CatalogKey>;
export const PORTAL_CATALOGS: Readonly<Record<InterfaceLanguage, Catalog>> = { en, sv, es, de, fr, nl };

export type Translator = (key: MessageKey, values?: Readonly<Record<string, string | number>>) => string;

export function translator(language: InterfaceLanguage): Translator {
  return (key, values) => translate(PORTAL_CATALOGS, language, key, values);
}

/** The chat's messages in a language, for the chat component's `labels` (./chat.ts). */
export function chatLabels(language: InterfaceLanguage): { language: InterfaceLanguage; messages: Catalog } {
  return { language, messages: Object.fromEntries(Object.entries(PORTAL_CATALOGS[language]).filter(([key]) => key.startsWith('chat.'))) };
}

/**
 * The messages of one or more key prefixes in a language, for a client component's `labels` prop
 * (./client.ts): the browser gets only the words of the component it shows.
 */
export function labelsFor(language: InterfaceLanguage, ...prefixes: string[]): { language: InterfaceLanguage; messages: Catalog } {
  return { language, messages: Object.fromEntries(Object.entries(PORTAL_CATALOGS[language]).filter(([key]) => prefixes.some(prefix => key.startsWith(prefix)))) };
}
