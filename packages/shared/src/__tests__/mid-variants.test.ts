import { describe, expect, it } from 'vitest';
import { buildMediaLookup, transformBodyForSeo } from '../index.js';

// The 768 px mid variant (media-recipe.mjs, recipe m1): an image at least
// 1024 px wide lists it between 640w and 1024w, only where the publication's
// media data proves the file was prepared.
const hash = 'c'.repeat(64), other = 'd'.repeat(64);
const url = 'https://m.example/photo.jpg';
const formats = ['webp', 'avif'] as const;
const v3 = (base: string, own: number, sha = hash) => [...[320, 640, 1024, 1920].filter(width => width < own), own].flatMap(width => formats.map(format => ({
  width, format, size_bytes: width * 100, sha256: sha, cdn_url: `${base}.v3.${width === own ? 'original' : `w${width}`}.${sha.slice(0, 16)}.${format}` })));
const mid = (base: string, sha = hash) => formats.map(format => ({ width: 768, format, size_bytes: 76_800, sha256: sha, cdn_url: `${base}.mid-m1.w768.${sha.slice(0, 16)}.${format}` }));
const media = (own: number, extra: Record<string, unknown> = {}) => ({ id: 'photo', cdn_url: url, width: own, height: Math.round(own * 2 / 3), sha256: hash, variants: v3(url, own), ...extra });
const render = (item: Record<string, unknown>, html = `<img src="${url}" alt="Photo" />`) => transformBodyForSeo(html, buildMediaLookup([item] as never), {});
const entries = (html: string, format: string) => [...html.matchAll(new RegExp(`<source[^>]*type="image/${format}" srcset="([^"]+)"`, 'g'))].map(match => match[1]!.split(', '));
const widths = (html: string, format: string) => entries(html, format).map(list => list.map(entry => Number(/ (\d+)w$/.exec(entry)![1])));

describe('mid variant in srcset', () => {
  it('lists 768w between 640w and 1024w, for AVIF and WebP, at the address the recipe gives', () => {
    const html = render(media(2100, { mid_variants: mid(url) }));
    for (const format of formats) {
      expect(widths(html, format)).toEqual([[320, 640, 768, 1024, 1920, 2100]]);
      expect(entries(html, format)[0]![2]).toBe(`${url}.mid-m1.w768.${hash.slice(0, 16)}.${format} 768w`);
    }
    // AVIF first, then WebP, as before.
    expect(html.indexOf('type="image/avif"')).toBeLessThan(html.indexOf('type="image/webp"'));
  });

  it('lists it when the image itself is exactly 1024 px wide', () => {
    const html = render(media(1024, { mid_variants: mid(url) }));
    for (const format of formats) expect(widths(html, format)).toEqual([[320, 640, 768, 1024]]);
  });

  it('is byte for byte the markup of before without prepared mid variants', () => {
    const plain = render(media(2100));
    expect(widths(plain, 'avif')).toEqual([[320, 640, 1024, 1920, 2100]]);
    expect(plain).not.toContain('.mid-');
    expect(render(media(2100, { mid_variants: [] }))).toBe(plain);
    expect(render(media(2100, { mid_variants: undefined }))).toBe(plain);
  });

  it('never lists a file that is not proven: no SHA-256, no size, another width, another source, another address or format', () => {
    const plain = render(media(2100));
    const good = mid(url);
    for (const broken of [
      good.map(({ sha256: _sha, ...variant }) => variant),
      good.map(variant => ({ ...variant, size_bytes: 0 })),
      good.map(variant => ({ ...variant, width: 800 })),
      good.map(variant => ({ ...variant, width: 1024 })),
      mid(url, other),
      good.map(variant => ({ ...variant, cdn_url: variant.cdn_url.replace('.mid-m1.', '.mid-m2.') })),
      good.map(variant => ({ ...variant, cdn_url: variant.cdn_url.replace('.w768.', '.w800.') })),
      good.map(variant => ({ ...variant, cdn_url: variant.cdn_url + '?x=1' })),
      good.map(variant => ({ ...variant, cdn_url: variant.cdn_url.replace(/\.(webp|avif)$/, '.jpg') })),
      good.map(variant => ({ ...variant, cdn_url: `${url} 2x` })),
      good.map(variant => ({ ...variant, format: variant.format === 'avif' ? 'webp' : 'avif' })),
      good.map(variant => ({ ...variant, format: 'jpeg' })),
      [null], 'yes',
    ]) expect(render(media(2100, { mid_variants: broken })), JSON.stringify(broken)).toBe(plain);
  });

  it('lists one format when only that one is proven, and each format once', () => {
    const [webp, avif] = mid(url);
    const html = render(media(2100, { mid_variants: [webp, { ...avif, sha256: 'x' }, webp] }));
    expect(widths(html, 'webp')).toEqual([[320, 640, 768, 1024, 1920, 2100]]);
    expect(widths(html, 'avif')).toEqual([[320, 640, 1024, 1920, 2100]]);
  });

  it('never lists it for an image narrower than 1024 px, an animated image, or one shown as its original file', () => {
    for (const own of [1023, 1000, 800, 768, 640]) {
      const item = media(own);
      expect(render({ ...item, mid_variants: mid(url) }), String(own)).toBe(render(item));
    }
    const animated = media(2100, { animated: true });
    expect(render({ ...animated, mid_variants: mid(url) })).toBe(render(animated));
    const original = media(2100, { use_original: true });
    expect(render({ ...original, mid_variants: mid(url) })).toBe(render(original));
    expect(render({ ...original, mid_variants: mid(url) })).not.toContain('<picture');
    // Unknown width or source: nothing proves the copy belongs between its neighbours.
    for (const unknown of [{ width: undefined }, { sha256: undefined }]) {
      const item = media(2100, unknown);
      expect(render({ ...item, mid_variants: mid(url) })).toBe(render(item));
    }
  });

  it('needs ordinary variants on both sides in the same format', () => {
    const only = (keep: (width: number) => boolean) => media(2100, { variants: v3(url, 2100).filter(variant => keep(variant.width)) });
    for (const item of [only(width => width >= 1024), only(width => width < 768)]) expect(render({ ...item, mid_variants: mid(url) })).toBe(render(item));
    // WebP has both neighbours, AVIF has none: only the WebP list gets it.
    const item = media(2100, { variants: v3(url, 2100).filter(variant => variant.format === 'webp') });
    const html = render({ ...item, mid_variants: mid(url) });
    expect(widths(html, 'webp')).toEqual([[320, 640, 768, 1024, 1920, 2100]]);
    expect(widths(html, 'avif')).toEqual([]);
  });

  it('drops a copy that is not smaller in bytes than a wider variant, like any other candidate', () => {
    const heavy = mid(url).map(variant => ({ ...variant, size_bytes: 102_400 }));
    for (const format of formats) expect(widths(render(media(2100, { mid_variants: heavy })), format)).toEqual([[320, 640, 1024, 1920, 2100]]);
  });

  it('lists it for both pictures of an image with a mobile image', () => {
    const mobileUrl = 'https://m.example/mobile.jpg';
    const desktop = media(2100, { mid_variants: mid(url) });
    const mobile = { id: 'mobile', cdn_url: mobileUrl, width: 1200, height: 1600, sha256: other, variants: v3(mobileUrl, 1200, other), mid_variants: mid(mobileUrl, other) };
    const html = transformBodyForSeo(`<picture data-tr-art-direction><source media="(max-width: 767px)" srcset="${mobileUrl}"><img src="${url}" alt="Photo" /></picture>`,
      buildMediaLookup([desktop, mobile] as never), {});
    for (const format of formats) {
      expect(widths(html, format)).toEqual([[320, 640, 768, 1024, 1200], [320, 640, 768, 1024, 1920, 2100]]);
      expect(entries(html, format)[0]![2]).toBe(`${mobileUrl}.mid-m1.w768.${other.slice(0, 16)}.${format} 768w`);
    }
  });

  it('leaves a site logo, backgrounds and other images of the page alone', () => {
    const second = 'https://m.example/second.jpg';
    const lookup = buildMediaLookup([media(2100, { mid_variants: mid(url) }), { id: 'second', cdn_url: second, width: 2100, height: 1400, sha256: other, variants: v3(second, 2100, other) }] as never);
    const html = transformBodyForSeo(`<img src="${url}" alt="A" /><img src="${second}" alt="B" />`, lookup, {});
    expect(widths(html, 'avif')).toEqual([[320, 640, 768, 1024, 1920, 2100], [320, 640, 1024, 1920, 2100]]);
  });
});
