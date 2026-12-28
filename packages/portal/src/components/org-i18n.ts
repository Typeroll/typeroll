// The words of the Organization settings pages (/app/settings/**) for their
// client components: i18n/catalogs/<language>/org.json. A page passes
// `labels={labelsFor(language, 'org.')}`; a component without labels reads
// English, exactly as before.
import { createContext, createElement, Fragment, useContext, type ReactNode } from 'react';
import type { InterfaceLanguage } from '@typeroll/shared';
import english from '../i18n/catalogs/en/org.json' with { type: 'json' };
import { clientTranslator, type ClientTranslator, type Labels } from '../i18n/client';

export type { Labels };
type CatalogKey = keyof typeof english;
/** A catalog key, or the base of a plural pair (`key.one` / `key.other`), which translate() chooses between by `count`. */
export type OrgKey = CatalogKey | (CatalogKey extends infer Key ? Key extends `${infer Base}.one` | `${infer Base}.other` ? Base : never : never);
export type OrgTranslator = ClientTranslator<OrgKey>;

/** The translator of an Organization settings component. */
export function orgTranslator(labels?: Labels | null): OrgTranslator {
  return clientTranslator<OrgKey>(english, labels);
}

/** The labels an island was given, for the components it renders inside itself. */
export const OrgLabels = createContext<Labels | null>(null);

/** The translator and language inside an island: the component's own labels, or the island's. */
export function useOrgWords(labels?: Labels | null): { t: OrgTranslator; language: InterfaceLanguage; labels: Labels | null } {
  const inherited = useContext(OrgLabels);
  const used = labels ?? inherited;
  return { t: orgTranslator(used), language: used?.language ?? 'en', labels: used };
}

/** The locale dates and numbers are written in. English keeps the day-first form the portal always used. */
export function formatLocale(language: InterfaceLanguage | undefined): string {
  return !language || language === 'en' ? 'en-GB' : language;
}

/** A message cut at its `{name}` placeholders, so markup can stand where one is. */
export function segments(message: string): Array<{ text: string; slot?: string }> {
  return message.split(/(\{[a-z][a-z0-9_]*\})/i).filter(Boolean).map(part => /^\{[a-z][a-z0-9_]*\}$/i.test(part) ? { text: part, slot: part.slice(1, -1) } : { text: part });
}

/** A message with elements in its `{name}` placeholders: rich(t('key'), { link: <a>…</a> }). */
export function rich(message: string, slots: Readonly<Record<string, ReactNode>>): ReactNode {
  return segments(message).map((part, index) => createElement(Fragment, { key: index }, part.slot && part.slot in slots ? slots[part.slot] : part.text));
}

/**
 * A message with markup: `<b>…</b>` is bold, and any other `<name>…</name>` pair is rendered by
 * `tags.name`, e.g. marked(t('key'), { a: text => <a href="…">{text}</a> }). Pairs do not nest.
 */
export function marked(message: string, tags: Readonly<Record<string, (inner: string) => ReactNode>> = {}): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of message.matchAll(/<([a-z][a-z0-9]*)>(.*?)<\/\1>/gs)) {
    const [whole, name, inner] = match as unknown as [string, string, string];
    if (match.index! > last) out.push(message.slice(last, match.index));
    out.push(createElement(Fragment, { key: out.length }, tags[name] ? tags[name]!(inner) : name === 'b' ? createElement('strong', null, inner) : whole));
    last = match.index! + whole.length;
  }
  if (last < message.length) out.push(message.slice(last));
  return out.length === 1 && typeof out[0] === 'string' ? out[0] : out.map((part, index) => typeof part === 'string' ? createElement(Fragment, { key: `t${index}` }, part) : part);
}
