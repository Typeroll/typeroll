import { describe, expect, it, vi } from 'vitest';
import { Parser } from 'htmlparser2';
import { pageImagePriority, withPageImagePreconnect } from '../page-image-priority.js';
import { buildMediaLookup, transformBodyForSeo } from '../seo-transform.js';

const origin = 'https://site.example/';
const hero = '<img src="https://media.example/hero.avif" loading="eager" fetchpriority="high">';
const document = (body: string, head = '') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

describe('complete page image priority', () => {
  it('finds the explicit outer main and excludes header/footer priorities from the body hint', () => {
    const body = `<header><img src="https://header.example/logo" fetchpriority="high"></header><main><section>${hero}</section></main><footer><img src="https://footer.example/banner" fetchpriority="high"></footer>`;
    const html = document(body), result = pageImagePriority(html, origin);
    expect(html.slice(result.body!.start, result.body!.end)).toBe(`<section>${hero}</section>`);
    expect(result.preconnectOrigin).toBe('https://media.example');
    expect(withPageImagePreconnect(html, origin)).toContain('<link rel="preconnect" href="https://media.example" data-tr-image-preconnect></head>');
  });

  it('ignores apparent main/image/head tags inside raw text, comments and nested templates', () => {
    const fake = `<main>${hero}</main></head>`;
    const html = document(`<template><template>${fake}</template>${fake}</template><main>${hero}</main>`, `<script>const text=${JSON.stringify(fake)};</script><style>x::before{content:'${fake}'}</style><!-- ${fake} -->`);
    const result = pageImagePriority(html, origin);
    expect(html.slice(result.body!.start, result.body!.end)).toBe(hero);
    expect(result.preconnectOrigin).toBe('https://media.example');
    expect(withPageImagePreconnect(html, origin)).toContain('data-tr-image-preconnect></head><body>');
  });

  it.each(['iframe', 'xmp', 'noembed', 'noframes'])('ignores apparent high-priority images and document boundaries in %s fallback text', context => {
    const fake = '<img src="https://inert.example/fake.avif" fetchpriority="high"><main>not the body</main></head>';
    const body = `<${context}>${fake}</${context}>${hero}`;
    const html = document(`<main>${body}</main>`), result = pageImagePriority(html, origin);
    expect(html.slice(result.body!.start, result.body!.end)).toBe(body);
    expect(result.preconnectOrigin).toBe('https://media.example');
    const hinted = withPageImagePreconnect(html, origin);
    expect(hinted).toContain('<link rel="preconnect" href="https://media.example" data-tr-image-preconnect></head>');
    expect(hinted).not.toContain('href="https://inert.example"');
  });

  it('refuses a document boundary swallowed by plaintext rather than reading apparent following image tags', () => {
    const html = document(`<main><plaintext><img src="https://inert.example/fake.avif" fetchpriority="high"></plaintext>${hero}</main>`);
    expect(pageImagePriority(html, origin).body).toBeNull();
    expect(pageImagePriority(html, origin).preconnectOrigin).toBeNull();
    expect(withPageImagePreconnect(html, origin)).toBe(html);
  });

  it.each(['<main>' + hero, '<main>' + hero + '</main><main></main>', '<main><main>' + hero + '</main></main>'])('omits a hint when main bounds are not provable: %s', body => {
    const html = document(body), result = pageImagePriority(html, origin);
    expect(result.body).toBeNull();
    expect(result.preconnectOrigin).toBeNull();
    expect(withPageImagePreconnect(html, origin)).toBe(html);
  });

  it.each([
    '<img src="/same-origin" loading="eager" fetchpriority="high">',
    '<img src="http://media.example/insecure" fetchpriority="high">',
    '<img src="https://user:secret@media.example/private" fetchpriority="high">',
    '<img src="javascript:alert(1)" fetchpriority="high">',
    '<img src="https://media.example/lazy" loading="lazy" fetchpriority="high">',
    '<img src="https://media.example/cors" crossorigin="anonymous" fetchpriority="high">',
    '<img src="https://media.example/default">',
  ])('does not speculate or change image fetch credentials: %s', image => {
    expect(pageImagePriority(image, origin).preconnectOrigin).toBeNull();
  });

  it('hints one shared picture origin, and refuses to guess across art-directed origins or inline candidates', () => {
    expect(pageImagePriority(`<picture><source media="(max-width: 700px)" srcset="https://media.example/mobile.avif 320w, https://media.example/mobile-big.avif 640w">${hero}</picture>`, origin).preconnectOrigin).toBe('https://media.example');
    expect(pageImagePriority(`<picture><source srcset="https://mobile.example/image.avif 320w">${hero}</picture>`, origin).preconnectOrigin).toBeNull();
    expect(pageImagePriority(`<picture><source srcset="data:image/png;base64,abc">${hero}</picture>`, origin).preconnectOrigin).toBeNull();
    expect(pageImagePriority(`<base href="https://other.example/">${hero}`, origin).preconnectOrigin).toBeNull();
    expect(pageImagePriority(hero, origin, '<base href="https://other.example/">').preconnectOrigin).toBeNull();
  });

  it('preserves existing author hints and is idempotent', () => {
    const html = document(`<main>${hero}</main>`, '<link rel="preconnect" href="https://media.example/" data-author>');
    expect(withPageImagePreconnect(html, origin)).toBe(html);
    expect(pageImagePriority(hero, origin, '<link rel="preconnect" href="https://media.example/">').preconnectOrigin).toBeNull();
    const once = withPageImagePreconnect(document(`<main>${hero}</main>`), origin);
    expect(withPageImagePreconnect(once, origin)).toBe(once);
  });

  it('keeps oversized input outside the automatic policy', () => {
    expect(pageImagePriority('x'.repeat(8 * 1024 * 1024 + 1), origin)).toMatchObject({ body: null, document: true, preconnectOrigin: null });
    expect(pageImagePriority('<div></div>'.repeat(100_001), origin).preconnectOrigin).toBeNull();
    expect(pageImagePriority(`<html><head><main>${hero}</main></head><body></body></html>`, origin).body).toBeNull();
  });

  it('stops tokenization at the first out-of-body main without traversing the remaining malformed suffix', () => {
    const opened = vi.spyOn(Parser.prototype, 'onopentagname');
    const paused = vi.spyOn(Parser.prototype, 'pause');
    try {
      const prefix = '<html><head></head>' + '<div>'.repeat(500);
      const invalid = prefix + '<main>' + '<main>'.repeat(20_000) + hero;
      expect(pageImagePriority(invalid, origin)).toEqual({ body: null, document: true, headClose: null, preconnectOrigin: null });
      // html, head, 500 divs and the first invalid main only. No timing assumption.
      expect(opened).toHaveBeenCalledTimes(503);
      expect(paused).toHaveBeenCalledTimes(1);
    } finally { opened.mockRestore(); paused.mockRestore(); }
  });

  it('bounds parser nesting before scanning a deeply nested input suffix', () => {
    const opened = vi.spyOn(Parser.prototype, 'onopentagname');
    const paused = vi.spyOn(Parser.prototype, 'pause');
    try {
      const html = '<html><head></head><body>' + '<div>'.repeat(20_000) + `<main>${hero}</main>`;
      expect(pageImagePriority(html, origin)).toEqual({ body: null, document: true, headClose: null, preconnectOrigin: null });
      expect(opened.mock.calls.length).toBeLessThanOrEqual(1026);
      expect(paused).toHaveBeenCalledTimes(1);
    } finally { opened.mockRestore(); paused.mockRestore(); }
  });

  it('also bounds nesting in the optional author head fragment without consuming its entire suffix', () => {
    const opened = vi.spyOn(Parser.prototype, 'onopentagname');
    const paused = vi.spyOn(Parser.prototype, 'pause');
    try {
      expect(pageImagePriority(hero, origin, '<div>'.repeat(20_000)).preconnectOrigin).toBeNull();
      expect(opened.mock.calls.length).toBeLessThanOrEqual(1026);
      expect(paused).toHaveBeenCalledTimes(1);
    } finally { opened.mockRestore(); paused.mockRestore(); }
  });

  it('tracks active body ancestry through bounded nesting and ignores body-like inert markup', () => {
    const nested = '<div>'.repeat(64) + hero + '</div>'.repeat(64);
    const html = document(`<template><body><main>${hero}</main></body></template><main>${nested}</main>`);
    const result = pageImagePriority(html, origin);
    expect(html.slice(result.body!.start, result.body!.end)).toBe(nested);
    expect(result.preconnectOrigin).toBe('https://media.example');
    expect(pageImagePriority(`<html><head><template><body></body></template><main>${hero}</main></head></html>`, origin))
      .toEqual({ body: null, document: true, headClose: null, preconnectOrigin: null });
  });

  it('defers saved-fragment defaults until a template hero and all prose blocks are composed', () => {
    const lookup = buildMediaLookup([]);
    const saved = transformBodyForSeo('<img src="/article.jpg">', lookup, { deferImageLoading: true });
    expect(saved).not.toMatch(/loading=|fetchpriority=/);
    const composed = transformBodyForSeo(`${hero}<p>${'Long article. '.repeat(1000)}</p><div data-block="prose">${saved}</div>`, lookup);
    const images = composed.match(/<img\b[^>]*>/g)!;
    expect(images[0]).toContain('loading="eager"');
    expect(images[0]).toContain('fetchpriority="high"');
    expect(images[1]).toContain('loading="lazy"');
    expect(images[1]).not.toContain('fetchpriority');
    // Unknown historic eager attributes are author choices, not migration proof.
    const explicit = transformBodyForSeo(`${hero}<img src="/later" loading="eager" fetchpriority="high">`, lookup);
    expect(explicit.match(/fetchpriority="high"/g)).toHaveLength(2);
  });

  it('retains responsive dimensions and auto sizing while loading is deferred, then resolves the actual leading image', () => {
    const lookup = buildMediaLookup([{ id: 'article', cdn_url: '/article.jpg', width: 1200, height: 800,
      variants: [{ width: 640, format: 'avif', cdn_url: 'https://media.example/article.avif', size_bytes: 100 }] }] as never);
    const saved = transformBodyForSeo('<img src="/article.jpg">', lookup, { deferImageLoading: true });
    expect(saved).toContain('width="1200"'); expect(saved).toContain('height="800"');
    expect(saved).toContain('sizes="auto, 100vw"'); expect(saved).not.toContain('fetchpriority');
    const withHero = transformBodyForSeo(hero + saved, lookup);
    expect(withHero).toContain('sizes="auto, 100vw"');
    expect(withHero.match(/<img\b[^>]*>/g)![1]).toContain('loading="lazy"');
    const alone = transformBodyForSeo(saved, lookup);
    expect(alone).toContain('loading="eager"'); expect(alone).toContain('fetchpriority="high"');
    expect(alone).not.toContain('sizes="auto,');
  });
});
