// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"handleDisabledFileLoadingAsSuccess": true}}
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCoreBlockRegistry, blockOutputForVersion, renderBlocks, DEFERRED_FILM_VIDEO_RENDER_VERSION } from '../index';
import type { Block } from '../index';

// A scroll film's video can have a smaller copy for phones (video_phone, every
// render version: it is opt-in and changes nothing until set). A video is
// found a screen ahead on every version; from render version 29 it then waits
// for the page's load event (scroll-film-deferred-video-v29.test.ts).
const registry = buildCoreBlockRegistry();
const type = registry.get('core/scroll_film')!;
const film = (data: Record<string, unknown>): Block => ({ id: 'f', type: 'core/scroll_film', data: { poster: '/media/still.jpg', ...data } });

function mount(block: Block, version: number, options: { phone?: boolean } = {}) {
  document.body.innerHTML = renderBlocks([block], { registry, renderVersion: version });
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: query.includes('max-width') && options.phone === true, media: query })) as never;
  const margins: string[] = [];
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void, init?: { rootMargin?: string }) { margins.push(init?.rootMargin ?? ''); }
    observe() { this.callback([{ isIntersecting: true }]); }
    disconnect() {}
  });
  let init: ((el: Element) => void) | undefined;
  vi.stubGlobal('TyperollBlocks', { register: (_id: string, fn: (el: Element) => void) => { init = fn; }, init() {} });
  new Function(blockOutputForVersion(type, version).script)();
  const el = document.querySelector<HTMLElement>('[data-block="scroll_film"]')!;
  init!(el);
  return { el, video: el.querySelector('video'), margins };
}

describe('scroll film phone video', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

  it('declares video_phone as an optional video on every render version', () => {
    const field = type.schema.find(item => item.name === 'video_phone')!;
    expect(field).toMatchObject({ type: 'url', media: 'video' });
    expect(field.min_render_version).toBeUndefined();
  });

  it('renders the phone address only when it is set', () => {
    expect(renderBlocks([film({ video: '/media/film.mp4' })], { registry, renderVersion: 28 })).not.toContain('data-film-video-phone');
    expect(renderBlocks([film({ video: '/media/film.mp4', video_phone: '/media/film-phone.mp4' })], { registry, renderVersion: 28 }))
      .toContain('data-film-video-phone="/media/film-phone.mp4"');
  });

  for (const version of [26, 28, 29]) {
    it(`plays the phone video on phones and the large one elsewhere (render version ${version})`, () => {
      const block = film({ video: '/media/film.mp4', video_phone: '/media/film-phone.mp4' });
      expect(mount(block, version, { phone: true }).video!.getAttribute('src')).toBe('/media/film-phone.mp4');
      expect(mount(block, version, { phone: false }).video!.getAttribute('src')).toBe('/media/film.mp4');
    });
  }

  it('plays the large video on phones when there is no phone video', () => {
    expect(mount(film({ video: '/media/film.mp4' }), 29, { phone: true }).video!.getAttribute('src')).toBe('/media/film.mp4');
  });

  it('finds a video a screen ahead on render versions 28 and 29', () => {
    expect(DEFERRED_FILM_VIDEO_RENDER_VERSION).toBe(29);
    expect(mount(film({ video: '/media/film.mp4' }), 28).margins).toEqual(['100% 0px']);
    expect(mount(film({ video: '/media/film.mp4' }), 29).margins).toEqual(['100% 0px']);
  });

  it('still loads frames a screen ahead on render version 29', () => {
    const frames = [{ src: '/media/f1.webp' }, { src: '/media/f2.webp' }];
    expect(mount(film({ frames }), 29).margins).toEqual(['100% 0px']);
  });

  it('keeps the markup of a film with a still image between render versions 28 and 29', () => {
    const block = film({ video: '/media/film.mp4' });
    expect(renderBlocks([block], { registry, renderVersion: 29 })).toBe(renderBlocks([block], { registry, renderVersion: 28 }));
    // Version 29 only adds readable captions to the styles (story-blocks-readable-text-v29.test.ts).
    expect(blockOutputForVersion(type, 29).styles.startsWith(blockOutputForVersion(type, 28).styles)).toBe(true);
  });
});
