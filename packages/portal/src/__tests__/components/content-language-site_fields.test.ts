// Site fields and the organization collection in the person's interface
// language: the pages hand the components their words, the models take the
// translator, and without labels everything reads in English as before.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, openingHoursField, type SiteFields } from '@typeroll/shared';
import SiteFieldsEditor, { GroupDefinition, type DefinitionContext } from '../../components/SiteFieldsEditor';
import OrganizationCollection, { InsertReport } from '../../components/OrganizationCollection';
import { CollectionLibrarySection } from '../../components/CollectionLibrarySection';
import { ContentLabelsProvider, contentTranslator } from '../../components/content-i18n';
import {
  COLLECTION_KIND_LABELS, collectionKindLabel, entryFieldProblems, groupEntries, insertedLine, libraryActionLabel, saveChoices, sourceFilters, sourceLine, summaryLine,
} from '../../components/collection-model';
import {
  SITE_FIELD_TYPE_LABELS, WEEKDAY_LABELS, addOpeningHours, breakProblem, describeProblemPath, describeValue, fieldNameProblem, fieldUsage, groupIdProblem,
  siteFieldTypeLabel, timeProblem, typeChange, weekdayLabel,
} from '../../components/site-fields-model';
import { PORTAL_CATALOGS, labelsFor } from '../../i18n';
import { collectionEntries, entry, insertReport } from './collection-fixtures';
import { exportable } from './package-fixtures';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const swedish = labelsFor('sv', 'content.');
const sv = contentTranslator(swedish);
const keys = Object.keys(PORTAL_CATALOGS.en).filter(key => key.startsWith('content.site_fields.') || key.startsWith('content.collection.'));

const fields: SiteFields = {
  updated_at: '2026-11-07T10:00:00.000Z',
  groups: [
    { id: 'contact', label: 'Contact', access: 'editor', fields: [
      { name: 'phone', type: 'text', label: 'Phone' },
      { name: 'show_booking', type: 'boolean', label: 'Show booking' },
      openingHoursField(),
    ] },
    { id: 'legal', label: 'Legal', access: 'admin', fields: [{ name: 'org_number', type: 'text', label: 'Organisation number' }] },
  ],
  values: { phone: '+46 8 123 45', opening_hours: { days: [{ day: 'monday', closed: false, opens: '09:00', closes: '17:00' }], exceptions: [{ date: '2026-12-24', closed: true, note: 'Christmas Eve' }] } },
};
const editor = (labels: typeof swedish | undefined, permission: 'read' | 'write' | 'admin' = 'admin', initial: SiteFields | null = fields) =>
  renderToStaticMarkup(createElement(SiteFieldsEditor, { siteId: 'site', permission, initial, labels }));

describe('the catalog of site fields and the collection', () => {
  it('has every text in every interface language', () => {
    expect(keys.length).toBeGreaterThan(300);
    for (const language of INTERFACE_LANGUAGES) for (const key of keys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
  });

  it('names the screens as the navigation does', () => {
    for (const language of INTERFACE_LANGUAGES) {
      expect(PORTAL_CATALOGS[language]['content.site_fields.title'], language).toBe(PORTAL_CATALOGS[language]['nav.site_fields']);
      expect(PORTAL_CATALOGS[language]['content.collection.page.title'], language).toBe(PORTAL_CATALOGS[language]['nav.collection']);
      expect(PORTAL_CATALOGS[language]['content.collection.kind.global_blocks'], language).toBe(PORTAL_CATALOGS[language]['nav.partials']);
      expect(PORTAL_CATALOGS[language]['content.collection.kind.page_templates'], language).toBe(PORTAL_CATALOGS[language]['nav.templates']);
      expect(PORTAL_CATALOGS[language]['content.collection.kind.block_types'], language).toBe(PORTAL_CATALOGS[language]['nav.blocks']);
    }
  });
});

describe('the pages', () => {
  it('hand the components their words and title themselves in the language', () => {
    const siteFields = read('../../pages/app/sites/[siteId]/site-fields/index.astro');
    expect(siteFields).toContain("labels={i18n.labels('site_fields', 'fields', 'editor', 'taxonomies')}");
    expect(siteFields).toContain("i18n.t('content.site_fields.title')");
    const collection = read('../../pages/app/sites/[siteId]/collection/index.astro');
    expect(collection).toContain("labels={i18n.labels('collection')}");
    expect(collection).toContain("<h1>{t('content.collection.page.title')}</h1>");
    expect(collection).toContain("{t('content.collection.page.intro')}");
    expect(collection).not.toContain('<h1>Collection</h1>');
  });
});

describe('SiteFieldsEditor in Swedish', () => {
  it('shows the values screen in Swedish and keeps what people named', () => {
    const html = editor(swedish);
    for (const text of ['<h1>Sajtfält</h1>', 'Uppgifter som hela sajten delar', 'Alla ändringar är sparade', 'Definiera fält', 'Historik', 'Spara Contact',
      'aria-label="Måndag stängt"', 'aria-label="Måndag öppnar"', 'Kopiera måndag till tisdag–fredag', 'Avvikande tider ett visst datum', 'Lägg till datum',
      'Kommentar som visas för besökare', 'torsdag 24 december', 'aria-label="Kopiera platshållaren för Phone"', 'lägg till ett Sajtfält-block', 'aria-label="Endast administratörer"']) expect(html, text).toContain(text);
    for (const text of ['Site fields', 'All changes saved', 'Define fields', 'Save Contact', 'Monday closed', 'Deviating hours', 'Add date', 'Thursday', 'Copy the placeholder']) expect(html, text).not.toContain(text);
    // The settings pages and fields keep the names they were given, and the stored value stays.
    expect(html).toContain('Contact');
    expect(html).toContain('Legal');
    expect(html).toContain('value="Christmas Eve"');
    expect(html).toContain('{{site.fields.phone}}');
  });

  it('explains the empty and read-only states in Swedish', () => {
    const empty = editor(swedish, 'admin', { groups: [], values: {} });
    expect(empty).toContain('Inga inställningssidor än');
    expect(empty).toContain('Skapa en inställningssida');
    expect(empty).toContain('<strong>Sajtfält</strong>-block');
    expect(empty).toContain('<code>site.fields.show_booking</code>');
    expect(editor(swedish, 'write', { groups: [], values: {} })).toContain('En sajtadministratör skapar inställningssidor');
    expect(editor(swedish, 'read')).toContain('För att ändra dem krävs skrivbehörighet till sajten.');
    expect(editor(swedish, 'write', null)).toContain('Läser in sajtfälten…');
  });

  it('shows the definition of a settings page in Swedish', () => {
    const context: DefinitionContext = {
      domId: 'd', groups: fields.groups, groupIndex: 0, savedNames: new Set(['phone']), savedGroupIds: new Set(['contact']), values: fields.values,
      errors: { general: [], byKey: new Map() }, open: new Set(['0:0']), setOpen: () => {}, pendingFocus: { current: null }, onChange: () => {},
    };
    const html = renderToStaticMarkup(createElement(ContentLabelsProvider, { labels: swedish }, createElement(GroupDefinition, { ...context, onRemove: () => {}, onMove: () => {} })));
    for (const text of ['Vem som ändrar värdena', 'Redaktörer och administratörer', 'phone · Text', 'show_booking · Kryssruta (ja / nej)', 'opening_hours · Öppettider', 'Lägg till öppettider',
      'aria-label="Flytta upp Phone"', 'Om du byter namn raderas det sparade värdet under det gamla namnet.', 'Direkt (uppdateras utan publicering)', 'Radera inställningssidan…', '4 av högst 200 på sajten']) expect(html, text).toContain(text);
    for (const text of ['Who changes the values', 'Add opening hours', 'Checkbox (yes / no)', 'Delete settings page']) expect(html, text).not.toContain(text);
  });

  it('reads in English without labels', () => {
    const html = editor(undefined);
    for (const text of ['<h1>Site fields</h1>', 'All changes saved', 'Define fields', 'Save Contact', 'aria-label="Monday closed"', 'Thursday 24 December', 'Deviating hours on a date']) expect(html, text).toContain(text);
    expect(html).not.toContain('Sajtfält');
    // The narrow-screen labels of the week come from the cells, in the language.
    expect(html).toContain('data-label="Closed" data-text="Closed"');
    expect(editor(swedish)).toContain('data-label="Closed" data-text="Stängt"');
    expect(read('../../components/SiteFieldsEditor.tsx')).toContain('td[data-label="Closed"]::before { content: attr(data-text); order: 2; }');
  });
});

describe('the site fields model', () => {
  it('words types, weekdays, problems and usage in the language given, English by default', () => {
    expect(siteFieldTypeLabel('multiselect', sv)).toBe('Flerval');
    expect(siteFieldTypeLabel('custom', sv)).toBe('custom');
    expect(weekdayLabel('saturday', sv)).toBe('Lördag');
    expect(SITE_FIELD_TYPE_LABELS.boolean).toBe('Checkbox (yes / no)');
    expect(WEEKDAY_LABELS.monday).toBe('Monday');
    expect(fieldNameProblem('phone', ['phone'], sv)).toBe('Fältnamnet phone används redan på den här sajten');
    expect(fieldNameProblem('phone', ['phone'])).toBe('The field name phone is already used on this site');
    expect(groupIdProblem('Contact', [], sv)).toMatch(/små bokstäver/);
    expect(timeProblem({ closed: false, opens: '9am', closes: '17:00' }, sv)).toBe('Använd 24-timmarstid, till exempel 09:00');
    expect(timeProblem({ closed: false, opens: '9am', closes: '17:00' })).toBe('Use 24-hour times like 09:00');
    expect(breakProblem({ closed: false, opens: '09:00', closes: '17:00', break_starts: '08:00', break_ends: '10:00' }, sv)).toBe('Pausen måste ligga inom öppettiderna (09:00–17:00)');
    expect(breakProblem({ closed: false, opens: '09:00', closes: '17:00', break_starts: '12:00', break_ends: '' })).toBe('Give the break both a start and an end');
    expect(describeValue({ name: 'on', type: 'boolean', label: 'On' }, true, sv)).toBe('Ja');
    expect(describeValue({ name: 'team', type: 'array', label: 'Team', fields: [] }, [1, 2], sv)).toBe('2 objekt');
    expect(describeValue({ name: 'team', type: 'array', label: 'Team', fields: [] }, [1])).toBe('1 item');
    expect(describeProblemPath(openingHoursField(), 'exceptions[0].date', sv)).toBe('Exceptions › objekt 1 › Date');
    expect(fieldUsage({ name: 'phone', type: 'text', label: 'Phone' }, sv)).toEqual({ placeholder: '{{site.fields.phone}}', hint: 'Skriv in den i valfri text, eller lägg till ett Sajtfält-block för att visa värdet.' });
    expect(fieldUsage({ name: 'team', type: 'array', label: 'Team' }).hint).toBe('Add a Site field block, or reach a part with {{site.fields.team.<name>}}.');
  });

  it('names what it creates in the language, with a name that fits the pattern', () => {
    const created = addOpeningHours([{ id: 'contact', label: 'Contact', fields: [] }], 0, sv);
    expect(created.groups[0]!.fields[0]).toMatchObject({ name: 'opening_hours', label: 'Öppettider' });
    expect(addOpeningHours([{ id: 'contact', label: 'Contact', fields: [] }], 0).groups[0]!.fields[0]!.label).toBe('Opening hours');
    expect(typeChange({ name: 'n', type: 'text', label: 'N' }, 'array', sv).fields).toEqual([{ name: 'title', type: 'text', label: 'Rubrik' }]);
    expect(typeChange({ name: 'n', type: 'text', label: 'N' }, 'array').fields).toEqual([{ name: 'title', type: 'text', label: 'Title' }]);
  });
});

describe('the collection in Swedish', () => {
  const entries = collectionEntries();

  it('shows the page in Swedish and keeps the entries\' own names', () => {
    const html = renderToStaticMarkup(createElement(OrganizationCollection, { siteId: 'site-1', canEdit: true, siteNames: { 'site-1': 'Café' }, initial: { entries }, labels: swedish }));
    for (const text of ['placeholder="Sök i samlingen…"', 'Alla sorter', 'Spara från den här sajten…', 'Importera en .typeroll-fil…', 'aria-label="Källa"', 'Din organisation',
      'De kopplas aldrig till sajtens närmaste stilar.', 'Sparad från Café', 'Inbyggd i Typeroll', '✓ Verifierad', 'Skrivskyddad', 'Lägg till bland sajtens mallar', 'Infoga på en sida…', '>Redigera<', '>Radera<']) expect(html, text).toContain(text);
    for (const text of ['Search the collection', 'All kinds', 'Save from this site', 'Your organization', 'Saved from Café', 'Typeroll built-in', 'Read-only', 'Insert into a page', '>Edit<', '>Delete<']) expect(html, text).not.toContain(text);
    // An organization's, a package's and an app's entries keep their own names; Typeroll's built-in ones are in the catalog.
    for (const item of entries.filter(item => item.source.type !== 'builtin')) expect(html, item.name).toContain(item.name);
    for (const text of ['Funktionssida', 'Artikel', 'Sidlayouter']) expect(html, text).toContain(text);
    for (const text of ['Feature page', 'Page layouts']) expect(html, text).not.toContain(text);
    const english = renderToStaticMarkup(createElement(OrganizationCollection, { siteId: 'site-1', canEdit: true, siteNames: { 'site-1': 'Café' }, initial: { entries } }));
    for (const text of ['placeholder="Search the collection…"', 'All kinds', 'Saved from Café', 'Typeroll built-in', '✓ Verified', 'Read-only', 'never mapped to the site’s nearest styles']) expect(english, text).toContain(text);
  });

  it('explains the unavailable and empty states in Swedish', () => {
    const unavailable = renderToStaticMarkup(createElement(OrganizationCollection, { siteId: 'site-1', canEdit: true, available: false, labels: swedish }));
    expect(unavailable).toContain('Samlingen är inte tillgänglig');
    expect(unavailable).toContain('organisationens ägare, administratörer och byggare');
    expect(renderToStaticMarkup(createElement(OrganizationCollection, { siteId: 'site-1', canEdit: true, initial: { entries: [] }, labels: swedish }))).toContain('Samlingen är tom.');
    expect(renderToStaticMarkup(createElement(OrganizationCollection, { siteId: 'site-1', canEdit: true, labels: swedish }))).toContain('Läser in samlingen…');
  });

  it('reports an insert in Swedish, with the page as a link', () => {
    const done = { entry: entries[0]!, target: { target: 'page' as const, page_id: 'home' }, result: insertReport(), pageTitle: 'Home' };
    const html = renderToStaticMarkup(createElement(ContentLabelsProvider, { labels: swedish }, createElement(InsertReport, { siteId: 'site-1', done, onClose: () => {} })));
    expect(html).toContain(`Infogade ${entries[0]!.name} på <a href="/app/sites/site-1/pages/home">Home</a>.`);
    expect(html).toContain('Sidans utkast har ändrats; spara och publicera det från sidredigeraren.');
    expect(html).toContain('>Stäng</button>');
    const english = renderToStaticMarkup(createElement(InsertReport, { siteId: 'site-1', done }));
    expect(english).toContain(`Inserted ${entries[0]!.name} into <a href="/app/sites/site-1/pages/home">Home</a>.`);
    expect(renderToStaticMarkup(createElement(InsertReport, { siteId: 'site-1', done: { ...done, target: { target: 'library' as const } } }))).toContain(`Added ${entries[0]!.name} to this site.`);
  });

  it('shows the page editor\'s Collection section in Swedish', () => {
    const placeable = [entry('hero', { name: 'Hero Split' })];
    const props = { siteId: 'site-1', entries: placeable, filter: '', onInsert: async () => insertReport(), twinNotes: new Map([['hero', 'Also in this site’s Templates']]) };
    const html = renderToStaticMarkup(createElement(ContentLabelsProvider, { labels: swedish }, createElement(CollectionLibrarySection, props)));
    for (const text of ['>Samling</h4>', 'Delas av din organisation.', 'Öppna samlingen', 'Sektioner', '>Sektion</em>', 'Finns även bland sajtens mallar']) expect(html, text).toContain(text);
    const english = renderToStaticMarkup(createElement(CollectionLibrarySection, props));
    for (const text of ['>Collection</h4>', 'never mapped to the nearest style', 'Open the collection', '>Section</em>', 'Also in this site’s Templates']) expect(english, text).toContain(text);
  });
});

describe('the collection model', () => {
  it('words kinds, sources, counts and problems in the language given, English by default', () => {
    expect(collectionKindLabel('global_block', 'many', sv)).toBe('Globala block');
    expect(COLLECTION_KIND_LABELS.page_template).toEqual({ one: 'Page template', many: 'Page templates' });
    expect(libraryActionLabel('block_type', sv)).toBe('Lägg till bland sajtens blocktyper');
    expect(libraryActionLabel('package')).toBe('Add to this site');
    expect(sourceFilters(sv).map(filter => filter.label)).toEqual(['Alla', 'Din organisation', 'Typeroll', 'Appar', 'Paket']);
    expect(sourceFilters().map(filter => filter.label)).toEqual(['All', 'Your organization', 'Typeroll', 'Apps', 'Packages']);
    expect(sourceLine({ type: 'package', package_name: 'Acme Sections', version: '1.2.0' }, {}, sv)).toBe('Från Acme Sections 1.2.0');
    expect(sourceLine({ type: 'package' })).toBe('From a package');
    expect(sourceLine({ type: 'app', publisher: 'Acme' }, {}, sv)).toBe('Från en app av Acme');
    expect(summaryLine({ block_count: 4, styles: 2, block_types: 1, media: 3 }, sv)).toBe('4 block · 2 stilar · 1 blocktyp · 3 mediefiler');
    expect(summaryLine({ block_count: 1, styles: 1, block_types: 2, media: 1 })).toBe('1 block · 1 style · 2 block types · 1 media file');
    expect(entryFieldProblems({ name: '', description: '', category: 'x'.repeat(61) }, sv)).toEqual({ name: 'Ge den ett namn.', category: 'Kategorin får vara högst 60 tecken.' });
    expect(entryFieldProblems({ name: 'x'.repeat(121), description: '', category: '' }).name).toBe('The name can be at most 120 characters.');
    expect(groupEntries([entry('a', { kind: 'block_type' })], sv)[0]!.label).toBe('Blocktyper');
    expect(saveChoices(exportable, sv).map(choice => choice.group)).toContain('Blockmallar och sektioner');
    expect(saveChoices(exportable).map(choice => choice.group)).toContain('Block templates and sections');
  });

  it('says what an insert did in the language given', () => {
    const report = { created: { styles: ['a', 'b'] }, renamed: [{ section: 'styles', from: 'hero', to: 'hero-2' }] } as never;
    expect(insertedLine('Pricing', report)).toBe('Inserted Pricing. Styles: created 2 styles; renamed hero → hero-2.');
    expect(insertedLine('Pricing', report, sv)).toBe('Infogade Pricing. Stilar: skapade 2 stilar; bytte namn på hero → hero-2.');
    expect(insertedLine('Pricing', null, sv)).toBe('Infogade Pricing.');
  });
});
