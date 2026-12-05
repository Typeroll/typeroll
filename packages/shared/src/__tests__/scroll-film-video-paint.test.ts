// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"handleDisabledFileLoadingAsSuccess": true}}
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCoreBlockRegistry, blockOutputForVersion, renderBlocks } from '../index';
import type { Block } from '../index';

// A scroll film with a video hides its still image only once the video has
// painted a frame. iOS Safari reports a finished seek in a video that never
// played without having decoded anything, which left the film black.
const registry = buildCoreBlockRegistry();
const type = registry.get('core/scroll_film')!;
const film: Block = { id: 'f', type: 'core/scroll_film', data: { video: '/media/film.mp4', poster: '/media/still.jpg', captions: [
  { text: '<p>Scroll on</p>' }, { text: '<p>Later</p>', start: 40, end: 80 }] } };

interface FakeVideo {
  el: HTMLVideoElement;
  frameCallbacks: Array<() => void>;
  plays: number;
  pauses: number;
  readyState: number;
  times: number[];
  load(): void;
  seeked(): void;
}

function fakeVideo(options: { frameCallback: boolean; play: 'resolve' | 'reject' }): FakeVideo {
  const fake = { frameCallbacks: [], plays: 0, pauses: 0, readyState: 1, times: [] } as unknown as FakeVideo;
  const create = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const el = create(tag);
    if (tag !== 'video') return el;
    let duration = NaN, time = 0;
    Object.defineProperties(el, {
      duration: { get: () => duration },
      readyState: { get: () => fake.readyState },
      currentTime: { get: () => time, set: (value: number) => { time = value; fake.times.push(value); } },
      play: { value: () => { fake.plays++; return options.play === 'resolve' ? Promise.resolve() : Promise.reject(new Error('NotAllowedError')); } },
      pause: { value: () => { fake.pauses++; } },
      ...(options.frameCallback ? { requestVideoFrameCallback: { value: (callback: () => void) => { fake.frameCallbacks.push(callback); return 1; } } } : {}),
    });
    fake.el = el as HTMLVideoElement;
    fake.load = () => { duration = 10; el.dispatchEvent(new Event('loadedmetadata')); };
    fake.seeked = () => el.dispatchEvent(new Event('seeked'));
    return el;
  }) as typeof document.createElement);
  return fake;
}

function mount(): HTMLElement {
  document.body.innerHTML = renderBlocks([film], { registry, renderVersion: 26 });
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
    observe() { this.callback([{ isIntersecting: true }]); }
    disconnect() {}
  });
  let init: ((el: Element) => void) | undefined;
  vi.stubGlobal('TyperollBlocks', { register: (_id: string, fn: (el: Element) => void) => { init = fn; }, init() {} });
  new Function(blockOutputForVersion(type, 26).script)();
  const el = document.querySelector<HTMLElement>('[data-block="scroll_film"]')!;
  init!(el);
  return el;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('scroll film with a video', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = ''; });

  it('keeps the still image until the video presents a frame', async () => {
    const video = fakeVideo({ frameCallback: true, play: 'resolve' });
    const el = mount();
    expect(video.el.getAttribute('src')).toBe('/media/film.mp4');
    video.load();
    expect(video.times).toEqual([0]);
    video.readyState = 4;
    video.seeked();
    // A finished seek is not a painted frame.
    expect(el.hasAttribute('data-film-drawn')).toBe(false);
    expect(video.frameCallbacks).toHaveLength(1);
    video.frameCallbacks[0]();
    expect(el.hasAttribute('data-film-drawn')).toBe(true);
  });

  it('without frame callbacks, waits for a seek that leaves a current frame', () => {
    const video = fakeVideo({ frameCallback: false, play: 'reject' });
    const el = mount();
    video.load();
    video.seeked();
    expect(el.hasAttribute('data-film-drawn')).toBe(false);
    video.readyState = 2;
    video.seeked();
    expect(el.hasAttribute('data-film-drawn')).toBe(true);
  });

  it('plays once, muted and inline, to start the decoder, then pauses and seeks back', async () => {
    const video = fakeVideo({ frameCallback: true, play: 'resolve' });
    mount();
    expect(video.el.muted).toBe(true);
    expect(video.el.hasAttribute('playsinline')).toBe(true);
    video.load();
    await settle();
    expect([video.plays, video.pauses]).toEqual([1, 1]);
    video.seeked();
    video.load();
    expect(video.plays).toBe(1);
  });

  it('keeps the still image when the browser refuses to play', async () => {
    const video = fakeVideo({ frameCallback: true, play: 'reject' });
    const el = mount();
    video.load();
    await settle();
    video.seeked();
    expect([video.plays, video.pauses]).toEqual([1, 0]);
    expect(el.hasAttribute('data-film-drawn')).toBe(false);
  });

  it('loads the whole file when the first seek paints nothing within 1.5 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fetch = vi.fn(async () => new Response(new Blob(['video'], { type: 'video/mp4' })));
    vi.stubGlobal('fetch', fetch);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:film');
    const video = fakeVideo({ frameCallback: true, play: 'reject' });
    mount();
    video.load();
    video.seeked();
    vi.advanceTimersByTime(1400);
    expect(fetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(fetch).toHaveBeenCalledWith('/media/film.mp4');
    await vi.waitFor(() => expect(video.el.getAttribute('src')).toBe('blob:film'));
  });

  it('does not load the file again once a frame has painted', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const video = fakeVideo({ frameCallback: true, play: 'reject' });
    mount();
    video.load();
    video.seeked();
    video.frameCallbacks[0]();
    vi.advanceTimersByTime(3000);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('gives iOS the whole file from the start and falls back to the address when that fails', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('iPhone');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })));
    const video = fakeVideo({ frameCallback: true, play: 'resolve' });
    mount();
    expect(video.el.hasAttribute('src')).toBe(false);
    await vi.waitFor(() => expect(video.el.getAttribute('src')).toBe('/media/film.mp4'));
  });

  it('shows the still image and the first caption while the film has not moved', () => {
    fakeVideo({ frameCallback: true, play: 'reject' });
    const el = mount();
    expect(el.style.getPropertyValue('--film-progress')).toBe('0.0000');
    const [first, later] = el.querySelectorAll('.block-film-caption');
    expect(first.hasAttribute('data-visible')).toBe(true);
    expect(later.hasAttribute('data-visible')).toBe(false);
    expect(el.hasAttribute('data-film-drawn')).toBe(false);
    expect(el.querySelector('.block-film-poster')!.getAttribute('src')).toBe('/media/still.jpg');
  });
});
