// The field controls of the page editor and the HTML page editor in the
// person's interface language: their own words come from the content catalog
// (content.fields.*, content.html_editor.*), and what a Site or a person
// named (a field's label, a page's title) stays as written.
import { describe, expect, it } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, INTERFACE_TERMS, catalogIssues, type FieldDefinition, type InterfaceLanguage, type Page } from '@typeroll/shared';
import { labelsFor, PORTAL_CATALOGS } from '../../i18n';
import { ContentLabelsProvider, contentTranslator } from '../../components/content-i18n';
import { slotted } from '../../components/field-text';
import FieldInput, { humanizeOptionValue, optionLabel } from '../../components/FieldInput';
import ArrayFieldInput from '../../components/ArrayFieldInput';
import LinkFieldInput from '../../components/LinkFieldInput';
import IconPicker from '../../components/IconPicker';
import RichTextInput from '../../components/RichTextInput';
import ContentReferenceInput from '../../components/ContentReferenceInput';
import FormPicker from '../../components/FormPicker';
import FieldTaxonomyLink from '../../components/FieldTaxonomyLink';
import SerpPreview from '../../components/SerpPreview';
import OgPreview from '../../components/OgPreview';
import TimeZoneNote from '../../components/TimeZoneNote';
import ExtensionPreviewContext, { parsePreviewContext } from '../../components/ExtensionPreviewContext';
import HtmlPageEditor from '../../components/HtmlPageEditor';
import { categoryFieldOptionLabel } from '../../components/ListSourcePickers';
import { arrayItemTitle, arrayLimits } from '../../lib/array-field-ops';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const labels = (language: InterfaceLanguage) => labelsFor(language, 'content.');
const sv = contentTranslator(labels('sv'));
/** The markup of an element with the given language's words; English without one. */
const render = (element: ReactElement, language?: InterfaceLanguage) =>
  renderToStaticMarkup(language ? createElement(ContentLabelsProvider, { labels: labels(language) }, element) : element);
const field = (definition: Partial<FieldDefinition>) => ({ name: 'thing', label: 'Thing', type: 'text', ...definition }) as FieldDefinition;
const input = (definition: Partial<FieldDefinition>, value: unknown, language?: InterfaceLanguage, more: Record<string, unknown> = {}) =>
  render(createElement(FieldInput, { field: field(definition), value, onChange: () => {}, ...more }), language);

const ownKeys = Object.keys(PORTAL_CATALOGS.en).filter(key => key.startsWith('content.fields.') || key.startsWith('content.html_editor.'));

describe('the field controls\' catalog', () => {
  it('has every text in every interface language, with the same placeholders and the shared terms', () => {
    expect(ownKeys.length).toBeGreaterThan(300);
    const own = (language: InterfaceLanguage) => Object.fromEntries(ownKeys.map(key => [key, PORTAL_CATALOGS[language][key]!]));
    for (const language of INTERFACE_LANGUAGES) {
      for (const key of ownKeys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
      if (language !== 'en') expect(catalogIssues(language, own(language), own('en')), language).toEqual([]);
    }
  });

  it('names things as the term list and the navigation do', () => {
    for (const language of INTERFACE_LANGUAGES) {
      const t = contentTranslator(labels(language)), terms = INTERFACE_TERMS[language];
      expect(t('content.fields.link.page_mode').toLowerCase(), language).toContain(terms['term.site'].toLowerCase());
      expect(t('content.fields.form.choose').toLowerCase(), language).toContain(terms['term.form'].toLowerCase());
      expect(t('content.html_editor.status_draft').toLowerCase(), language).toBe(terms['term.draft'].toLowerCase());
      expect(t('content.html_editor.blocks.global_blocks'), language).toBe(PORTAL_CATALOGS[language]['nav.partials']);
      expect(t('content.fields.taxonomy_link.categories_and_tags'), language).toBe(PORTAL_CATALOGS[language]['nav.taxonomies']);
    }
    expect(sv('content.fields.input.palette.site')).toBe('Sajtens palett');
    expect(sv('content.fields.array.count', { count: 1 })).toBe('1 objekt');
    expect(contentTranslator(labels('de'))('content.fields.icon.count', { count: 3 })).toBe('3 Icons');
    expect(contentTranslator()('content.fields.array.count', { count: 2 })).toBe('2 items');
  });
});

describe('a field in the inspector', () => {
  it('reads in Swedish with Swedish labels and in English without', () => {
    const swedish = input({ type: 'boolean', recommended: true }, null, 'sv', { triState: true });
    expect(swedish).toContain('Rekommenderas');
    expect(swedish).toContain('>Ja</label>');
    expect(swedish).toContain('>Nej</label>');
    expect(swedish).toContain('>Rensa svaret</button>');
    expect(swedish).not.toMatch(/Recommended|Clear answer|>Yes<|>No</);
    // The field keeps the label it was given.
    expect(swedish).toContain('Thing');
    const english = input({ type: 'boolean', recommended: true }, null, undefined, { triState: true });
    expect(english).toContain('<span> Recommended</span>');
    expect(english).toContain('>Clear answer</button>');
  });

  it('names the empty choice, the palette and a list\'s placeholder', () => {
    expect(input({ type: 'select', options: ['a', 'b'] }, '', 'sv')).toContain('<option value="" selected="">Välj…</option>');
    expect(input({ type: 'select', options: ['a', 'b'] }, '')).toContain('<option value="" selected="">Choose…</option>');
    const colour = input({ type: 'color' }, '#123456', 'sv');
    expect(colour).toContain('<optgroup label="Sajtens palett">');
    expect(colour).toContain('Egen färg (undantag)…');
    expect(colour).toContain('aria-label="Thing, egen färg"');
    expect(colour).not.toMatch(/Site palette|Custom colour/);
    expect(input({ type: 'color' }, '#123456')).toContain('<optgroup label="Site palette">');
    expect(input({ type: 'list' }, [], 'sv')).toContain('placeholder="Ett värde per rad"');
    expect(input({ type: 'list' }, [])).toContain('placeholder="One value per line"');
    expect(input({ type: 'style' }, '', 'sv')).toContain('>Standardutseende</option>');
    expect(input({ type: 'global_block' }, 'gone', 'sv')).toContain('>Välj ett globalt block…</option>');
  });

  it('gives option values without a label their Swedish word, and leaves a value read as written', () => {
    expect(humanizeOptionValue('', '', sv)).toBe('Standard');
    expect(humanizeOptionValue('sm', '', sv)).toBe('Liten');
    expect(humanizeOptionValue('h2', '', sv)).toBe('Rubrik 2');
    expect(humanizeOptionValue('600', 'font_weight', sv)).toBe('Halvfet (600)');
    expect(humanizeOptionValue('16:9', '', sv)).toBe('16:9');
    // The field's own option label wins in every language.
    expect(optionLabel({ name: 'size', options: ['sm'], option_labels: ['Quiet'] }, 'sm', 0, sv)).toBe('Quiet');
    expect(humanizeOptionValue('sm')).toBe('Small');
    expect(humanizeOptionValue('600', 'font_weight')).toBe('Semibold (600)');
  });

  it('counts and limits a repeating group in the language given', () => {
    const group = field({ type: 'array', label: 'Slides', max_items: 3, fields: [field({ name: 'title', label: 'Title' })] });
    const list = (language?: InterfaceLanguage) => render(createElement(ArrayFieldInput, { field: group, value: [{ title: 'First' }, {}], onChange: () => {}, label: 'Slides' }), language);
    const swedish = list('sv');
    expect(swedish).toContain('2 objekt · Högst 3 objekt');
    expect(swedish).toContain('Lägg till slides');
    expect(swedish).toContain('aria-label="Flytta upp First"');
    expect(swedish).toContain('title="Duplicera"');
    expect(swedish).toContain('<span>Objekt 2</span>');
    expect(swedish).not.toMatch(/Move up|Drag to reorder|Up to 3 items|Item 2/);
    const english = list();
    expect(english).toContain('2 items · Up to 3 items');
    expect(english).toContain('Add slide');
    expect(english).toContain('aria-label="Move First up"');
    expect(english).toContain('<span>Item 2</span>');
    // The helpers answer in English when no translator is handed to them.
    expect(arrayItemTitle(group, {}, 0)).toBe('Item 1');
    expect(arrayLimits(field({ type: 'array', min_items: 1 }), 1).hint).toBe('At least 1 item');
    expect(arrayLimits(field({ type: 'array', min_items: 2 }), 2, sv).hint).toBe('Minst 2 objekt');
  });
});

describe('the pickers', () => {
  it('show the link, icon, reference and form choices in Swedish', () => {
    const link = render(createElement(LinkFieldInput, { value: undefined, onChange: () => {}, label: 'Button' }), 'sv');
    expect(link).toContain('>Sida på den här sajten</button>');
    expect(link).toContain('>Webbadress</button>');
    expect(link).toContain('placeholder="Sök sidor…"');
    expect(link).toContain('Öppna i ny flik');
    expect(link).toContain('aria-label="Button: länka till"');
    expect(link).not.toMatch(/Page on this Site|Web address|Open in new tab|Search pages/);
    expect(render(createElement(LinkFieldInput, { value: undefined, onChange: () => {}, label: 'Button' }))).toContain('>Page on this Site</button>');

    const icon = render(createElement(IconPicker, { value: '', onChange: () => {}, label: 'Icon' }), 'sv');
    expect(icon).toContain('>Ingen ikon</span>');
    expect(icon).toContain('>Välj ikon</button>');
    expect(icon).toContain('aria-label="Välj ikon för Icon"');
    expect(render(createElement(IconPicker, { value: '', onChange: () => {}, label: 'Icon' }))).toContain('aria-label="Choose icon for Icon"');

    const reference = render(createElement(ContentReferenceInput, { id: 'r', siteId: 'site', value: [], onChange: () => {}, multiple: true }), 'sv');
    expect(reference).toContain('aria-label="Sök sidor"');
    expect(reference).toContain('>Lägg till en sida…</option>');

    const form = (language?: InterfaceLanguage) => render(createElement(FormPicker, { id: 'f', siteId: 'site', value: '', onChange: () => {}, selectStyle: {}, inputStyle: {} }), language);
    expect(form('sv')).toContain('>Läser in formulär…</option>');
    expect(form('sv')).toContain('>Skapa formulär…</a>');
    expect(form()).toContain('>Loading forms…</option>');
    expect(form()).toContain('>Create form…</a>');
  });

  it('name the text formatting and a taxonomy link in Swedish', () => {
    const text = render(createElement(RichTextInput, { id: 't', label: 'Body', value: '', onChange: () => {} }), 'sv');
    expect(text).toContain('aria-label="Textformatering"');
    expect(text).toContain('<option value="p" selected="">Stycke</option>');
    expect(text).toContain('>Rubrik 2</option>');
    expect(text).toContain('aria-label="Fet" title="Fet (⌘B / Ctrl+B)"');
    expect(text).toContain('aria-label="Numrerad lista"');
    expect(text).not.toMatch(/Paragraph|Heading 2|Bold|Numbered list/);
    expect(render(createElement(RichTextInput, { id: 't', label: 'Body', value: '', onChange: () => {} }))).toContain('aria-label="Bold" title="Bold (⌘B / Ctrl+B)"');

    const type = { id: 'articles', label: 'Article', label_plural: 'Articles', fields: [] } as never;
    const choice = field({ name: 'topics', label: 'Topics', type: 'select', options: ['a'] });
    const unlinked = (language?: InterfaceLanguage) => render(createElement(FieldTaxonomyLink, { siteId: 'site', type, field: choice, onChanged: () => {} }), language);
    expect(unlinked('sv')).toContain('>Koppla till en befintlig taxonomi…</button>');
    expect(unlinked('sv')).toContain('under Kategorier och taggar');
    expect(unlinked()).toContain('>Link to an existing taxonomy…</button>');
    const linked = (language?: InterfaceLanguage) => render(createElement(FieldTaxonomyLink, { siteId: 'site', type, field: { ...choice, taxonomy: 'topics' }, onChanged: () => {} }), language);
    expect(linked('sv')).toContain('Kopplat till <strong>topics</strong>. Dess termer är fältets alternativ.');
    expect(linked('sv')).toContain('>Koppla loss</button>');
    expect(linked()).toContain('Linked to <strong>topics</strong>. Its terms are this field’s choices.');
    expect(linked()).toContain('>Manage the terms of topics</a> <span class="muted">under Categories and tags.</span>');

    expect(categoryFieldOptionLabel({ name: 'kind', label: 'Kind', type: 'select' }, new Map(), sv)).toBe('Kind (val)');
    expect(categoryFieldOptionLabel({ name: 'topics', label: 'Topics', type: 'multiselect', taxonomy: 'topics' }, new Map([['topics', 'Ämnen']]), sv)).toBe('Topics – taggar i Ämnen');
    expect(categoryFieldOptionLabel({ name: 'kind', label: 'Kind', type: 'select' }, new Map())).toBe('Kind (choice)');
  });

  it('put a link or a name inside a translated sentence, in the sentence\'s own order', () => {
    const sentence = renderToStaticMarkup(slotted('Skapa en taxonomi under {link}, {missing}.', { link: createElement('a', { href: '/x' }, 'Kategorier och taggar') }) as ReactElement);
    expect(sentence).toBe('Skapa en taxonomi under <a href="/x">Kategorier och taggar</a>, {missing}.');
  });
});

describe('the SEO previews and notes', () => {
  it('read in Swedish, and count in English as before', () => {
    const serp = (language?: InterfaceLanguage) => render(createElement(SerpPreview, { title: '', description: 'Kort', url: 'https://example.test/' }), language);
    expect(serp('sv')).toContain('Förhandsvisning av Googles sökresultat');
    expect(serp('sv')).toContain('Sida utan rubrik');
    expect(serp('sv')).toContain('Beskrivning 4 tecken (mål 150–160)');
    expect(serp()).toContain('Title 0 chars </span>');
    expect(serp()).toContain('Description 4 chars (target 150–160)');
    const og = render(createElement(OgPreview, { title: 'Hej', description: '', host: 'example.test' }), 'sv');
    expect(og).toContain('Förhandsvisning av delning (Facebook / LinkedIn)');
    expect(og).toContain('Ingen bild.');
    expect(og).not.toMatch(/Social share preview|No image/);
    expect(render(createElement(TimeZoneNote, { siteId: 'site', zone: 'Europe/Stockholm' }), 'sv')).toContain('<span>Dagarna följer Europe/Stockholm (sajtens tidszon).</span>');
    expect(render(createElement(TimeZoneNote, { siteId: 'site', zone: 'Europe/Stockholm' }))).toContain('<span>Days follow Europe/Stockholm (the site&#x27;s time zone).</span>');
    const context = render(createElement(ExtensionPreviewContext, { values: {}, onApply: () => {} }), 'sv');
    expect(context).toContain('<summary>URL-värden för förhandsvisningen</summary>');
    expect(context).toContain('>Använd i förhandsvisningen</button>');
    expect(parsePreviewContext('[]', sv)).toEqual({ error: 'Skriv ett JSON-objekt, till exempel {"city": "oslo"}.' });
    expect(parsePreviewContext('[]')).toEqual({ error: 'Write a JSON object, like {"city": "oslo"}.' });
  });
});

describe('the HTML page editor', () => {
  const page = { id: 'page', title: 'Test', slug: 'test', status: 'draft', content_mode: 'html', html_content: '' } as Page;
  const editor = (language?: InterfaceLanguage) => renderToStaticMarkup(createElement(HtmlPageEditor, {
    siteId: 'site', page, previewUrl: '/api/sites/site/preview/page', lastDeployedAt: null, ...(language ? { labels: labels(language) } : {}),
  }));

  it('takes the page\'s labels and shows its own words in Swedish', () => {
    const html = editor('sv').replace(/<style[\s\S]*?<\/style>/g, '');
    expect(html).toContain('title="Lämna redigeraren">← Lämna redigeraren</a>');
    expect(html).toContain('aria-label="Sidans rubrik"');
    expect(html).toContain('aria-label="Sidans paneler"');
    for (const tab of ['Innehåll', 'Block', 'SEO', 'Inställningar', 'Anteckningar', 'Historik']) expect(html, tab).toContain(`>${tab}</button>`);
    expect(html).toContain('HTML-läge. Sidans innehåll nedan visas i sajtens layout (sidhuvud, sidfot, tema).');
    expect(html).toContain('>Sidans HTML</span>');
    expect(html).toContain(' Dator</button>');
    expect(html).toContain('title="Kopiera förhandsvisningens adress"');
    expect(html).not.toMatch(/Exit editor|Page title|Page panels|>Content<|>Notes<|>History<|HTML mode|Page HTML| Desktop<|Copy preview URL/);
    // What the person named stays.
    expect(html).toContain('value="Test"');
  });

  it('reads in English as before without labels', () => {
    const html = editor();
    expect(html).toContain('title="Exit editor">← Exit editor</a>');
    for (const tab of ['Content', 'Blocks', 'SEO', 'Settings', 'Notes', 'History']) expect(html, tab).toContain(`>${tab}</button>`);
    expect(html).toContain('HTML mode. The page body below is rendered inside the site&#x27;s layout (header, footer, theme).');
    expect(html).toContain('title="Copy preview URL"');
  });

  it('is mounted through the content labels and reads every text from the catalog', () => {
    const source = read('../../components/HtmlPageEditor.tsx');
    expect(source).toContain('export default withContentLabels(HtmlPageEditor);');
    expect(source).toContain("const t = useContentT();");
    expect(source).not.toMatch(/<label htmlFor="[^"]+">[A-Z]/);
    expect(source).toContain("title={t('content.html_editor.preview_title')}");
    // The chat keeps its own labels.
    expect(source).toContain('labels={chatLabels}');
  });
});
