// The page template, global block and block type screens in the person's
// interface language: the pages hand their components the content catalog's
// words (lib/content-labels.ts), and without labels they read in English.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, type BlockTemplate, type FieldDefinition, type PageTemplate } from '@typeroll/shared';
import TemplateList from '../../components/TemplateList';
import TemplateEditor from '../../components/TemplateEditor';
import BlockTemplateList from '../../components/BlockTemplateList';
import BlockTypeManager from '../../components/BlockTypeManager';
import BlockTypeFieldsEditor, { fieldTypeLabel } from '../../components/BlockTypeFieldsEditor';
import BlockTypeMarkupEditor from '../../components/BlockTypeMarkupEditor';
import { TemplateDesignFindings, findingLine, type TemplateDesignFindingView } from '../../components/TemplateDesignFindings';
import { ContentLabelsProvider, contentTranslator } from '../../components/content-i18n';
import { rich } from '../../components/template-rich-text';
import { describeBlockUsage } from '../../lib/block-usage-summary';
import { labelsFor, PORTAL_CATALOGS } from '../../i18n';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const swedish = labelsFor('sv', 'content.');
const sv = contentTranslator(swedish);
const en = contentTranslator();
/** Renders a component that is not mounted by a page itself inside Swedish labels. */
const inSwedish = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(ContentLabelsProvider, { labels: swedish }, element));
const groupKeys = Object.keys(PORTAL_CATALOGS.en).filter(key => /^content\.(templates|partials|block_types)\./.test(key));

const blockTemplate = { id: 'hero', name: 'Hero', blocks: [{ id: 'b1', type: 'core/heading', data: {} }, { id: 'b2', type: 'core/text', data: {} }] } as unknown as BlockTemplate;
const pageTemplate = { id: 'post', name: 'post', label: 'Post', status: 'draft', applies_to: 'any', blocks: [] } as unknown as PageTemplate;
const finding: TemplateDesignFindingView = { code: 'hardcoded_font', path: '/0/data/font', value: 'Inter', suggestions: ['heading', 'body'], exact_matches: [], message: '' };

describe('the catalog of the template, global block and block type screens', () => {
  it('has every text in every interface language', () => {
    expect(groupKeys.length).toBeGreaterThan(400);
    for (const language of INTERFACE_LANGUAGES) for (const key of groupKeys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
  });

  it('names the screens as the navigation does', () => {
    for (const language of INTERFACE_LANGUAGES) {
      const catalog = PORTAL_CATALOGS[language];
      // English keeps the heading the list always had.
      expect(catalog['content.templates.list.title'], language).toBe(language === 'en' ? 'Templates' : catalog['nav.templates']);
      expect(catalog['content.partials.index.title'], language).toBe(catalog['nav.partials']);
      expect(catalog['content.block_types.manager.title'], language).toBe(catalog['nav.blocks']);
    }
  });

  it('has a wording per kind for every text that names what the editor edits', () => {
    const source = read('../../components/TemplateEditor.tsx');
    const bases = [...source.matchAll(/tn\('([a-z_]+)'/g)].map(match => match[1]!);
    expect(bases.length).toBeGreaterThan(8);
    const kinds: Record<string, string[]> = {
      end_of: ['template', 'header', 'footer', 'global_block'], undo_gone: ['template', 'header', 'footer', 'global_block'],
      status_title: ['template', 'header', 'footer', 'global_block'], preview_title: ['template', 'header', 'footer', 'global_block'],
      history_title: ['header', 'footer', 'global_block'], history_help: ['header', 'footer', 'global_block'],
      draft_pending: ['header', 'footer', 'global_block'], discard_body: ['header', 'footer', 'global_block'],
      draft_layout: ['header', 'footer'], showing_layout: ['header', 'footer'], no_page_layout: ['header', 'footer'],
    };
    for (const base of new Set(bases)) {
      expect(kinds[base], base).toBeDefined();
      for (const kind of kinds[base]!) expect(PORTAL_CATALOGS.sv[`content.templates.editor.${base}.${kind}`], `${base}.${kind}`).toBeTruthy();
    }
  });
});

describe('the pages', () => {
  it('hand their components the words of the groups they render', () => {
    const page = (path: string) => read(`../../pages/app/sites/[siteId]/${path}`);
    expect(page('templates/index.astro')).toContain("<TemplateList client:load siteId={siteId} labels={i18n.labels('templates')} />");
    expect(page('templates/index.astro')).toContain("i18n.t('content.templates.list.title')");
    expect(page('templates/[templateId].astro')).toContain("<TemplateEditor labels={i18n.labels('templates', 'partials', 'editor', 'fields', 'publish', 'pages', 'taxonomies', 'collection')}");
    expect(page('blocks/index.astro')).toContain("<BlockTypeManager client:load labels={i18n.labels('block_types', 'editor', 'fields', 'partials', 'publish', 'pages', 'taxonomies', 'collection')}");
    expect(page('blocks/index.astro')).toContain("t('content.block_types.denied.text')");
    expect(page('partials/[partialId].astro')).toContain("<PartialEditor client:load labels={i18n.labels('partials', 'editor', 'publish')}");
    expect(page('partials/[partialId].astro')).toContain("<TemplateEditor labels={i18n.labels('templates', 'partials', 'editor', 'fields', 'publish', 'pages', 'taxonomies', 'collection')}");
    const list = page('partials/index.astro');
    expect(list).toContain("<BlockTemplateList client:load labels={i18n.labels('partials', 'collection')}");
    expect(list).toContain("describeBlockUsage(usage.get(b.id) ?? emptyBlockUsage(), t)");
    for (const english of ['<h1>Global blocks</h1>', '>Shared blocks<', '+ New global block', 'not yet created']) expect(list, english).not.toContain(english);
  });
});

describe('the page template list', () => {
  it('reads in Swedish with labels and in English without', () => {
    const html = renderToStaticMarkup(createElement(TemplateList, { siteId: 'site-1', labels: swedish }));
    expect(html).toContain('<h1 style="margin:0">Sidmallar</h1>');
    expect(html).toContain('Ny mall');
    expect(html).toContain('Inga mallar ännu. Skapa en för att komma igång.');
    expect(html).not.toMatch(/New template|No templates yet|>Templates</);
    const english = renderToStaticMarkup(createElement(TemplateList, { siteId: 'site-1' }));
    expect(english).toContain('<h1 style="margin:0">Templates</h1>');
    expect(english).toContain('No templates yet. Create one to get started.');
    expect(english).toContain("A template is the layout around a page&#x27;s own blocks, such as the title, breadcrumbs or a date.");
  });
});

describe('the template and global block editor', () => {
  it('names what it edits in Swedish, one wording per kind', () => {
    const template = renderToStaticMarkup(createElement(TemplateEditor, { siteId: 'site-1', template: pageTemplate, labels: swedish }));
    expect(template).toContain('<strong>Sparas medan du redigerar</strong> – det finns inget publiceringssteg.');
    expect(template).toContain('<h3>Förhandsvisning av mallen</h3>');
    expect(template).toContain('title="Mallens status"');
    expect(template).toContain('Sist i mallen');
    expect(template).toContain('<option value="draft" selected="">Utkast</option>');
    expect(template).not.toMatch(/Saves as you edit|Template preview|No block selected|>Structure</);
    const footer = renderToStaticMarkup(createElement(TemplateEditor, { siteId: 'site-1', template: pageTemplate, kind: 'global_block', partialKind: 'footer', pendingDraft: true, labels: swedish }));
    expect(footer).toContain('<h3>Förhandsvisning av sidfoten</h3>');
    expect(footer).toContain('Sidfoten har ett utkast som inte är sparat ännu');
    expect(footer).toContain('title="Tidigare versioner av sidfoten"');
    expect(footer).toContain('Alla sidor visar sidfoten så länge den är <strong>publicerad</strong>.');
    expect(footer).toContain('Spara utkast');
  });

  it('keeps its English wording without labels', () => {
    const header = renderToStaticMarkup(createElement(TemplateEditor, { siteId: 'site-1', template: pageTemplate, kind: 'global_block', partialKind: 'header', pendingDraft: true }));
    expect(header).toContain('<strong>Saves as you edit</strong> — there is no Publish step. Saved changes show on every page in previews at once and on the live site at the next deploy. History restores an earlier version.');
    expect(header).toContain('This header has a draft that isn&#x27;t saved yet, for example from an agent. It is shown below. Save or discard it before editing here.');
    expect(header).toContain('<h3>Header preview</h3>');
    expect(header).toContain('title="Only a Published header shows on pages"');
    expect(header).toContain('Every page shows the header while it is <strong>Published</strong>. The site has no page to show it on yet, so there is nothing to preview. Add a page and the header appears on it here.');
    const template = renderToStaticMarkup(createElement(TemplateEditor, { siteId: 'site-1', template: pageTemplate }));
    expect(template).toContain('Pages that use it show saved changes in previews at once and on the live site at the next deploy.');
    expect(template).toContain('At the end of the template');
    expect(template).toContain('A template only renders around a page, and no page uses this one yet. Choose it for a page (or as a content type&#x27;s default) and that page appears here.');
  });
});

describe('block templates and their hard-coded values', () => {
  it('reads in Swedish with labels and in English without', () => {
    const html = renderToStaticMarkup(createElement(BlockTemplateList, { siteId: 'site-1', canEdit: true, canUseCollection: true, initial: [blockTemplate], findings: { hero: [finding] }, labels: swedish }));
    expect(html).toContain('2 block ·');
    expect(html).toContain('<summary>1 hårdkodat värde</summary>');
    expect(html).toContain('1 hårdkodat värde: mallen behåller det på alla sajter.');
    expect(html).toContain('Typsnittet ”Inter” är hårdkodat; använd rubriktypsnittet eller brödtextens typsnitt i stället.');
    expect(html).toContain('>Byt namn</button>');
    expect(html).toContain('>Radera</button>');
    expect(html).toContain('>Spara i samlingen</button>');
    expect(html).not.toMatch(/hard-coded|>Rename<|>Delete<|Save to collection/);
    const english = renderToStaticMarkup(createElement(BlockTemplateList, { siteId: 'site-1', canEdit: true, canUseCollection: true, initial: [blockTemplate], findings: { hero: [finding] } }));
    expect(english).toContain('2 blocks ·');
    expect(english).toContain('1 hard-coded value: the template keeps it on every site.');
    expect(english).toContain('The font “Inter” is hard-coded; use heading font or body font instead.');
    expect(english).toContain('>Save to collection</button>');
  });

  it('places the emphasis and the link where the Swedish sentence needs them', () => {
    const empty = renderToStaticMarkup(createElement(BlockTemplateList, { siteId: 'site-1', canEdit: true, initial: [], labels: swedish }));
    expect(empty).toContain('välj <strong>Spara som mall</strong>.');
    expect(empty).toContain('på sidan <a href="/app/sites/site-1/packages">Paket</a>.');
    expect(renderToStaticMarkup(createElement(BlockTemplateList, { siteId: 'site-1', canEdit: true, initial: [] })))
      .toContain('No templates yet. In the page editor, select a section and choose <strong>Save as template</strong>. Inserting a template copies its blocks into the page, so each page can then change its copy. Or import a template pack on the <a href="/app/sites/site-1/packages">Packages</a> page.');
    // A name with a mark in it stays text.
    expect(renderToStaticMarkup(createElement('p', null, rich('Shown on <b>{title}</b>'.replace('{title}', '<script>x</script>'))))).toBe('<p>Shown on <strong>&lt;script&gt;x&lt;/script&gt;</strong></p>');
  });

  it('words a finding and the Use button in the language of the labels', () => {
    expect(findingLine(finding)).toBe('The font “Inter” is hard-coded; use heading font or body font instead.');
    expect(findingLine({ ...finding, code: 'hardcoded_color', value: '#ff0000', suggestions: [] }, sv)).toBe('Färgen #ff0000 är hårdkodad.');
    expect(findingLine({ ...finding, code: 'hardcoded_color', value: '#ff0000', suggestions: ['primary'] }, en)).toBe('The colour #ff0000 is hard-coded; use primary instead.');
    const replacement = { before: '#ff0000', after: 'primary' } as never;
    expect(inSwedish(createElement(TemplateDesignFindings, { siteId: 'site-1', template: blockTemplate, findings: [{ ...finding, replacement }, finding], onSaved: () => {} })))
      .toMatch(/2 hårdkodade värden: mallen behåller dem på alla sajter\.[\s\S]*>Använd primary<\/button>/);
  });
});

describe('where a global block is used', () => {
  const usage = { pages: [{ page_id: 'a', title: 'A', slug: 'a', status: 'published' }], templates: [{ template_id: 't', label: 'T', status: 'draft' }], global_blocks: [] };
  it('is one line in the language given, and the English one for the API', () => {
    expect(describeBlockUsage(usage)).toBe('used on 1 page and 1 template');
    expect(describeBlockUsage(usage, en)).toBe(describeBlockUsage(usage));
    expect(describeBlockUsage(usage, sv)).toBe('används på 1 sida och 1 mall');
    expect(describeBlockUsage({ pages: [], templates: [], global_blocks: [] }, sv)).toBe('används på 0 sidor');
    const everything = { ...usage, pages: [...usage.pages, ...usage.pages], global_blocks: [{ partial_id: 'g', name: 'G', kind: 'free' as const, status: 'published' }] };
    expect(describeBlockUsage(everything, en)).toBe(describeBlockUsage(everything));
    expect(describeBlockUsage(everything, contentTranslator(labelsFor('de', 'content.')))).toBe('verwendet auf 2 Seiten, 1 Vorlage und 1 globalen Block');
    expect(describeBlockUsage({ ...usage, pages: [] }, contentTranslator(labelsFor('nl', 'content.')))).toBe('gebruikt in 1 sjabloon');
  });
});

describe('the block type builder', () => {
  const fields: FieldDefinition[] = [{ name: 'title', type: 'text', label: 'Heading', required: true }, { name: 'items', type: 'array', label: 'Items', fields: [] }];

  it('shows the Block types page in Swedish with labels and in English without', () => {
    const html = renderToStaticMarkup(createElement(BlockTypeManager, { siteId: 'site-1', labels: swedish }));
    expect(html).toContain('aria-label="Blocktyper"');
    expect(html).toContain('Ny blocktyp');
    expect(html).toContain('Sajtens blocktyper');
    expect(html).toContain('Blocktyper är sajtens egna block');
    expect(html).not.toMatch(/New block type|This Site|Block types/);
    const english = renderToStaticMarkup(createElement(BlockTypeManager, { siteId: 'site-1' }));
    expect(english).toContain('This Site&#x27;s block types');
    expect(english).toContain('Block types are this Site&#x27;s own blocks: built from existing blocks or with your own markup, with fields that editors fill in on any page.');
  });

  it('names fields, their types and their controls in Swedish', () => {
    const html = inSwedish(createElement(BlockTypeFieldsEditor, { fields, onChange: () => {} }));
    expect(html).toContain('aria-label="Fält"');
    expect(html).toContain('title · Text · obligatoriskt');
    expect(html).toContain('items · Lista med objekt (grupp)');
    expect(html).toContain('aria-label="Flytta upp Heading"');
    expect(html).toContain('aria-label="Ta bort Heading"');
    expect(html).toContain('Lägg till fält');
    expect(html).not.toMatch(/Add field|Move up|required|List of items/);
    const english = renderToStaticMarkup(createElement(BlockTypeFieldsEditor, { fields, onChange: () => {} }));
    expect(english).toContain('aria-label="Fields"');
    expect(english).toContain('title · Text · required');
    expect(english).toContain('aria-label="Drag Heading to reorder" title="Drag to reorder"');
    expect(english).toContain(' Add field</button>');
    expect(fieldTypeLabel('multiselect')).toBe('Multiple choice');
    expect(fieldTypeLabel('multiselect', sv)).toBe('Flerval');
    expect(fieldTypeLabel('something_new' as never, sv)).toBe('something_new');
  });

  it('explains the markup syntax in Swedish and keeps the code as code', () => {
    const html = inSwedish(createElement(BlockTypeMarkupEditor, { value: '', schema: fields, problems: [{ severity: 'error', path: '/template', message: 'Unknown field', line: 3 }] as never, onChange: () => {}, blockName: 'card' }));
    expect(html).toContain('Skriv <code>{{</code> för förslag');
    expect(html).toContain('<strong>Fel, rad 3:</strong> Unknown field');
    expect(html).toContain('<summary>Mallsyntax</summary>');
    expect(html).toContain('<code>{{@index}}</code>, <code>{{@number}}</code>, <code>{{@first}}</code>, <code>{{@last}}</code>.');
    const english = renderToStaticMarkup(createElement(BlockTypeMarkupEditor, { value: '', schema: fields, problems: [{ severity: 'warning', path: '/template', message: 'Odd', line: 2 }] as never, onChange: () => {}, blockName: 'card' }));
    expect(english).toContain('HTML with fields in double braces. Type <code>{{</code> for suggestions; use the arrow keys and Enter to insert one. The output is sanitized: no scripts or event handlers.');
    expect(english).toContain('<strong>Warning, line 2:</strong> Odd');
    expect(english).toContain('<dd>A link field&#x27;s address; also <code>.target</code> and <code>.rel</code>.</dd>');
  });
});
