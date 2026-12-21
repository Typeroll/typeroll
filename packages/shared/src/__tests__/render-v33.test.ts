import { describe, it, expect } from 'vitest';
import { BLOCKS_RUNTIME_CSS, blockPartsProblems, blockPartStylesCss, buildCoreBlockRegistry, resolveBreakpointWidths, STANDARD_STYLES, styleDefaultRoleSurfaces, collectBlockAssets, contentWellCss, defaultSiteSettings, fieldDefaultAt, headingFamilyMaxWeight, planSiteFonts, renderBlocks, siteThemeCss } from '../index';
import type { FontPlan, FontUsage } from '../index';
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

describe('hero heading follows its heading role (render version 33)', () => {
  const registry = buildCoreBlockRegistry();
  const hero: Block = { id: 'h', type: 'core/hero', data: { heading: 'Välkommen', heading_level: 'h2' } };
  const css = (renderVersion: number) => collectBlockAssets([hero], registry, { renderVersion }).css;

  it('uses the size, weight and line height of the level, and caps it only inside a layout block', () => {
    const styles = css(33);
    expect(styles).toContain('[data-block="hero"] h1.block-hero-heading { font-size:var(--type-h1, 1.75rem); font-weight:var(--h1-weight, 700); line-height:var(--h1-leading, 1.2); }');
    expect(styles).toContain('[data-block="hero"] h2.block-hero-heading { font-size:var(--type-h2, 1.375rem); font-weight:var(--h2-weight, 700); line-height:var(--h2-leading, 1.2); }');
    expect(styles).toContain(':is(.block-columns-col, [data-block="grid"], .block-tabs-panel, [data-block="container"], [data-block="semantic-container"]) > [data-block="hero"] h2.block-hero-heading { font-size:min(var(--type-h2, 1.375rem), max(1.5rem, 9cqi)); }');
    expect(renderBlocks([hero], { registry, renderVersion: 33 })).toContain('<h2 class="block-hero-heading">Välkommen</h2>');
  });

  it('keeps the h1 size, weight 700 and the 9cqi cap before version 33', () => {
    const styles = css(32);
    expect(styles).not.toContain('h1.block-hero-heading');
    expect(styles).toContain('[data-block="hero"] .block-hero-heading { font-size:min(var(--type-h1, 1.75rem), max(1.5rem, 9cqi)); }');
  });
});

describe('post card image defaults (render version 33)', () => {
  const registry = buildCoreBlockRegistry();
  const card = (data: Record<string, unknown> = {}): Block => ({ id: 'p', type: 'core/post_card', data: { title: 'Nyhet', image: '/portrait.jpg', ...data } });
  const attrs = (html: string) => ({ fit: html.match(/data-fit="([a-z]*)"/)?.[1], aspect: html.match(/data-aspect="([a-z]*)"/)?.[1] });

  it('defaults to a landscape picture that fills its frame', () => {
    expect(attrs(renderBlocks([card()], { registry, renderVersion: 33 }))).toEqual({ fit: 'cover', aspect: 'landscape' });
  });

  it('keeps the picture whole in its own shape before version 33', () => {
    for (const version of [1, 16, 32]) expect(attrs(renderBlocks([card()], { registry, renderVersion: version }))).toEqual({ fit: 'contain', aspect: 'auto' });
  });

  it('keeps a value the card sets', () => {
    expect(attrs(renderBlocks([card({ image_fit: 'contain', image_aspect: 'portrait' })], { registry, renderVersion: 33 }))).toEqual({ fit: 'contain', aspect: 'portrait' });
  });

  it('reads the version default through fieldDefaultAt', () => {
    const schema = registry.get('core/post_card')!.schema;
    const field = (name: string) => schema.find(entry => entry.name === name)!;
    expect(field('image_fit').default).toBeUndefined();
    expect([fieldDefaultAt(field('image_fit'), 32), fieldDefaultAt(field('image_fit'), 33)]).toEqual(['contain', 'cover']);
    expect([fieldDefaultAt(field('image_aspect'), 32), fieldDefaultAt(field('image_aspect'), 33)]).toEqual(['auto', 'landscape']);
  });

  it('also applies to the cards of a list', () => {
    const list: Block = { id: 'l', type: 'core/repeater', data: { item_block: 'core/post_card', layout: 'grid', items: [{ title: 'A', image: '/a.jpg' }] } };
    expect(attrs(renderBlocks([list], { registry, renderVersion: 33 }))).toEqual({ fit: 'cover', aspect: 'landscape' });
    expect(attrs(renderBlocks([list], { registry, renderVersion: 32 }))).toEqual({ fit: 'contain', aspect: 'auto' });
  });
});

describe('header buttons in a row (render version 33)', () => {
  const registry = buildCoreBlockRegistry();
  const menu: Block = { id: 'm', type: 'core/navigation_menu', data: {}, slots: [[
    { id: 'links', type: 'core/navigation_links', data: { direction: 'row', links: [{ label: 'Tjänster', href: '/tjanster/' }] } },
    { id: 'cta', type: 'core/button', data: { label: 'Kontakta oss', href: '/kontakt/' } },
  ], []] };
  const css = (renderVersion: number) => collectBlockAssets([menu], registry, { renderVersion }).css;

  it('lays the desktop menu content out as a row with a button that keeps its width', () => {
    const styles = css(33);
    expect(styles).toContain('[data-block="navigation_menu"] > .block-menu-content { display:flex; flex-wrap:wrap; align-items:center; gap:.75rem 1.5rem; }');
    expect(styles).toContain('[data-block="navigation_menu"] > .block-menu-content > [data-block="button"] { flex:none; margin-block:0; }');
    expect(styles).toContain(':is([data-block="container"], [data-block="navigation_menu"] > .block-menu-content) > [data-block="button"]:not([data-full-width="true"]) { flex-shrink:0; }');
    // The collapsed menu still hides the row (higher specificity than the row rule).
    expect(styles).toContain('[data-block="navigation_menu"][data-collapse="1024"]:is([data-enhanced="true"],:where([data-tr-js] *):not([data-enhanced="false"])) > :is(.block-menu-content,.block-menu-mobile) { display:none; }');
  });

  it('leaves version 32 menus and buttons as they were', () => {
    const styles = css(32);
    expect(styles).not.toContain('.block-menu-content { display:flex');
    expect(styles).not.toContain('[data-block="navigation_menu"] > .block-menu-content) > [data-block="button"]');
  });
});

describe('no synthesized bold in headings (render version 33)', () => {
  const rule = ':where(h1,h2,h3,h4,h5,h6){font-synthesis-weight:none}';
  const usage = (heading: number[]): FontUsage => ({ heading: { weights: heading, italic: [] }, body: { weights: [400], italic: [] }, mono: { weights: [], italic: [] }, display: { weights: [], italic: [] }, accent: { weights: [], italic: [] } });
  const plan = (heading: string, weights = [700]): FontPlan => planSiteFonts({ ...defaultSiteSettings.fonts, heading, body: 'Inter' }, usage(weights), { renderVersion: 33 });
  const theme = (font_plan: FontPlan, render_version: number) => siteThemeCss({ ...defaultSiteSettings, fonts: { ...defaultSiteSettings.fonts, heading: font_plan.families[0]?.family }, font_plan, render_version });

  it('turns it off when the heading family has no face of 600 or more', () => {
    const single = plan('Abril Fatface');
    expect(headingFamilyMaxWeight(single)).toBe(400);
    expect(theme(single, 33)).toContain(rule);
  });

  it('keeps it when the family has a bold, also one the usage did not ask for', () => {
    expect(theme(plan('Inter'), 33)).not.toContain(rule);
    expect(theme(plan('Playfair Display', [400]), 33)).not.toContain(rule);
  });

  it('keeps it when the weights are unknown', () => {
    expect(headingFamilyMaxWeight(plan('Not In Catalog'))).toBeUndefined();
    expect(headingFamilyMaxWeight(planSiteFonts({ ...defaultSiteSettings.fonts, heading: 'Brand', services: [{ provider: 'adobe', kit: 'abcde12', families: ['Brand'] }] }, usage([700]), { renderVersion: 33 }))).toBeUndefined();
    expect(siteThemeCss({ ...defaultSiteSettings, render_version: 33 })).not.toContain(rule);
  });

  it('leaves version 32 unchanged', () => {
    expect(theme(plan('Abril Fatface'), 32)).not.toContain('font-synthesis');
  });
});

describe('block buttons take the site button styles by default (render version 33)', () => {
  const registry = buildCoreBlockRegistry();
  const breakpoints = resolveBreakpointWidths();
  const button = STANDARD_STYLES.find(style => style.role === 'button')!;
  const secondary = STANDARD_STYLES.find(style => style.role === 'button_secondary')!;
  const blocks: Block[] = [
    { id: 'h', type: 'core/hero', data: { heading: 'Hej', primary_label: 'Boka', primary_url: '/boka/', secondary_label: 'Läs mer', secondary_url: '/om/' } },
    { id: 'c', type: 'core/cta', data: { heading: 'Hej', primary_label: 'Boka', primary_url: '/boka/' } },
  ];
  const css = (styles: unknown[], renderVersion: number, types = ['core/hero', 'core/cta', 'core/feature_row', 'core/media_card', 'core/button']) => blockPartStylesCss(blocks, registry, types, { styles, breakpoints, renderVersion });
  const scoped = (block: string, part: string, selector: string, when = '') => `:where([data-block="${block}"]${when}:not([data-part-${part}]) ${selector}):not([class^="s-"],[class*=" s-"]):not(#\\#)`;

  it('styles hero, feature row and media card buttons and primary and secondary Button blocks', () => {
    const out = css([button, secondary], 33);
    for (const [block, part, selector] of [['hero', 'primary_button', '.block-btn-primary'], ['feature_row', 'primary_button', '.block-btn-primary'], ['media_card', 'button', '.block-mediacard-button']]) {
      expect(out).toContain(`${scoped(block, part, selector)}{`);
    }
    expect(out).toContain(`${scoped('hero', 'secondary_button', '.block-btn-secondary')}{box-shadow:none}`);
    expect(out).toContain(`${scoped('media_card', 'secondary_button', '.block-mediacard-secondary')}{`);
    expect(out).toContain(`${scoped('button', 'link', '.block-button-link', '[data-variant="primary"]')}{`);
    expect(out).toContain(`${scoped('button', 'link', '.block-button-link', '[data-variant="secondary"]')}{`);
    expect(out).not.toContain('data-variant="ghost"');
    expect(out).not.toContain('[data-block="cta"]');
  });

  it('uses the first style of each role and nothing without one', () => {
    const later = { ...button, id: 'button-2', base: { ...button.base, background: 'accent' } };
    const out = css([button, later], 33);
    const rule = out.split('\n').find(line => line.startsWith(`${scoped('hero', 'primary_button', '.block-btn-primary')}{`));
    expect(rule).toContain('background-color:var(--color-primary)');
    expect(out).not.toContain('var(--color-accent)');
    expect(css([{ ...STANDARD_STYLES.find(style => style.role === 'lead')! }], 33)).toBe('');
  });

  it('gives way to a site-wide part style, an instance choice and a style class', () => {
    const part = { ...button, id: 'hero-button', role: undefined, parts: ['core/hero.primary_button'] };
    const out = css([button, part], 33);
    expect(out).not.toContain(`${scoped('hero', 'primary_button', '.block-btn-primary')}{`);
    expect(out).toContain(`${scoped('hero', 'primary_button', '.block-btn-primary')}:not(#\\#){`);
    expect(out).toContain(`${scoped('feature_row', 'primary_button', '.block-btn-primary')}{`);
    // The scope leaves out an instance's own choice and any element with a style class.
    expect(out).toContain(':not([data-part-primary_button]) .block-btn-primary):not([class^="s-"],[class*=" s-"])');
  });

  it('keeps a full-image hero secondary button light', () => {
    const hero = collectBlockAssets([blocks[0]], registry, { renderVersion: 33 }).css;
    expect(hero).toContain('.block-btn-secondary:not([class^="s-"],[class*=" s-"]):not(#\\#) { color: inherit; border-color: currentColor; }');
    expect(collectBlockAssets([blocks[0]], registry, { renderVersion: 32 }).css).not.toContain('border-color: currentColor');
  });

  it('measures the default styles on the buttons they reach', () => {
    const library = [button, secondary];
    const labels = (style: typeof button, version: number) => styleDefaultRoleSurfaces(style, library, registry, version).map(surface => surface.label);
    expect(labels(button, 33)).toEqual(expect.arrayContaining(['core/hero.primary_button', 'core/media_card.button', 'core/button.link[data-variant="primary"]']));
    expect(labels(secondary, 33)).toEqual(expect.arrayContaining(['core/hero.secondary_button', 'core/button.link[data-variant="secondary"]']));
    expect(styleDefaultRoleSurfaces(secondary, library, registry, 33).find(surface => surface.label === 'core/button.link[data-variant="secondary"]')?.background).toBe('background');
    expect(labels(button, 33)).not.toContain('core/cta.primary_button');
    expect(labels(button, 32)).toEqual([]);
    expect(labels({ ...button, id: 'other' }, 33)).toEqual([]);
  });

  it('validates default_role on a block type', () => {
    const part = { name: 'cta', label: 'CTA', selector: '.cta', target: 'button' };
    expect(blockPartsProblems([{ ...part, default_role: 'button' }], [])).toEqual([]);
    expect(blockPartsProblems([{ ...part, default_role: [{ role: 'button_secondary', when: '[data-variant="secondary"]', background: 'background' }] }], [])).toEqual([]);
    expect(blockPartsProblems([{ ...part, default_role: 'lead' }], []).map(([path]) => path)).toEqual(['/parts/0/default_role']);
    expect(blockPartsProblems([{ ...part, default_role: [{ role: 'button', when: '.x' }] }], []).map(([path]) => path)).toEqual(['/parts/0/default_role/0/when']);
  });

  it('adds nothing before version 33', () => {
    expect(css([button, secondary], 32)).toBe('');
  });
});
