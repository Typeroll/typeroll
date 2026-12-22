import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, CARD_WIDTH_PADDING_RENDER_VERSION, collectBlockAssets, renderBlocks } from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const V40 = CARD_WIDTH_PADDING_RENDER_VERSION;
const css = (type: string, renderVersion: number) => collectBlockAssets([{ id: 'b', type, data: {} }], registry, { renderVersion }).css;

// How wide these are in a browser is covered by portal/tests/layout/card-padding-v40.spec.ts.
describe('padding that follows a card (render version 40)', () => {
  it('gives a call to action the shared card padding, from version 40 only', () => {
    expect(css('core/cta', V40)).toContain('padding:max(var(--card-padding,');
    expect(css('core/cta', V40 - 1)).not.toContain('--card-padding');
  });

  it('keeps the specificity of the earlier padding rule, so styles and site CSS still win', () => {
    expect(css('core/cta', V40)).toContain('[data-block="cta"]:where(:not(.page-content--blocks > *,');
  });

  it('lets container padding steps read the container, from version 40 only', () => {
    expect(css('core/container', V40)).toContain('[data-block="container"][data-width="narrow"] { --padding-basis:min(100%, var(--max_width_px, 42rem)); }');
    expect(css('core/container', V40)).toContain('[data-block="container"][data-padding-x="lg"] { --block-px:clamp(1rem, .5rem + 0.05 * var(--padding-basis), 2rem); }');
    expect(css('core/container', V40 - 1)).not.toContain('--padding-basis');
  });

  it('applies the same steps per screen width', () => {
    const blocks: Block[] = [{ id: 'box', type: 'core/container', data: { padding_y: { mobile: 'sm', desktop: 'xl' } }, children: [] }];
    expect(renderBlocks(blocks, { registry, renderVersion: V40 })).toContain('--block-py:clamp(2.5rem, .5rem + 0.2 * var(--padding-basis), 8rem);');
    expect(renderBlocks(blocks, { registry, renderVersion: V40 - 1 })).not.toContain('--padding-basis');
  });
});
