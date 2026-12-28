// @vitest-environment happy-dom
// The last words the editors wrote themselves, in the person's interface
// language: the block type builder's binding names, CSS hints and markup
// suggestions, the block library's search words and template labels, a font
// role field's role names and the names of the widths in a block's own
// breakpoints. English is word for word what it was.
import { afterEach, describe, expect, it } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { CORE_BLOCK_TYPES, INTERFACE_LANGUAGES, type Block, type BlockTemplate, type BlockType, type FieldDefinition, type InterfaceLanguage } from '@typeroll/shared';
import { labelsFor, PORTAL_CATALOGS } from '../../i18n';
import { ContentLabelsProvider, contentTranslator } from '../../components/content-i18n';
import { BLOCK_SEARCH_KEYWORDS, BlockLibrary, blockMatchesSearch, blockSearchKey } from '../../components/BlockPageEditor';
import FieldInput from '../../components/FieldInput';
import { bindingOptions, compositionCssHints, describeBinding, parseBinding, templateCompletions, templateCssHints } from '../../lib/block-type-builder';
import { BLOCK_TYPE_BUILDER_ENGLISH } from '../../i18n/shared/block-type-builder';
import { loadMediaWords } from '../../lib/media/media-words';
import { pagePublishingWords } from '../../lib/publishing/page-publishing-words';
import { publicationConfirmation } from '../../components/publishConfirmation';

const labels = (language: InterfaceLanguage) => labelsFor(language, 'content.');
const sv = contentTranslator(labels('sv'));
const de = contentTranslator(labels('de'));
const render = (element: ReactElement, language?: InterfaceLanguage) =>
  renderToStaticMarkup(language ? createElement(ContentLabelsProvider, { labels: labels(language) }, element) : element);
const field = (definition: Partial<FieldDefinition>) => ({ name: 'thing', label: 'Thing', type: 'text', ...definition }) as FieldDefinition;
const byId = (id: string) => CORE_BLOCK_TYPES.find(type => type.id === id)!;

let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ''; document.documentElement.lang = ''; });

describe('the block type builder’s own words', () => {
  it('equal the English catalog and exist in every language', () => {
    for (const [key, text] of Object.entries(BLOCK_TYPE_BUILDER_ENGLISH)) {
      for (const language of INTERFACE_LANGUAGES) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
      expect(PORTAL_CATALOGS.en[key], key).toBe(text);
    }
  });

  const props = [field({ name: 'link', label: 'Länk', type: 'link' }), field({ name: 'count', label: 'Antal', type: 'number' })];
  const item = [field({ name: 'cta', label: 'Knapp', type: 'link' })];

  it('names bindings in Swedish, and in English as before', () => {
    const url = field({ name: 'href', type: 'url' });
    expect(bindingOptions(url, { props, item }).map(option => option.label)).toEqual(['Item › Knapp (address)', 'Länk (address)']);
    expect(bindingOptions(url, { props, item }, sv).map(option => option.label)).toEqual(['Objekt › Knapp (adress)', 'Länk (adress)']);
    expect(bindingOptions(field({ type: 'boolean' }), { props }, sv).map(option => option.label)).toEqual([sv('content.block_types.builder.bind.opens_new_tab', { field: 'Länk' })]);
    // A list the Site named keeps its name.
    expect(bindingOptions(url, { props: [], item, itemLabel: 'Kort' }, sv)[0]!.label).toBe('Kort › Knapp (adress)');

    const binding = (token: string) => parseBinding(token)!;
    expect(describeBinding(binding('{{props.link.href}}'), { props })).toBe('Länk (address)');
    expect(describeBinding(binding('{{props.link.new_tab}}'), { props })).toBe('Länk (new tab)');
    expect(describeBinding(binding('{{item.gone}}'), { props, item })).toBe('Item › gone (missing field)');
    expect(describeBinding(binding('{{props.link.rel}}'), { props })).toBe('Länk › rel');
    expect(describeBinding(binding('{{props.link.href}}'), { props }, sv)).toBe('Länk (adress)');
    expect(describeBinding(binding('{{props.link.new_tab}}'), { props }, sv)).toBe('Länk (ny flik)');
    expect(describeBinding(binding('{{item.gone}}'), { props, item }, sv)).toBe('Objekt › gone (fältet saknas)');
  });

  it('labels the CSS hints in Swedish, and in English as before', () => {
    const registry = new Map<string, BlockType>([['core/heading', { ...byId('core/heading'), label: 'Rubrik' }]]);
    const composition = [{ id: 'a', type: 'core/heading', data: { css_class: 'lead' } }] as unknown as Block[];
    expect(compositionCssHints(composition, registry).map(hint => hint.label)).toEqual(['Class on Rubrik', 'Every Rubrik block inside']);
    expect(compositionCssHints(composition, registry, sv).map(hint => hint.label)).toEqual(['Klass på Rubrik', sv('content.block_types.builder.css.every_block', { block: 'Rubrik' })]);
    expect(templateCssHints('<p class="note">x</p>')).toEqual([{ className: 'note', label: 'Class in the markup' }]);
    expect(templateCssHints('<p class="note">x</p>', sv)[0]!.label).toBe(sv('content.block_types.builder.css.class_in_markup'));
    expect(templateCssHints('<p class="note">x</p>', sv)[0]!.label).not.toBe('Class in the markup');
  });

  it('explains the markup suggestions in the reader’s language', () => {
    const schema = [field({ name: 'cards', label: 'Kort', type: 'array', fields: [field({ name: 'icon', label: 'Ikon', type: 'icon' })] }), field({ name: 'cta', label: 'Knapp', type: 'link' })];
    const details = (t?: typeof sv, language?: string) => Object.fromEntries(templateCompletions(schema, '{{#each cards}}{{', t, language)!.items.map(item => [item.label, item.detail]));
    expect(details()).toMatchObject({
      '/each': 'Close the open section', '{icon_svg}': 'Ikon as SVG (raw)', '#each cards': 'Repeat for each kort item', '#link cta': 'Wrap in a link to knapp',
      '#cta': 'Shown when knapp is set', '^cta': 'Shown when knapp is empty', '@index': 'Loop value', 'page.title': 'From the page or Site', children: 'Child blocks (container types)',
    });
    const swedish = details(sv, 'sv');
    expect(swedish).toMatchObject({
      '/each': sv('content.block_types.builder.completion.close'), '{icon_svg}': 'Ikon som SVG (rå)', '#each cards': sv('content.block_types.builder.completion.each', { field: 'kort' }),
      '#cta': sv('content.block_types.builder.completion.when_set', { field: 'knapp' }), '@index': sv('content.block_types.builder.completion.loop_value'),
      'page.title': sv('content.block_types.builder.completion.page_site'), children: sv('content.block_types.builder.completion.children'),
    });
    for (const [label, detail] of Object.entries(details())) if (!['icon', 'cards', 'cta', 'cta.href', 'cta.target', 'cta.rel'].includes(label)) expect(swedish[label], label).not.toBe(detail);
    // German keeps a noun's capital inside the sentence.
    expect(details(de, 'de')['#cta']).toBe(de('content.block_types.builder.completion.when_set', { field: 'Knapp' }));
    // What is inserted is the same in every language.
    expect(templateCompletions(schema, '{{#each cards}}{{', sv, 'sv')!.items.map(item => item.insert)).toEqual(templateCompletions(schema, '{{#each cards}}{{')!.items.map(item => item.insert));
  });
});

describe('the block library', () => {
  it('keeps its English search words in the catalog, and has them in every language', () => {
    for (const [id, words] of Object.entries(BLOCK_SEARCH_KEYWORDS)) {
      expect(PORTAL_CATALOGS.en[blockSearchKey(id)], id).toBe(words);
      for (const language of INTERFACE_LANGUAGES) expect(PORTAL_CATALOGS[language][blockSearchKey(id)], `${language} ${id}`).toBeTruthy();
    }
    expect(Object.keys(PORTAL_CATALOGS.en).filter(key => key.startsWith('content.editor.search.')).sort()).toEqual(Object.keys(BLOCK_SEARCH_KEYWORDS).map(blockSearchKey).sort());
  });

  it('finds a block by the words of the reader’s language, and still by the English ones', () => {
    const embed = byId('core/embed'), accordion = byId('core/accordion');
    expect(blockMatchesSearch(embed, 'karta')).toBe(false);
    expect(blockMatchesSearch(embed, 'karta', sv)).toBe(true);
    expect(blockMatchesSearch(embed, 'map', sv)).toBe(true);
    expect(blockMatchesSearch(embed, 'Karte', de)).toBe(true);
    expect(blockMatchesSearch(accordion, 'vanliga frågor', sv)).toBe(true);
    expect(blockMatchesSearch(accordion, 'karta', sv)).toBe(false);
    // A block without search words is found by its name only, in any language.
    const plain = { ...embed, id: 'site/own', origin: 'user', label: 'Eget' } as BlockType;
    expect(blockMatchesSearch(plain, 'karta', sv)).toBe(false);
    expect(blockMatchesSearch(plain, 'eget', sv)).toBe(true);
  });

  it('says what kind a block template is, and where it came from, in Swedish', () => {
    const template = { id: 't1', name: 'Hero med bild', kind: 'section', imported_from: { package_name: 'Acme Sections', version: '1.2.0' } } as unknown as BlockTemplate;
    const library = createElement(BlockLibrary, { registry: new Map(), customTypes: [], onAdd: () => {}, reusable: { globalBlocks: [], templates: [template], onAddGlobal: () => {}, onInsertTemplate: () => {} } });
    const english = render(library), swedish = render(library, 'sv');
    expect(english).toContain('<em class="block-library__kind">Section</em>');
    expect(english).toContain('<span>From Acme Sections 1.2.0</span>');
    expect(swedish).toContain(`<em class="block-library__kind">${PORTAL_CATALOGS.sv['content.shared.block_templates.section']}</em>`);
    expect(swedish).toContain(`<span>${PORTAL_CATALOGS.sv['content.shared.block_templates.from']!.replace('{name}', 'Acme Sections 1.2.0')}</span>`);
    expect(swedish).not.toContain('>Section</em>');
    expect(swedish).not.toContain('From Acme');
  });
});

describe('a field’s own words', () => {
  const widths = field({ name: 'responsive_breakpoints', label: 'Widths', type: 'object' });

  it('names the widths of a block’s own breakpoints: by id in English, by name in Swedish', () => {
    const english = render(createElement(FieldInput, { field: widths, value: null, onChange: () => {} }));
    expect(english).toContain('tablet starts at (px)');
    expect(english).toContain('aria-label="Block wide starts at (px)"');
    const swedish = render(createElement(FieldInput, { field: widths, value: null, onChange: () => {} }), 'sv');
    const named = (id: 'tablet' | 'wide') => PORTAL_CATALOGS.sv[`content.fields.breakpoint.${id}`]!.replace(/\s*\([^)]*\)$/, '');
    expect(named('tablet')).not.toMatch(/[()0-9]/);
    for (const id of ['tablet', 'wide'] as const) {
      expect(swedish).toContain(sv('content.fields.input.widths.starts_at', { breakpoint: named(id) }));
      expect(swedish).not.toContain(`${id} `);
    }
  });

  it('names the font roles of a font field in the page’s language', async () => {
    const font = field({ name: 'title_font', label: 'Font', type: 'select', options: ['inherit', 'heading', 'body'] });
    const element = createElement(FieldInput, { field: font, value: 'heading', onChange: () => {} });
    expect(render(element)).toContain('>Heading</option>');
    document.documentElement.lang = 'sv';
    const words = await loadMediaWords();
    const container = document.createElement('div');
    document.body.append(container);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    root = createRoot(container);
    await act(async () => root!.render(createElement(ContentLabelsProvider, { labels: labels('sv') }, element)));
    await act(async () => { await loadMediaWords(); });
    const options = [...container.querySelectorAll('option')].map(option => option.textContent);
    expect(options).toContain(words!.messages['media.fonts.role.heading']);
    expect(options).toContain(words!.messages['media.fonts.role.body']);
    expect(options).not.toContain('Heading');
  });
});

describe('a question no page hands its words', () => {
  it('asks about a live domain in the page’s language, and in English on a page without one', async () => {
    const targets = { production: true, live_domains: ['https://www.example.com'], targets: ['https://www.example.com'] };
    expect(publicationConfirmation(targets, await pagePublishingWords())).toEqual(publicationConfirmation(targets));
    document.documentElement.lang = 'sv';
    const swedish = publicationConfirmation(targets, await pagePublishingWords());
    expect(swedish.title).toBe(PORTAL_CATALOGS.sv['core.publish.live.title']!.replace('{domains}', 'www.example.com'));
    expect(swedish.cancelLabel).toBe(PORTAL_CATALOGS.sv['core.common.cancel']);
    expect(swedish.title).not.toBe(publicationConfirmation(targets).title);
    document.documentElement.lang = 'xx';
    expect(publicationConfirmation(targets, await pagePublishingWords())).toEqual(publicationConfirmation(targets));
  });
});
