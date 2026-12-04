import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, renderBlock, unknownBlockDataFields } from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const links = [{ label: 'Vård', href: '/vard/' }, { label: 'Spa', href: '/spa/' }];
const block = (data: Record<string, unknown>): Block => ({ id: 'footer-links', type: 'core/navigation_links', data: { links, direction: 'column', ...data } });
const css = (blocks: Block[], renderVersion: number) => collectBlockAssets(blocks, registry, { renderVersion }).css;

describe('navigation links alignment (render version 24)', () => {
  it('centres the links and the group label of a column on phones and keeps them at the start from tablets', () => {
    const data = { group_label: 'Produkter', link_align: { mobile: 'center', tablet: 'start' } };
    const html = renderBlock(block(data), { registry, renderVersion: 24 });
    expect(html).toContain('[data-bid="footer-links"] { --link_align: center; }');
    expect(html).toMatch(/@media \(min-width: \d+px\) \{ \[data-bid="footer-links"\] \{ --link_align: start; \} \}/);
    const styles = css([block(data)], 24);
    expect(styles).toContain('[data-block="navigation_links"] { text-align:var(--link_align,start); }');
    expect(styles).toContain('[data-block="navigation_links"] li > a { justify-content:var(--link_align,start); }');
  });

  it('aligns a list without a group label too', () => {
    const html = renderBlock(block({ link_align: 'end' }), { registry, renderVersion: 24 });
    expect(html).toMatch(/^<ul data-block="navigation_links"[^>]*--link_align:end/);
  });

  it('leaves version 23 output unchanged, also when the field is set', () => {
    const plain = renderBlock(block({}), { registry, renderVersion: 23 });
    expect(renderBlock(block({ link_align: 'center' }), { registry, renderVersion: 23 })).toBe(plain);
    expect(plain).not.toContain('link_align');
    expect(css([block({})], 23)).not.toContain('--link_align');
  });

  it('accepts the field in block data', () => {
    expect(unknownBlockDataFields(block({ link_align: { mobile: 'center', tablet: 'start' } }), registry)).toEqual([]);
  });
});
