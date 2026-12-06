// From render version 31 an Image block, or a Gallery picture, with empty alt
// text uses the alt text the picture has in the media library. Older render
// versions publish the empty alt text exactly as before.
import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, buildMediaLookup, LIBRARY_ALT_MARKER, renderBlocks, resolveLibraryAltMarkers, transformBodyForSeo } from '../index.js';
import type { Block, Media } from '../types.js';

const registry = buildCoreBlockRegistry();
const lookup = buildMediaLookup([
  { id: 'm1', cdn_url: 'https://media.example/brygga.jpg', filename: 'IMG_2042.jpg', alt_text: 'Föreningens brygga vid sjön i kvällsljus' },
  { id: 'm2', cdn_url: 'https://media.example/plain.jpg', filename: 'plain.jpg' },
] as Media[]);
const render = (blocks: Block[], renderVersion: number) => renderBlocks(blocks, { registry, renderVersion });
const published = (blocks: Block[], renderVersion: number) => transformBodyForSeo(render(blocks, renderVersion), lookup, { renderVersion });
const images = (html: string) => [...html.matchAll(/<img\b[^>]*>/g)].map(match => match[0]);
/** The alt text of an <img>; the transform writes an empty one as a bare `alt`. */
const altOf = (tag: string) => { const match = /\salt(?:="([^"]*)")?(?=[\s/>])/.exec(tag); return match ? match[1] ?? '' : undefined; };
const image = (data: Record<string, unknown>): Block => ({ id: 'i', type: 'core/image', data });
const gallery = (items: Array<Record<string, unknown>>): Block => ({ id: 'g', type: 'core/gallery', data: { items } });

describe('library alt text', () => {
  it('fills an empty Image block alt from the library on render version 31, and removes the marker', () => {
    const html = published([image({ src: 'https://media.example/brygga.jpg', alt: '' })], 31);
    expect(images(html)[0]).toContain('alt="Föreningens brygga vid sjön i kvällsljus"');
    expect(html).not.toContain(LIBRARY_ALT_MARKER);
  });

  it('fills every Gallery picture without its own alt text', () => {
    const html = published([gallery([{ src: 'https://media.example/brygga.jpg' }, { src: 'https://media.example/plain.jpg' }, { src: 'https://media.example/brygga.jpg', alt: 'Bryggan' }])], 31);
    const alts = images(html).map(altOf);
    expect(alts).toEqual(['Föreningens brygga vid sjön i kvällsljus', '', 'Bryggan']);
    expect(html).not.toContain(LIBRARY_ALT_MARKER);
  });

  it('keeps alt text written in the block', () => {
    expect(images(published([image({ src: 'https://media.example/brygga.jpg', alt: 'Our jetty' })], 31))[0]).toContain('alt="Our jetty"');
  });

  it('publishes the empty alt text unchanged before render version 31', () => {
    for (const version of [1, 16, 21, 30]) {
      const blocks = [image({ src: 'https://media.example/brygga.jpg', alt: '' }), gallery([{ src: 'https://media.example/brygga.jpg' }])];
      expect(render(blocks, version)).not.toContain(LIBRARY_ALT_MARKER);
      for (const tag of images(published(blocks, version))) expect(altOf(tag)).toBe('');
    }
  });

  it('does not touch an authored <img> without the marker', () => {
    expect(altOf(images(transformBodyForSeo('<p><img src="https://media.example/brygga.jpg" alt=""></p>', lookup, { renderVersion: 31 }))[0]!)).toBe('');
  });
});

describe('the library alt marker outside the full SEO transform', () => {
  const marked = `<img src="https://media.example/brygga.jpg" alt="" ${LIBRARY_ALT_MARKER} loading="lazy" /><img src="https://media.example/plain.jpg" alt="" ${LIBRARY_ALT_MARKER} />`;

  it('resolves and removes the marker in markup the transform gives up on', () => {
    // A NUL byte makes the transform return its input; the marker must still not reach the page.
    const out = transformBodyForSeo(`${marked}\u0000`, lookup);
    expect(out).not.toContain(LIBRARY_ALT_MARKER);
    expect(out).toContain('alt="Föreningens brygga vid sjön i kvällsljus"');
    expect(out).toContain('<img src="https://media.example/plain.jpg" alt="" />');
  });

  it('resolves previews and strips the marker without a lookup', () => {
    expect(resolveLibraryAltMarkers(marked, lookup)).not.toContain(LIBRARY_ALT_MARKER);
    expect(resolveLibraryAltMarkers(marked)).toBe('<img src="https://media.example/brygga.jpg" alt="" loading="lazy" /><img src="https://media.example/plain.jpg" alt="" />');
    expect(resolveLibraryAltMarkers('<p>no images</p>', lookup)).toBe('<p>no images</p>');
  });
});
