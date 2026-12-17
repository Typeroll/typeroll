import { describe, it, expect } from 'vitest';
import { renderBlock } from '../render-blocks.js';
import { buildCoreBlockRegistry } from '../core-blocks.js';
import { blockTreeWarnings } from '../block-tree-warnings.js';
import { tabChoiceLimits, TABS_MAX_CHOICES } from '../tabs.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const names = ['Flyttfirmor', 'Flyttstädning', 'Bredband', 'El', 'Hemförsäkring', 'Internationellt', 'Bolån'];
const row = (extra: Array<Record<string, unknown>> = []) => ({ id: 'row', type: 'core/tabs', data: { labels: [
  ...names.map((label, index) => ({ label, href: `/${index}` })), ...extra,
] }, slots: [] }) as Block;
const shown = (html: string) => [...html.matchAll(/<a class="block-tabs-choice" href="([^"]+)"/g)].map(match => match[1]);

describe('tabs with more than six choices', () => {
  it('shows link choices after the sixth from render version 37', () => {
    expect(shown(renderBlock(row(), { registry, renderVersion: 37 }))).toEqual(['/0', '/1', '/2', '/3', '/4', '/5', '/6']);
  });

  it('keeps render version 36 and earlier byte for byte: six choices', () => {
    const before = renderBlock({ ...row(), data: { labels: (row().data.labels as unknown[]).slice(0, 6) } } as Block, { registry, renderVersion: 36 });
    expect(renderBlock(row(), { registry, renderVersion: 36 })).toBe(before);
    expect(shown(before)).toHaveLength(6);
  });

  it('never shows a seventh choice without a link, and stops at the maximum', () => {
    const labels = [...row().data.labels as unknown[], { label: 'Panel' }, ...Array.from({ length: 30 }, (_, i) => ({ label: `L${i}`, href: `/l${i}` }))];
    const limits = tabChoiceLimits(labels, 37);
    expect(limits.shown).toHaveLength(TABS_MAX_CHOICES - 1);
    expect(limits.omitted[0]).toBe(7);
    expect(Math.max(...limits.shown)).toBe(TABS_MAX_CHOICES - 1);
    const html = renderBlock({ ...row(), data: { labels } } as Block, { registry, renderVersion: 37 });
    expect(html).not.toContain('>Panel<');
    expect(shown(html)).toHaveLength(TABS_MAX_CHOICES - 1);
  });

  it('warns on writes with choices some render versions leave out', () => {
    const [warning] = blockTreeWarnings([row([{ label: 'Panel' }])]).filter(item => item.code === 'tabs_choices_not_shown');
    expect(warning).toMatchObject({ block_id: 'row', field: 'labels', path: 'blocks[0].data.labels' });
    expect(warning!.message).toContain('"Bolån", "Panel" are left out');
    expect(warning!.message).toContain('"Panel" is still left out');
    expect(blockTreeWarnings([{ ...row(), data: { labels: (row().data.labels as unknown[]).slice(0, 6) } }]).some(item => item.code === 'tabs_choices_not_shown')).toBe(false);
  });
});
