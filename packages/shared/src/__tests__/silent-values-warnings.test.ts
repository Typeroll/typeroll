import { describe, expect, it } from 'vitest';
import { blockTreeWarnings } from '../block-tree-warnings.js';
import { renderIconHtml } from '../icons.js';

const codes = (block: Record<string, unknown>) => blockTreeWarnings([{ id: 'one', ...block }]).map(warning => warning.code);

describe('values that would silently show nothing', () => {
  it('reports an unknown icon name with suggestions', () => {
    const [warning] = blockTreeWarnings([{ id: 'one', type: 'core/icon', data: { icon: 'quotee' } }]).filter(item => item.code === 'unknown_icon');
    expect(warning).toMatchObject({ path: 'blocks[0].data.icon', field: 'icon', suggestions: expect.arrayContaining(['quote']) });
  });
  it('accepts icon names, emoji, bindings and empty values', () => {
    for (const icon of ['quote', '★', '', '{{item.icon}}', undefined]) expect(codes({ type: 'core/icon', data: { icon } })).not.toContain('unknown_icon');
    expect(renderIconHtml('quote')).toContain('<svg');
  });

  it('an unknown icon name in an item of a list is reported with its place', () => {
    const warnings = blockTreeWarnings([{ id: 'grid', type: 'core/feature_grid', data: { items: [{ icon: 'wheat', heading: 'Bread' }, { icon: 'truck', heading: 'Catering' }, { icon: '🥐', heading: 'Buns' }] } }])
      .filter(item => item.code === 'unknown_icon');
    expect(warnings.map(item => item.path)).toEqual(['blocks[0].data.items[0].icon']);
    expect(warnings[0]!.message).toContain('"wheat"');
  });
  it('reports a background a flow container does not show', () => {
    expect(codes({ type: 'core/container', data: { layout: 'flow', background: 'primary' } })).toContain('flow_container_background');
    expect(codes({ type: 'core/container', data: { layout: 'flex', background: 'primary' } })).not.toContain('flow_container_background');
    expect(codes({ type: 'core/container', data: { layout: 'flow' } })).not.toContain('flow_container_background');
  });
});
