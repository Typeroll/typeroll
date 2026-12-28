// The menu, snippet, taxonomy and content type screens in the person's
// interface language: the pages hand their components the content catalog's
// words (lib/content-labels.ts), and without labels they read in English.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, type ContentType, type Menu, type Snippet } from '@typeroll/shared';
import MenuEditor, { autoAddHelp, takenLocationNote, type MenuEditorPage } from '../../components/MenuEditor';
import SnippetEditor, { savedMessage } from '../../components/SnippetEditor';
import SnippetList, { liveNotice } from '../../components/SnippetList';
import TaxonomiesScreen from '../../components/TaxonomiesScreen';
import ContentTypeEditor from '../../components/ContentTypeEditor';
import { contentTranslator } from '../../components/content-i18n';
import { hrefProblem } from '../../components/menu-tree';
import { menuCountText, menuLocationLabel } from '../../components/menu-list-model';
import { kindLabel, weekdayName } from '../../components/snippet-model';
import { redirectText, type TaxonomyView } from '../../components/taxonomy-ui';
import { contentTypeIdError, fieldTypeLabel } from '../../components/content-type-editor-model';
import { labelsFor, PORTAL_CATALOGS } from '../../i18n';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const swedish = labelsFor('sv', 'content.');
const sv = contentTranslator(swedish);
const catalog = PORTAL_CATALOGS.sv;
const groupKeys = Object.keys(PORTAL_CATALOGS.en).filter(key => /^content\.(menus|snippets|taxonomies|content_types)\./.test(key));

const pages: MenuEditorPage[] = [
  { id: 'about', title: 'About us', path: '/about/', parent: null, status: 'published' },
  { id: 'draft', title: 'Coming soon', path: '/soon/', parent: null, status: 'draft' },
];
const menu: Menu = {
  id: 'main', name: 'Main', locations: ['primary'], updated_at: '2026-11-01T10:00:00.000Z',
  items: [{ id: 'item-1', type: 'page', page_id: 'about' }, { id: 'item-2', type: 'url', label: 'Shop', href: 'https://shop.example' }],
};
const lunch: Snippet = {
  id: 'lunch', name: 'Lunch', kind: 'dated', format: 'html',
  entries: [{ weekday: 'monday', content: '<p>Meatballs</p>' }], fallback: '<p>No lunch today</p>',
  updated_at: '2026-11-07T10:00:00.000Z', updated_by: 'anna@example.com',
};
const topics: TaxonomyView = {
  id: 'topics', label: 'Topics', archive_path: '/topics/{term}/', fields: [],
  terms: [{ id: 'sport', label: 'Sport', slug: 'sport', usage: 2 }],
};
const news: ContentType = {
  id: 'news', name: 'news', label_singular: 'News item', label_plural: 'News', route_template: '/news/{slug}', created_at: '2026-12-01T00:00:00.000Z',
  fields: [{ name: 'mood', type: 'select', label: 'Mood', options: ['happy', 'sad'] }],
};

const menuEditor = (labels?: typeof swedish) => renderToStaticMarkup(createElement(MenuEditor, { siteId: 'site', menu, pages, takenLocations: {}, canEdit: true, labels }));
const snippetList = (labels?: typeof swedish) => renderToStaticMarkup(createElement(SnippetList, { siteId: 'site', canEdit: true, initial: { snippets: [lunch], live: { supported: true } }, labels }));
const snippetEditor = (labels?: typeof swedish) => renderToStaticMarkup(createElement(SnippetEditor, {
  siteId: 'site', snippetId: lunch.id, canEdit: true, initial: lunch, now: new Date('2026-11-09T08:00:00Z'), timeZone: 'Europe/Stockholm', labels,
}));
const taxonomies = (labels?: typeof swedish) => renderToStaticMarkup(createElement(TaxonomiesScreen, { siteId: 'site', initialTaxonomies: [topics], labels }));
const contentType = (labels?: typeof swedish) => renderToStaticMarkup(createElement(ContentTypeEditor, { siteId: 'site', contentType: news, templates: [], labels }));

describe('the catalog of the menu, snippet, taxonomy and content type screens', () => {
  it('has every text in every interface language', () => {
    expect(groupKeys.length).toBeGreaterThan(400);
    for (const language of INTERFACE_LANGUAGES) for (const key of groupKeys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
  });

  it('keeps the same placeholders in every language', () => {
    const names = (text: string) => [...text.matchAll(/\{[a-z_]+\}/g)].map(match => match[0]).sort().join();
    for (const language of INTERFACE_LANGUAGES) for (const key of groupKeys)
      expect(names(PORTAL_CATALOGS[language][key]!), `${language} ${key}`).toBe(names(PORTAL_CATALOGS.en[key]!));
  });

  it('is used: every key is called by a screen of the group', () => {
    const source = [
      'components/MenuEditor.tsx', 'components/menu-tree.ts', 'components/menu-list-model.ts', 'components/snippet-model.ts',
      'components/SnippetList.tsx', 'components/SnippetEditor.tsx', 'components/taxonomy-ui.ts', 'components/TaxonomiesScreen.tsx',
      'components/TaxonomyEditor.tsx', 'components/content-type-editor-model.ts', 'components/ContentTypeEditor.tsx',
      'pages/app/sites/[siteId]/menus/index.astro', 'pages/app/sites/[siteId]/menus/[menuId].astro',
      'pages/app/sites/[siteId]/snippets/index.astro', 'pages/app/sites/[siteId]/snippets/[snippetId].astro',
      'pages/app/sites/[siteId]/taxonomies/index.astro', 'pages/app/sites/[siteId]/content-types/index.astro',
      'pages/app/sites/[siteId]/content-types/[name].astro',
    ].map(file => read(`../../${file}`)).join('\n');
    for (const key of groupKeys) expect(source.includes(`'${key.replace(/\.(one|other)$/, '')}'`), key).toBe(true);
  });
});

describe('the screens in Swedish', () => {
  it('shows the menu editor in Swedish, and in English without labels', () => {
    const html = menuEditor(swedish);
    expect(html).toContain(catalog['content.menus.editor.add.title']);
    expect(html).not.toContain('Add items');
    expect(html).not.toContain('Where it shows');
    expect(html).not.toMatch(/aria-label="Move About us up"/);
    // What the editor wrote stays as written.
    expect(html).toContain('About us');
    expect(html).toContain('Shop');
    expect(menuEditor()).toContain('Add items');
    expect(menuEditor()).toMatch(/aria-label="Move About us up"/);
  });

  it('shows the snippet list and editor in Swedish, weekdays included', () => {
    const list = snippetList(swedish);
    expect(list).toContain(catalog['content.snippets.list.new']);
    expect(list).not.toContain('New snippet');
    expect(list).not.toContain('By day/date');
    expect(snippetList()).toContain('New snippet');

    const editor = snippetEditor(swedish);
    expect(editor).toContain(catalog['content.snippets.editor.save']);
    expect(editor).toContain(`aria-label="${catalog['content.snippets.weekday.monday']}"`);
    expect(editor).not.toContain('Save snippet');
    expect(editor).not.toContain('Clear the week');
    expect(editor).not.toContain('aria-label="Monday"');
    // The snippet's own content is not translated.
    expect(editor).toContain('Meatballs');
    expect(snippetEditor()).toContain('Save snippet');
  });

  it('shows the taxonomy screen in Swedish', () => {
    const html = taxonomies(swedish);
    expect(html).toContain(sv('content.taxonomies.list.heading', { total: 1 }));
    expect(html).toContain(catalog['content.taxonomies.create.title']);
    expect(html).not.toContain('Categories and tags');
    expect(html).not.toContain('New taxonomy');
    expect(html).toContain('/topics/{term}/');
    expect(taxonomies()).toContain('Categories and tags (1)');
  });

  it('shows the content type editor in Swedish', () => {
    const html = contentType(swedish);
    expect(html).toContain(catalog['content.content_types.singular']);
    expect(html).not.toContain('Singular name');
    expect(html).not.toContain('Content type ID');
    expect(html).toContain('News item');
    expect(contentType()).toContain('Singular name');
  });

  it('words the helpers in Swedish and keeps their English by default', () => {
    expect(menuLocationLabel('primary')).toBe('Primary');
    expect(menuLocationLabel('primary', sv)).not.toBe('Primary');
    expect(kindLabel('dated')).toBe('By day/date');
    expect(kindLabel('dated', sv)).not.toBe('By day/date');
    expect(weekdayName('monday', sv)).toBe(catalog['content.snippets.weekday.monday']);
    expect(fieldTypeLabel('text')).not.toBe(fieldTypeLabel('text', sv));
    for (const [english, translated] of [
      [hrefProblem(''), hrefProblem('', sv)],
      [autoAddHelp(31), autoAddHelp(31, sv)],
      [takenLocationNote('Footer links', false), takenLocationNote('Footer links', false, sv)],
      [savedMessage({ published: true }).message, savedMessage({ published: true }, sv).message],
      [liveNotice({ supported: false }), liveNotice({ supported: false }, sv)],
      [menuCountText({ items: 2, shown: 2, automatic: 0, hidden: 0 }).main, menuCountText({ items: 2, shown: 2, automatic: 0, hidden: 0 }, sv).main],
      [redirectText([{ from_path: '/a', to_path: '/b', action: 'created' }]), redirectText([{ from_path: '/a', to_path: '/b', action: 'created' }], sv)],
      [contentTypeIdError('Bad Id'), contentTypeIdError('Bad Id', sv)],
    ]) {
      expect(english, String(english)).toBeTruthy();
      expect(translated, String(english)).toBeTruthy();
      expect(translated, String(english)).not.toEqual(english);
    }
  });
});

describe('the pages', () => {
  it('hand their screens the labels of the content area', () => {
    for (const page of ['menus/[menuId]', 'snippets/index', 'snippets/[snippetId]', 'taxonomies/index', 'content-types/[name]']) {
      const source = read(`../../pages/app/sites/[siteId]/${page}.astro`);
      expect(source, page).toContain('contentPage(Astro)');
      expect(source, page).toMatch(/labels=\{(labels|i18n\.labels\()/);
    }
    for (const page of ['menus/index', 'content-types/index']) expect(read(`../../pages/app/sites/[siteId]/${page}.astro`), page).toContain('contentPage(Astro)');
  });
});
