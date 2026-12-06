// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"handleDisabledFileLoadingAsSuccess": true}}
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCoreBlockRegistry, blockOutputForVersion, renderBlocks, DEFERRED_FILM_VIDEO_RENDER_VERSION } from '../index';
import type { Block } from '../index';

// Render version 29: a scroll film's video is still found a screen ahead, but
// before the page has loaded it waits for the load event (and idle time), so
// it does not compete with the first paint; a film that reaches the screen
// first starts at once. Frames and older versions start a screen ahead.
// Every version lets go of an iOS whole-file copy (a blob URL) once the film
// has left the document or the page is discarded, but not for the back button.
const registry = buildCoreBlockRegistry();
const type = registry.get('core/scroll_film')!;
const film = (data: Record<string, unknown>): Block => ({ id: 'f', type: 'core/scroll_film', data: { poster: '/media/still.jpg', ...data } });

type Observed = { margin: string; callback: (entries: Array<{ isIntersecting: boolean }>) => void; disconnected: boolean };

function mount(block: Block, version: number, page: { loaded: boolean; near?: boolean; visible?: boolean; apple?: boolean }) {
  document.body.innerHTML = renderBlocks([block], { registry, renderVersion: version });
  Object.defineProperty(document, 'readyState', { configurable: true, get: () => (page.loaded ? 'complete' : 'interactive') });
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: false, media: query })) as never;
  if (page.apple) Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'iPhone' });
  const observers: Observed[] = [];
  vi.stubGlobal('IntersectionObserver', class {
    record: Observed;
    constructor(callback: Observed['callback'], init?: { rootMargin?: string }) { this.record = { margin: init?.rootMargin ?? '', callback, disconnected: false }; observers.push(this.record); }
    observe() { this.record.callback([{ isIntersecting: this.record.margin ? page.near !== false : page.visible === true }]); }
    disconnect() { this.record.disconnected = true; }
  });
  let init: ((el: Element) => void) | undefined;
  vi.stubGlobal('TyperollBlocks', { register: (_id: string, fn: (el: Element) => void) => { init = fn; }, init() {} });
  new Function(blockOutputForVersion(type, version).script)();
  const el = document.querySelector<HTMLElement>('[data-block="scroll_film"]')!;
  init!(el);
  const src = () => el.querySelector('video')?.getAttribute('src') ?? null;
  return { el, src, observers };
}

describe('scroll film video loading (render version 29)', () => {
  afterEach(() => {
    vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
    document.body.innerHTML = '';
    delete (document as { readyState?: string }).readyState;
    delete (navigator as { platform?: string }).platform;
  });

  it('is version 29', () => {
    expect(DEFERRED_FILM_VIDEO_RENDER_VERSION).toBe(29);
  });

  it('waits for the load event and idle time when the film is near before the page has loaded', () => {
    const idle = vi.fn();
    vi.stubGlobal('requestIdleCallback', idle);
    const { src, observers } = mount(film({ video: '/media/film.mp4' }), 29, { loaded: false });
    expect(observers.map(o => o.margin)).toEqual(['100% 0px', '']);
    expect(src()).toBeNull();
    window.dispatchEvent(new Event('load'));
    expect(src()).toBeNull();
    expect(idle).toHaveBeenCalledTimes(1);
    expect(idle.mock.calls[0][1].timeout).toBeLessThanOrEqual(500);
    idle.mock.calls[0][0]();
    expect(src()).toBe('/media/film.mp4');
    expect(observers.every(o => o.disconnected)).toBe(true);
  });

  it('falls back to a timer without requestIdleCallback', () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestIdleCallback', undefined);
    const { src } = mount(film({ video: '/media/film.mp4' }), 29, { loaded: false });
    window.dispatchEvent(new Event('load'));
    expect(src()).toBeNull();
    vi.runAllTimers();
    expect(src()).toBe('/media/film.mp4');
  });

  it('starts at once when the film is on screen before the page has loaded', () => {
    const { src } = mount(film({ video: '/media/film.mp4' }), 29, { loaded: false, visible: true });
    expect(src()).toBe('/media/film.mp4');
  });

  it('starts at once when the film reaches the screen while it waits', () => {
    const { src, observers } = mount(film({ video: '/media/film.mp4' }), 29, { loaded: false });
    expect(src()).toBeNull();
    observers.find(o => o.margin === '')!.callback([{ isIntersecting: true }]);
    expect(src()).toBe('/media/film.mp4');
    // The load event later changes nothing.
    window.dispatchEvent(new Event('load'));
    expect(src()).toBe('/media/film.mp4');
  });

  it('starts at once, a screen ahead, when the page has already loaded', () => {
    const { src, observers } = mount(film({ video: '/media/film.mp4' }), 29, { loaded: true });
    expect(src()).toBe('/media/film.mp4');
    expect(observers.map(o => o.margin)).toEqual(['100% 0px']);
  });

  it('does not start before the film is near', () => {
    const { src } = mount(film({ video: '/media/film.mp4' }), 29, { loaded: true, near: false });
    expect(src()).toBeNull();
  });

  it('loads frames a screen ahead without waiting for the page', () => {
    const images: string[] = [];
    vi.stubGlobal('Image', class { decoding = ''; set src(value: string) { images.push(value); } });
    mount(film({ frames: [{ src: '/media/f1.webp' }, { src: '/media/f2.webp' }] }), 29, { loaded: false });
    expect(images.length).toBe(2);
  });

  it('starts a video a screen ahead before the page has loaded on render version 28', () => {
    const { src, observers } = mount(film({ video: '/media/film.mp4' }), 28, { loaded: false });
    expect(src()).toBe('/media/film.mp4');
    expect(observers.map(o => o.margin)).toEqual(['100% 0px']);
    expect(blockOutputForVersion(type, 28).script).not.toContain('requestIdleCallback');
  });
});

describe('scroll film whole-file copy on Apple devices (every render version)', () => {
  afterEach(() => {
    vi.restoreAllMocks(); vi.unstubAllGlobals();
    document.body.innerHTML = '';
    delete (document as { readyState?: string }).readyState;
    delete (navigator as { platform?: string }).platform;
  });

  async function apple(version: number) {
    const revoke = vi.fn();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:film');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['x']) }));
    const mounted = mount(film({ video: '/media/film.mp4' }), version, { loaded: true, apple: true });
    await vi.waitFor(() => expect(mounted.src()).toBe('blob:film'));
    return { ...mounted, revoke };
  }

  for (const version of [26, 28, 29]) {
    it(`lets go of it when the film leaves the document (render version ${version})`, async () => {
      const { el, revoke } = await apple(version);
      const video = el.querySelector('video')!;
      el.remove();
      await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:film'));
      expect(video.hasAttribute('src')).toBe(false);
    });
  }

  it('keeps it while the film is only moved', async () => {
    const { el, revoke } = await apple(29);
    const holder = document.createElement('div');
    document.body.append(holder);
    holder.append(el);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(revoke).not.toHaveBeenCalled();
    expect(el.querySelector('video')!.getAttribute('src')).toBe('blob:film');
  });

  it('keeps it for a page kept for the back button, and lets go when the page is discarded', async () => {
    const { src, revoke } = await apple(29);
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
    expect(revoke).not.toHaveBeenCalled();
    expect(src()).toBe('blob:film');
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
    expect(revoke).toHaveBeenCalledWith('blob:film');
  });
});
