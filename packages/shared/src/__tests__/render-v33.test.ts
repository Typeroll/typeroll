import { describe, it, expect } from 'vitest';
import { BLOCKS_RUNTIME_CSS, buildCoreBlockRegistry, collectBlockAssets, contentWellCss } from '../index';
import type { Block } from '../index';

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

describe('paragraph spacing in component text (render version 33)', () => {
  const registry = buildCoreBlockRegistry();
  const row: Block = { id: 'r', type: 'core/feature_row', data: { heading: 'Rows', text: '<p>One</p><p>Two</p>', image: '/a.jpg' } };
  const rule = ':is(.block-frow-text, .block-hero-sub, .block-cta-sub, .block-mediacard-text, .block-iconbox-text, .block-team-bio, .block-step-text, .block-testimonial-quote) > :is(p,ul,ol,blockquote) + :is(p,ul,ol,blockquote) { margin-block-start: var(--page-body-paragraph-spacing, 1em); }';

  it('spaces paragraphs and lists with the page paragraph spacing, else 1em', () => {
    expect(collectBlockAssets([row], registry, { renderVersion: 33 }).css).toContain(rule);
  });

  it('leaves version 32 without the rule', () => {
    const before = collectBlockAssets([row], registry, { renderVersion: 32 }).css;
    expect(before).not.toContain('margin-block-start: var(--page-body-paragraph-spacing, 1em)');
    expect(before).toContain(BLOCKS_RUNTIME_CSS.replace('.tr-pager .tr-pager-gap { opacity: 0.5; padding: 0 0.2rem; }', '.tr-pager .tr-pager-gap { padding: 0 0.2rem; }'));
  });
});
