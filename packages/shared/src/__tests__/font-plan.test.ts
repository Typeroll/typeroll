import { describe, expect, it } from 'vitest';
import {
  buildCoreBlockRegistry, collectFontUsage, CSS_FONT_USAGE_RENDER_VERSION, fontFallbackFacesCss, fontRoleFamilies, fontSampleText, fontServiceProvider,
  fontServiceStylesheet, googleFontsCssUrl, matchFontWeight, planSiteFonts, searchFontCatalog, serviceStylesheetFamilies,
  siteFontsErrors, siteThemeCss, defaultSiteSettings, webFontFamilies, webfontFallbackCss, validateSiteStyle, siteStylesCss, resolveBreakpointWidths,
  type FontPlan, type FontUsage, type SiteStyle, type Block,
} from '../index.js';

const registry = buildCoreBlockRegistry();
const none = { weights: [], italic: [] };
const usage = (partial: Partial<FontUsage>): FontUsage => ({ heading: none, body: { weights: [400], italic: [] }, mono: none, display: none, accent: none, ...partial });

describe('collectFontUsage', () => {
  it('needs body 400 and bold headings for a site without styles or blocks', () => {
    expect(collectFontUsage({})).toEqual(usage({ heading: { weights: [700], italic: [] } }));
  });

  it('reads styles, block weights, block defaults and rich text', () => {
    const styles = [
      ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(role => ({ id: role, name: role, role, targets: [], base: { weight: role === 'h1' ? 800 : 600 } })),
      { id: 'eyebrow', name: 'Eyebrow', role: 'eyebrow', targets: ['text'], base: { font: 'accent', weight: 500, italic: true }, at: { desktop: { weight: 600 } } },
    ] as SiteStyle[];
    const blocks: Block[] = [
      { id: 'a', type: 'core/prose', data: { html: '<p>Hello <strong>bold</strong> and <em>italic</em></p>', font_weight: { mobile: '500', desktop: 'inherit' } } },
      { id: 'b', type: 'core/rich_heading', data: { html: 'Title' } },
      { id: 'c', type: 'core/container', data: {}, children: [{ id: 'd', type: 'core/prose', data: { font: 'display', html: '<p>x</p>' }, responsive: { desktop: { data_overrides: { font_weight: '300' } } } }] },
    ];
    const result = collectFontUsage({ styles, blocks, blockTypes: registry });
    // Every heading element has a weight, so 700 is not added for them; rich_heading defaults to 600.
    expect(result.heading.weights).toEqual([600, 800]);
    expect(result.body).toEqual({ weights: [400, 500, 700], italic: [400, 700] });
    expect(result.accent).toEqual({ weights: [500, 600], italic: [500, 600] });
    // 300 only on desktop: other widths draw the display text at the regular weight.
    expect(result.display.weights).toEqual([300, 400]);
  });

  it('keeps the regular weight for text set in another role\'s font', () => {
    // Tab labels in the heading font inherit 400; without it they draw at the nearest planned weight.
    const blocks: Block[] = [{ id: 't', type: 'core/tabs', data: { font: 'heading' } }];
    const styles = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(role => ({ id: role, name: role, role, targets: [], base: { weight: 500 } })) as SiteStyle[];
    expect(collectFontUsage({ blocks, styles, blockTypes: registry }).heading.weights).toEqual([400, 500]);
  });

  it('counts headings inside rich text and blocks in slots', () => {
    const blocks: Block[] = [{ id: 'cols', type: 'core/columns', data: {}, slots: [[{ id: 'p', type: 'core/prose', data: { html: '<h3>Sub</h3>' } }]] }];
    expect(collectFontUsage({ blocks, styles: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(role => ({ id: role, name: role, role, targets: [], base: { weight: 500 } })) as SiteStyle[] }).heading.weights).toEqual([500, 700]);
  });
});

describe('collectFontUsage: weights written in CSS (render version 17)', () => {
  const v = CSS_FONT_USAGE_RENDER_VERSION;
  const fromCss = (css: string, renderVersion = v) => collectFontUsage({ css: [css], renderVersion });

  it('counts an unscoped rule for both body and heading', () => {
    const result = fromCss('.nav a { font-weight: 600 }');
    expect(result.body.weights).toEqual([400, 600]);
    expect(result.heading.weights).toEqual([600, 700]);
  });

  it('counts a heading selector for the heading only', () => {
    const result = fromCss('h2{font-weight:500}');
    expect(result.heading.weights).toEqual([500, 700]);
    expect(result.body.weights).toEqual([400]);
    // A sibling of a heading is not inside it.
    expect(fromCss('h2 + p{font-weight:300}').body.weights).toEqual([300, 400]);
    // A class named like a heading is not a heading element.
    expect(fromCss('.h2{font-weight:300}').body.weights).toEqual([300, 400]);
  });

  it('follows the font variable a rule names', () => {
    const result = fromCss('.nav{font-family:var(--font-heading);font-weight:600}');
    expect(result.heading.weights).toEqual([600, 700]);
    expect(result.body.weights).toEqual([400]);
    expect(fromCss('.tag{font-family:var(--font-accent, serif);font-weight:300}').accent.weights).toEqual([300]);
  });

  it('reads the font shorthand', () => {
    const result = fromCss('.quote{font:italic 600 1rem/1.2 var(--font-body)}');
    expect(result.body).toEqual({ weights: [400, 600], italic: [600] });
    expect(result.heading).toEqual({ weights: [700], italic: [] });
    // Without a weight the shorthand resets it to normal; a variable cannot be read.
    expect(fromCss('.a{font:1rem/1.5 var(--font-heading)}').heading.weights).toEqual([400, 700]);
    expect(fromCss('.a{font:var(--brand-font)}')).toEqual(collectFontUsage({}));
    expect(fromCss('.a{font:small-caps bold 1rem var(--font-body)}').body.weights).toEqual([400, 700]);
  });

  it('counts italics at the rule\'s weight, or the role\'s regular weight', () => {
    const result = fromCss('em.lead{font-style:italic;font-weight:300} blockquote{font-style:oblique}');
    expect(result.body.italic).toEqual([300, 400]);
    expect(result.heading.italic).toEqual([300, 700]);
  });

  it('counts <style> elements and style attributes in block data', () => {
    const blocks: Block[] = [
      { id: 'h', type: 'core/html', data: { html: '<style>.cta{font-weight:700} h3{font-weight:300}</style><p style="font-weight:800">Hi</p>' } },
      { id: 'e', type: 'core/prose', data: { font: 'accent', html: '<p style=\'font-weight: 200\'>x</p>' } },
      { id: 'i', type: 'core/prose', data: { html: '<p>x</p>' }, style_overrides: { custom_css: '@media (min-width: 600px) { .x { font-weight: 900 } }' } },
    ];
    const result = collectFontUsage({ blocks, blockTypes: registry, renderVersion: v });
    expect(result.body.weights).toEqual([400, 700, 800, 900]);
    expect(result.heading.weights).toEqual([300, 700, 900]);
    expect(result.accent.weights).toEqual([200, 400]);
  });

  it('ignores variables, relative weights, comments, @font-face and other properties', () => {
    const css = `
      /* .old { font-weight: 300 } */
      .a { font-weight: var(--w); }
      .b { font-weight: bolder; }
      .c { font-weight: lighter !important; }
      @font-face { font-family: 'Brand'; font-weight: 100 900; src: url(a.woff2); }
      @keyframes pulse { from { font-weight: 200 } }
      :root { --w: 300; }
      .d { font-variation-settings: 'wght' 300; }`;
    expect(fromCss(css)).toEqual(collectFontUsage({}));
  });

  it('maps keywords and rounds weights between the hundreds', () => {
    const result = fromCss('.a{font-weight:bold}.b{font-weight:normal}.c{font-weight:520 !important}.d{font-weight:1000}');
    expect(result.body.weights).toEqual([400, 500, 700, 900]);
  });

  it('reads nested rules and grouping at-rules', () => {
    const result = fromCss('@supports (display:grid) { .card { color: red; h2 { font-weight: 200 } & .meta { font-weight: 300 } } }');
    expect(result.heading.weights).toEqual([200, 300, 700]);
    expect(result.body.weights).toEqual([300, 400]);
  });

  it('leaves usage unchanged before render version 17', () => {
    const blocks: Block[] = [{ id: 'h', type: 'core/html', data: { html: '<style>.cta{font-weight:600}</style><p style="font-weight:800">Hi</p>' } }];
    const input = { css: ['.nav a { font-weight: 600 }', 'h2{font-style:italic}'], blocks, blockTypes: registry };
    expect(collectFontUsage({ ...input, renderVersion: 16 })).toEqual(collectFontUsage({ blocks, blockTypes: registry }));
    expect(collectFontUsage(input)).toEqual(collectFontUsage({ blocks, blockTypes: registry }));
    expect(collectFontUsage({ ...input, renderVersion: v }).body.weights).toEqual([400, 600, 800]);
  });

  it('plans a variable Google family over the weights in the site\'s CSS', () => {
    const css = ['.nav a{font-weight:600}', 'h1{font-family:var(--font-heading);font-weight:800}'];
    const fonts = { heading: 'Outfit', body: 'Inter' };
    const plan = planSiteFonts(fonts, collectFontUsage({ css, renderVersion: v }), { renderVersion: v });
    expect(plan.families.find(family => family.family === 'Outfit')).toMatchObject({ weights: [600, 700, 800], variable: { weights: [600, 800] } });
    expect(plan.families.find(family => family.family === 'Inter')).toMatchObject({ weights: [400, 600], variable: { weights: [400, 600] } });
    // Version 16 keeps today's plan for the same CSS.
    const v16 = planSiteFonts(fonts, collectFontUsage({ css, renderVersion: 16 }), { renderVersion: 16 });
    expect(v16.families.find(family => family.family === 'Outfit')).toMatchObject({ weights: [700] });
    expect(v16.families.find(family => family.family === 'Outfit')?.variable).toBeUndefined();
  });

  // Found on autopilot.se: a FAQ marker drawn at 400 by CSS in a site block type's template.
  it("counts CSS in a site block type's template and styles, once, at the site's render version", () => {
    const layout = {
      origin: 'user' as const, schema: [],
      template: '<article><style>.faq summary::after{content:"+";font-weight:400} .faq summary{font-family:var(--font-heading);font-weight:700}</style>{{children}}</article>',
      styles: '.faq .lead{font-weight:300}',
      render_versions: [{ from: 18, styles: '.faq .lead{font-weight:800}' }],
    };
    const blockTypes = new Map([['user/layout', layout]]);
    const blocks = [{ id: 'a', type: 'user/layout', data: {} }, { id: 'b', type: 'user/layout', data: {} }];
    const usage = collectFontUsage({ blocks, blockTypes, renderVersion: v });
    expect(usage.heading.weights).toEqual([300, 400, 700]);
    expect(usage.body.weights).toEqual([300, 400]);
    // Version 16 does not read block type CSS.
    expect(collectFontUsage({ blocks, blockTypes, renderVersion: 16 }).heading.weights).toEqual([700]);
  });

  it('leaves core block type CSS to their schema defaults', () => {
    const blockTypes = new Map([['core/x', { origin: 'core' as const, schema: [], styles: '.x{font-weight:300}' }]]);
    expect(collectFontUsage({ blocks: [{ id: 'a', type: 'core/x', data: {} }], blockTypes, renderVersion: v }).body.weights).toEqual([400]);
  });

  it('ignores a type that is not used on the site', () => {
    const blockTypes = new Map([['user/unused', { origin: 'user' as const, schema: [], styles: '.x{font-weight:300}' }]]);
    expect(collectFontUsage({ blocks: [], blockTypes, renderVersion: v }).body.weights).toEqual([400]);
  });
});

describe('matchFontWeight', () => {
  it('follows CSS font matching', () => {
    expect(matchFontWeight(600, [400, 700])).toBe(700);
    expect(matchFontWeight(500, [400, 700])).toBe(400);
    expect(matchFontWeight(400, [300, 500, 700])).toBe(500);
    expect(matchFontWeight(300, [400, 700])).toBe(400);
    expect(matchFontWeight(800, [400, 700])).toBe(700);
    expect(matchFontWeight(200, [100, 400])).toBe(100);
    expect(matchFontWeight(400, [])).toBeUndefined();
  });
});

describe('planSiteFonts', () => {
  it('keeps the fixed 400–700 request before render version 15', () => {
    const fonts = { heading: 'Playfair Display', body: 'Inter', mono: 'JetBrains Mono', display: 'Lato' };
    const plan = planSiteFonts(fonts, usage({}), { renderVersion: 14 });
    expect(plan.google_css_url).toBe(googleFontsCssUrl(webFontFamilies('Playfair Display', 'Inter', 'JetBrains Mono')));
    expect(plan.families.map(family => family.family)).toEqual(['Playfair Display', 'Inter', 'JetBrains Mono']);
  });

  it('loads a variable family as one range and a static family by weight', () => {
    const plan = planSiteFonts({ heading: 'Lato', body: 'Inter' }, usage({ heading: { weights: [600, 800], italic: [] }, body: { weights: [400, 700], italic: [400] } }), { renderVersion: 15 });
    expect(plan.families).toEqual([
      { family: 'Lato', roles: ['heading', 'display'], source: 'google', category: 'sans', weights: [700, 900], italic: [] },
      { family: 'Inter', roles: ['body', 'accent'], source: 'google', category: 'sans', weights: [400, 700], italic: [400], variable: { weights: [400, 700] } },
    ]);
    expect(plan.google_css_url).toBe('https://fonts.googleapis.com/css2?family=Lato:wght@700;900&family=Inter:ital,wght@0,400..700;1,400&display=swap');
  });

  it('gives display and accent their own family when set, with the usage of their role', () => {
    const plan = planSiteFonts({ heading: 'Inter', body: 'Inter', display: 'Playfair Display', accent: 'inter' }, usage({ heading: { weights: [700], italic: [] }, display: { weights: [900], italic: [900] } }), { renderVersion: 15 });
    expect(plan.families.map(family => [family.family, family.roles, family.weights, family.italic])).toEqual([
      ['Inter', ['heading', 'body', 'accent'], [400, 700], []],
      ['Playfair Display', ['display'], [900], [900]],
    ]);
  });

  it('adds weights to load and normalises catalog names', () => {
    const plan = planSiteFonts({ heading: 'roboto', body: 'roboto', load: { body: { weights: [300] } } }, usage({}), { renderVersion: 15 });
    expect(plan.families[0]).toMatchObject({ family: 'Roboto', weights: [300, 400], variable: { weights: [300, 400] } });
  });

  it('keeps the legacy request for a family outside the catalog', () => {
    const plan = planSiteFonts({ heading: 'Some Brand Sans', body: 'system' }, usage({ heading: { weights: [700], italic: [] } }), { renderVersion: 15 });
    expect(plan.google_css_url).toBe('https://fonts.googleapis.com/css2?family=Some%20Brand%20Sans:wght@400;500;600;700&display=swap');
  });

  it('publishes the library files covering the weights in use', () => {
    const library = [
      { id: 'r', family: 'Brand', weight: 400, style: 'normal' as const },
      { id: 'b', family: 'Brand', weight: 700, style: 'normal' as const },
      { id: 'k', family: 'Brand', weight: 900, style: 'normal' as const },
      { id: 'i', family: 'Brand', weight: 400, style: 'italic' as const },
      { id: 'v', family: 'Brand Variable', weight: [100, 900] as [number, number], style: 'normal' as const, category: 'serif' as const },
    ];
    const plan = planSiteFonts({ heading: 'Brand Variable', body: 'Brand' }, usage({ heading: { weights: [600, 800], italic: [] }, body: { weights: [400, 600], italic: [] } }), { renderVersion: 15, library });
    expect(plan.families).toEqual([
      { family: 'Brand Variable', roles: ['heading', 'display'], source: 'upload', category: 'serif', files: ['v'], weights: [100, 900], italic: [] },
      { family: 'Brand', roles: ['body', 'accent'], source: 'upload', files: ['r', 'b'], weights: [400, 700], italic: [] },
    ]);
    expect(plan.google_css_url).toBeNull();
    // Before version 15 every file of the family is published, and Google is not asked for it.
    const legacy = planSiteFonts({ heading: 'Inter', body: 'Brand' }, usage({}), { renderVersion: 14, library });
    expect(legacy.families.find(family => family.family === 'Brand')?.files).toEqual(['r', 'b', 'k', 'i']);
    expect(legacy.google_css_url).toBe(googleFontsCssUrl(['Inter']));
  });

  it('leaves service families to their stylesheet', () => {
    const services = [{ provider: 'adobe' as const, kit: 'abc1234', families: ['proxima-nova'] }, { provider: 'bunny' as const, url: 'https://fonts.bunny.net/css?family=inter:400', families: ['Inter'] }];
    const plan = planSiteFonts({ heading: 'proxima-nova', body: 'Lato', services }, usage({}), { renderVersion: 15 });
    expect(plan.families[0]).toMatchObject({ family: 'proxima-nova', source: 'service' });
    expect(plan.service_stylesheets).toEqual(['https://use.typekit.net/abc1234.css', 'https://fonts.bunny.net/css?family=inter:400']);
    expect(plan.google_css_url).toBe('https://fonts.googleapis.com/css2?family=Lato:wght@400&display=swap');
    expect(planSiteFonts({ heading: 'proxima-nova', body: 'Lato', services }, usage({}), { renderVersion: 14 }).google_css_url).toBe(googleFontsCssUrl(['Lato']));
  });
});

describe('font settings', () => {
  it('validates roles, load and services', () => {
    expect(siteFontsErrors({ heading: 'Inter', body: 'Inter', display: 'Playfair Display', load: { body: { weights: [300], italic: [400] } }, services: [{ provider: 'adobe', kit: 'abc1234', families: ['proxima-nova'] }] })).toEqual([]);
    expect(siteFontsErrors({ display: "x'; }<script>" })).toEqual(['fonts.display must be a font family name (letters, digits, spaces; at most 80 characters)']);
    expect(siteFontsErrors({ load: { serif: {}, body: { weights: [450] } } })).toEqual(['fonts.load.serif is not a font role (heading, body, mono, display, accent)', 'fonts.load.body.weights must list weights 100–900 in steps of 100']);
    expect(siteFontsErrors({ services: [{ provider: 'bunny', url: 'https://evil.example/css', families: [] }, { provider: 'adobe', kit: 'A!', families: ['x'] }] })).toEqual([
      'fonts.services[0].url must be a https://fonts.bunny.net/css stylesheet URL',
      'fonts.services[1].kit must be an Adobe Fonts web project ID (5–12 lowercase letters and digits)',
    ]);
    expect(siteFontsErrors({ display: null, accent: null })).toEqual([]);
  });

  it('recognises service stylesheets and their families', () => {
    expect(fontServiceProvider('https://fonts.bunny.net/css2?family=inter:wght@400')).toBe('bunny');
    expect(fontServiceProvider('https://api.fontshare.com/v2/css?f[]=satoshi@400&display=swap')).toBe('fontshare');
    expect(fontServiceProvider('http://fonts.bunny.net/css')).toBeNull();
    expect(fontServiceStylesheet({ provider: 'adobe', kit: 'xyz9876', families: [] })).toBe('https://use.typekit.net/xyz9876.css');
    expect(serviceStylesheetFamilies('@font-face{font-family:"proxima-nova";src:url(x)}@font-face{font-family:Satoshi-Variable;font-weight:300 900}@font-face{font-family:"proxima-nova"}')).toEqual(['proxima-nova', 'Satoshi-Variable']);
  });

  it('falls back display to heading and accent to body', () => {
    expect(fontRoleFamilies({ heading: 'Lato', body: 'Inter' })).toEqual({ heading: 'Lato', body: 'Inter', mono: undefined, display: 'Lato', accent: 'Inter' });
    expect(fontRoleFamilies(undefined).heading).toBe('Inter');
  });

  it('lets styles choose display and accent', () => {
    const style = { id: 'hero', name: 'Hero', targets: ['heading'], base: { font: 'display' } } as SiteStyle;
    expect(validateSiteStyle(style).errors).toEqual([]);
    expect(siteStylesCss([style], { breakpoints: resolveBreakpointWidths(undefined), colors: {}, renderVersion: 15 })).toContain("var(--font-display, var(--font-heading))");
  });
});

describe('searchFontCatalog', () => {
  it('ranks exact names, then prefixes, then words, then substrings', () => {
    expect(searchFontCatalog({ query: 'inter' })[0].family).toBe('Inter');
    expect(searchFontCatalog({ query: 'display' }).every(font => /display/i.test(font.family))).toBe(true);
    expect(searchFontCatalog({ query: 'zz-no-such-font' })).toEqual([]);
  });

  it('filters by category, variable axes, italics and extended Latin', () => {
    const serif = searchFontCatalog({ category: 'serif', variable: true, italic: true, latin_ext: true, limit: 500 });
    expect(serif.length).toBeGreaterThan(5);
    expect(serif.every(font => font.category === 'serif' && font.variable && font.italic?.length && font.latin_ext)).toBe(true);
    expect(searchFontCatalog({ limit: 3 })).toHaveLength(3);
  });

  it('writes previews in the site language', () => {
    expect(fontSampleText('sv').body).toMatch(/åäö/);
    expect(fontSampleText('en-GB').heading).toMatch(/quick brown fox/);
    expect(fontSampleText('xx').heading).toBe(fontSampleText('en').heading);
  });

  it('shows å, ä and ö in the English and fallback previews too, so Swedish glyph support is visible', () => {
    for (const language of ['en', 'sv', 'xx', undefined]) expect(fontSampleText(language).body).toMatch(/ÅÄÖ åäö/);
  });
});

describe('font CSS', () => {
  const plan: FontPlan = {
    render_version: 15, google_css_url: null, service_stylesheets: [],
    families: [{ family: 'Lato', roles: ['heading'], source: 'google', weights: [700], italic: [], fallback: { local: ['Arial', 'ArialMT'], size_adjust: 97.4, ascent: 102.6, descent: 22.15, line_gap: 0 } }],
  };

  it('defines the display and accent roles from render version 15 only', () => {
    const v14 = siteThemeCss({ ...defaultSiteSettings, render_version: 14 });
    expect(v14).not.toMatch(/--font-display|data-font="display"/);
    const v15 = siteThemeCss({ ...defaultSiteSettings, render_version: 15 });
    expect(v15).toContain('--font-display:var(--font-heading);');
    expect(v15).toContain('--font-accent:var(--font-body);');
    expect(v15).toContain('[data-font="display"]{font-family:var(--font-display)}');
    const chosen = siteThemeCss({ ...defaultSiteSettings, fonts: { ...defaultSiteSettings.fonts, display: 'Playfair Display' }, render_version: 15 });
    expect(chosen).toContain("--font-display:'Playfair Display', 'tr-fallback'");
  });

  it('puts a family’s own fallback face before the generic one', () => {
    const settings = { ...defaultSiteSettings, fonts: { ...defaultSiteSettings.fonts, heading: 'Lato' }, render_version: 15, font_plan: plan };
    expect(siteThemeCss(settings)).toContain("--font-heading:'Lato', 'Lato fallback', 'tr-fallback'");
    expect(siteThemeCss({ ...settings, render_version: 14 })).toContain("--font-heading:'Lato', 'tr-fallback'");
    expect(fontFallbackFacesCss(plan)).toBe("@font-face{font-family:'Lato fallback';src:local('Arial'),local('ArialMT');size-adjust:97.4%;ascent-override:102.6%;descent-override:22.15%;line-gap-override:0%}");
    expect(webfontFallbackCss(15, plan)).toBe(webfontFallbackCss(14) + fontFallbackFacesCss(plan));
    expect(webfontFallbackCss(14, plan)).toBe(webfontFallbackCss(14));
    // Unlayered: from 14 it must declare faces only, or it would beat every layered font rule.
    expect(webfontFallbackCss(14)).not.toMatch(/(^|})\s*(body|h[1-6])\b/);
    expect(webfontFallbackCss(14).match(/@font-face/g)).toHaveLength(2);
    expect(webfontFallbackCss(13)).toContain('h1,h2,h3,h4,h5,h6{font-family:var(--font-heading)');
  });
});

describe('condensed faces', () => {
  it('marks the condensed families of the catalog and nothing else', async () => {
    const { FONT_CATALOG, catalogFont } = await import('../index.js');
    const condensed = FONT_CATALOG.filter(font => font.condensed).map(font => font.family);
    for (const family of ['Oswald', 'Bebas Neue', 'Roboto Condensed', 'Barlow Condensed', 'PT Sans Narrow', 'Archivo Narrow', 'Fjalla One', 'Anton', 'League Gothic', 'Teko'])
      expect(condensed).toContain(family);
    for (const family of ['Inter', 'Roboto', 'Barlow', 'Open Sans', 'Lora']) expect(catalogFont(family)?.condensed).toBeUndefined();
  });

  it('tells a condensed family by the catalog, the uploaded files\' width class or the name', async () => {
    const { isCondensedFamily, isCondensedWidthClass } = await import('../index.js');
    expect([1, 4, 5, 9, undefined, 4.5].map(isCondensedWidthClass)).toEqual([true, true, false, false, false, false]);
    expect(isCondensedFamily('oswald')).toBe(true);
    expect(isCondensedFamily('Brand Narrow')).toBe(true);
    expect(isCondensedFamily('Inter')).toBe(false);
    expect(isCondensedFamily('Brand Sans', [{ family: 'Brand Sans', width_class: 3 }])).toBe(true);
    expect(isCondensedFamily('Brand Sans', [{ family: 'Brand Sans', width_class: 5 }])).toBe(false);
    expect(isCondensedFamily(null)).toBe(false);
  });

  it('warns about a condensed body font only', async () => {
    const { condensedBodyFontWarning } = await import('../index.js');
    expect(condensedBodyFontWarning({ body: 'Oswald' })).toMatch(/^fonts\.body "Oswald" is a condensed \(narrow\) face\./);
    expect(condensedBodyFontWarning({ body: 'Inter' })).toBeNull();
    expect(condensedBodyFontWarning({ body: 'Brand Sans' }, [{ family: 'Brand Sans', condensed: true }])).toContain('Brand Sans');
    expect(condensedBodyFontWarning(undefined)).toBeNull();
  });
});
