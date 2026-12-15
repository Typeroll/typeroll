/**
 * Render version 36: settings of blocks and lists that were saved without
 * effect, and gaps in custom (composed) block types and lists.
 */
import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, renderBlock } from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const render = (block: Block, renderVersion: number, extra: Record<string, unknown> = {}) => renderBlock(block, { registry, renderVersion, ...extra } as never);

describe('responsive columns on every root of a list (render version 36)', () => {
  const list = (extra: Record<string, unknown>): Block => ({ id: 'r1', type: 'core/repeater', data: {
    source_type: 'static', item_block: 'core/logo_item', cols: { mobile: 1, tablet: 3, desktop: 3 }, items: [{ k: 'a', src: '/a.png' }, { k: 'b', src: '/b.png' }], ...extra } });
  const roots = (html: string) => html.match(/<div data-block="repeater"[^>]*>/g) ?? [];

  it('moves the mobile column count out of every grouped list root', () => {
    const before = render(list({ group_by: 'k' }), 35);
    expect(roots(before).every(tag => tag.includes('--cols:1'))).toBe(true);
    const after = render(list({ group_by: 'k' }), 36);
    expect(roots(after)).toHaveLength(2);
    for (const tag of roots(after)) {
      expect(tag).not.toContain('--cols:1');
      expect(tag).toContain('data-responsive-cols="true"');
    }
    expect(after).toContain('[data-bid="r1"] { --cols: 1; }');
    expect(after).toMatch(/@media \(min-width: 640px\) \{ \[data-bid="r1"\] \{ --cols: 3; \} \}/);
  });

  it('does the same inside the wrapper of visitor filters', () => {
    const after = render(list({ visitor_filters: [{ field: 'k' }] }), 36);
    expect(after.startsWith('<div class="tr-list-view"')).toBe(true);
    expect(after).not.toMatch(/class="tr-list-view"[^>]*data-responsive-cols/);
    expect(roots(after)[0]).toContain('data-responsive-cols="true"');
    expect(roots(after)[0]).not.toContain('--cols:1');
  });

  it('renders a list without groups as before', () => {
    expect(render(list({}), 36)).toBe(render(list({}), 35));
  });
});
