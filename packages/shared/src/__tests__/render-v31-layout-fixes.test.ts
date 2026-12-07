import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, renderBlocks } from '../index';
import type { Block } from '../index';

// Render version 31 (UX audit F059, F060, I018): published layout fixes that
// leave version 30 and older unchanged.
const registry = buildCoreBlockRegistry();
const css = (block: Block, renderVersion: number) => collectBlockAssets([block], registry, { renderVersion }).css;
const html = (block: Block, renderVersion: number) => renderBlocks([block], { registry, renderVersion });

describe('hero aspect ratio beside the text (render version 31)', () => {
  const hero: Block = { id: 'h', type: 'core/hero', data: { heading: 'Seasonal food', image: '/hero.svg', layout: 'split-right', image_fit: 'cover', aspect_ratio: '4:3' } };
  const rule = '[data-block="hero"]:not([data-layout="full-image"])[data-aspect] { aspect-ratio:auto; }';

  it('gives the ratio to the image of a split or centred hero, not to the whole hero', () => {
    const styles = css(hero, 31);
    expect(styles).toContain(rule);
    expect(styles).toContain('[data-block="hero"]:not([data-layout="full-image"])[data-aspect="4:3"] .block-hero-media img { aspect-ratio:4/3; }');
    expect(styles).toContain('object-fit:var(--hero-fit, cover);');
    // A full-image hero keeps the section ratio.
    expect(styles).toContain('[data-block="hero"][data-aspect="4:3"] { aspect-ratio:4/3; }');
  });

  it('keeps the whole-hero ratio before version 31', () => {
    expect(css(hero, 30)).not.toContain(rule);
  });
});

describe('testimonial role and company (render version 31)', () => {
  const quote = (data: Record<string, unknown>): Block => ({ id: 't', type: 'core/testimonial', data: { quote: '<p>Great</p>', name: 'Anna', ...data } });
  const role = (out: string) => out.match(/<span class="block-testimonial-role">([\s\S]*?)<\/span>\n/)![1];

  it('separates role and company only when both are set', () => {
    expect(role(html(quote({ role: 'Regular' }), 31))).toBe('Regular');
    expect(role(html(quote({ company: 'Café' }), 31))).toBe('Café');
    expect(role(html(quote({ role: 'Regular', company: 'Café' }), 31))).toBe('Regular<span class="block-testimonial-sep">, </span>Café');
  });

  it('also in a Testimonials list', () => {
    const list: Block = { id: 'l', type: 'core/testimonials', data: { layout: 'grid', items: [{ quote: '<p>Great</p>', name: 'Anna', role: 'Regular' }] } };
    expect(html(list, 31)).not.toContain('block-testimonial-sep');
  });

  it('keeps the separator before version 31', () => {
    expect(role(html(quote({ role: 'Regular' }), 30))).toBe('Regular<span class="block-testimonial-sep">, </span>');
  });
});

describe('before and after pictures (render version 31)', () => {
  const block: Block = { id: 'b', type: 'core/before_after', data: { before_image: '/before.jpg', after_image: '/after.jpg' } };
  const rule = '[data-block="before_after"] .block-ba-pane > picture { display:contents; }';

  it('lets a picture published in <picture> fill its pane', () => {
    expect(css(block, 31)).toContain(rule);
    expect(css(block, 30)).not.toContain(rule);
  });
});

describe('a video file without a poster (render version 31)', () => {
  const video = (data: Record<string, unknown>): Block => ({ id: 'v', type: 'core/video', data: { source: 'url', video_url: '/film.mp4', ...data } });

  it('preloads metadata so the first frame shows', () => {
    expect(html(video({}), 31)).toContain('preload="metadata"');
    expect(html(video({ poster: '/still.jpg' }), 31)).toContain('preload="none"');
    expect(html(video({}), 30)).toContain('preload="none"');
  });
});

describe('empty blocks (render version 31)', () => {
  it('hides an audio block without a file outside the editor canvas', () => {
    const audio: Block = { id: 'a', type: 'core/audio', data: {} };
    expect(html(audio, 31)).toContain('src=""');
    const rule = '[data-block="audio"]:not([data-block-id]):has(.block-audio-player[src=""]) { display:none; }';
    expect(css(audio, 31)).toContain(rule);
    expect(css(audio, 30)).not.toContain(rule);
  });

  it('lets an empty list or timeline take no space', () => {
    const list: Block = { id: 'l', type: 'core/testimonials', data: { items: [] } };
    const timeline: Block = { id: 't', type: 'core/timeline', data: { items: [] } };
    const listRule = '[data-block="repeater"]:not([data-block-id]):not(:has(> :not(.tr-carousel-track), > .tr-carousel-track > *)) { display: none; }';
    const timelineRule = '[data-block="timeline"]:not([data-block-id]):not(:has(.block-timeline-item)) { display:none; }';
    expect(css(list, 31)).toContain(listRule);
    expect(css(timeline, 31)).toContain(timelineRule);
    expect(css(list, 30)).not.toContain(listRule);
    expect(css(timeline, 30)).not.toContain(timelineRule);
  });
});
