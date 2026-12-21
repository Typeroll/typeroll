// An image whose aspect ratio is auto keeps its space before it loads.
//
// A declared `aspect-ratio: auto` outranks the ratio the browser takes from an
// image's width and height attributes (`auto <width> / <height>`), so such an
// image was 0 px tall until it loaded and the page jumped (CLS). The auto case
// now declares no aspect ratio; every other ratio, and a ratio per screen
// width, is declared as before. This is a fix on every render version: after
// loading, an image renders as before.
import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, LATEST_RENDER_VERSION, renderBlocks } from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const css = (block: Block, version: number) => collectBlockAssets([block], registry, { renderVersion: version }).css;
const html = (block: Block, version: number) => renderBlocks([block], { registry, renderVersion: version });

/** Every rule whose selector names `target` and whose body declares aspect-ratio. */
function aspectRules(stylesheet: string, target: string): string[] {
  return [...stylesheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector, body]) => selector.includes(target) && /(^|[;\s])aspect-ratio\s*:/.test(body))
    .map(([, selector, body]) => `${selector.trim()} { ${body.trim()} }`);
}

const image = (aspect_ratio: unknown): Block => ({ id: 'img', type: 'core/image', data: { src: '/media/logo.png', alt: 'Logo', original_width: 359, original_height: 144, aspect_ratio } });
const card = (image_aspect: unknown): Block => ({ id: 'card', type: 'core/post_card', data: { title: 'News', url: '/news/', image: '/media/photo.jpg', image_aspect } });
const versions = [1, 16, 36, LATEST_RENDER_VERSION];

describe('an image with an auto aspect ratio declares none', () => {
  it.each(versions)('Image block, render version %i', version => {
    const rules = aspectRules(css(image('auto'), version), '.block-image-frame img');
    expect(rules).toEqual(['[data-block="image"]:where(:not([data-aspect="auto"], [data-aspect=""]), [data-responsive-aspect]) .block-image-frame img { aspect-ratio:var(--image-aspect,auto); }']);
    const markup = html(image('auto'), version);
    expect(markup).toContain('data-aspect="auto"');
    expect(markup).toMatch(/<img [^>]*width="359" height="144"/);
    expect(markup).not.toContain('data-responsive-aspect');
    // A fixed ratio still reaches the image.
    expect(html(image('16:9'), version)).toContain('data-aspect="16:9"');
  });

  it.each(versions)('Post card, render version %i', version => {
    expect(aspectRules(css(card('auto'), version), '.block-postcard-image').filter(rule => !rule.includes('placeholder')))
      .toEqual(['[data-block="post_card"]:where(:not([data-aspect="auto"], [data-aspect=""]), [data-responsive-aspect]) .block-postcard-image { aspect-ratio:var(--card-image-aspect,auto); }']);
  });

  it.each([16, LATEST_RENDER_VERSION])('Team member photo, render version %i', version => {
    const block: Block = { id: 'tm', type: 'core/team_member', data: { name: 'Ada', photo: '/media/ada.jpg', photo_aspect: 'auto' } };
    expect(aspectRules(css(block, version), '.block-team-photo'))
      .toEqual(['[data-block="team_member"]:where(:not([data-photo-aspect="auto"])) .block-team-photo { aspect-ratio: var(--team-photo-aspect, 1); }']);
    expect(html(block, version)).toContain('data-photo-aspect="auto"');
  });

  it('split hero image from render version 36', () => {
    const hero: Block = { id: 'h', type: 'core/hero', data: { heading: 'Hi', image: '/media/a.jpg', layout: 'split-left', aspect_ratio: 'auto' } };
    const autoRules = aspectRules(css(hero, LATEST_RENDER_VERSION), '.block-hero-media img').filter(rule => rule.includes('[data-aspect="auto"]'));
    expect(autoRules).toEqual(['[data-block="hero"]:not([data-layout="full-image"])[data-aspect="auto"]:where([data-responsive-aspect]) .block-hero-media img { aspect-ratio:var(--hero-aspect, auto); }']);
    expect(html(hero, LATEST_RENDER_VERSION)).not.toContain('data-responsive-aspect');
  });
});

describe('a ratio per screen width is declared at every width, as before', () => {
  it('marks the Image block, so a wider width gets its ratio when the phone value is auto', () => {
    for (const version of versions) {
      const markup = html(image({ mobile: 'auto', desktop: '16:9' }), version);
      expect(markup).toContain('data-responsive-aspect="true"');
      expect(markup).toContain('data-aspect="auto"');
    }
    expect(html(card({ mobile: 'auto', desktop: 'square' }), LATEST_RENDER_VERSION)).toContain('data-responsive-aspect="true"');
  });

  it('marks a hero only from render version 36, where its ratio per width reaches the image', () => {
    const hero = (version: number) => html({ id: 'h', type: 'core/hero', data: { heading: 'Hi', image: '/media/a.jpg', layout: 'split-left', aspect_ratio: { mobile: 'auto', desktop: '16:9' } } }, version);
    expect(hero(35)).not.toContain('data-responsive-aspect');
    expect(hero(36)).toContain('data-responsive-aspect="true"');
  });
});
