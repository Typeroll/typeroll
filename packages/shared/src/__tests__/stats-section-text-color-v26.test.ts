import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, renderBlocks } from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const stats = (data: Record<string, unknown> = {}): Block => ({ id: 's', type: 'core/stats', data: {
  items: [{ value: '4 GB', label: 'Largest upload' }, { value: '20', label: 'Clips joined in one job' }], ...data } });
const section = (data: Record<string, unknown>, children: Block[]): Block[] => [{ id: 'sec', type: 'core/section', data, children }];
const render = (blocks: Block[], renderVersion = 26) => renderBlocks(blocks, { registry, renderVersion } as never);
const css = (blocks: Block[], renderVersion = 26) => collectBlockAssets(blocks, registry, { renderVersion }).css;
const RULE = '[data-block="stats"]:not([data-value-color], [data-style="cards"]) .block-stats-value { color:inherit; }';

describe('key figures in a section\'s text colour (render version 26)', () => {
  it('marks a section that sets its own text colour, and only that section', () => {
    expect(render(section({ text_color: '#ffffff' }, [stats()]))).toMatch(/^<section data-block="section" [^>]*data-divbot="none" data-text-color style="--block-bg:;--block-fg:#ffffff;/);
    expect(render(section({}, [stats()]))).toMatch(/^<section data-block="section" [^>]*data-divbot="none" style="--block-bg:;--block-fg:;/);
    expect(render(section({ text_color: '' }, [stats()]))).not.toContain('data-text-color');
  });

  it('lets figures inherit an explicit section or container text colour, except their own colour and cards', () => {
    const styles = css(section({ text_color: '#ffffff' }, [stats()]));
    expect(styles).toContain(`:is([data-block="section"][data-text-color], :is([data-block="container"], [data-block="semantic-container"])[data-text-color]:not([data-text-color=""])) ${RULE}`);
    // The theme colour stays the default for figures anywhere else.
    expect(styles).toContain('[data-block="stats"] .block-stats-value { order:-1;');
    expect(styles).toContain('color:var(--color-primary, #111); font-variant-numeric:tabular-nums;');
    expect(styles).toContain('[data-block="stats"][data-value-color] .block-stats-value { color:var(--stats-value-color); }');
  });

  it('keeps the figure colour of its own', () => {
    expect(render(section({ text_color: '#ffffff' }, [stats({ value_color: '#f40091' })]))).toContain('data-value-color style="--cols:4;--stats-value-color:#f40091"');
  });

  it('renders as before on version 25', () => {
    const blocks = section({ text_color: '#ffffff' }, [stats()]);
    expect(render(blocks, 25)).not.toContain('data-text-color');
    expect(css(blocks, 25)).not.toContain(RULE);
  });
});
