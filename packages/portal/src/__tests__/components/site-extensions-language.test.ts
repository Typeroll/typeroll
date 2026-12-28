// Extensions, core modules and an app's content source in the person's
// interface language: the portal's own words come from the site catalog, and
// what an app or a source says about itself stays as it was given.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, type ExtensionObjectSchema } from '@typeroll/shared';
import AppConfigForm from '../../components/AppConfigForm';
import AppFiles from '../../components/AppFiles';
import AppsSettings from '../../components/AppsSettings';
import ContentSource from '../../components/ContentSource';
import ExtensionSettings from '../../components/ExtensionSettings';
import { configFields, configPatch, configValues } from '../../components/app-config-model';
import { clientTranslator } from '../../i18n/client';
import { labelsFor, PORTAL_CATALOGS, translator, type MessageKey } from '../../i18n';
import type { AppFilesView } from '../../lib/app-files/view';
import type { ContentSourceView } from '../../lib/app-content/view';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const page = (path: string) => read(`../../pages/app/sites/[siteId]/${path}`);
const PREFIXES = ['site.extensions.', 'site.apps.', 'site.sources.'];
const keys = Object.keys(PORTAL_CATALOGS.en).filter(key => PREFIXES.some(prefix => key.startsWith(prefix)));
const swedish = labelsFor('sv', ...PREFIXES, 'site.common.');
const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, '');

const schema: ExtensionObjectSchema = { type: 'object', required: ['key'], properties: { key: { type: 'string', format: 'secret', title: 'API key' }, tags: { type: 'array', title: 'Tags' }, tone: { type: 'string', enum: ['a'], title: 'Tone' } } };
const files = { installation_id: 'inst', state: 'current', message: '', problem: null, warnings: [{ message: 'A note from the app' }],
  files: [{ name: 'events.json', title: 'Events', summary: '', address: 'https://example.com/events.json', records: 2, written_at: '2026-01-02T10:00:00.000Z' }] } as unknown as AppFilesView;
const source = { id: 'inst', state: 'ready', source_name: 'The league', action_label: 'Fetch matches', app: { name: 'Matches' }, can_edit: true, fetched_at: null, expired: false, why_not: null, problem: null, results: null,
  content_types: [], warnings: [], report: '', counts: { unchanged: 3, not_listed: 0 }, your_changes: [], keep_mine: [], declined: [],
  drafts: [{ record_id: 'r1', title: 'Home v Away', fields: [], note: '', unsaved_changes: false, editor_path: '/app/sites/s/pages/r1' }],
  proposals: [{ id: 'p1', kind: 'question', title: 'Cup final', fields: [], problem: '', note: '', editor_path: '' }] } as unknown as ContentSourceView;

describe('the extensions area of the site catalog', () => {
  it('has every text in every interface language', () => {
    expect(keys.length).toBeGreaterThan(250);
    for (const language of INTERFACE_LANGUAGES) for (const key of keys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
    const sv = translator('sv');
    expect([sv('site.extensions.title'), sv('site.extensions.installed_title'), sv('site.apps.title'), sv('site.sources.fetch')]).toEqual(['Tillägg', 'Installerade tillägg', 'Inbyggda moduler', 'Hämta']);
    expect(translator('de')('site.extensions.title')).toBe(translator('de')('nav.extensions'));
    expect(translator('nl')('site.extensions.files.records_written' as MessageKey, { count: 2, when: 'x' })).toBe('2 items · geschreven x');
    // Product names are not translated.
    for (const language of INTERFACE_LANGUAGES) expect(PORTAL_CATALOGS[language]['site.extensions.intro'], language).toContain('Typeroll Apps');
  });

  it('is what the pages read and hand to their components', () => {
    const list = page('settings/extensions.astro');
    expect(list).toContain("{t('site.extensions.title')}");
    expect(list).toContain("labels={labelsFor(language, 'site.extensions.', 'site.common.')}");
    const app = page('settings/extensions/[installationId].astro');
    expect(app).toContain("t('site.extensions.app.works_with')");
    expect(app.match(/labels=\{labels\}/g)).toHaveLength(2);
    // The app's own name, record types and button stay as the app gives them.
    expect(app).toContain('{source.action_label}');
    expect(app).toContain('<strong>{type.label}</strong>');
    const modules = page('settings/apps.astro');
    expect(modules).toContain("set:html={t('site.apps.intro', { site: escaped(site.name) })}");
    expect(modules).toContain("labels={labelsFor(language, 'site.apps.', 'site.common.')}");
    const admin = page('extensions/[installationId]/[pageId].astro');
    expect(admin).toContain("t('site.extensions.admin.provided_by', { developer: manifest.developer.name })");
    expect(admin).toContain('<h1>{page.label}</h1>');
    const fetched = page('sources/[installationId].astro');
    expect(fetched).toContain("labels={labelsFor(language, 'site.sources.', 'site.common.', 'system.visibility.')}");
    expect(fetched).toContain("view?.action_label ?? t('site.sources.fetch')");
  });
});

describe('the extension settings', () => {
  it('read in Swedish with labels and in English without', () => {
    const sv = text(renderToStaticMarkup(createElement(ExtensionSettings, { siteId: 'site', labels: swedish })));
    for (const words of ['Anslut tjänster och egna applikationer', 'Installera ett privat eller olistat tillägg', 'Utvecklarens organisation', 'Tilläggs-id', 'Godkänn behörigheter', 'Beviljade behörigheter', 'Installera tillägget', 'Installerade tillägg', 'Inga tillägg är installerade än', 'Installera ett privat tillägg ovan.'])
      expect(sv, words).toContain(words);
    for (const words of ['Installed extensions', 'Install extension', 'Developer organization', 'Granted scopes', 'Identify the extension']) expect(sv, words).not.toContain(words);
    const en = text(renderToStaticMarkup(createElement(ExtensionSettings, { siteId: 'site' })));
    for (const words of ['Connect services and custom applications', 'Install a private or unlisted extension', 'Developer organization', 'Extension ID', 'Granted scopes', 'Install extension', 'Installed extensions', 'No extensions installed yet'])
      expect(en, words).toContain(words);
  });

  it('show the loading of the core modules in the language given', () => {
    expect(renderToStaticMarkup(createElement(AppsSettings, { siteId: 'site', labels: swedish }))).toContain('Läser in moduler…');
    expect(renderToStaticMarkup(createElement(AppsSettings, { siteId: 'site' }))).toContain('Loading modules…');
  });
});

describe('an app\'s settings and files', () => {
  it('word the form in Swedish and keep the app\'s own field names', () => {
    const sv = renderToStaticMarkup(createElement(AppConfigForm, { siteId: 'site', installationId: 'inst', schema, initial: { key: 'stored' }, labels: labelsFor('sv', 'site.extensions.', 'site.apps.save_settings', 'site.common.') }));
    for (const words of ['aria-label="Appinställningar"', 'Lämna tomt för att behålla det sparade värdet.', 'placeholder="Sparat"', '(valfritt)', 'en per rad', 'Inte angivet', 'Spara inställningar', 'API key', 'Tags'])
      expect(sv, words).toContain(words);
    const en = renderToStaticMarkup(createElement(AppConfigForm, { siteId: 'site', installationId: 'inst', schema, initial: { key: 'stored' } }));
    for (const words of ['aria-label="App settings"', 'Leave it empty to keep the stored one.', 'placeholder="Stored"', ' (optional)', ' · one per line', 'Not set', 'Save settings'])
      expect(en, words).toContain(words);
  });

  it('say what is wrong with a value in the language given', () => {
    const fields = configFields({ type: 'object', required: ['key'], properties: { key: { type: 'string' }, limit: { type: 'integer' } } }), before = configValues(fields);
    const sv = clientTranslator(PORTAL_CATALOGS.en, labelsFor('sv', 'site.extensions.config.'));
    expect(configPatch(fields, { ...before, limit: '1.5' }, before, sv).errors).toEqual({ key: 'Ange ett värde.', limit: 'Ange ett heltal.' });
    expect(configPatch(fields, { ...before, limit: '1.5' }, before).errors).toEqual({ key: 'Enter a value.', limit: 'Enter a whole number.' });
  });

  it('list the files in Swedish, with what the app says left alone', () => {
    const sv = renderToStaticMarkup(createElement(AppFiles, { siteId: 'site', initial: files, canRewrite: true, labels: swedish }));
    for (const words of ['Filer på sajten', 'Skriv igen', 'aria-label="Kopiera adressen till Events"', '>Kopiera<', '2 poster · skrevs 2026-01-02 10:00', 'Från appen', 'A note from the app'])
      expect(sv, words).toContain(words);
    const en = renderToStaticMarkup(createElement(AppFiles, { siteId: 'site', initial: files, canRewrite: true }));
    for (const words of ['Files on the site', 'Write again', 'aria-label="Copy the address of Events"', '>Copy<', '2 records · written 2026-01-02 10:00', 'From the app'])
      expect(en, words).toContain(words);
  });
});

describe('an app\'s content source', () => {
  it('reads in Swedish and keeps the names of the source and its records', () => {
    const sv = renderToStaticMarkup(createElement(ContentSource, { siteId: 'site', initial: source, labels: swedish }));
    for (const words of ['Inget har hämtats än. En hämtning ändrar inget av det besökare ser.', 'Fetch matches', 'Nya (1)', 'Utkast. Besökare ser dem inte än.', 'aria-label="Öppna Home v Away"', 'Öppna och ändra', 'Visa på sajten (0)', 'Ta bort (0)',
      'Är det här samma? (1)', 'Båda säger samma sak.', 'aria-label="Behåll min: Cup final"', 'Det är två olika'])
      expect(sv, words).toContain(words);
    for (const words of ['Nothing is fetched yet', 'Show on the site', 'Keep mine', 'Is this the same']) expect(sv, words).not.toContain(words);
    const en = renderToStaticMarkup(createElement(ContentSource, { siteId: 'site', initial: source }));
    for (const words of ['Nothing is fetched yet. Fetching changes nothing that visitors see.', 'New (1)', 'Drafts. Visitors do not see them yet.', 'aria-label="Open Home v Away"', 'Open and change', 'Show on the site (0)', 'Remove (0)',
      'Is this the same? (1)', 'Both say the same.', 'aria-label="Keep mine: Cup final"', 'Use the source’s data for this one', 'They are two different ones'])
      expect(en, words).toContain(words);
    expect(translator('sv')('site.sources.unchanged' as MessageKey, { count: 3, source: 'The league' })).toBe('3 poster säger samma sak som The league.');
    expect(translator('en')('site.sources.unchanged' as MessageKey, { count: 1, source: 'The league' })).toBe('1 record says what The league says.');
  });
});
