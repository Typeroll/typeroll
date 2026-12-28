/**
 * Interface languages: the languages the portal, the app and the assistant's
 * own interface are offered in. This is the person's choice and is separate
 * from a Site's language, which decides what visitors read (ui-text.ts,
 * form-fields.ts).
 *
 * Terms (`terms/<language>.json`) are the one word per language for each
 * product concept. Every client reads the same files, so the portal and the
 * app cannot drift apart; `terms/avoid.json` lists the words a translation
 * must not use instead, and catalogIssues() reports them.
 */
import en from './terms/en.json' with { type: 'json' };
import sv from './terms/sv.json' with { type: 'json' };
import es from './terms/es.json' with { type: 'json' };
import de from './terms/de.json' with { type: 'json' };
import fr from './terms/fr.json' with { type: 'json' };
import nl from './terms/nl.json' with { type: 'json' };
import avoid from './terms/avoid.json' with { type: 'json' };

export const INTERFACE_LANGUAGES = ['en', 'sv', 'es', 'de', 'fr', 'nl'] as const;
export type InterfaceLanguage = typeof INTERFACE_LANGUAGES[number];
export const DEFAULT_INTERFACE_LANGUAGE: InterfaceLanguage = 'en';

/** Each language under its own name, for the language selector. */
export const INTERFACE_LANGUAGE_NAMES: Readonly<Record<InterfaceLanguage, string>> = {
  en: 'English', sv: 'Svenska', es: 'Español', de: 'Deutsch', fr: 'Français', nl: 'Nederlands',
};

export type TermKey = keyof typeof en;
export type Catalog = Readonly<Record<string, string>>;

export const INTERFACE_TERMS: Readonly<Record<InterfaceLanguage, Readonly<Record<TermKey, string>>>> = { en, sv, es, de, fr, nl };
const AVOIDED: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = avoid;

export function isInterfaceLanguage(value: unknown): value is InterfaceLanguage {
  return typeof value === 'string' && (INTERFACE_LANGUAGES as readonly string[]).includes(value);
}

/** The interface language for a BCP 47 tag, or null when it is not offered. */
export function interfaceLanguage(tag: unknown): InterfaceLanguage | null {
  const primary = /^([a-z]{2,3})(?:[-_]|$)/i.exec(String(tag ?? '').trim())?.[1]?.toLowerCase();
  return isInterfaceLanguage(primary) ? primary : null;
}

/** The first offered language of an Accept-Language header, by its quality values. */
export function interfaceLanguageFromHeader(header: string | null | undefined): InterfaceLanguage | null {
  const ranked = String(header ?? '').split(',').map((part, index) => {
    const [tag, ...params] = part.trim().split(';');
    const quality = Number(params.map(param => /^\s*q=([\d.]+)\s*$/.exec(param)?.[1]).find(Boolean) ?? 1);
    return { tag, quality: Number.isFinite(quality) ? quality : 0, index };
  }).filter(entry => entry.tag && entry.quality > 0).sort((a, b) => b.quality - a.quality || a.index - b.index);
  for (const entry of ranked) {
    const language = interfaceLanguage(entry.tag);
    if (language) return language;
  }
  return null;
}

export function term(language: InterfaceLanguage, key: TermKey): string {
  return INTERFACE_TERMS[language][key] ?? INTERFACE_TERMS.en[key];
}

const PLACEHOLDER = /\{([a-z][a-z0-9_]*)\}/gi;

/**
 * The message for `key` with `{name}` placeholders filled in. A numeric
 * `count` selects `key.zero|one|two|few|many|other` by the language's plural
 * rules when such keys exist. A key the language lacks reads in English, and a
 * key nobody has reads as the key, so a gap is visible and never a blank.
 */
export function translate(catalogs: Readonly<Partial<Record<InterfaceLanguage, Catalog>>>, language: InterfaceLanguage, key: string, values: Readonly<Record<string, string | number>> = {}): string {
  const pick = (from: InterfaceLanguage): string | undefined => {
    const catalog = catalogs[from];
    if (!catalog) return undefined;
    if (typeof values.count === 'number') {
      const plural = catalog[`${key}.${new Intl.PluralRules(from).select(values.count)}`] ?? catalog[`${key}.other`];
      if (plural !== undefined) return plural;
    }
    return catalog[key];
  };
  const message = pick(language) ?? pick(DEFAULT_INTERFACE_LANGUAGE) ?? key;
  return message.replace(PLACEHOLDER, (whole, name: string) => (name in values ? String(values[name]) : whole));
}

export interface CatalogIssue {
  key: string;
  kind: 'missing' | 'unknown_key' | 'placeholders' | 'avoided_word';
  detail: string;
}

const placeholders = (message: string) => [...message.matchAll(PLACEHOLDER)].map(match => match[1]).sort().join(',');
const PLURAL_SUFFIX = /\.(zero|one|two|few|many|other)$/;
const escapeForPattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What is wrong with a translated catalog measured against the English one:
 * keys it lacks or invents, placeholders that differ, and words the term list
 * rules out for that language. Plural keys are compared by their base key,
 * since languages have different plural forms.
 */
export function catalogIssues(language: InterfaceLanguage, catalog: Catalog, source: Catalog): CatalogIssue[] {
  const issues: CatalogIssue[] = [];
  const base = (key: string) => key.replace(PLURAL_SUFFIX, '');
  const sourceBases = new Map<string, string>();
  for (const [key, message] of Object.entries(source)) if (!sourceBases.has(base(key)) || key.endsWith('.other')) sourceBases.set(base(key), message);
  const translatedBases = new Set(Object.keys(catalog).map(base));
  for (const key of sourceBases.keys()) if (!translatedBases.has(key)) issues.push({ key, kind: 'missing', detail: 'No translation' });
  const avoided = Object.entries(AVOIDED[language] ?? {}).flatMap(([termKey, words]) => words.map(word => ({ termKey, word })));
  for (const [key, message] of Object.entries(catalog)) {
    const original = sourceBases.get(base(key));
    if (original === undefined) { issues.push({ key, kind: 'unknown_key', detail: 'Not in the English catalog' }); continue; }
    // A singular form may leave {count} out ("one page"); anything else must match.
    const expected = placeholders(original);
    const actual = placeholders(message);
    if (actual !== expected && !(PLURAL_SUFFIX.test(key) && expected.split(',').filter(name => name !== 'count').join(',') === actual)) {
      issues.push({ key, kind: 'placeholders', detail: `Expected {${expected}}, found {${actual}}` });
    }
    for (const { termKey, word } of avoided) {
      if (new RegExp(`(?<![\\p{L}\\p{N}])${escapeForPattern(word)}(?![\\p{L}\\p{N}])`, 'iu').test(message)) {
        issues.push({ key, kind: 'avoided_word', detail: `"${word}": use "${INTERFACE_TERMS[language][termKey as TermKey]}" (${termKey})` });
      }
    }
  }
  return issues;
}
