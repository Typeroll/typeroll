import { describe, it, expect } from 'vitest';
import { contentWellCss } from '../index';

// Render version 33 (demo build findings): published layout fixes that leave
// version 32 and older unchanged.

describe('a plain section after a section that frames a full-bleed band (render version 33)', () => {
  const plain = '[data-block="section"][style*="--block-bg:;"]:not([style*="--surface"],[data-divtop="wave"],[data-divtop="curve"],[data-divtop="tilt"],[data-divbot="wave"],[data-divbot="curve"],[data-divbot="tilt"],[data-bg-media])';
  const joined = `.page-content--blocks > ${plain} + ${plain} { padding-block-start:0; }`;

  it('keeps the top padding when the previous section has no vertical padding and ends with a band', () => {
    const css = contentWellCss(33);
    expect(css).not.toContain(joined);
    expect(css).toContain(`.page-content--blocks > ${plain}:not([data-pad="none"]:has(> .block-section-inner > :nth-last-child(1 of :not(style,script)):is([data-block="hero"],[data-block="cta"],[data-block="feature_row"]:not([style$="--bg:"]),:is([data-block="container"],[data-block="semantic-container"])[data-width="full"]))) + ${plain} { padding-block-start:0; }`);
  });

  it('changes nothing else in the content well', () => {
    const before = contentWellCss(32), after = contentWellCss(33);
    expect(before).toContain(joined);
    expect(after.replace(/^.*padding-block-start:0; }$/m, '')).toBe(before.replace(joined, ''));
  });
});
