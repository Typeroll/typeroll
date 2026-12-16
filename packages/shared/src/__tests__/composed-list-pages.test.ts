// Render version 37: a paginated list inside a composed block type gets its
// numbered pages. findPaginatedListing plans it as the instance renders:
// props substituted for {{props.…}}, core/show_if evaluated, with the
// renderer's nesting limit and loop check. Version 36 plans as before.

import { describe, it, expect } from 'vitest';
import { findPaginatedListing, renderBlocks } from '../render-blocks.js';
import { buildCoreBlockRegistry } from '../core-blocks.js';
import type { Block, BlockType } from '../types.js';

const ITEMS = Array.from({ length: 7 }, (_, i) => ({ id: `p${i + 1}`, title: `Post ${i + 1}`, url: `/news/p${i + 1}/` }));

function composedType(composition: Block[], schema: BlockType['schema'] = []): BlockType {
  return {
    id: 'news_list', name: 'news_list', label: 'News list', category: 'custom', container: false,
    schema, composition, origin: 'user', created_at: '2026-01-01T00:00:00Z',
  } as BlockType;
}

const list = (data: Record<string, unknown>): Block => ({
  id: 'list', type: 'core/repeater',
  data: { source_type: 'pages', content_type: 'news', item_block: 'core/post_card', ...data },
});

function registryWith(...types: BlockType[]) {
  const registry = buildCoreBlockRegistry();
  for (const type of types) registry.set(type.id, type);
  return registry;
}

describe('paginated lists in composed block types (render version 37)', () => {
  const type = composedType([{ id: 'section', type: 'core/section', data: {}, children: [list({ paginate: 3 })] }]);
  const registry = registryWith(type);
  const page: Block[] = [{ id: 'b1', type: 'news_list', data: {} }];

  it('plans the list inside the composition', () => {
    expect(findPaginatedListing(page, registry, 37)).toMatchObject({ content_type: 'news', per_page: 3 });
  });

  it('plans exactly as before on render version 36 or earlier', () => {
    expect(findPaginatedListing(page, registry, 36)).toBeNull();
    expect(findPaginatedListing(page, registry)).toBeNull();
  });

  it('keeps a list placed in the page first, as earlier plans had it', () => {
    const direct = list({ paginate: 5, content_type: 'events' });
    expect(findPaginatedListing([...page, direct], registry, 37)).toMatchObject({ content_type: 'events', per_page: 5 });
  });

  it('substitutes the instance props as rendering does', () => {
    const bound = composedType([list({ paginate: '{{props.per_page}}', content_type: '{{props.type}}', sort_by: '{{props.sort}}' })], [
      { name: 'per_page', type: 'number', label: 'Per page', default: 4 },
      { name: 'type', type: 'text', label: 'Type' },
      { name: 'sort', type: 'text', label: 'Sort' },
    ]);
    const reg = registryWith(bound);
    const placed = (data: Record<string, unknown>): Block[] => [{ id: 'b1', type: 'news_list', data }];
    expect(findPaginatedListing(placed({ type: 'news', sort: 'date' }), reg, 37)).toEqual({ content_type: 'news', per_page: 4, sort_by: 'date', sort_order: undefined, filter_field: undefined, filter_value: undefined });
    expect(findPaginatedListing(placed({ type: 'events', per_page: 2 }), reg, 37)).toMatchObject({ content_type: 'events', per_page: 2 });
    // Without a content type the list renders nothing to paginate.
    expect(findPaginatedListing(placed({}), reg, 37)).toBeNull();

    // The page count matches the pager the instance renders.
    const html = renderBlocks(placed({ type: 'news', per_page: 2 }), {
      registry: reg, renderVersion: 37, pageSource: () => ITEMS, context: { pagination: { current: 1, base_url: '/news/' } },
    });
    const listing = findPaginatedListing(placed({ type: 'news', per_page: 2 }), reg, 37)!;
    expect(Math.ceil(ITEMS.length / listing.per_page)).toBe(4);
    expect(html).toContain('href="/news/page/4/"');
    expect(html).not.toContain('/news/page/5/');
  });

  it('evaluates core/show_if inside the composition: a hidden list plans no pages', () => {
    const conditional = composedType([{ id: 'if', type: 'core/show_if', data: { condition: '{{props.show_list}}' }, children: [list({ paginate: 3 })] }], [
      { name: 'show_list', type: 'boolean', label: 'Show the list' },
    ]);
    const reg = registryWith(conditional);
    expect(findPaginatedListing([{ id: 'b1', type: 'news_list', data: { show_list: false } }], reg, 37)).toBeNull();
    expect(findPaginatedListing([{ id: 'b1', type: 'news_list', data: { show_list: true } }], reg, 37)).toMatchObject({ per_page: 3 });

    // A condition on the Page reads the planning context.
    const onPage = composedType([{ id: 'if', type: 'core/show_if', data: { condition: 'page.language === "en"' }, children: [list({ paginate: 3 })] }]);
    const reg2 = registryWith(onPage);
    const placed: Block[] = [{ id: 'b1', type: 'news_list', data: {} }];
    expect(findPaginatedListing(placed, reg2, 37, { context: { page: { language: 'sv' } } })).toBeNull();
    expect(findPaginatedListing(placed, reg2, 37, { context: { page: { language: 'en' } } })).toMatchObject({ per_page: 3 });
  });

  it('follows nested composed types, and stops at a loop', () => {
    const outer = { ...composedType([{ id: 'inner', type: 'news_list', data: {} }]), id: 'outer', name: 'outer' };
    const reg = registryWith(type, outer);
    expect(findPaginatedListing([{ id: 'b1', type: 'outer', data: {} }], reg, 37)).toMatchObject({ per_page: 3 });
    const loop = { ...composedType([{ id: 'self', type: 'loop', data: {} }]), id: 'loop', name: 'loop' };
    expect(findPaginatedListing([{ id: 'b1', type: 'loop', data: {} }], registryWith(loop), 37)).toBeNull();
  });
});
