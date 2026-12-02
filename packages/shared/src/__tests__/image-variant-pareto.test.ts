import { describe, expect, it } from 'vitest';
import { buildMediaLookup, transformBodyForSeo } from '../seo-transform';
import { pageImagePriority } from '../page-image-priority';
import type { Media, MediaVariant } from '../types';
const base = 'https://media.example.test/hero.png';
type ProofVariant = MediaVariant & { sha256?: string };
const variant = (width: number, size_bytes: number, format: MediaVariant['format'] = 'avif'): ProofVariant => ({ width, size_bytes, format,
  cdn_url: `${base}.${width}.${format}`, sha256: 'a'.repeat(64) });
const media = (variants: unknown[], url = base) => ({ id: url, cdn_url: url, width: 770, height: 835, variants }) as Media;
const transform = (variants: unknown[], html = `<img src="${base}" alt="" />`, options = {}) =>
  transformBodyForSeo(html, buildMediaLookup([media(variants)]), options);
const sources = (html: string) => html.match(/<source\b[^>]+>/g) ?? [];

describe('same-format verified responsive byte frontier', () => {
  it('omits the observed64062335-byte AVIF and keeps the actual77039586-byte URL and width', () => {
    const small = variant(320, 20000), mid = variant(640, 62335), large = variant(770, 39586);
    const input = [large, small, mid], before = structuredClone(input);
    const output = transform(input);
    expect(sources(output)).toEqual([`<source type="image/avif" srcset="${small.cdn_url} 320w, ${large.cdn_url} 770w" sizes="100vw" />`]);
    expect(output).not.toContain(`${mid.cdn_url} 640w`); expect(output).not.toContain(`${large.cdn_url} 640w`);
    expect(output).toContain(`<img src="${base}"`); expect(input).toEqual(before);
    expect(transformBodyForSeo(output, buildMediaLookup([media(input)]))).toBe(output);
  });
  it('keeps increasing byte costs and eliminates equal-byte smaller widths without dropping the largest', () => {
    const increasing = [variant(320, 100), variant(640, 200), variant(770, 300)];
    for (const v of increasing) expect(transform(increasing)).toContain(`${v.cdn_url} ${v.width}w`);
    const equal = increasing.map(v => ({ ...v, size_bytes: 100 }));
    expect(sources(transform(equal))[0]).toContain(`srcset="${equal[2].cdn_url} 770w"`);
  });
  it('compares AVIF and WebP independently and leaves JPEG as the original fallback', () => {
    const variants = [variant(320, 15000), variant(640, 62335), variant(770, 39586),
      variant(320, 7000, 'webp'), variant(640, 15000, 'webp'), variant(770, 80000, 'webp'), variant(1024, 1, 'jpeg')];
    const output = sources(transform(variants)); expect(output).toHaveLength(2);
    expect(output[0]).not.toContain('.640.avif'); expect(output[0]).toContain('.770.avif 770w');
    expect(output[1]).toContain('.320.webp 320w'); expect(output[1]).toContain('.640.webp 640w'); expect(output[1]).toContain('.770.webp 770w');
    expect(output.join('')).not.toContain('.jpeg');
  });
  it('retains older and preview metadata with missing, zero, invalid or unsigned byte counts', () => {
    const changes: Array<(value: Record<string, unknown>) => void> = [v => { delete v.size_bytes; }, v => { v.size_bytes = 0; }, v => { v.size_bytes = -1; }, v => { v.size_bytes = NaN; }, v => { v.size_bytes = Infinity; }, v => { v.size_bytes = 1.5; }, v => { v.size_bytes = Number.MAX_SAFE_INTEGER + 1; }, v => { v.size_bytes = '1'; }, v => { delete v.sha256; }, v => { v.sha256 = 'bad'; }];
    for (const change of changes) {
      const small: any = variant(640, 62335), large = variant(770, 39586); change(small);
      expect(transform([small, large])).toContain(`${small.cdn_url} 640w`);
      const bigger: any = variant(770, 39586); change(bigger);
      expect(transform([variant(640, 62335), bigger])).toContain('.640.avif 640w');
    }
  });
  it('never lets malformed widths, formats or URLs dominate a valid candidate', () => {
    for (const changed of [0, -1, 770.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '770']) {
      const larger = { ...variant(770, 1), width: changed };
      expect(transform([variant(640, 62335), larger])).toContain('.640.avif 640w');
      expect(sources(transform([larger]))).toEqual([]);
    }
    for (const url of ['', 'javascript:alert(1)', 'data:image/avif;base64,abc', 'https://user:pass@example.test/a.avif', 'https://media.test/a b.avif', '/a,b.avif', '#image']) {
      const larger = { ...variant(770, 1), cdn_url: url };
      expect(transform([variant(640, 62335), larger])).toContain('.640.avif 640w');
      expect(sources(transform([larger]))).toEqual([]);
    }
    expect(transform([null, { ...variant(770, 1), format: 'png' }, variant(640, 62335)])).toContain('.640.avif 640w');
  });
  it('keeps valid relative URLs without rewriting their pathname or query encoding', () => {
    const url = '/media/hero.avif?width=770&recipe=two';
    const output = transform([{ ...variant(640, 62335), cdn_url: '/media/hero-640.avif' }, { ...variant(770, 39586), cdn_url: url }]);
    expect(output).toContain('srcset="/media/hero.avif?width=770&amp;recipe=two 770w"'); expect(output).not.toContain('hero-640.avif');
  });
  it('does not relabel or merge equal-width duplicate entries', () => {
    const one = variant(640, 100), two = { ...variant(640, 50), cdn_url: '/other-640.avif' };
    const output = transform([one, two]); expect(output).toContain(`${one.cdn_url} 640w, ${two.cdn_url} 640w`);
  });
  it('applies the same frontier to header/footer variants without changing their loading policy', () => {
    const output = transform([variant(640, 62335), variant(770, 39586)], `<img src="${base}" alt="" />`, { leadingImage: false });
    expect(output).not.toContain('.640.avif'); expect(output).toContain('.770.avif 770w');
    expect(output).not.toContain('loading='); expect(output).not.toContain('fetchpriority=');
  });
  it('applies independently to mobile and desktop art direction without crossing image source boundaries', () => {
    const mobile = 'https://media.example.test/mobile.png';
    const desktopVariants = [variant(640, 62335), variant(770, 39586)];
    const mobileVariants = [variant(320, 8000, 'webp'), variant(640, 7000, 'webp')].map(v => ({ ...v, cdn_url: v.cdn_url.replace(base, mobile) }));
    const lookup = buildMediaLookup([media(desktopVariants), media(mobileVariants, mobile)]);
    const output = transformBodyForSeo(`<picture data-tr-art-direction><source media="(max-width: 600px)" srcset="${mobile}" /><img src="${base}" alt="" /></picture>`, lookup);
    expect(output).toContain(`media="(max-width: 600px)" type="image/webp" srcset="${mobileVariants[1].cdn_url} 640w"`);
    expect(output).not.toContain(`${mobileVariants[0].cdn_url} 320w`); expect(output).not.toContain('.640.avif 640w'); expect(output).toContain('.770.avif 770w');
    expect(output).toContain(`srcset="${mobile}"`); expect(output).toContain(`<img src="${base}"`);
  });
  it('preserves author-owned pictures whose sources opt out of generated variants', () => {
    const authored = `<picture><source media="(max-width: 600px)" srcset="/authored-640.avif 640w" /><img src="${base}" alt="" /></picture>`;
    expect(transform([variant(640, 62335), variant(770, 39586)], authored)).toContain('srcset="/authored-640.avif 640w"');
  });
  it('prunes existing verified picture options while preserving URL widths, candidate order and every other source attribute', () => {
    const variants = [variant(320, 20000), variant(640, 62335), variant(770, 39586)];
    const tag = `<source media='(min-width: 40em)' sizes='(max-width: 800px) 100vw, 560px' data-author='kept' srcset='${variants[2].cdn_url} 770w, ${variants[0].cdn_url} 320w, ${variants[1].cdn_url} 640w' type='image/avif' />`;
    const expected = tag.replace(`, ${variants[1].cdn_url} 640w`, '');
    const output = transform(variants, `<picture>${tag}<img src="${base}" alt="" /></picture>`);
    expect(sources(output)).toEqual([expected]); expect(output.match(/<picture\b/g)).toHaveLength(1);
    expect(transformBodyForSeo(output, buildMediaLookup([media(variants)]))).toBe(output);
  });
  it('does not add a cheaper width that an existing authored source did not offer', () => {
    const variants = [variant(320, 10000), variant(640, 62335), variant(770, 39586)];
    const tag = `<source type="image/avif" srcset="${variants[0].cdn_url} 320w, ${variants[1].cdn_url} 640w" />`;
    const output = transform(variants, `<picture>${tag}<img src="${base}" /></picture>`);
    expect(sources(output)).toEqual([tag]); expect(output).not.toContain(`${variants[2].cdn_url} 770w`);
  });
  it('leaves an entire existing list unchanged for unknown URLs, descriptor mismatches, duplicate URLs/widths or mixed formats', () => {
    const small = variant(640, 62335), big = variant(770, 39586), duplicateWidth = { ...small, cdn_url: '/other640.avif' };
    for (const [type, list] of [
      ['image/avif', `${small.cdn_url} 640w, /custom770.avif 770w`],
      ['image/avif', `${small.cdn_url} 640w, ${big.cdn_url} 768w`],
      ['image/avif', `${small.cdn_url} 640w, ${small.cdn_url} 640w, ${big.cdn_url} 770w`],
      ['image/avif', `${small.cdn_url} 640w, ${duplicateWidth.cdn_url} 640w, ${big.cdn_url} 770w`],
      ['image/webp', `${small.cdn_url} 640w, ${big.cdn_url} 770w`],
      ['avif', `${small.cdn_url} 640w, ${big.cdn_url} 770w`],
      ['image/avif', `${small.cdn_url} 1x, ${big.cdn_url} 2x`],
    ]) {
      const tag = `<source type="${type}" srcset="${list}" media="(max-width: 700px)" />`;
      expect(sources(transform([small, big, duplicateWidth], `<picture>${tag}<img src="${base}" /></picture>`))).toEqual([tag]);
    }
  });
  it('leaves existing lists unchanged when any candidate has missing proof or ambiguous source metadata', () => {
    const small = variant(640, 62335), big = variant(770, 39586), tag = `<source type="image/avif" srcset="${small.cdn_url} 640w, ${big.cdn_url} 770w" />`;
    for (const mutate of [(v: ProofVariant) => { delete v.sha256; }, (v: ProofVariant) => { v.size_bytes = 0; }]) {
      const unknown = { ...small }; mutate(unknown);
      expect(sources(transform([unknown, big], `<picture>${tag}<img src="${base}" /></picture>`))).toEqual([tag]);
    }
    const lookup = buildMediaLookup([media([small, big]), media([big], 'https://other.example.test/image.png')]);
    expect(sources(transformBodyForSeo(`<picture>${tag}<img src="${base}" /></picture>`, lookup))).toEqual([tag]);
    expect(sources(transform([small, big, { ...big, sha256: undefined }], `<picture>${tag}<img src="${base}" /></picture>`))).toEqual([tag]);
  });
  it('never mixes parent images and preserves separate existing mobile/desktop art-direction constraints', () => {
    const desktop = [variant(640, 62335), variant(770, 39586)];
    const mobileUrl = 'https://media.example.test/mobile.png';
    const mobile = [variant(320, 20000), variant(640, 15000)].map(v => ({ ...v, cdn_url: v.cdn_url.replace(base, mobileUrl) }));
    const lookup = buildMediaLookup([media(desktop), media(mobile, mobileUrl)]);
    const mobileTag = `<source media="(max-width: 620px)" type="image/avif" sizes="100vw" srcset="${mobile[0].cdn_url} 320w, ${mobile[1].cdn_url} 640w" />`;
    const desktopTag = `<source type="image/avif" sizes="560px" srcset="${desktop[0].cdn_url} 640w, ${desktop[1].cdn_url} 770w" />`;
    const out = transformBodyForSeo(`<picture>${mobileTag}${desktopTag}<img src="${base}" /></picture>`, lookup);
    expect(sources(out)).toEqual([mobileTag.replace(`${mobile[0].cdn_url} 320w, `, ''), desktopTag.replace(`${desktop[0].cdn_url} 640w, `, '')]);
    const mixed = `<source type="image/avif" srcset="${mobile[0].cdn_url} 320w, ${desktop[1].cdn_url} 770w" />`;
    expect(sources(transformBodyForSeo(`<picture>${mixed}<img src="${base}" /></picture>`, lookup))).toEqual([mixed]);
  });
  it('retains the rest of a long media query and does not touch source elements outside pictures', () => {
    const small = variant(640, 62335), big = variant(770, 39586), tag = `<source type="image/avif" srcset="${small.cdn_url} 640w, ${big.cdn_url} 770w" media="${'(width > 10px) and '.repeat(30)}(orientation: portrait)" />`;
    const output = transform([small, big], `<picture>${tag}<img src="${base}" /></picture>`);
    expect(output).toContain(tag.replace(`${small.cdn_url} 640w, `, ''));
    expect(transform([small, big], `<video>${tag}</video>`)).toBe(`<video>${tag}</video>`);
  });
  it('does not reinterpret ambiguous duplicate source attributes', () => {
    const small = variant(640, 62335), big = variant(770, 39586), list = `${small.cdn_url} 640w, ${big.cdn_url} 770w`;
    for (const tag of [
      `<source type="image/avif" srcset="/custom.avif 640w" srcset="${list}" />`,
      `<source type="image/webp" type="image/avif" srcset="${list}" />`,
    ]) expect(sources(transform([small, big], `<picture>${tag}<img src="${base}" /></picture>`))).toEqual([tag]);
  });
  it('preserves apparent picture/source strings byte-for-byte in inert contexts and comments', () => {
    const variants = [variant(640, 62335), variant(770, 39586)];
    const picture = `<picture><source type="image/avif" srcset="${variants[0].cdn_url} 640w, ${variants[1].cdn_url} 770w"></picture>`;
    for (const html of [
      `<script>const text='${picture}';</script>`,
      `<style>x::before{content:'${picture}'}</style>`,
      `<!-- ${picture} -->`,
      `<template>${picture}</template>`,
      `<noscript>${picture}</noscript>`,
      `<textarea>${picture}</textarea>`,
      `<title>${picture}</title>`,
      `<svg><foreignObject>${picture}</foreignObject></svg>`,
      `<math>${picture}</math>`,
    ]) expect(transform(variants, html)).toBe(html);
  });
  it('does not modify script strings containing images or art-direction markers at any transform stage', () => {
    const picture = `<picture data-tr-art-direction><source media="(max-width: 620px)" srcset="${base}"><img src="${base}" alt="" sizes="auto, 50vw"></picture>`;
    const html = `<script>const content='${picture}'; const image='<img src="${base}" loading="lazy">';</script>`;
    expect(transform([variant(640, 62335), variant(770, 39586)], html)).toBe(html);
  });
  it('keeps fake inert images out of the one global leading slot and preconnect decision', () => {
    const fake = '<img src="https://inert.example.test/fake.avif" loading="lazy" fetchpriority="high">';
    const protectedMarkup = `<template>${fake}</template><script>const example='${fake}'</script><!-- ${fake} -->`;
    const html = `<html><head></head><body><main>${protectedMarkup}<img src="${base}" loading="lazy"><p>x</p>${protectedMarkup}<img src="${base}" loading="lazy"></main></body></html>`;
    const output = transform([variant(640, 62335), variant(770, 39586)], html);
    expect(output.split(protectedMarkup)).toHaveLength(3);
    const active = output.replaceAll(protectedMarkup, ''), images = active.match(/<img\b[^>]*>/g)!;
    expect(images[0]).toContain('loading="eager"'); expect(images[0]).toContain('fetchpriority="high"');
    expect(images[1]).toContain('loading="lazy"'); expect(images[1]).not.toContain('fetchpriority="high"');
    expect(pageImagePriority(output, 'https://site.example.test/').preconnectOrigin).toBe('https://media.example.test');
  });
  it('does not prune source-only, nested, unclosed or structurally malformed pictures', () => {
    const variants = [variant(640, 62335), variant(770, 39586)];
    const source = `<source type="image/avif" srcset="${variants[0].cdn_url} 640w, ${variants[1].cdn_url} 770w">`;
    for (const html of [
      `<picture>${source}</picture>`,
      `<picture>${source}<img src="/unknown.png">`,
      `<picture>${source}<picture><img src="/unknown.png"></picture></picture>`,
      `<picture><div>${source}<img src="/unknown.png"></div></picture>`,
      `<picture>${source}<img src="/unknown.png"></picture invalid>`,
      `<picture>${source}<img src="/unknown.png">${source}</picture>`,
    ]) expect(transform(variants, html)).toContain(source);
  });
  it('edits only the actual srcset value token with quoted angle brackets, fake attributes and Unicode outside it', () => {
    const variants = [variant(640, 62335), variant(770, 39586)];
    const source = `<source data-example="type='image/webp' srcset='not-a-real-attribute'" media="(width > 10px) and (width < 999px)" type="image/avif" srcset = '${variants[0].cdn_url} 640w, ${variants[1].cdn_url} 770w' data-tail="kept">`;
    const html = `Åäö🙂<picture>${source}<img src="/unknown.png"></picture>後`;
    const output = transform(variants, html);
    expect(output).toContain(source.replace(`${variants[0].cdn_url} 640w, `, ''));
    expect(output.startsWith('Åäö🙂<picture>')).toBe(true); expect(output.endsWith('</picture>後')).toBe(true);
  });
  it('fails closed on unclosed inert contexts, literal marker collisions and oversized input', () => {
    for (const html of [
      `<script>const image='<img src="${base}">';`,
      `<template><img src="${base}">`,
      `<!-- <img src="${base}">`,
      `\u0000TR_SEO_INERT_0\u0000<img src="${base}">`,
      `${'x'.repeat(8 * 1024 * 1024)}<img src="${base}">`,
    ]) expect(transform([variant(640, 62335), variant(770, 39586)], html)).toBe(html);
  });
  it('fails closed rather than treating attribute examples as active image markup', () => {
    for (const html of [
      `<div data-example='<picture><source type="image/avif" srcset="/a 640w, /b 770w"></picture>'></div><img src="${base}">`,
      `<img src="${base}" alt="Example &lt;img src='/sample'&gt;">`,
    ]) expect(transform([variant(640, 62335), variant(770, 39586)], html)).toBe(html);
  });
  it('rejects marker duplicates or extra NUL characters introduced by active attribute decoding', () => {
    for (const html of [
      `<script>unchanged()</script><img src="${base}" alt="&#0;TR_SEO_INERT_0&#0;">`,
      `<img src="${base}" alt="&#0;">`,
    ]) expect(transform([variant(640, 62335), variant(770, 39586)], html)).toBe(html);
  });
});
