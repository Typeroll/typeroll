// The site language as a choice instead of a free-text BCP 47 box: the New
// site forms and Site settings › General list the languages Typeroll has
// built-in visitor texts for (cookie banner, 404 page, form messages), and a
// new site starts in the language its organization already uses.

import { UI_LANGUAGES, uiLanguage } from '@typeroll/shared';
import { parseSiteLanguage } from './site-create-input';

export interface SiteLanguageChoice { tag: string; label: string }

function languageName(tag: string, inLanguage: string): string | undefined {
  try {
    const name = new Intl.DisplayNames([inLanguage], { type: 'language' }).of(tag);
    return name && name !== tag ? name : undefined;
  } catch { return undefined; }
}

/**
 * "Swedish (svenska)", or the tag itself when the runtime knows no name for it. `inLanguage` is the person's
 * interface language: in Swedish the same choice reads "tyska (Deutsch)".
 */
export function siteLanguageLabel(tag: string, inLanguage = 'en'): string {
  const named = languageName(tag, inLanguage) ?? languageName(tag, 'en');
  if (!named) return tag;
  const own = languageName(tag, tag);
  return own && own.toLowerCase() !== named.toLowerCase() ? `${named} (${own})` : named;
}

/**
 * The languages with built-in visitor texts, by their name in the person's language (English by default). A current
 * value that is not one of them (`en-GB`, `de-CH`, a language without
 * built-in texts) stays listed so saving the form keeps it.
 */
export function siteLanguageChoices(current?: string | null, inLanguage = 'en'): SiteLanguageChoice[] {
  const choices: SiteLanguageChoice[] = UI_LANGUAGES.map(tag => ({ tag: tag as string, label: siteLanguageLabel(tag, inLanguage) }))
    .sort((a, b) => a.label.localeCompare(b.label, inLanguage));
  const tag = typeof current === 'string' ? current.trim() : '';
  if (tag && !choices.some(choice => choice.tag === tag)) choices.unshift({ tag, label: `${siteLanguageLabel(tag, inLanguage)} · ${tag}` });
  return choices;
}

/** Language tags of an Accept-Language header, most preferred first. */
function acceptedLanguages(header: string | null | undefined): string[] {
  return (header ?? '').split(',').map((part, index) => {
    const [range = '', ...params] = part.trim().split(';');
    const q = Number(params.map(param => param.trim()).find(param => param.startsWith('q='))?.slice(2) ?? 1);
    return { range: range.trim(), q: Number.isFinite(q) ? q : 0, index };
  }).filter(entry => entry.range && entry.range !== '*' && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)
    .map(entry => entry.range);
}

/** A tag as a site stores it, or '' when it is not a language tag. */
function siteTag(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return '';
  const parsed = parseSiteLanguage(value.replace('_', '-'));
  return parsed.error === undefined ? parsed.language : '';
}

const primary = (tag: string) => tag.split('-')[0]!.toLowerCase();

/**
 * The language a new site starts in: the browser's preferred language when
 * the organization already has a site in it, otherwise the language most of
 * the organization's sites use, otherwise the browser's preferred language
 * with built-in visitor texts, otherwise English. Only a default: the New site
 * form shows it and the person creating the site can change it.
 */
export function suggestedSiteLanguage(input: { siteLanguages: readonly unknown[]; acceptLanguage?: string | null }): string {
  const counts = new Map<string, number>();
  for (const value of input.siteLanguages) {
    const tag = siteTag(value);
    if (tag) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const browser = acceptedLanguages(input.acceptLanguage).map(siteTag).filter(Boolean);
  for (const tag of browser) {
    const used = [...counts.keys()].find(site => site.toLowerCase() === tag.toLowerCase())
      ?? [...counts.keys()].find(site => primary(site) === primary(tag));
    if (used) return used;
  }
  let common = '';
  for (const [tag, count] of counts) if (count > (counts.get(common) ?? 0)) common = tag;
  if (common) return common;
  for (const tag of browser) {
    const builtIn = uiLanguage(tag);
    if (builtIn !== 'en' || primary(tag) === 'en') return builtIn;
  }
  return 'en';
}
