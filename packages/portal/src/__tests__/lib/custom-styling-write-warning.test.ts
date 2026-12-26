import { beforeEach, describe, expect, it, vi } from 'vitest';

const settings = vi.fn();
vi.mock('../../lib/version-store', () => ({ vstore: { settings: (...args: unknown[]) => settings(...args), blockTypes: async () => [] } }));
vi.mock('../../lib/fonts/font-library', () => ({ listSiteFonts: async () => [] }));

import { buildCoreBlockRegistry } from '@typeroll/shared';
import { singleBlockWriteWarnings, treeWriteWarnings } from '../../lib/block-write-warnings';
import { blockCustomStylingWarnings, treeCustomStylingWarnings } from '../../lib/custom-styling-warnings';

const ctx = { orgId: 'org', siteId: 'site', versionId: 'main' };
const registry = buildCoreBlockRegistry();
const styled = (warnings: Array<{ code: string }>) => warnings.filter(warning => warning.code === 'custom_styling_in_text');
const prose = (id: string, html: string) => ({ id, type: 'core/prose', data: { html } });

beforeEach(() => { settings.mockReset().mockResolvedValue({}); });

describe('styling of its own in written text', () => {
  it('names the field and counts style attributes and <style> elements', () => {
    expect(blockCustomStylingWarnings(prose('a', '<p style="color:red">Hi</p><p STYLE = "x">Yo</p><style>p{margin:0}</style>'), 'blocks[0]')).toEqual([expect.objectContaining({
      code: 'custom_styling_in_text', block_id: 'a', block_type: 'core/prose', field: 'html', path: 'blocks[0].data.html',
      message: expect.stringContaining('2 style attributes and 1 <style> element'),
    })]);
  });

  it('says that the text is saved and what to use instead', () => {
    const [warning] = blockCustomStylingWarnings(prose('a', '<p style="color:red">Hi</p>'), 'a');
    expect(warning!.message).toContain('It is saved as written');
    expect(warning!.message).toContain('custom block type');
  });

  it('leaves ordinary text alone', () => {
    for (const html of ['<p class="lead">Hi</p>', '<p>Our style guide</p>', 'style="plain words, no tag"', '<p>a &lt;style&gt; in prose</p>', '<a href="/x?style=1">x</a>']) {
      expect(blockCustomStylingWarnings(prose('a', html), 'a')).toEqual([]);
    }
  });

  it('does not read raw HTML blocks or embeds, which hold markup by design', () => {
    for (const type of ['core/html', 'core/embed']) {
      expect(blockCustomStylingWarnings({ id: 'a', type, data: { html: '<div style="x">y</div><style>a{}</style>' } }, 'a')).toEqual([]);
    }
  });

  it('finds styling in the items of a repeater, once per block', () => {
    const block = { id: 'grid', type: 'core/feature_grid', data: { items: [{ text: '<p>plain</p>' }, { text: '<p style="x">a</p>' }, { text: '<p style="y">b</p>' }] } };
    expect(blockCustomStylingWarnings(block, 'grid')).toEqual([expect.objectContaining({ path: 'grid.data.items[1].text', field: 'items', message: expect.stringContaining('2 style attributes') })]);
  });

  it('walks children and slots of a tree and stops at ten blocks', () => {
    const tree = [{ id: 's', type: 'core/section', data: {}, children: [prose('c', '<p style="x">a</p>')] },
      { id: 'cols', type: 'core/columns', data: {}, slots: [[prose('l', '<p>plain</p>')], [prose('r', '<style>p{}</style>')]] }];
    expect(treeCustomStylingWarnings(tree).map(warning => warning.path)).toEqual(['blocks[0].children[0].data.html', 'blocks[1].slots[1][0].data.html']);
    expect(treeCustomStylingWarnings(Array.from({ length: 25 }, (_, index) => prose(`p${index}`, '<p style="x">a</p>')))).toHaveLength(10);
  });

  it('travels with a tree write', async () => {
    expect(styled(await treeWriteWarnings(ctx, [prose('a', '<p style="color:red">Hi</p>')], registry))).toHaveLength(1);
    expect(styled(await treeWriteWarnings(ctx, [prose('a', '<p>Hi</p>')], registry))).toEqual([]);
  });

  it('travels with a single-block write that sent the text, not with an unrelated edit of the same block', async () => {
    const stored = [{ id: 'a', type: 'core/prose', data: { html: '<p style="color:red">Hi</p>', align: 'center' } }];
    expect(styled(await singleBlockWriteWarnings(ctx, stored, 'a', { data: { html: '<p style="color:red">Hi</p>' } }, registry))).toEqual([expect.objectContaining({ path: 'a.data.html' })]);
    expect(styled(await singleBlockWriteWarnings(ctx, stored, 'a', { data: { align: 'center' } }, registry))).toEqual([]);
  });
});
