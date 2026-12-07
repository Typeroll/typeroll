import { describe, expect, it } from 'vitest';
import { siteLanguageChoices, siteLanguageLabel, suggestedSiteLanguage } from '../../lib/site-language-choices';

describe('site language choices', () => {
  it('lists the languages with built-in texts by English name and keeps a custom current tag', () => {
    const choices = siteLanguageChoices('sv');
    expect(choices.find(choice => choice.tag === 'sv')?.label).toBe('Swedish (svenska)');
    expect(choices.find(choice => choice.tag === 'en')?.label).toBe('English');
    expect(choices.map(choice => choice.label)).toEqual([...choices.map(choice => choice.label)].sort((a, b) => a.localeCompare(b, 'en')));
    expect(siteLanguageChoices('en-GB')[0]).toEqual({ tag: 'en-GB', label: `${siteLanguageLabel('en-GB')} · en-GB` });
    expect(siteLanguageChoices('en').some(choice => choice.tag === 'en-GB')).toBe(false);
  });

  it('suggests the language the organization already uses', () => {
    expect(suggestedSiteLanguage({ siteLanguages: ['sv', 'sv', 'en'], acceptLanguage: 'de-DE,de;q=0.9' })).toBe('sv');
    // The browser's language wins when the organization has a site in it.
    expect(suggestedSiteLanguage({ siteLanguages: ['sv', 'sv', 'en'], acceptLanguage: 'en-US,en;q=0.9' })).toBe('en');
    expect(suggestedSiteLanguage({ siteLanguages: ['nb-NO', undefined, 'not a tag'], acceptLanguage: 'nb' })).toBe('nb-NO');
  });

  it('falls back to the browser language with built-in texts, then English', () => {
    expect(suggestedSiteLanguage({ siteLanguages: [], acceptLanguage: 'sv-SE,sv;q=0.9,en;q=0.8' })).toBe('sv');
    expect(suggestedSiteLanguage({ siteLanguages: [], acceptLanguage: 'xx;q=0.9,fi;q=0.5' })).toBe('fi');
    expect(suggestedSiteLanguage({ siteLanguages: [], acceptLanguage: 'zh-TW' })).toBe('zh-Hant');
    expect(suggestedSiteLanguage({ siteLanguages: [], acceptLanguage: null })).toBe('en');
    expect(suggestedSiteLanguage({ siteLanguages: [], acceptLanguage: '*' })).toBe('en');
  });
});
