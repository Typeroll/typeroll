import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, renderBlocks } from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const stats = (data: Record<string, unknown> = {}): Block[] => [{ id: 's', type: 'core/stats', data: {
  items: [{ value: '4 GB', label: 'Upload the original' }, { value: '3', label: 'Sizes' }], ...data } }];
const render = (blocks: Block[], renderVersion = 29) => renderBlocks(blocks, { registry, renderVersion } as never);
const css = (blocks: Block[], renderVersion = 29) => collectBlockAssets(blocks, registry, { renderVersion }).css;

describe('key figures beside their text when narrow (render version 29)', () => {
  it('marks the chosen layout on the block', () => {
    expect(render(stats({ phone_layout: 'beside' }))).toMatch(/^<div data-block="stats" data-phone-layout="beside" data-style=/);
  });

  it('puts the figure in its own column below 36rem of block width', () => {
    const styles = css(stats({ phone_layout: 'beside' }));
    expect(styles).toContain('@container (max-width: 36rem) {');
    expect(styles).toContain('[data-block="stats"][data-phone-layout="beside"] .block-stats-item { display:grid; grid-column:1 / -1; grid-template-columns:subgrid;');
    expect(styles).toContain('[data-block="stats"][data-phone-layout="beside"] .block-stats-value { grid-column:1; grid-row:1 / span 2; }');
  });

  it('leaves blocks without the setting as they were', () => {
    expect(render(stats())).not.toContain('data-phone-layout="beside"');
  });

  it('renders as before on version 28', () => {
    const blocks = stats({ phone_layout: 'beside' });
    expect(render(blocks, 28)).not.toContain('data-phone-layout');
    expect(css(blocks, 28)).not.toContain('data-phone-layout');
  });
});
