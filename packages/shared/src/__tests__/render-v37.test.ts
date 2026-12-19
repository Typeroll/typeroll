import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, buildMediaLookup, collectBlockAssets, EMBED_FALLBACK_RENDER_VERSION, LOGO_VARIANTS_RENDER_VERSION, SITE_LOGO_HEIGHT_ATTRIBUTE, SITE_LOGO_VARIANTS_ATTRIBUTE, transformBodyForSeo, embedReservedHeight, renderBlocks, extractSharedStylesheets, isShareableCss, SHARED_STYLESHEET_PATH, SHARED_STYLESHEETS_RENDER_VERSION, sharedStylesheetPath, STACKED_HERO_GAP_RENDER_VERSION, usesSharedStylesheets } from '../index.js';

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

describe('shared stylesheets (render version 37)', () => {
  const sha256 = (css: string) => createHash('sha256').update(css, 'utf8').digest('hex');

  it('applies from version 37 only', () => {
    expect(SHARED_STYLESHEETS_RENDER_VERSION).toBe(37);
    expect(usesSharedStylesheets(36)).toBe(false);
    expect(usesSharedStylesheets(undefined)).toBe(false);
    expect(usesSharedStylesheets(37)).toBe(true);
  });

  it('replaces each marked style with a link to its content-hashed file at the same position', () => {
    const platform = '@layer typeroll.platform{body{margin:0}}', blocks = '@layer typeroll.platform{[data-block="text"]{color:red}}';
    const html = `<head><style data-tr-shared-css="platform">${platform}</style><style>.page{}</style><style data-tr-shared-css="blocks">${blocks}</style><style>/* instance b */ .x{}</style></head>`
      + `<body><style data-tr-shared-css="platform">${platform}</style></body>`;
    const result = extractSharedStylesheets(html, sha256);
    const platformPath = `/_astro/typeroll-platform.${sha256(platform).slice(0, 16)}.css`;
    const blocksPath = `/_astro/typeroll-blocks.${sha256(blocks).slice(0, 16)}.css`;
    expect(result.html).toBe(`<head><link rel="stylesheet" href="${platformPath}"><style>.page{}</style><link rel="stylesheet" href="${blocksPath}"><style>/* instance b */ .x{}</style></head>`
      + `<body><link rel="stylesheet" href="${platformPath}"></body>`);
    expect(result.stylesheets).toEqual([{ path: platformPath, css: platform }, { path: blocksPath, css: blocks }]);
    for (const sheet of result.stylesheets) expect(sheet.path).toMatch(SHARED_STYLESHEET_PATH);
  });

  it('leaves a page without marked styles unchanged', () => {
    const html = '<head><style data-site-styles>.s-lead{}</style><style>.a{}</style></head>';
    expect(extractSharedStylesheets(html, sha256)).toEqual({ html, stylesheets: [] });
  });

  it('keeps CSS inline that would resolve differently from /_astro/, and drops an empty marked style', () => {
    for (const css of ['.a{background:url(images/a.png)}', ".a{background:url('../a.png')}", '.a{background:image-set("a.png" 1x)}', '@import "theme.css";']) {
      expect(isShareableCss(css)).toBe(false);
      expect(extractSharedStylesheets(`<style data-tr-shared-css="site-styles">${css}</style>`, sha256)).toEqual({ html: `<style>${css}</style>`, stylesheets: [] });
    }
    for (const css of ['.a{background:url(/media/a.png)}', '.a{background:url("https://cdn.example/a.png")}', '.a{mask:url(data:image/svg+xml;utf8,<svg/>)}', '.a{fill:url(#g)}', '.a{background:image-set("/a.png" 1x)}']) {
      expect(isShareableCss(css)).toBe(true);
    }
    expect(extractSharedStylesheets('<head><style data-tr-shared-css="blocks">\n</style></head>', sha256)).toEqual({ html: '<head></head>', stylesheets: [] });
  });

  it('accepts only simple names', () => {
    expect(() => sharedStylesheetPath('../x', sha256('a'))).toThrow();
    expect(() => sharedStylesheetPath('platform', 'abc')).toThrow();
  });

  it('splits block CSS into the shared platform part and the inline instance part, joined exactly as before', () => {
    const blocks = [{ id: 'a', type: 'core/text', data: { text: 'A' } }, { id: 'b', type: 'core/text', data: { text: 'B' }, style_overrides: { custom_css: '[data-block-id="b"] { color: red; }' } }];
    for (const renderVersion of [V36, V37]) {
      const assets = collectBlockAssets(blocks, registry, { renderVersion });
      expect(assets.css).toBe(`${assets.shared_css}\n\n${assets.instance_css}`);
      expect(assets.instance_css).toBe('/* instance b */\n[data-block-id="b"] { color: red; }');
      expect(assets.shared_css).not.toContain('/* instance');
      expect(assets.shared_css).toContain('@layer typeroll.instance');
    }
    const plain = collectBlockAssets([blocks[0]!], registry, { renderVersion: V37 });
    expect(plain.css).toBe(plain.shared_css);
    expect(plain.instance_css).toBe('');
  });
});

describe('embed reserved height and fallback (render version 37)', () => {
  const render = (data: Record<string, unknown>, renderVersion = EMBED_FALLBACK_RENDER_VERSION) =>
    renderBlocks([{ id: 'e', type: 'core/embed', data }], { registry, renderVersion } as never);
  const js = (data: Record<string, unknown>, renderVersion = EMBED_FALLBACK_RENDER_VERSION) =>
    collectBlockAssets([{ id: 'e', type: 'core/embed', data }], registry, { renderVersion }).js;
  const iframe = '<iframe src="https://www.youtube.com/embed/x" width="560" height="315"></iframe>';

  it('reads the reserved height as a CSS length, otherwise the tallest pixel height of an iframe', () => {
    expect(embedReservedHeight('480', '')).toBe('480px');
    expect(embedReservedHeight(' 30rem ', iframe)).toBe('30rem');
    expect(embedReservedHeight('60vh', '')).toBe('60vh');
    expect(embedReservedHeight('calc(1px)', iframe)).toBe('315px');
    expect(embedReservedHeight('', '<iframe height="100%"></iframe><iframe height=\'600px\'></iframe>')).toBe('600px');
    expect(embedReservedHeight('', '<div class="widget"></div>')).toBeNull();
  });

  it('keeps the space of the iframe on the block root', () => {
    const html = render({ html: iframe });
    expect(html).toMatch(/<div data-block="embed"[^>]* data-embed-height="iframe"[^>]*style="[^"]*--embed-height:315px/);
    // An authored height is kept for good; the iframe's only until the iframe is shown.
    expect(render({ html: iframe, reserved_height: '480' })).toMatch(/ data-embed-height style="[^"]*--embed-height:480px/);
    expect(html).not.toContain('data-tr-embed-fallback');
    expect(js({ html: iframe })).not.toContain('core/embed fallback');
  });

  it('adds hidden fallback content and the runtime only when the fallback has content', () => {
    const html = render({ html: '<div class="widget"></div>', fallback: '<p>Open the <a href="https://vendor.example/">price comparer</a>.</p>' });
    expect(html).toContain('data-tr-embed-state="loading"');
    expect(html).toContain('<div class="tr-embed-fallback" data-tr-embed-fallback hidden><p>Open the <a href="https://vendor.example/">price comparer</a>.</p></div>');
    expect(js({ html: '', fallback: '<p>Open it</p>' })).toContain('core/embed fallback');
    expect(js({ html: '', fallback: '<p> </p>' })).not.toContain('core/embed fallback');
    expect(render({ html: '', fallback: '<p>&nbsp;</p>' })).not.toContain('data-tr-embed-fallback');
  });

  it('keeps the fallback outside the inert html of an embed that waits for consent', () => {
    const html = render({ html: iframe, consent: 'optional', fallback: '<p>Open it</p>' });
    expect(html.indexOf('</template>')).toBeLessThan(html.indexOf('data-tr-embed-fallback'));
    expect(html).toContain('--embed-height:315px');
  });

  it('renders an embed without the new settings as version 36 did, apart from the iframe height', () => {
    const plain = { html: '<div class="widget"></div>' };
    expect(render(plain)).toBe(render(plain, EMBED_FALLBACK_RENDER_VERSION - 1));
    expect(render({ html: iframe, fallback: '<p>Open it</p>' }, EMBED_FALLBACK_RENDER_VERSION - 1)).not.toMatch(/embed-height|tr-embed/);
    expect(js({ html: iframe, fallback: '<p>Open it</p>' }, EMBED_FALLBACK_RENDER_VERSION - 1)).not.toContain('core/embed fallback');
  });
});

describe('site logo variants (render version 37)', () => {
  const logoUrl = 'https://m.example/logo.png';
  const hash = 'c'.repeat(64);
  const file = (width: number, format: string, prefix: string) => ({ width, format, cdn_url: `${logoUrl}.${prefix}w${width}.${hash.slice(0, 16)}.${format}`, size_bytes: width * 10, sha256: hash });
  const variants = [320, 640].flatMap(width => (['webp', 'avif'] as const).map(format => file(width, format, 'v3.')))
    .concat((['webp', 'avif'] as const).map(format => ({ ...file(800, format, 'v3.'), cdn_url: `${logoUrl}.v3.original.${hash.slice(0, 16)}.${format}` })));
  const logoVariants = [80, 160, 240].flatMap(width => (['webp', 'avif'] as const).map(format => file(width, format, 'logo-l1.')));
  // A 4:1 wordmark, 800 x 200 px, shown 40 px tall: 160 CSS px wide.
  const media = { id: 'logo', cdn_url: logoUrl, width: 800, height: 200, sha256: hash, variants };
  const lookup = buildMediaLookup([{ ...media, logo_variants: logoVariants }] as never);
  const logo = (renderVersion: number) =>
    renderBlocks([{ id: 'logo', type: 'template/site_logo', data: { image: logoUrl } }], { registry, renderVersion, context: { site: { name: 'Acme' } } } as never);
  const srcset = (html: string, format: string) => new RegExp(`<source type="image/${format}" srcset="([^"]+)"`).exec(html)![1]!.split(', ').map(entry => Number(/ (\d+)w$/.exec(entry)![1]));

  it('applies from version 37 only', () => {
    expect(LOGO_VARIANTS_RENDER_VERSION).toBe(37);
    expect(logo(V36)).not.toContain(SITE_LOGO_VARIANTS_ATTRIBUTE);
    expect(logo(V37)).toContain(`${SITE_LOGO_VARIANTS_ATTRIBUTE}="1"`);
  });

  it('lists the 80, 160 and 240 px logo variants beside the ordinary ones, so a 40 px tall logo takes a small file', () => {
    for (const chrome of ['header', 'footer'] as const) {
      const html = transformBodyForSeo(logo(V37), lookup, { leadingImage: false, chrome });
      expect(html).not.toContain(SITE_LOGO_VARIANTS_ATTRIBUTE);
      expect(html).not.toContain(SITE_LOGO_HEIGHT_ATTRIBUTE);
      expect(srcset(html, 'avif')).toEqual([80, 160, 240, 320, 640, 800]);
      expect(srcset(html, 'webp')).toEqual([80, 160, 240, 320, 640, 800]);
      expect(html).toContain(`${logoUrl}.logo-l1.w160.${hash.slice(0, 16)}.avif 160w`);
      expect(html).toContain('sizes="160px"');
    }
  });

  it('keeps the version 36 markup byte for byte, with or without logo variants', () => {
    const plain = buildMediaLookup([media] as never);
    const v36 = transformBodyForSeo(logo(V36), lookup, { leadingImage: false, chrome: 'header' });
    expect(v36).toBe(transformBodyForSeo(logo(V36), plain, { leadingImage: false, chrome: 'header' }));
    expect(v36).not.toContain('.logo-l1.');
    expect(srcset(v36, 'webp')).toEqual([320, 640, 800]);
  });

  it('falls back to the current markup when the publication has no proven logo variants', () => {
    const plain = buildMediaLookup([media] as never);
    const unproven = buildMediaLookup([{ ...media, logo_variants: logoVariants.map(({ sha256: _sha, ...variant }) => variant) }] as never);
    const expected = transformBodyForSeo(logo(V36), plain, { leadingImage: false, chrome: 'header' });
    expect(transformBodyForSeo(logo(V37), plain, { leadingImage: false, chrome: 'header' })).toBe(expected);
    expect(transformBodyForSeo(logo(V37), unproven, { leadingImage: false, chrome: 'header' })).toBe(expected);
  });

  it('never lists logo variants for an ordinary image of the same file', () => {
    const html = transformBodyForSeo(`<img src="${logoUrl}" alt="Logo" />`, lookup, { renderVersion: V37 });
    expect(html).not.toContain('.logo-l1.');
  });
});
