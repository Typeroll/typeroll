import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, extractSharedStylesheets, isShareableCss, SHARED_STYLESHEET_PATH, SHARED_STYLESHEETS_RENDER_VERSION, sharedStylesheetPath, STACKED_HERO_GAP_RENDER_VERSION, usesSharedStylesheets } from '../index.js';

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
