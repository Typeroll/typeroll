import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, MOBILE_DIVIDERS_RENDER_VERSION, renderBlocks } from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const V39 = MOBILE_DIVIDERS_RENDER_VERSION;
const news = [{ id: 'one', title: 'One', url: '/news/one/', image: '/media/one.jpg' }, { id: 'two', title: 'Two', url: '/news/two/', image: '/media/two.jpg' }];
const list = (data: Record<string, unknown> = {}, type = 'core/page_list'): Block[] =>
  [{ id: 'list', type, data: { content_type: 'news', ...(type === 'core/repeater' ? { source_type: 'pages', item_block: 'core/post_card' } : {}), ...data } }];
const html = (renderVersion: number, data?: Record<string, unknown>, type?: string) => renderBlocks(list(data, type), { registry, renderVersion, pageSource: () => news });
const css = (renderVersion: number) => collectBlockAssets(list(), registry, { renderVersion }).css;

describe('a line between cards stacked on a phone (render version 39)', () => {
  it('is added by default, from version 39 only', () => {
    expect(css(V39)).toContain('::before { content:""; position:absolute;');
    expect(css(V39 - 1)).not.toContain('--mobile-divider-gap');
    expect(html(V39)).toContain('data-mobile-dividers="line"');
    expect(html(V39 - 1)).not.toContain('data-mobile-dividers');
    expect(html(V39 - 1, { mobile_dividers: 'none' })).not.toContain('data-mobile-dividers');
  });

  it('can be left out on a content type list and on a repeater', () => {
    expect(css(V39)).toContain(':not([data-mobile-dividers="none"]');
    expect(html(V39, { mobile_dividers: 'none' })).toContain('data-mobile-dividers="none"');
    expect(html(V39, { mobile_dividers: 'none' }, 'core/repeater')).toContain('data-mobile-dividers="none"');
  });

  it('applies to phones, and follows the version 37 defaults', () => {
    const own = css(V39).split('core/repeater defaults v39')[1]!;
    expect(own.slice(0, own.indexOf('{ --mobile-divider-gap'))).toContain('@media (max-width: 29rem)');
  });
});
