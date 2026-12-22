// use_original / data-use-original, and render version 42: sizes from the author's own width.
import { describe, expect, it } from 'vitest';
import { AUTHOR_WIDTH_SIZES_RENDER_VERSION, LATEST_RENDER_VERSION, buildCoreBlockRegistry, buildMediaLookup, leadingBackgroundPreloads, renderBlocks, transformBodyForSeo, type TransformOptions } from '../index.js';

const V41 = AUTHOR_WIDTH_SIZES_RENDER_VERSION - 1, V42 = AUTHOR_WIDTH_SIZES_RENDER_VERSION;
const src = 'https://m.example/strip.png';
const variants = [320, 1024, 1600].flatMap(width => (['avif', 'webp'] as const).map(format => ({ width, format, cdn_url: `${src}.w${width}.${format}`, size_bytes: 10 })));
const media = (extra: Record<string, unknown> = {}) => buildMediaLookup([{ id: 'strip', filename: 'strip.png', cdn_url: src, width: 1600, height: 400, variants, created_at: '', ...extra }] as never);
const run = (html: string, opts: TransformOptions = {}, lookup = media()) => transformBodyForSeo(html, lookup, { renderVersion: LATEST_RENDER_VERSION, ...opts });
const filler = '<img src="https://other.example/first.png" alt="" />';
const sizes = (html: string) => [...html.matchAll(/<source[^>]*\ssizes="([^"]*)"/g)].map(match => match[1]);

describe('the original file', () => {
  const img = `<img src="${src}" alt="Strip" />`;

  it('is shown without a <picture> or variants when the file asks for it, at every render version', () => {
    for (let renderVersion = 1; renderVersion <= LATEST_RENDER_VERSION; renderVersion++) {
      expect(run(img, { renderVersion })).toContain('<picture>');
      const out = run(img, { renderVersion }, media({ use_original: true }));
      expect(out).toMatch(new RegExp(`^<img src="${src}" alt="Strip" width="1600" height="400"`));
      expect(out).not.toMatch(/<picture|srcset|\.w320/);
    }
    expect(run(img, {}, media({ use_original: false }))).toBe(run(img));
  });

  it('is shown when the <img> asks for it, and the attribute never reaches the page', () => {
    for (const attribute of ['data-use-original', 'data-use-original=""', 'data-use-original="true"']) {
      const out = run(`<img ${attribute} src="${src}" alt="Strip" /><p>x</p>${img}`);
      const [first, second] = out.split('<p>x</p>');
      expect(first).not.toMatch(/<picture|srcset|data-use-original/);
      expect(second).toContain('<picture>');
    }
    const refused = run(`<img data-use-original="false" src="${src}" alt="Strip" />`);
    expect(refused).toContain('<picture>');
    expect(refused).not.toContain('data-use-original');
    // Markup the transform does not rebuild loses it too.
    expect(run(`<div title="<img>"><img src="${src}" alt="" data-use-original></div>`)).not.toContain('data-use-original');
  });

  it('is shown in a background too, and is what the page preloads', () => {
    const background = `<section data-block="container" style="--bg-image:url(${src})"><h1>x</h1></section>`;
    expect(run(background)).toContain('--tr-bg-');
    const lookup = media({ use_original: true });
    expect(run(background, {}, lookup)).toBe(background);
    expect(leadingBackgroundPreloads(run(background, {}, lookup), lookup, { renderVersion: LATEST_RENDER_VERSION })).toEqual([{ href: src }]);
  });

  it('replaces the <picture> that saving wrote, and leaves one that somebody wrote', () => {
    const saved = run(img, { deferImageLoading: true });
    expect(saved).toContain('<picture>');
    expect(run(saved, {}, media({ use_original: true }))).not.toMatch(/<picture|\.w320/);
    expect(run(saved.replace('<img ', '<img data-use-original '))).not.toMatch(/<picture|data-use-original/);
    // The attribute itself is kept in the saved page.
    expect(run(`<img data-use-original src="${src}" alt="" />`, { deferImageLoading: true })).toMatch(/^<img [^>]*data-use-original[^>]*>$/);
    const own = `<picture><source type="image/webp" srcset="https://m.example/other.webp 700w" sizes="50vw" /><img src="${src}" alt="" /></picture>`;
    expect(run(own, {}, media({ use_original: true }))).toContain('<source type="image/webp" srcset="https://m.example/other.webp 700w" sizes="50vw" />');
    const phone = `<picture><source media="(max-width: 600px)" srcset="${src}.w320.webp" /><img src="${src}" alt="" data-use-original /></picture>`;
    expect(run(phone)).toContain('<source media="(max-width: 600px)"');
    expect(run(phone)).not.toContain('data-use-original');
  });

  it('is used by an Image block, also beside a picture for phones', () => {
    const block = (data: Record<string, unknown>) => run(renderBlocks([{ id: 'i', type: 'core/image', data: { src, alt: 'x', ...data } }], { registry: buildCoreBlockRegistry(), renderVersion: LATEST_RENDER_VERSION }), {}, media({ use_original: true }));
    expect(block({})).not.toMatch(/<source|\.w320/);
    const phone = block({ mobile_src: 'https://m.example/phone.png' });
    expect(phone.match(/<source/g)).toHaveLength(1);
    expect(phone).not.toContain('.w320');
  });
});

describe('sizes from the width in the HTML (render version 42)', () => {
  const lazy = `${filler}<img src="${src}" alt="" width="360" />`;

  it('is the author\'s width, never more than the screen, from version 42', () => {
    expect(sizes(run(lazy, { renderVersion: V42 }))).toEqual(Array(2).fill('auto, (max-width: 360px) 100vw, 360px'));
    expect(sizes(run(`<img src="${src}" alt="" width="360" />`, { renderVersion: V42 }))).toEqual(Array(2).fill('(max-width: 360px) 100vw, 360px'));
    expect(sizes(run(lazy.replace('"360"', '"1500px"'), { renderVersion: V42 }))[0]).toContain('(max-width: 1500px) 100vw, 1500px');
    // It is closer than the page's or site's default.
    expect(sizes(run(lazy, { renderVersion: V42, defaultSizes: '50vw' }))[0]).toBe('auto, (max-width: 360px) 100vw, 360px');
  });

  it('leaves every older version as it was', () => {
    for (let renderVersion = 1; renderVersion <= V41; renderVersion++) {
      expect(sizes(run(lazy, { renderVersion }))).toEqual(Array(2).fill('auto, (max-width: 768px) 100vw, 800px'));
      expect(sizes(run(lazy, { renderVersion, defaultSizes: '50vw' }))).toEqual(Array(2).fill('auto, 50vw'));
    }
    expect(run(lazy, { renderVersion: V41 })).toBe(run(lazy, { renderVersion: 25 }));
  });

  it('ignores the width Typeroll adds, relative widths and an <img> with its own sizes', () => {
    const general = Array(2).fill('auto, (max-width: 768px) 100vw, 800px');
    expect(sizes(run(`${filler}<img src="${src}" alt="" />`))).toEqual(general);
    for (const width of ['100%', 'auto', '0', '50vw', '']) expect(sizes(run(`${filler}<img src="${src}" alt="" width="${width}" />`)), width).toEqual(general.map(value => run(`${filler}<img src="${src}" alt="" width="${width}" />`, { renderVersion: V41 }).includes('auto, (max') ? value : value.replace('auto, ', '')));
    expect(sizes(run(`${filler}<img src="${src}" alt="" width="360" sizes="20vw" />`))).toEqual(Array(2).fill('auto, 20vw'));
    // An Image block writes the file's own width.
    const block = (renderVersion: number) => run(filler + renderBlocks([{ id: 'i', type: 'core/image', data: { src, alt: 'x', original_width: 1600, original_height: 400 } }], { registry: buildCoreBlockRegistry(), renderVersion }), { renderVersion });
    expect(block(V42)).toBe(block(V41));
  });

  it('keeps the layout\'s estimate for an image in a grid', () => {
    const html = (renderVersion: number) => filler + renderBlocks([{ id: 'g', type: 'core/grid', data: { cols: 3 }, children: [{ id: 'h', type: 'core/html', data: { html: `<img src="${src}" alt="" width="360" />` } }] }], { registry: buildCoreBlockRegistry(), renderVersion });
    expect(sizes(run(html(V42)))[0]).toBe('auto, (max-width: 720px) 100vw, 34vw');
  });

  it('works for a saved page: its <picture> follows the author\'s width, and the file\'s width that saving wrote does not count', () => {
    const page = `${filler}<img src="${src}" alt="" width="360" /><img src="${src}" alt="" />`;
    const saved = run(page, { deferImageLoading: true, renderVersion: undefined });
    expect(saved).toContain('width="1600"');
    expect(run(saved, { renderVersion: V41, savedHtml: true })).toBe(run(saved, { renderVersion: V41 }));
    expect(sizes(run(saved, { renderVersion: V42, savedHtml: true }))).toEqual([...Array(2).fill('auto, (max-width: 360px) 100vw, 360px'), ...Array(2).fill('auto, (max-width: 768px) 100vw, 800px')]);
    // Changing the width later changes the file it asks for.
    expect(sizes(run(saved.replace('width="360"', 'width="900"'), { renderVersion: V42, savedHtml: true }))[0]).toContain('900px');
    // A <picture> somebody wrote, or whose sizes somebody chose, is left alone.
    const chosen = saved.replaceAll('(max-width: 768px) 100vw, 800px', '44vw');
    expect(sizes(run(chosen, { renderVersion: V42, savedHtml: true }))).toEqual(Array(4).fill('auto, 44vw'));
  });

  it('reaches the header and footer without changing their backgrounds', () => {
    const html = `<div style="--bg-image:url(${src})"></div><img src="${src}" alt="" width="200" />`;
    const chrome = (sizesRenderVersion: number) => transformBodyForSeo(html, media(), { leadingImage: false, chrome: 'header', sizesRenderVersion });
    expect(sizes(chrome(V42))).toEqual(Array(2).fill('(max-width: 200px) 100vw, 200px'));
    expect(chrome(V42)).toContain(`--bg-image:url(${src})`);
    expect(sizes(chrome(V41))).toEqual(Array(2).fill('(max-width: 768px) 100vw, 800px'));
  });
});
