import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, renderBlocks, siteStylesCss } from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const styles = [{ id: 'small', name: 'Small', targets: ['text'], base: { size: '1rem', color: 'text_light' } }];
const prose = (data: Record<string, unknown>): Block[] => [{ id: 'p', type: 'core/prose', data: { html: '<p>Small print</p>', style_id: 'small', ...data } }];
const css = (renderVersion: number) => siteStylesCss(styles, { renderVersion, colors: {}, breakpoints: { tablet: 768, laptop: 1024, desktop: 1280, wide: 1536 } as never });

describe('a block\'s own text size before its style\'s size (render version 25)', () => {
  it('marks a block with its own size and leaves it out of the style\'s size', () => {
    const html = renderBlocks(prose({ font_size_px: 13 }), { registry, renderVersion: 25 });
    expect(html).toContain('data-own-size="true"');
    expect(html).toContain('--font_size_px:13px');
    const styleCss = css(25);
    expect(styleCss).toMatch(/\.s-small:not\(#\\#\):not\(\[data-own-size\]\)\{font-size:1rem\}/);
    expect(styleCss).toMatch(/\.s-small:not\(#\\#\)\{color:[^}]+\}/);
    expect(styleCss).toContain('.s-small:not(#\\#)[data-own-size]{font-size:var(--font_size_px,1rem)}');
  });

  it('also marks a size set only from a larger screen', () => {
    expect(renderBlocks(prose({ font_size_px: { tablet: 13 } }), { registry, renderVersion: 25 })).toContain('data-own-size="true"');
  });

  it('leaves blocks without their own size and older versions unchanged', () => {
    expect(renderBlocks(prose({}), { registry, renderVersion: 25 })).not.toContain('data-own-size');
    expect(renderBlocks(prose({ font_size_px: 13 }), { registry, renderVersion: 24 })).not.toContain('data-own-size');
    expect(css(24)).toMatch(/\.s-small:not\(#\\#\)\{font-size:1rem;color:[^}]+\}/);
  });
});
