// The built-in block types in the editors, in the person's interface
// language: the pages hand each editor the language's block label table, the
// editors read every built-in type through it, and English stays as it is.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BLOCK_TYPE_STARTERS, BREAKPOINTS, CORE_BLOCK_TYPES, INTERFACE_LANGUAGES, type Block, type BlockType, type FieldDefinition } from '@typeroll/shared';
import { BlockFieldForm, BlockLibrary, blockMatchesSearch } from '../../components/BlockPageEditor';
import { STARTER_TEXT_KEYS, localizedStarter } from '../../components/BlockTypeManager';
import { BREAKPOINT_LABEL_KEYS, humanizeOptionValue } from '../../components/FieldInput';
import { changeLabel } from '../../components/ReviewChanges';
import { ContentLabelsProvider, contentTranslator, englishContent } from '../../components/content-i18n';
import { blankComposedDefinition, compositionFromSelection, propCandidates } from '../../lib/block-type-builder';
import { PORTAL_CATALOGS, labelsFor } from '../../i18n';
import { blockLabels } from '../../i18n/block-labels';
import { blockLabelTableFor } from '../../i18n/block-label-table';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const english = PORTAL_CATALOGS.en as Record<string, string>;
const swedish = labelsFor('sv', 'content.');
const sv = contentTranslator(swedish);
const table = blockLabelTableFor('sv');
const inSwedish = blockLabels(table);
const byId = (id: string) => CORE_BLOCK_TYPES.find(type => type.id === id)!;
const registryOf = (types: readonly BlockType[]) => new Map<string, BlockType>(types.map(type => [type.id, type]));
const englishRegistry = registryOf(CORE_BLOCK_TYPES);
const swedishRegistry = registryOf(inSwedish.types(CORE_BLOCK_TYPES));
const noop = () => {};
const render = (element: ReturnType<typeof createElement>, labels: typeof swedish | null = null) =>
  renderToStaticMarkup(createElement(ContentLabelsProvider, { labels }, element));

describe('the pages hand the editors the block label table', () => {
  const pages = [
    ['../../pages/app/sites/[siteId]/pages/[pageId].astro', 'BlockPageEditor'],
    ['../../pages/app/sites/[siteId]/templates/[templateId].astro', 'TemplateEditor'],
    ['../../pages/app/sites/[siteId]/partials/[partialId].astro', 'TemplateEditor'],
    ['../../pages/app/sites/[siteId]/blocks/index.astro', 'BlockTypeManager'],
    ['../../pages/app/sites/[siteId]/taxonomies/index.astro', 'TaxonomiesScreen'],
  ] as const;

  it('on every page that mounts a block editor', () => {
    for (const [page, component] of pages) {
      expect(read(page), page).toMatch(new RegExp(`<${component} [^<]*blockLabels=\\{blockLabelTableFor\\(i18n\\.language\\)\\}[^<]*/>`));
    }
  });

  it('down to the editors that build the list of block types', () => {
    for (const component of ['BlockPageEditor', 'TemplateEditor', 'BlockTypeManager', 'TermBlocksEditor']) {
      expect(read(`../../components/${component}.tsx`), component).toContain('blockLabels(labelTable).types(CORE_BLOCK_TYPES)');
    }
    expect(read('../../components/ReviewChanges.tsx')).toContain('blockLabels(labels).type(CORE_TYPES.get(change.type))');
    expect(read('../../components/BlockPageEditor.tsx')).toContain('blockLabels={labelTable}');
    expect(read('../../components/TaxonomiesScreen.tsx')).toContain('blockLabels={blockLabels}');
    expect(read('../../components/TaxonomyEditor.tsx')).toContain('blockLabels={blockLabels}');
  });

  it('sends English nothing and every other language only its own table, of a modest size', () => {
    expect(blockLabelTableFor('en')).toBeNull();
    for (const language of INTERFACE_LANGUAGES) {
      if (language === 'en') continue;
      const bytes = new TextEncoder().encode(JSON.stringify(blockLabelTableFor(language))).length;
      expect(bytes, language).toBeGreaterThan(40_000);
      // About 85 KB today (well under a tenth of the six catalogs together); a jump means the table stopped sharing texts.
      expect(bytes, language).toBeLessThan(130_000);
    }
  });
});

describe('the block library', () => {
  it('names the built-in blocks in Swedish', () => {
    const html = render(createElement(BlockLibrary, { registry: swedishRegistry, customTypes: [], onAdd: noop }), swedish);
    for (const id of ['core/section', 'core/button', 'core/image']) {
      const own = byId(id).label, shown = swedishRegistry.get(id)!.label;
      expect(shown).not.toBe(own);
      expect(html).toContain(`>${shown}</span>`);
      expect(html).not.toContain(`>${own}</span>`);
    }
    expect(html).toContain('>Sektion</span>');
  });

  it('is unchanged in English', () => {
    const html = render(createElement(BlockLibrary, { registry: englishRegistry, customTypes: [], onAdd: noop }));
    const through = render(createElement(BlockLibrary, { registry: registryOf(blockLabels(null).types(CORE_BLOCK_TYPES)), customTypes: [], onAdd: noop }));
    expect(html).toContain('>Section</span>');
    expect(through).toBe(html);
  });

  it('finds a block by its Swedish name and description, and still by its English name and words', () => {
    const section = swedishRegistry.get('core/section')!, accordion = swedishRegistry.get('core/accordion')!;
    expect(blockMatchesSearch(section, 'sektion')).toBe(true);
    expect(blockMatchesSearch(section, 'section')).toBe(true);
    expect(blockMatchesSearch(accordion, 'faq')).toBe(true);
    // A description in the person's language is searched too (no built-in type has one today).
    expect(blockMatchesSearch({ ...accordion, description: 'Frågor som fälls ut' }, 'fälls')).toBe(true);
    expect(blockMatchesSearch(section, 'zzz')).toBe(false);
  });

  it('searches English as before: names and words, not descriptions', () => {
    const section = byId('core/section');
    expect(blockMatchesSearch(section, 'section')).toBe(true);
    expect(blockMatchesSearch(section, 'band')).toBe(true);
    // The definition itself is searched as before: by its name and its words.
    expect(blockMatchesSearch(englishRegistry.get('core/accordion')!, 'faq')).toBe(true);
    // A Site's own type that reuses a built-in id is searched by its own words only.
    expect(blockMatchesSearch({ ...section, origin: 'user', label: 'Band' } as BlockType, 'section')).toBe(false);
  });
});

describe('the field panel', () => {
  const block: Block = { id: 'hero', type: 'core/hero', data: { heading: 'Welcome' } };
  const panel = (registry: Map<string, BlockType>, labels: typeof swedish | null) =>
    render(createElement(BlockFieldForm, { siteId: 'site', block, blockType: registry.get('core/hero')!, registry, onChange: noop, onStyleOverrides: noop } as never), labels);

  it('shows the block name, its field labels and its option labels in Swedish', () => {
    const html = panel(swedishRegistry, swedish);
    const own = byId('core/hero'), shown = swedishRegistry.get('core/hero')!;
    const heading = (type: BlockType) => type.schema.find(field => field.name === 'heading')!.label;
    expect(heading(shown)).toBe('Rubrik');
    expect(html).toContain('Rubrik');
    expect(html).not.toContain(`>${heading(own)}<`);
    const labelled = shown.schema.find(field => field.option_labels?.length && field.option_labels.some((label, index) => label !== own.schema.find(entry => entry.name === field.name)!.option_labels![index]));
    expect(labelled, 'a hero field with translated option labels').toBeTruthy();
  });

  it('is unchanged in English', () => {
    const html = panel(englishRegistry, null);
    expect(html).toContain('Heading');
    expect(html).not.toContain('Rubrik');
  });
});

describe('review changes', () => {
  it('names the block and its fields in Swedish', () => {
    const label = changeLabel({ kind: 'changed', block_id: 'a', type: 'core/section', fields: ['width', 'name'] }, sv, table);
    const section = inSwedish.type(byId('core/section'));
    expect(label).toContain(`: ${section.label} (${section.schema.find(field => field.name === 'width')!.label}, `);
    expect(label).not.toContain('Section');
  });

  it('is unchanged in English, and leaves a type it does not know alone', () => {
    expect(changeLabel({ kind: 'added', block_id: 'a', type: 'core/section' })).toBe('Added: Section');
    expect(changeLabel({ kind: 'added', block_id: 'a', type: 'core/section' }, englishContent, null)).toBe('Added: Section');
    expect(changeLabel({ kind: 'removed', block_id: 'c', type: 'acme/thing' }, sv, table)).toContain('acme/thing');
  });
});

describe('turn into block type', () => {
  const root: Block = { id: 'box', type: 'core/container', data: {}, children: [
    { id: 'title', type: 'core/heading', data: { text: 'Opening hours', level: 'h2' } },
    { id: 'cta', type: 'core/button', data: { label: 'Book now', href: '/book' } },
  ] };

  it('stores the built-in field labels in Swedish for a Swedish editor', () => {
    const candidates = propCandidates(root, swedishRegistry);
    const heading = candidates.find(candidate => candidate.blockId === 'title')!;
    expect(heading.label).toBe(swedishRegistry.get('core/heading')!.label);
    expect(heading.label).not.toBe(byId('core/heading').label);
    const made = compositionFromSelection(root, candidates.map(candidate => ({ blockId: candidate.blockId, fieldName: candidate.field.name, name: candidate.name, label: candidate.label })), swedishRegistry);
    expect(made.schema.map(field => field.label)).toEqual(candidates.map(candidate => candidate.label));
    expect(made.schema[0]!.label).toBe(heading.label);
    // What is stored beside the labels is the same as for an English editor: types, bindings and values.
    const englishCandidates = propCandidates(root, englishRegistry);
    const inEnglish = compositionFromSelection(root, englishCandidates.map((candidate, index) => ({ blockId: candidate.blockId, fieldName: candidate.field.name, name: candidates[index]!.name, label: candidate.label })), englishRegistry);
    expect(made.composition).toEqual(inEnglish.composition);
    expect(made.data).toEqual(inEnglish.data);
    expect(made.schema.map(field => field.type)).toEqual(inEnglish.schema.map(field => field.type));
  });

  it('stores English labels for an English editor, as before', () => {
    const candidates = propCandidates(root, englishRegistry);
    expect(candidates.find(candidate => candidate.blockId === 'title')!.label).toBe('Heading');
  });
});

describe('option values without a label of their own', () => {
  const PREFIX = 'content.fields.option.value_';
  const keys = Object.keys(english).filter(key => key.startsWith(PREFIX));
  /** What humanizeOptionValue made of a value before the catalog had it. */
  const asWritten = (value: string) => { const text = value.split(/[-_ ]+/).map(part => (part === 'bg' ? 'background' : part)).join(' '); return text.charAt(0).toUpperCase() + text.slice(1); };
  const unlabelled = new Set<string>();
  const collect = (fields: readonly FieldDefinition[] | undefined) => {
    for (const field of fields ?? []) {
      if (field.options && !field.option_labels && !/weight/.test(field.name)) for (const option of field.options) if (typeof option === 'string') unlabelled.add(option);
      collect(field.fields);
    }
  };
  for (const type of CORE_BLOCK_TYPES) collect(type.schema);

  it('read in English exactly as they did', () => {
    expect(keys.length).toBeGreaterThan(80);
    for (const value of unlabelled) {
      const key = `${PREFIX}${value.replace(/[-_ ]+/g, '_')}`;
      if (key in english) expect(english[key], value).toBe(asWritten(value));
    }
    expect(humanizeOptionValue('space-between')).toBe('Space between');
    expect(humanizeOptionValue('circle-bg')).toBe('Circle background');
    expect(humanizeOptionValue('date_published')).toBe('Date published');
    expect(humanizeOptionValue('two-columns')).toBe('Two columns');
    // A value written with capitals is the author's own spelling.
    expect(humanizeOptionValue('Narrow', '', sv)).toBe('Narrow');
  });

  it('have a wording for every value the built-in block types leave unlabelled', () => {
    const plain = [...unlabelled].filter(value => /^[a-z][a-z0-9]*(?:[-_ ][a-z0-9]+)*$/.test(value) && humanizeOptionValue(value) === asWritten(value));
    expect(plain.length).toBeGreaterThan(80);
    expect(plain.filter(value => !(`${PREFIX}${value.replace(/[-_ ]+/g, '_')}` in english)), 'add content.fields.option.value_<value> in every language').toEqual([]);
  });

  it('read in Swedish, and in every language', () => {
    expect(humanizeOptionValue('narrow', '', sv)).toBe('Smal');
    expect(humanizeOptionValue('space-between', '', sv)).toBe('Utrymme mellan');
    expect(humanizeOptionValue('date_published', '', sv)).toBe('Publiceringsdatum');
    expect(humanizeOptionValue('16:9', '', sv)).toBe('16:9');
    for (const language of INTERFACE_LANGUAGES) {
      const catalog = PORTAL_CATALOGS[language] as Record<string, string>;
      expect(keys.filter(key => !catalog[key]?.trim()), language).toEqual([]);
    }
  });
});

describe('the breakpoint names', () => {
  it('are the shared ones in English and translated in Swedish', () => {
    for (const [breakpoint, key] of Object.entries(BREAKPOINT_LABEL_KEYS)) {
      expect(english[key], breakpoint).toBe(BREAKPOINTS[breakpoint as keyof typeof BREAKPOINTS].label);
    }
    expect(Object.keys(BREAKPOINT_LABEL_KEYS)).toEqual(Object.keys(BREAKPOINTS));
    expect(sv('content.fields.breakpoint.laptop')).toBe('Bärbar dator (≥ 1024)');
    expect(read('../../components/FieldInput.tsx')).toContain('t(BREAKPOINT_LABEL_KEYS[activeBp])');
  });
});

describe('the built-in block type starters', () => {
  const texts = (fields: readonly FieldDefinition[] | undefined): string[] =>
    (fields ?? []).flatMap(field => [field.label, field.help, field.placeholder, ...(field.option_labels ?? []), ...texts(field.fields)].filter((text): text is string => !!text));

  it('have every text of theirs in the catalog or among the built-in blocks\' words', () => {
    for (const starter of BLOCK_TYPE_STARTERS) {
      const all = [starter.label, starter.description, starter.definition.label, starter.definition.description ?? '', ...texts(starter.definition.schema)].filter(Boolean);
      expect(all.filter(text => !(text in STARTER_TEXT_KEYS) && !Object.hasOwn(table!.texts, text)), starter.id).toEqual([]);
    }
    for (const [text, key] of Object.entries(STARTER_TEXT_KEYS)) {
      expect(english[key], key).toBe(text);
      for (const language of INTERFACE_LANGUAGES) expect((PORTAL_CATALOGS[language] as Record<string, string>)[key], `${language} ${key}`).toBeTruthy();
    }
  });

  it('start a new block type with Swedish words, and the same names and blocks', () => {
    const starter = BLOCK_TYPE_STARTERS.find(entry => entry.id === 'icon_list')!;
    const card = localizedStarter({ label: starter.label, description: starter.description }, sv, inSwedish);
    expect(card.label).toBe('Ikonlista');
    expect(card.description).toContain('ikon');
    const definition = localizedStarter(starter.definition, sv, inSwedish);
    expect(definition.label).toBe('Ikonlista');
    const items = definition.schema.find(field => field.name === 'items')!;
    expect(items.label).toBe(inSwedish.text('Items'));
    expect(items.fields!.find(field => field.name === 'title')!.label).toBe('Rubrik');
    expect(items.fields!.find(field => field.name === 'link')!.help).toBe(sv('content.editor.starter.link_help'));
    expect(definition.name).toBe(starter.definition.name);
    expect(definition.composition).toBe(starter.definition.composition);
    expect(definition.styles).toBe(starter.definition.styles);
    expect(items.fields!.map(field => [field.name, field.type, field.default])).toEqual(starter.definition.schema[0]!.fields!.map(field => [field.name, field.type, field.default]));
    expect(localizedStarter(blankComposedDefinition(), sv, inSwedish).schema![0]!.label).toBe('Rubrik');
  });

  it('are unchanged in English', () => {
    for (const starter of BLOCK_TYPE_STARTERS) expect(localizedStarter(starter.definition, englishContent, blockLabels(null))).toEqual(starter.definition);
    expect(localizedStarter(blankComposedDefinition(), englishContent, blockLabels(null))).toEqual(blankComposedDefinition());
  });
});

describe('what Save says', () => {
  it('follows the page\'s language in the block editor', () => {
    expect(read('../../components/BlockPageEditor.tsx')).toMatch(/saveLabel\(\{[^\n]*\}, publishWords\.visibility\)/);
  });
});

describe('sentences that name a block or a setting', () => {
  it('use the name the editor shows in that language', () => {
    const named: Array<[key: string, english: string]> = [
      ['content.content_types.on_page.note', 'Page field list'], ['content.content_types.on_page.note', 'Page featured image'],
      ['content.editor.library.note.show_if_same', 'Show if'], ['content.editor.template_picker.title_block', 'Page title'],
      ['content.editor.template_picker.where', 'Page content'], ['content.fields.embed.consent', 'Always'],
      ['content.fields.taxonomy_link.path_help', 'Category pages for field'],
    ];
    for (const language of INTERFACE_LANGUAGES) {
      const catalog = PORTAL_CATALOGS[language] as Record<string, string>;
      const words = blockLabels(blockLabelTableFor(language));
      for (const [key, name] of named) expect(catalog[key], `${language} ${key}`).toContain(words.text(name));
    }
  });
});
