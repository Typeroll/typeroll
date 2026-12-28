// Words that were still written in English in a page or component: the approval page of an AI tool, the
// Typeroll app and a build agent, the sample text of the typography preview, a global block's kind, a revoked
// share's permission and the import storage notice of a new workflow.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { INTERFACE_LANGUAGES, type SiteSettings } from '@typeroll/shared';
import { labelsFor, translator } from '../../i18n';
import { clientTranslator } from '../../i18n/client';
import english from '../../i18n/catalogs/en/site.json' with { type: 'json' };
import { typographyPreviewDocument } from '../../components/TypographyPreview';

const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const markup = (path: string) => source(path).replace(/^---[\s\S]*?\n---/, '');

describe('the approval page', () => {
  const page = markup('pages/mcp/consent.astro');

  it('writes no sentence of its own', () => {
    const text = page.replace(/<[^>]+>/g, ' ').replace(/\{[^{}]*\}/g, ' ');
    const words = text.split(/\s+/).filter(word => /^[A-Za-z]{2,}/.test(word));
    // The app's own name stays as it is in every language; the other two are the page's own conditions.
    expect(words.filter(word => !['Typeroll', 'Build', 'Agent', 'mobileApp', 'buildAgent'].includes(word))).toEqual([]);
  });

  it('has every message it names, in every language', () => {
    const keys = [...source('pages/mcp/consent.astro').matchAll(/t\('(core\.[a-z0-9_.]+)'/g)].map(match => match[1]!);
    expect(keys.length).toBeGreaterThan(25);
    for (const language of INTERFACE_LANGUAGES) {
      const t = translator(language) as (key: string, values?: Record<string, string>) => string;
      for (const key of keys) expect(t(key, { account: 'a', names: 'n', name: 'x' }), `${language} ${key}`).not.toBe(key);
    }
  });

  it('keeps the English it had', () => {
    const t = translator('en') as (key: string, values?: Record<string, string>) => string;
    expect(t('core.consent.mobile.heading')).toBe('Sign in to the Typeroll app?');
    expect(t('core.consent.build.asks')).toBe('The {app} app asks to build, on the computer it runs on, publications for an Organization, or for one of its Sites.');
    expect(t('core.consent.connect.allow_tool')).toBe('Allow the tool at {host} to access Typeroll?');
    expect(t('core.consent.build.option_site', { name: 'Shop' })).toBe('Shop (only this Site)');
  });
});

describe('the typography preview', () => {
  const settings = { site_name: 'Site', colors: {}, fonts: {} } as unknown as SiteSettings;

  it('shows its sample text in the interface language, and in English as before', () => {
    const plain = typographyPreviewDocument(settings);
    expect(plain).toContain('<h1>A clear beginning</h1><p>Good typography gives each page a comfortable rhythm. Headings guide the reader and the text has room to breathe.</p>');
    expect(plain).toContain('<h2>A boxed heading</h2></div><p>The section provides its own padding. Its opening heading adds no top margin.</p>');
    const swedish = typographyPreviewDocument(settings, '', clientTranslator(english, labelsFor('sv', 'site.settings.')));
    expect(swedish).toContain('<h1>En tydlig början</h1>');
    expect(swedish).not.toContain('A clear beginning');
    const french = typographyPreviewDocument(settings, '', clientTranslator(english, labelsFor('fr', 'site.settings.')));
    expect(french).toContain('<h2>L’idée suivante</h2>');
  });
});

describe('values shown as words', () => {
  it('names a global block’s kind and a revoked share’s permission through the catalog', () => {
    expect(source('components/HtmlPageEditor.tsx')).toContain('t(`content.html_editor.blocks.kind.${m.kind}`)');
    expect(source('components/SharingManager.tsx')).toContain('t(`site.common.${s.permission}`)');
    expect(source('components/SharingManager.tsx')).not.toContain('<code>{s.permission}</code>');
    for (const language of INTERFACE_LANGUAGES) {
      const t = translator(language) as (key: string) => string;
      for (const kind of ['free', 'header', 'footer']) expect(t(`content.html_editor.blocks.kind.${kind}`)).not.toContain('content.');
    }
    expect((translator('en') as (key: string) => string)('content.html_editor.blocks.kind.free')).toBe('free');
  });

  it('says the import storage notice of a new workflow from the catalog', () => {
    const page = source('pages/app/sites/[siteId]/workflows/new.astro');
    expect(page).toContain("t(storage.ready ? 'core.shared.import_storage.ready' : 'core.shared.import_storage.required')");
  });
});
