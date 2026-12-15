import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, STACKED_HERO_GAP_RENDER_VERSION } from '../index.js';

const registry = buildCoreBlockRegistry();
const V36 = STACKED_HERO_GAP_RENDER_VERSION - 1;
const V37 = STACKED_HERO_GAP_RENDER_VERSION;
const css = (type: string, renderVersion: number, data: Record<string, unknown> = {}) =>
  collectBlockAssets([{ id: 'b', type, data }], registry, { renderVersion }).css;

describe('stacked hero gap (render version 37)', () => {
  it('keeps text and image 1rem apart in a centred hero and a stacked split hero, from version 37 only', () => {
    const v37 = css('core/hero', V37);
    expect(v37).toContain('[data-block="hero"][data-layout="centered"] .block-hero-inner { gap:var(--hero-gap, 1rem); }');
    expect(v37).toMatch(/@container \(max-width: 45rem\) \{\s*\[data-block="hero"\] \.block-hero-inner \{ gap:var\(--hero-gap, 1rem\); \}/);
    expect(css('core/hero', V36)).not.toContain('gap:var(--hero-gap, 1rem)');
  });

  it('comes after the version 36 stacking rule, so it wins at the same specificity', () => {
    const v37 = css('core/hero', V37);
    expect(v37.indexOf('defaults v37')).toBeGreaterThan(v37.indexOf('defaults v36'));
  });

  it('is less than the gap between blocks (1.5rem on phones, 2rem on wide screens)', () => {
    const rem = Number(/gap:var\(--hero-gap, ([\d.]+)rem\)/.exec(css('core/hero', V37).split('defaults v37')[1]!)![1]);
    expect(rem).toBeLessThan(1.5);
  });
});
