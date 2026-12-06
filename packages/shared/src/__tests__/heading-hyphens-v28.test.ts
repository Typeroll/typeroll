import { describe, expect, it } from 'vitest';
import { defaultSiteSettings, HEADING_HYPHENS_CSS, siteThemeCss } from '../index.js';

describe('heading hyphenation (render version 28)', () => {
  it('hyphenates long words in headings from render version 28', () => {
    const css = siteThemeCss({ ...defaultSiteSettings, render_version: 28 });
    expect(css).toContain(HEADING_HYPHENS_CSS);
    expect(HEADING_HYPHENS_CSS).toContain('hyphens:auto');
    expect(HEADING_HYPHENS_CSS).toContain('hyphenate-limit-chars:10 4 4');
  });
  it('keeps zero specificity so a style can turn it off', () => {
    expect(HEADING_HYPHENS_CSS.startsWith(':where(h1,h2,h3,h4,h5,h6){')).toBe(true);
  });
  it('leaves earlier render versions unchanged', () => {
    for (const version of [1, 14, 27]) expect(siteThemeCss({ ...defaultSiteSettings, render_version: version })).not.toContain('hyphens');
  });
});
