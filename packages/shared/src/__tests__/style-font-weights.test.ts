import { describe, it, expect } from 'vitest';
import { STANDARD_STYLES, styleFontWeightGaps, styleFontWeightWarnings, withAvailableWeights } from '../index';

// Weights a style sets that its font family does not have: reported, and
// set to the weight browsers show when the standard styles are added.
describe('style weights and the site fonts', () => {
  const h1 = STANDARD_STYLES.find(style => style.role === 'h1')!;
  const single = { heading: 'Abril Fatface', body: 'Inter' };

  it('reports a heading weight a single-weight heading font lacks', () => {
    expect(styleFontWeightGaps(h1, single)).toEqual([expect.objectContaining({ where: 'base', role: 'heading', family: 'Abril Fatface', weight: h1.base.weight, available: [400], nearest: 400 })]);
    expect(styleFontWeightWarnings(h1, single)[0]).toContain('weight 700 is not available in Abril Fatface');
  });

  it('accepts weights inside a variable range and ignores families it does not know', () => {
    expect(styleFontWeightGaps(h1, { heading: 'Inter', body: 'Inter' })).toEqual([]);
    expect(styleFontWeightGaps(h1, { heading: 'Brand Display', body: 'Inter' })).toEqual([]);
    expect(styleFontWeightGaps(h1, { heading: 'Abril Fatface', body: 'Inter', services: [{ provider: 'adobe', kit: 'abcde12', families: ['Abril Fatface'] }] })).toEqual([]);
  });

  it('follows the style font, including a font set at a breakpoint', () => {
    const lead = { name: 'Lead', role: 'lead' as const, base: { weight: 700 }, at: { desktop: { font: 'heading' as const, weight: 600 } } };
    expect(styleFontWeightGaps(lead, single).map(gap => [gap.where, gap.role])).toEqual([['desktop', 'heading']]);
  });

  it('sets a missing weight to the one browsers show', () => {
    const { style, gaps } = withAvailableWeights(h1, single);
    expect(style.base.weight).toBe(400);
    expect(gaps).toHaveLength(1);
    expect(withAvailableWeights(h1, { heading: 'Inter', body: 'Inter' }).style).toBe(h1);
  });
});
