import { describe, expect, it } from 'vitest';
import avoid from '../i18n/terms/avoid.json' with { type: 'json' };
import { INTERFACE_LANGUAGES, INTERFACE_LANGUAGE_NAMES, INTERFACE_TERMS, catalogIssues, interfaceLanguage, interfaceLanguageFromHeader, term, translate } from '../i18n/index.js';

describe('the term list', () => {
  it('has every term in every language, without placeholders or stray whitespace', () => {
    const keys = Object.keys(INTERFACE_TERMS.en).sort();
    for (const language of INTERFACE_LANGUAGES) {
      expect(Object.keys(INTERFACE_TERMS[language]).sort(), language).toEqual(keys);
      for (const [key, value] of Object.entries(INTERFACE_TERMS[language])) {
        expect(value, `${language} ${key}`).toMatch(/^\S(.*\S)?$/u);
        expect(value, `${language} ${key}`).not.toMatch(/[{}]/);
      }
      expect(INTERFACE_LANGUAGE_NAMES[language]).toBeTruthy();
    }
  });

  it('follows its own rules: no term uses a word the list rules out', () => {
    for (const language of INTERFACE_LANGUAGES) expect(catalogIssues(language, INTERFACE_TERMS[language], INTERFACE_TERMS.en), language).toEqual([]);
  });

  it('rules out words only for terms and languages that exist', () => {
    for (const [language, terms] of Object.entries(avoid)) {
      expect(INTERFACE_LANGUAGES).toContain(language);
      for (const key of Object.keys(terms)) expect(Object.keys(INTERFACE_TERMS.en), `${language} ${key}`).toContain(key);
    }
  });

  it('reads a term in the language asked for', () => {
    expect(term('sv', 'term.site.plural')).toBe('sajter');
    expect(term('de', 'term.workspace')).toBe('Arbeitsbereich');
  });
});

describe('choosing the interface language', () => {
  it('reads the primary language of a tag and refuses what is not offered', () => {
    expect(interfaceLanguage('sv-SE')).toBe('sv');
    expect(interfaceLanguage('DE_at')).toBe('de');
    expect(interfaceLanguage('nb')).toBeNull();
    expect(interfaceLanguage('svenska')).toBeNull();
    expect(interfaceLanguage(undefined)).toBeNull();
  });

  it('takes the best offered language of an Accept-Language header', () => {
    expect(interfaceLanguageFromHeader('nb-NO,nb;q=0.9,sv;q=0.8,en;q=0.7')).toBe('sv');
    expect(interfaceLanguageFromHeader('en;q=0.5, fr-CA;q=0.9')).toBe('fr');
    expect(interfaceLanguageFromHeader('de;q=0, nl')).toBe('nl');
    expect(interfaceLanguageFromHeader('ja')).toBeNull();
    expect(interfaceLanguageFromHeader(null)).toBeNull();
  });
});

describe('translate', () => {
  const catalogs = {
    en: { greeting: 'Hello {name}', 'pages.one': 'One page', 'pages.other': '{count} pages', only_english: 'Only here' },
    sv: { greeting: 'Hej {name}', 'pages.one': 'En sida', 'pages.other': '{count} sidor' },
  };

  it('fills placeholders and picks the plural form of the language', () => {
    expect(translate(catalogs, 'sv', 'greeting', { name: 'Ada' })).toBe('Hej Ada');
    expect(translate(catalogs, 'sv', 'pages', { count: 1 })).toBe('En sida');
    expect(translate(catalogs, 'sv', 'pages', { count: 3 })).toBe('3 sidor');
  });

  it('falls back to English, then to the key, and leaves an unfilled placeholder visible', () => {
    expect(translate(catalogs, 'sv', 'only_english')).toBe('Only here');
    expect(translate(catalogs, 'de', 'pages', { count: 2 })).toBe('2 pages');
    expect(translate(catalogs, 'sv', 'nowhere')).toBe('nowhere');
    expect(translate(catalogs, 'sv', 'greeting')).toBe('Hej {name}');
  });
});

describe('catalogIssues', () => {
  const source = { title: 'Your sites', 'pages.one': 'One page', 'pages.other': '{count} pages', invite: 'Invite {name} to {site}' };

  it('accepts a complete translation that uses the terms', () => {
    expect(catalogIssues('sv', { title: 'Dina sajter', 'pages.one': 'En sida', 'pages.other': '{count} sidor', invite: 'Bjud in {name} till {site}' }, source)).toEqual([]);
  });

  it('reports missing keys, invented keys, changed placeholders and ruled-out words', () => {
    const issues = catalogIssues('sv', { title: 'Dina webbplatser', 'pages.other': '{antal} sidor', extra: 'x' }, source);
    expect(issues.map(issue => `${issue.kind}:${issue.key}`).sort()).toEqual(['avoided_word:title', 'missing:invite', 'placeholders:pages.other', 'unknown_key:extra']);
    expect(issues.find(issue => issue.kind === 'avoided_word')!.detail).toContain('sajt');
  });

  it('matches whole words only', () => {
    expect(catalogIssues('de', { title: 'Webseitenübersicht' }, { title: 'x' })).toEqual([]);
    expect(catalogIssues('de', { title: 'Ihre Webseiten' }, { title: 'x' }).map(issue => issue.kind)).toEqual(['avoided_word']);
  });
});
