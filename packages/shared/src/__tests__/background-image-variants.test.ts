// Inline `--bg-image` backgrounds use the same AVIF/WebP variants as images,
// from render version 25. Older versions publish the same bytes as before.
import { describe, expect, it } from 'vitest';
import type { Media } from '../types.js';
import { buildMediaLookup, leadingBackgroundImage, leadingBackgroundPreloads, takeBackgroundVariantStyle, transformBodyForSeo } from '../seo-transform.js';

const HASH = 'a'.repeat(16);
function media(url: string, width: number): Media {
  const widths = [...[320, 640, 1024, 1920].filter(w => w < width), width];
  const variants = widths.flatMap((w, index) => (['avif', 'webp'] as const).map(format => ({
    width: w, format, size_bytes: 1000 + w, cdn_url: `${url}.v3.${index === widths.length - 1 ? 'original' : `w${w}`}.${HASH}.${format}`,
  })));
  return { id: url, cdn_url: url, width, height: Math.round(width / 2), mime_type: 'image/jpeg', variants } as unknown as Media;
}

const BIG = 'https://media.example.com/tiles/big.jpg';
const SMALL = 'https://media.example.com/tiles/small.jpg';
const lookup = buildMediaLookup([media(BIG, 4000), media(SMALL, 800)]);
const v = (url: string, slot: string, format: string) => `${url}.v3.${slot}.${HASH}.${format}`;

const tile = (url: string, attrs = '') => `<a href="/a/" data-block="container"${attrs} style="--bg:;--bg-image:url(${url});--background_fit:cover"><span>Tile</span></a>`;
const page = `<section data-block="container" style="--bg-image:url(${BIG})"><h1>Welcome</h1></section>`
  + `<div data-block="grid">${tile(BIG)}${tile(SMALL)}</div>`
  + '<img src="https://media.example.com/photo.jpg" alt="Photo" />';

describe('background image variants', () => {
  it('publishes the same bytes below render version 25 and never reads the media lookup for backgrounds', () => {
    const before = transformBodyForSeo(page, lookup, {});
    for (const renderVersion of [1, 14, 24]) expect(transformBodyForSeo(page, lookup, { renderVersion })).toBe(before);
    expect(before).toContain(`--bg-image:url(${BIG})`);
    expect(before).not.toContain('<style');

    const reads: string[] = [];
    const spy = { ...lookup, byUrl: { get: (url: string) => { reads.push(url); return lookup.byUrl.get(url); } } as unknown as typeof lookup.byUrl };
    transformBodyForSeo(page, spy, { renderVersion: 24 });
    expect(reads).not.toContain(BIG);
    expect(leadingBackgroundPreloads(before, spy, { renderVersion: 24 })).toEqual([{ href: BIG }]);
    expect(reads).not.toContain(BIG);
  });

  it('points a known background at its variants from render version 25', () => {
    const reads: string[] = [];
    const spy = { ...lookup, byUrl: { get: (url: string) => { reads.push(url); return lookup.byUrl.get(url); } } as unknown as typeof lookup.byUrl };
    const out = transformBodyForSeo(page, spy, { renderVersion: 25 });
    // The background's media record is read, so the route depends on its variants.
    expect(reads).toContain(BIG);

    const big = /--bg-image:var\((--tr-bg-[a-f0-9]{8}), url\(([^)]*)\)\)/.exec(out)!;
    expect(big[2]).toBe(BIG);
    const name = big[1];
    const styles = out.match(/<style data-tr-bg-variants>[\s\S]*?<\/style>/g)!;
    expect(styles).toHaveLength(1);
    const css = styles[0]!;
    // Phones: the 1024 variant as WebP, larger screens: 1920.
    expect(css).toContain(`:root{${name}:url("${v(BIG, 'w1024', 'webp')}")`);
    expect(css).toContain(`@media (min-width: 768px){:root{${name}:url("${v(BIG, 'w1920', 'webp')}")`);
    // AVIF where image-set() with type() works.
    expect(css).toContain('@supports (background-image:image-set(url("a") type("image/avif")))');
    expect(css).toContain(`${name}:image-set(url("${v(BIG, 'w1024', 'avif')}") type("image/avif"), url("${v(BIG, 'w1024', 'webp')}") type("image/webp"))`);
    expect(css).toContain(`${name}:image-set(url("${v(BIG, 'w1920', 'avif')}") type("image/avif"), url("${v(BIG, 'w1920', 'webp')}") type("image/webp"))`);
    expect(css).not.toContain(`url("${BIG}")`);
    // An image narrower than 1024px uses its full width everywhere: no wide override.
    const small = /--bg-image:var\((--tr-bg-[a-f0-9]{8}), url\(([^)]*)\)\)/g;
    const names = [...out.matchAll(small)].map(match => [match[1], match[2]]);
    expect(names.map(([, url]) => url)).toEqual([BIG, BIG, SMALL]);
    const smallName = names[2]![0]!;
    expect(css).toContain(`${smallName}:url("${v(SMALL, 'original', 'webp')}")`);
    expect(css.match(new RegExp(smallName, 'g'))).toHaveLength(2);
    // The same image shares one variable.
    expect(names[0]![0]).toBe(names[1]![0]);
    // The <style> comes right before the first background that uses it.
    expect(out.indexOf('<style data-tr-bg-variants>')).toBe(0);

    // The head preloads the variants that CSS picks, not the original.
    expect(leadingBackgroundImage(out)).toBe(BIG);
    expect(leadingBackgroundPreloads(out, lookup, { renderVersion: 25 })).toEqual([
      { href: v(BIG, 'w1024', 'avif'), type: 'image/avif', media: '(max-width: 767px)' },
      { href: v(BIG, 'w1920', 'avif'), type: 'image/avif', media: '(min-width: 768px)' },
    ]);
    const smallFirst = transformBodyForSeo(`<section data-block="container" style="--bg-image:url(${SMALL})"><h2>x</h2></section>`, lookup, { renderVersion: 25 });
    expect(leadingBackgroundPreloads(smallFirst, lookup, { renderVersion: 25 })).toEqual([{ href: v(SMALL, 'original', 'avif'), type: 'image/avif' }]);
  });

  it('leaves unknown, external and empty backgrounds untouched', () => {
    const html = '<!doctype html><html><head><title>x</title></head><body>'
      + tile('https://other.example.com/x.jpg')
      + tile('/media/unknown.jpg')
      + '<section data-block="hero" style="--layout:full-image;--bg-image:url()"><h2>Hero</h2></section>'
      + tile('data:image/png;base64,AAA')
      + '</body></html>';
    expect(transformBodyForSeo(html, lookup, { renderVersion: 25 })).toBe(transformBodyForSeo(html, lookup, {}));
    expect(transformBodyForSeo(html, lookup, { renderVersion: 25 })).toContain('--bg-image:url()');
    expect(leadingBackgroundPreloads(tile('https://other.example.com/x.jpg'), lookup, { renderVersion: 25 })).toEqual([{ href: 'https://other.example.com/x.jpg' }]);
  });

  it('puts the <style> in a document\'s head, and in front of a fragment for the page to move', () => {
    const html = `<!doctype html><html><head><title>x</title></head><body>${tile(BIG)}</body></html>`;
    const out = transformBodyForSeo(html, lookup, { renderVersion: 25, leadingImage: false });
    expect(out.startsWith('<!doctype html>')).toBe(true);
    expect(out.indexOf('<style data-tr-bg-variants>')).toBeLessThan(out.indexOf('</head>'));
    expect(out).toContain(`<body>${tile(BIG).slice(0, 3)}`);
    const fragment = transformBodyForSeo(`<header data-block="header">${tile(SMALL)}</header>`, lookup, { renderVersion: 25, leadingImage: false });
    expect(fragment).toMatch(/^<style data-tr-bg-variants>/);
    expect(fragment).toContain(`url("${v(SMALL, 'original', 'webp')}")`);
    const split = takeBackgroundVariantStyle(fragment);
    expect(split.html).toMatch(/^<header data-block="header"><[a-z]+ [^>]*--bg-image:var\(--tr-bg-[a-f0-9]{8}, url\(https:\/\/media\.example\.com\/tiles\/small\.jpg\)\)/);
    expect(split.style).toMatch(/^<style data-tr-bg-variants>.*<\/style>$/);
    expect(takeBackgroundVariantStyle('<p>x</p>')).toEqual({ html: '<p>x</p>', style: '' });
  });

  it('is idempotent and leaves inert markup alone', () => {
    const html = `${tile(BIG)}<template>${tile(SMALL)}</template><!-- ${tile(SMALL)} -->`;
    const once = transformBodyForSeo(html, lookup, { renderVersion: 25 });
    expect(transformBodyForSeo(once, lookup, { renderVersion: 25 })).toBe(once);
    expect(once).toContain(`<template>${tile(SMALL)}</template><!-- ${tile(SMALL)} -->`);
    expect(once.match(/<style/g)).toHaveLength(1);
  });

  it('keeps the original for media without WebP variants', () => {
    const plain = buildMediaLookup([{ ...media(BIG, 4000), variants: [] } as Media]);
    const out = transformBodyForSeo(tile(BIG), plain, { renderVersion: 25 });
    expect(out).toBe(tile(BIG));
    expect(leadingBackgroundPreloads(out, plain, { renderVersion: 25 })).toEqual([{ href: BIG }]);
  });
});
