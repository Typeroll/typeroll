// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"handleDisabledFileLoadingAsSuccess": true}}
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCoreBlockRegistry, renderBlocks, ACCESSIBLE_MOTION_RENDER_VERSION, READABLE_TEXT_RENDER_VERSION } from '../index';
import type { Block } from '../index';
import { heroVideoHtml, VIDEO_FACADE_RUNTIME } from '../block-media.js';
import {
  effectAssets, BACKGROUND_MEDIA_V27_CSS, BACKGROUND_MEDIA_V29_CSS, DECORATIVE_VIDEO_RUNTIME, LIGHTBOX_CSS, LIGHTBOX_V29_CSS,
  MOTION_CSS, MOTION_RUNTIME, MOTION_RUNTIME_V29, TEXT_OVER_MEDIA_CSS, TEXT_OVER_MEDIA_V29_CSS,
} from '../block-effects.js';
import { contrastRatio, parseColor } from '../contrast.js';

// Render version 29: decorative autoplaying video pauses off-screen and shows
// its poster for reduced motion; text on background media, plates and the
// lightbox keeps WCAG 2 AA over any picture; entrance motion always ends
// visible. A hero's phone video and the video facade's focus apply on every
// version: the first changes nothing until set, the second only focus.
const registry = buildCoreBlockRegistry();
const hero = (data: Record<string, unknown> = {}): Block => ({ id: 'h', type: 'core/hero', data: { heading: 'Hero', image: '/media/still.jpg', video_url: '/media/loop.mp4', ...data } });
const loopVideo = (data: Record<string, unknown> = {}): Block => ({ id: 'v', type: 'core/video', data: { source: 'url', video_url: '/media/loop.mp4', autoplay: true, loop: true, controls: false, ...data } });
const js = (blocks: Block[], version: number) => effectAssets(blocks, version).js.join('\n');
const css = (blocks: Block[], version: number) => effectAssets(blocks, version).css.join('\n');

/** `top` (a translucent rgb()) composited over an opaque `bottom`, as rgb(). */
function over(top: string, bottom: string): string {
  const [r, g, b, a] = parseColor(top)!;
  const [R, G, B] = parseColor(bottom)!;
  return `rgb(${r * a + R * (1 - a)}, ${g * a + G * (1 - a)}, ${b * a + B * (1 - a)})`;
}

/** A plate's default background in the given CSS. */
function plate(source: string, panel: string): string {
  return source.match(new RegExp(`:is\\(\\[data-panel="${panel}"\\][^{]*\\{[^}]*?background:var\\(--panel-bg, (rgb\\([^)]*\\))\\)`))![1]!;
}

/** A plate rule's declarations. */
function plateRule(source: string, panel: string): string {
  return source.match(new RegExp(`:is\\(\\[data-panel="${panel}"\\][^{]*\\{([^}]*)\\}`))![1]!;
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; document.head.innerHTML = ''; });

describe('hero phone video (every render version)', () => {
  const type = registry.get('core/hero')!;

  it('declares video_phone as an optional video without a render version', () => {
    const field = type.schema.find(item => item.name === 'video_phone')!;
    expect(field).toMatchObject({ type: 'url', media: 'video' });
    expect(field.min_render_version).toBeUndefined();
  });

  it('keeps the video markup without a phone video', () => {
    expect(heroVideoHtml({ video_url: '/media/loop.mp4', image: '/media/still.jpg' }, 'en', false))
      .toBe('<video class="block-hero-video" src="/media/loop.mp4" poster="/media/still.jpg" autoplay muted loop playsinline preload="metadata" aria-hidden="true"></video>');
    for (const version of [7, 28, 29]) {
      expect(renderBlocks([hero({ video_phone: '' })], { registry, renderVersion: version })).toBe(renderBlocks([hero()], { registry, renderVersion: version }));
    }
  });

  it('lets the browser choose the file while parsing: large first with a media condition, phone last', () => {
    const html = renderBlocks([hero({ video_phone: '/media/loop-phone.mp4' })], { registry, renderVersion: 28 });
    const video = html.match(/<video class="block-hero-video"[^>]*>.*?<\/video>/)![0];
    // No src: with one the browser would ignore the <source> elements and phones would load the large file.
    expect(video).not.toMatch(/<video[^>]* src=/);
    // Autoplay as before: the video does not start later.
    expect(video).toMatch(/ autoplay muted loop playsinline preload="metadata"/);
    expect(video).toContain('<source src="/media/loop.mp4" media="(min-width: 768px)" /><source src="/media/loop-phone.mp4" /></video>');
  });

  it('ignores a phone video that is the same file or not a file', () => {
    for (const video_phone of ['/media/loop.mp4', 'https://youtu.be/dQw4w9WgXcQ']) {
      expect(heroVideoHtml({ video_url: '/media/loop.mp4', video_phone }, 'en', false)).not.toContain('<source');
    }
    expect(heroVideoHtml({ video_phone: '/media/loop-phone.mp4' }, 'en', false)).toBe('');
  });
});

describe('video facade focus (every render version)', () => {
  it('moves focus onto the player and keeps the player in the tab order', () => {
    document.body.innerHTML = renderBlocks([{ id: 'v', type: 'core/video', data: { source: 'youtube', video_url: 'https://youtu.be/dQw4w9WgXcQ', click_to_load: true } }], { registry, renderVersion: 28 });
    let init: ((el: Element) => void) | undefined;
    vi.stubGlobal('TyperollBlocks', { register: (_id: string, fn: (el: Element) => void) => { init = fn; } });
    // An empty srcdoc keeps happy-dom from trying to load the player's page.
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const created = create(tag);
      if (tag === 'iframe') created.setAttribute('srcdoc', '');
      return created;
    }) as typeof document.createElement);
    new Function(VIDEO_FACADE_RUNTIME)();
    const el = document.querySelector('[data-block="video"]')!;
    init!(el);
    (el.querySelector('.tr-video-facade') as HTMLElement).click();
    const frame = el.querySelector('iframe')!;
    expect(frame.src).toContain('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(frame.hasAttribute('tabindex')).toBe(false);
    expect(frame.tabIndex).not.toBe(-1);
    expect(document.activeElement).toBe(frame);
  });
});

describe('decorative video (render version 29)', () => {
  it('is version 29 and ships only where such a video is', () => {
    expect(ACCESSIBLE_MOTION_RENDER_VERSION).toBe(29);
    expect(js([hero()], 29)).toContain(DECORATIVE_VIDEO_RUNTIME);
    expect(js([loopVideo()], 29)).toContain(DECORATIVE_VIDEO_RUNTIME);
    expect(js([loopVideo({ controls: true })], 29)).not.toContain('decorative video');
    expect(js([loopVideo({ loop: false })], 29)).not.toContain('decorative video');
    expect(js([hero({ video_url: '' })], 29)).not.toContain('decorative video');
    expect(js([hero(), loopVideo()], 28)).not.toContain('decorative video');
  });

  /** Runs the runtime over `blocks` with a controllable observer and media element. */
  function mount(blocks: Block[], options: { reduced?: boolean } = {}) {
    document.body.innerHTML = renderBlocks(blocks, { registry, renderVersion: 29 });
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: query.includes('reduce') && options.reduced === true, media: query })) as never;
    const observers: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() { observers.push(this.callback); }
      disconnect() {}
    });
    const videos = [...document.querySelectorAll('video')].map((video) => {
      const state = { paused: true, plays: 0, pauses: 0, loads: 0 };
      Object.defineProperty(video, 'paused', { get: () => state.paused, configurable: true });
      video.play = () => { state.plays++; state.paused = false; video.dispatchEvent(new Event('play')); return Promise.resolve(); };
      video.pause = () => { state.pauses++; state.paused = true; };
      video.load = () => { state.loads++; };
      return { video, state };
    });
    new Function(DECORATIVE_VIDEO_RUNTIME)();
    return { videos, observers };
  }

  it('pauses a playing video while it is entirely off-screen and resumes it when back', () => {
    const { videos: [{ video, state }], observers: [seen] } = mount([loopVideo()]);
    video.play();
    seen!([{ isIntersecting: false }]);
    expect(state.paused).toBe(true);
    seen!([{ isIntersecting: true }]);
    expect(state.paused).toBe(false);
    expect(state.plays).toBe(2);
  });

  it('holds an autoplay that starts off-screen until the video is in view', () => {
    const { videos: [{ video, state }], observers: [seen] } = mount([hero()]);
    seen!([{ isIntersecting: false }]);
    video.play();
    expect(state.paused).toBe(true);
    seen!([{ isIntersecting: true }]);
    expect(state.paused).toBe(false);
  });

  it('leaves a video the visitor paused paused', () => {
    const { videos: [{ state }], observers: [seen] } = mount([hero()]);
    seen!([{ isIntersecting: false }]);
    seen!([{ isIntersecting: true }]);
    expect(state.plays).toBe(0);
  });

  it('shows the poster instead of playing a looping video for reduced motion, and leaves the hero to its own script', () => {
    const { videos, observers } = mount([hero(), loopVideo({ poster: '/media/still.jpg' })], { reduced: true });
    const [heroVideo, loop] = videos;
    expect(loop!.video.hasAttribute('autoplay')).toBe(false);
    expect(loop!.state.pauses).toBe(1);
    expect(loop!.state.loads).toBe(1);
    expect(heroVideo!.video.hasAttribute('autoplay')).toBe(true);
    expect(heroVideo!.state.loads).toBe(0);
    expect(observers).toHaveLength(0);
  });

  it('leaves a video with controls alone', () => {
    const { observers } = mount([loopVideo({ controls: true })]);
    expect(observers).toHaveLength(0);
  });
});

describe('entrance motion ends visible (render version 29)', () => {
  it('hides an element only until it has entered', () => {
    const hiding = MOTION_CSS.split('\n').filter(line => /opacity:0|translate:0 var|scale:var/.test(line));
    expect(hiding).toHaveLength(3);
    for (const rule of hiding) expect(rule).toContain(':not([data-motion-in])');
  });

  it('keeps the entry line and the version 28 runtime', () => {
    expect(MOTION_RUNTIME_V29).toContain("rootMargin: '0px 0px -8% 0px'");
    const block: Block = { id: 's', type: 'core/section', data: { motion: 'fade' }, children: [] };
    expect(js([block], 28)).toContain(MOTION_RUNTIME);
    expect(js([block], 29)).toContain(MOTION_RUNTIME_V29);
  });

  function mount(scrollHeight: number) {
    document.body.innerHTML = '<section data-motion="fade" id="last"></section>';
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never;
    const entered: Element[] = [];
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} });
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: scrollHeight, configurable: true });
    const el = document.getElementById('last')!;
    el.addEventListener('typeroll:motion-in', () => entered.push(el));
    // Below the screen at load, then in the last 8% of the screen (never reaching the entry line).
    el.getBoundingClientRect = () => ({ top: 2000, bottom: 2020 }) as DOMRect;
    new Function(MOTION_RUNTIME_V29)();
    el.getBoundingClientRect = () => ({ top: window.innerHeight - 20, bottom: window.innerHeight - 2 }) as DOMRect;
    window.dispatchEvent(new Event('scroll'));
    return { el, entered };
  }

  it('lets an element below the entry line enter at the end of the page', () => {
    const { el, entered } = mount(window.innerHeight);
    expect(el.getAttribute('data-motion-in')).toBe('run');
    expect(entered).toEqual([el]);
  });

  it('waits for the entry line before the end of the page', () => {
    expect(mount(window.innerHeight * 4).el.hasAttribute('data-motion-in')).toBe(false);
  });
});

describe('readable text over media (render version 29)', () => {
  const WHITE = 'rgb(255, 255, 255)', BLACK = 'rgb(0, 0, 0)';
  const panels = (panel: string): Block => ({ id: 's', type: 'core/section', data: { background_image: '/media/still.jpg', text_panel: panel }, children: [] });

  it('is version 29 and keeps version 28 styles', () => {
    expect(READABLE_TEXT_RENDER_VERSION).toBe(29);
    const blocks = [panels('dark_glass'), { id: 'g', type: 'core/gallery', data: {} } as Block];
    expect(css(blocks, 28)).toContain(TEXT_OVER_MEDIA_CSS);
    expect(css(blocks, 28)).toContain(LIGHTBOX_CSS);
    expect(css(blocks, 28)).toContain(BACKGROUND_MEDIA_V27_CSS);
    expect(css(blocks, 29)).toContain(TEXT_OVER_MEDIA_V29_CSS);
    expect(css(blocks, 29)).toContain(LIGHTBOX_V29_CSS);
    expect(css(blocks, 29)).toContain(BACKGROUND_MEDIA_V29_CSS);
    expect(css(blocks, 29)).not.toContain(TEXT_OVER_MEDIA_CSS);
  });

  it('gives secondary text over darkened media the text colour', () => {
    expect(BACKGROUND_MEDIA_V27_CSS).toContain('--color-text-light:rgb(255 255 255 / .82)');
    expect(BACKGROUND_MEDIA_V29_CSS).toContain('[data-bg-media]:not([data-bg-own-fg]) { color:#fff; --color-text:#fff; --color-text-light:#fff; }');
  });

  it('keeps white text and secondary text at 4.5:1 on dark plates over a white picture', () => {
    for (const panel of ['dark_translucent', 'dark_glass', 'band']) {
      const ground = over(plate(TEXT_OVER_MEDIA_V29_CSS, panel), WHITE);
      expect(contrastRatio('#fff', ground), panel).toBeGreaterThanOrEqual(4.5);
      expect(plateRule(TEXT_OVER_MEDIA_V29_CSS, panel), panel).toContain('--color-text-light:#fff;');
    }
    // Version 28: dark glass at 38% and the band at 50% were below 4.5:1 over white.
    expect(contrastRatio('#fff', over(plate(TEXT_OVER_MEDIA_CSS, 'dark_glass'), WHITE))).toBeLessThan(3);
    expect(contrastRatio('#fff', over(plate(TEXT_OVER_MEDIA_CSS, 'band'), WHITE))).toBeLessThan(4.5);
    // 82% white secondary text on the darkest-allowed plate would be 4.2:1.
    expect(contrastRatio('rgb(255 255 255 / .82)', over(plate(TEXT_OVER_MEDIA_V29_CSS, 'dark_translucent'), WHITE))).toBeLessThan(4.5);
  });

  it('keeps dark text and secondary text at 4.5:1 on light plates over a black picture', () => {
    for (const panel of ['light_translucent', 'light_glass']) {
      const ground = over(plate(TEXT_OVER_MEDIA_V29_CSS, panel), BLACK);
      const rule = plateRule(TEXT_OVER_MEDIA_V29_CSS, panel);
      const text = rule.match(/--color-text:(#[0-9a-f]+)/)![1];
      const light = rule.match(/--color-text-light:(#[0-9a-f]+)/)![1];
      expect(contrastRatio(text, ground), panel).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light, ground), panel).toBeGreaterThanOrEqual(4.5);
    }
    // Version 28: #3f3f46 on light glass over black was 3.1:1.
    expect(contrastRatio('#3f3f46', over(plate(TEXT_OVER_MEDIA_CSS, 'light_glass'), BLACK))).toBeLessThan(4.5);
  });

  it('gives secondary text on a solid plate the plate text colour', () => {
    expect(plateRule(TEXT_OVER_MEDIA_V29_CSS, 'solid')).toContain('--color-text-light:var(--panel-fg, #111);');
    expect(TEXT_OVER_MEDIA_V29_CSS).not.toContain('72%');
  });

  it('keeps lightbox text and controls readable over any picture', () => {
    // The dialog over a white page; the caption and count sit on it, not on the picture.
    const dialog = over('rgb(10 10 12 / .94)', WHITE);
    expect(LIGHTBOX_V29_CSS).toContain('figcaption { max-inline-size:48rem; text-align:center; font-size:.9375rem; line-height:1.5; opacity:.9; }');
    expect(contrastRatio('rgb(255 255 255 / .9)', dialog)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('rgb(255 255 255 / .8)', dialog)).toBeGreaterThanOrEqual(4.5);
    // Previous and next can sit over a white picture: the icon needs 3:1 there.
    const button = LIGHTBOX_V29_CSS.match(/\.tr-lightbox-button \{[^}]*background:(rgb\([^)]*\))/)![1]!;
    expect(contrastRatio('#fff', over(button, WHITE))).toBeGreaterThanOrEqual(3);
    const hover = LIGHTBOX_V29_CSS.match(/\.tr-lightbox-button:hover \{ background:(rgb\([^)]*\))/)![1]!;
    expect(contrastRatio('#fff', over(hover, WHITE))).toBeGreaterThanOrEqual(3);
    expect(contrastRatio('#fff', over('rgb(255 255 255 / .14)', WHITE))).toBeLessThan(3);
    // On phones the buttons sit below the caption.
    expect(LIGHTBOX_V29_CSS).toContain('@media (max-width: 640px) { .tr-lightbox-figure { padding-block-end:4.25rem; }');
  });
});
