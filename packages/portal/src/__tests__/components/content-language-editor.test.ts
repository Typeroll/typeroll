// The page editor in the person's interface language: the page hands the
// editor its words, the helpers take the translator, and without labels
// everything reads in English as before.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CORE_BLOCK_TYPES, INTERFACE_LANGUAGES, type Block, type BlockType } from '@typeroll/shared';
import {
  BlockLibrary, BlockTree, DeviceToggle, HTML_BLOCK_QUESTION, STRUCTURE_LOCKED_NOTE,
  blockDndAnnouncements, canvasEmptyStates, detailsSummary, emptyStateAction, excerptHelp,
} from '../../components/BlockPageEditor';
import HistoryPanel from '../../components/HistoryPanel';
import { ContentLabelsProvider, contentTranslator, englishContent } from '../../components/content-i18n';
import { modeSwitchConfirmation } from '../../components/ContentModeSwitcher';
import { templateHeadingConflict } from '../../components/TemplatePicker';
import { appearancesSummary } from '../../components/RecordAppearancesPanel';
import { copiedLine } from '../../components/block-clipboard';
import { canvasEditLockedNote } from '../../lib/editor-canvas-edit';
import { placementOptions } from '../../lib/editor-insert-placement';
import { PORTAL_CATALOGS, labelsFor } from '../../i18n';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const swedish = labelsFor('sv', 'content.');
const sv = contentTranslator(swedish);
const registry = new Map<string, BlockType>(CORE_BLOCK_TYPES.map(type => [type.id, type]));
const blocks: Block[] = [
  { id: 'intro', type: 'core/prose', data: { html: '<p>Welcome</p>' } },
  { id: 'person', type: 'core/team_member', data: {} },
];
const inSwedish = (element: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(ContentLabelsProvider, { labels: swedish }, element));
const noop = () => {};

describe('the catalog of the page editor', () => {
  const keys = Object.keys(PORTAL_CATALOGS.en).filter(key =>
    key.startsWith('content.editor.') || key.startsWith('content.publish.editor_status.') || key.startsWith('content.common.history.'));

  it('has every key in every language', () => {
    expect(keys.length).toBeGreaterThan(400);
    for (const language of INTERFACE_LANGUAGES) {
      const catalog = PORTAL_CATALOGS[language] as Record<string, string>;
      expect(keys.filter(key => !catalog[key]), language).toEqual([]);
    }
  });

  it('keeps the English words the editor had', () => {
    const english = PORTAL_CATALOGS.en as Record<string, string>;
    expect(english['content.editor.structure_locked']).toBe(STRUCTURE_LOCKED_NOTE);
    expect(english['content.editor.html_block.title']).toBe(HTML_BLOCK_QUESTION.title);
    expect(english['content.editor.html_block.confirm']).toBe(HTML_BLOCK_QUESTION.confirmLabel);
    expect(english['content.editor.insert.end']).toBe('At the end of the page');
  });
});

describe('the editor panels in Swedish', () => {
  it('names the library, its groups and its notes', () => {
    const html = inSwedish(createElement(BlockLibrary, { registry, customTypes: [], onAdd: noop }));
    expect(html).toContain('placeholder="Sök block…"');
    expect(html).toContain('aria-label="Sök block"');
    expect(html).toContain('Ett citat');
    expect(html).not.toContain('Search blocks');
    expect(html).not.toContain('One quote');
  });

  it('reads in English without labels', () => {
    const html = renderToStaticMarkup(createElement(BlockLibrary, { registry, customTypes: [], onAdd: noop }));
    expect(html).toContain('placeholder="Search blocks…"');
    expect(html).toContain('One quote');
    expect(html).toContain('>layout</h4>');
  });

  it('describes an empty page and the preview widths', () => {
    const tree = inSwedish(createElement(BlockTree, {
      blocks: [], selectedId: null, onSelect: noop, onRemove: noop, onDuplicate: noop, onRename: noop, registry, dropTarget: null,
    }));
    expect(tree).toContain('Den här sidan är tom.');
    expect(tree).toContain('Dra hit ett block från <strong>Lägg till</strong>');
    const devices = inSwedish(createElement(DeviceToggle, { activeBp: 'mobile', onChange: noop }));
    expect(devices).toContain('title="Mobil – brytpunkten ”Mobil” börjar vid');
    expect(devices).toContain('title="Surfplatta – brytpunkten ”Bärbar dator” börjar vid');
    expect(renderToStaticMarkup(createElement(DeviceToggle, { activeBp: 'mobile', onChange: noop }))).toContain('title="Phone — mobile starts at');
  });

  it('shows the history in Swedish while it loads', () => {
    expect(inSwedish(createElement(HistoryPanel, { endpoint: '/api/sites/site/pages/p1/revisions' }))).toContain(sv('content.common.history.loading'));
  });
});

describe('the editor helpers', () => {
  it('take the translator and default to English', () => {
    const person = blocks[1]!;
    const type = registry.get('core/team_member')!;
    expect(emptyStateAction(person, type)).toBe('Add a person');
    expect(emptyStateAction(person, type, sv)).toBe('Lägg till en person');
    expect(canvasEmptyStates(blocks, registry, sv).actions.person).toBe('Lägg till en person');
    expect(excerptHelp(null)).toContain('not shown on the page itself');
    expect(excerptHelp(null, sv)).toContain('visas inte på själva sidan');
    expect(detailsSummary(undefined)).toBe('Title, search and sharing, address');
    expect(detailsSummary(undefined, sv)).not.toContain('Title');
    expect(copiedLine(2)).toBe('Copied 2 blocks');
    expect(copiedLine(1, false, sv)).toBe('Kopierade 1 block');
    expect(canvasEditLockedNote('source')).toContain('This text comes from the listed pages.');
    expect(canvasEditLockedNote('source', sv)).toContain('Texten kommer från sidorna i listan.');
    expect(canvasEditLockedNote('other', englishContent)).toBe(canvasEditLockedNote('other'));
  });

  it('say where a block goes and what a drag does', () => {
    const label = (block: Block) => registry.get(block.type)?.label ?? block.type;
    expect(placementOptions(blocks, 'intro', registry, label).map(option => option.label)).toEqual([`After “${label(blocks[0]!)}”`, 'At the end of the page']);
    expect(placementOptions(blocks, 'intro', registry, label, null, { t: sv }).map(option => option.label)).toEqual([`Efter ”${label(blocks[0]!)}”`, 'Sist på sidan']);
    // Each language quotes a name its own way.
    const quoted = (language: (typeof INTERFACE_LANGUAGES)[number]) => contentTranslator(labelsFor(language, 'content.'))('content.editor.quoted', { name: 'x' });
    expect(INTERFACE_LANGUAGES.map(quoted)).toEqual(INTERFACE_LANGUAGES.map(language => ({ en: '“x”', sv: '”x”', es: '«x»', de: '„x“', fr: '« x »', nl: '‘x’' })[language]));
    expect(placementOptions(blocks, 'intro', registry, label, null, { t: englishContent })).toEqual(placementOptions(blocks, 'intro', registry, label));
    const say = blockDndAnnouncements(blocks, registry, sv);
    expect(say.onDragStart({ active: { id: 'intro' } } as never)).toBe('”Welcome” har lyfts.');
    expect(blockDndAnnouncements(blocks, registry).onDragStart({ active: { id: 'intro' } } as never)).toBe('Picked up “Welcome”.');
  });

  it('ask before a mode switch and explain a heading conflict', () => {
    const question = modeSwitchConfirmation({ hasHtml: false, hasUnsaved: false } as never, sv);
    expect(question.confirmLabel).toBe('Växla till block');
    expect(question.cancelLabel).toBe(sv('content.common.cancel'));
    expect(modeSwitchConfirmation({ hasHtml: false, hasUnsaved: false } as never).confirmLabel).toBe('Switch to blocks');
    const template = { blocks: [{ id: 't', type: 'template/page_title', data: {} }] };
    const page: Block[] = [{ id: 'h', type: 'core/heading', data: { text: 'Other', level: 'h1' } }];
    const english = templateHeadingConflict(template as never, page, 'Title');
    const translated = templateHeadingConflict(template as never, page, 'Title', sv);
    expect(english?.action).toBe('Change to H2');
    expect(translated?.action).toBe('Ändra till H2');
  });

  it('count checked pages in the language', () => {
    const result = { complete: false, pages_checked: 300, pages_total: 4200, places_total: 0, places: [], status: 'published', referenced_by: [], referenced_by_total: 0 };
    expect(appearancesSummary(result as never, 'match')).toContain('Only 300 pages of 4,200 were checked');
    expect(appearancesSummary(result as never, 'match', sv, 'sv')).toContain('Bara 300 sidor av 4\u00a0200 kontrollerades');
  });
});

describe('the pages of the editor', () => {
  it('hand the editors their words', () => {
    const page = read('../../pages/app/sites/[siteId]/pages/[pageId].astro');
    expect(page).toContain("<BlockPageEditor labels={i18n.labels('editor', 'fields', 'publish'");
    expect(page).toContain("<HtmlPageEditor client:load labels={i18n.labels('html_editor'");
    expect(page).toContain("i18n.t('content.editor.page.read_only')");
    expect(page).not.toContain('You can read this page but not change it.');
    const settings = read('../../pages/app/sites/[siteId]/pages/[pageId]/settings.astro');
    expect(settings).toContain("labels={i18n.labels('pages', 'publish')}");
    expect(settings).toContain("i18n.t('content.editor.page.settings_title', { name })");
  });

  it('wrap the editor so it takes labels', () => {
    expect(read('../../components/BlockPageEditor.tsx')).toContain('export default withContentLabels(BlockPageEditor);');
  });
});
