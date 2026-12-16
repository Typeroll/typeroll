// Block type validation warns about a paginated list in a composition whose
// numbered pages cannot be generated: on render version 36 or earlier, or
// when what decides its pages is something route planning cannot see.

import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry } from '../core-blocks.js';
import { validateBlockTypeDefinition } from '../block-type-definition.js';
import type { Block } from '../types.js';

const list = (data: Record<string, unknown>): Block => ({
  id: 'list', type: 'core/repeater',
  data: { source_type: 'pages', content_type: 'news', item_block: 'core/post_card', ...data },
});

describe('block type validation of paginated lists in compositions', () => {
  const core = buildCoreBlockRegistry();
  const resolveType = (id: string) => core.get(id);
  const warnings = (composition: Block[], renderVersion: number, schema: unknown[] = []) =>
    validateBlockTypeDefinition({ name: 'news_list', label: 'News list', schema, composition }, { resolveType, renderVersion }).problems
      .filter(problem => problem.severity === 'warning');

  it('warns on render version 36 or earlier, where no numbered pages are generated', () => {
    const found = warnings([list({ paginate: 3 })], 36);
    expect(found).toEqual([expect.objectContaining({ path: '/composition/0/data/paginate', message: expect.stringContaining('render version 36') })]);
  });

  it('is quiet on render version 37 when publishing can plan the pages', () => {
    expect(warnings([list({ paginate: 3 })], 37)).toEqual([]);
    expect(warnings([list({ paginate: '{{props.per_page}}' })], 37, [{ name: 'per_page', type: 'number', label: 'Per page' }])).toEqual([]);
    expect(warnings([{ id: 'if', type: 'core/show_if', data: { condition: '{{props.show}}' }, children: [list({ paginate: 3 })] }], 37, [{ name: 'show', type: 'boolean', label: 'Show' }])).toEqual([]);
  });

  it('warns on render version 37 when the pages depend on what publishing cannot see', () => {
    expect(warnings([list({ paginate: 3, content_type: '{{content_type.id}}' })], 37))
      .toEqual([expect.objectContaining({ path: '/composition/0/data/content_type' })]);
    expect(warnings([{ id: 'if', type: 'core/show_if', data: { condition: 'item.featured' }, children: [list({ paginate: 3 })] }], 37))
      .toEqual([expect.objectContaining({ path: '/composition/0/children/0/data/paginate', message: expect.stringContaining('show-if') })]);
  });
});
