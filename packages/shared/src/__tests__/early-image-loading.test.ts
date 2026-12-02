import { afterEach, describe, expect, it } from 'vitest';
import { Window } from 'happy-dom';
import { EARLY_IMAGE_LOADING_RUNTIME_JS } from '../early-image-loading.js';

const windows: Window[] = [];
afterEach(async () => { for (const browser of windows.splice(0)) await browser.happyDOM.close(); });

function page(html: string, options: { resize?: boolean; raf?: boolean; mutation?: boolean; media?: boolean } = {}) {
  const browser = new Window({ url: 'https://example.com/' });
  windows.push(browser);
  type Entry = { isIntersecting: boolean; target: unknown };
  const observers: Array<{ callback: (entries: Entry[]) => void; options: Record<string, unknown>; observed: unknown[] }> = [];
  const resizers: Array<{ callback: (entries: Array<{ target: unknown }>) => void; observed: unknown[] }> = [];
  const frames: Array<() => void> = [];
  (browser as unknown as Record<string, unknown>).IntersectionObserver = class {
    observed: unknown[] = [];
    constructor(public callback: (entries: Entry[]) => void, public options: Record<string, unknown>) { observers.push(this as never); }
    observe(target: unknown) { this.observed.push(target); }
    unobserve(target: unknown) { this.observed = this.observed.filter(item => item !== target); }
  };
  (browser as unknown as Record<string, unknown>).ResizeObserver = options.resize === false ? undefined : class {
    observed: unknown[] = [];
    constructor(public callback: (entries: Array<{ target: unknown }>) => void) { resizers.push(this); }
    observe(target: unknown) { this.observed.push(target); }
    unobserve(target: unknown) { this.observed = this.observed.filter(item => item !== target); }
  };
  (browser as unknown as Record<string, unknown>).requestAnimationFrame = options.raf === false ? undefined : (callback: () => void) => { frames.push(callback); return frames.length; };
  if (options.mutation === false) (browser as unknown as Record<string, unknown>).MutationObserver = undefined;
  if (options.media === false) (browser as unknown as Record<string, unknown>).matchMedia = undefined;
  browser.document.body.innerHTML = html;
  for (const image of browser.document.querySelectorAll('img')) image.getBoundingClientRect = () => ({ width: Number(image.getAttribute('data-width') ?? 320) }) as never;
  browser.eval(EARLY_IMAGE_LOADING_RUNTIME_JS);
  return { browser, observer: observers[0]!, resizer: resizers[0], frames, flush: () => { for (const callback of frames.splice(0)) callback(); } };
}

describe('early image loading', () => {
  it('starts a lazy image two screen heights before it scrolls in, measured from the document', () => {
    const { browser, observer } = page('<img id="far" src="/a.avif" loading="lazy"><img id="eager" src="/b.avif" loading="eager"><img id="plain" src="/c.avif">');
    expect(observer.options).toMatchObject({ root: browser.document, rootMargin: '200% 0px 200% 0px' });
    const far = browser.document.getElementById('far')!;
    expect(observer.observed).toEqual([far]);
    observer.callback([{ isIntersecting: false, target: far }]);
    expect(far.getAttribute('loading')).toBe('lazy');
    observer.callback([{ isIntersecting: true, target: far }]);
    expect(far.getAttribute('loading')).toBe('eager');
    expect(observer.observed).toEqual([]);
  });

  it('also watches lazy images added later, once each', async () => {
    const { browser, observer } = page('<img id="first" src="/a.avif" loading="lazy">');
    const later = browser.document.createElement('img');
    later.setAttribute('loading', 'lazy');
    browser.document.body.appendChild(later);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(observer.observed).toHaveLength(2);
    expect(observer.observed[1]).toBe(later);
  });

  it('never contains a closing script tag', () => {
    expect(EARLY_IMAGE_LOADING_RUNTIME_JS).not.toMatch(/<\/script/i);
  });

  it('leaves native lazy loading and auto sizing intact when IntersectionObserver is unavailable', () => {
    const browser = new Window({ url: 'https://example.com/' }); windows.push(browser);
    (browser as unknown as Record<string, unknown>).IntersectionObserver = undefined;
    browser.document.body.innerHTML = '<img sizes="auto, 100vw" loading="lazy">';
    browser.eval(EARLY_IMAGE_LOADING_RUNTIME_JS);
    expect(browser.document.querySelector('img')!.getAttribute('loading')).toBe('lazy');
    expect(browser.document.querySelector('img')!.getAttribute('sizes')).toBe('auto, 100vw');
  });

  it('pins auto sizes to the measured CSS width before eager promotion without changing the image dimensions or candidates', () => {
    const { browser, observer } = page('<picture><source type="image/avif" sizes="auto, 100vw" srcset="/small 400w, /big 1200w"><img width="1200" height="800" data-width="241.25" sizes="auto, 100vw" src="/original" loading="lazy"></picture>');
    const image = browser.document.querySelector('img')!, source = browser.document.querySelector('source')!;
    const changes: string[] = [];
    for (const node of [image, source]) {
      const original = node.setAttribute.bind(node);
      node.setAttribute = (name, value) => { changes.push(`${node.tagName}:${name}=${value}`); original(name, value); };
    }
    observer.callback([{ isIntersecting: true, target: image }]);
    expect(image.getAttribute('sizes')).toBe('242px'); expect(source.getAttribute('sizes')).toBe('242px');
    expect(changes).toEqual(['IMG:sizes=242px', 'SOURCE:sizes=242px', 'IMG:loading=eager']);
    expect(image.getAttribute('width')).toBe('1200'); expect(image.getAttribute('height')).toBe('800');
    expect(image.getAttribute('src')).toBe('/original'); expect(source.getAttribute('srcset')).toBe('/small 400w, /big 1200w');
    expect(source.getAttribute('type')).toBe('image/avif'); expect(browser.document.querySelector('link')).toBeNull();
  });

  it('preserves authored manual rules and measures only currently applicable automatic picture sources', () => {
    const { browser, observer, resizer, flush } = page('<picture><source id="mobile" media="(max-width: 500px)" type="image/avif" sizes="auto, 100vw"><source id="desktop" media="(min-width: 501px)" type="image/webp" sizes="auto, 100vw"><source id="manual" sizes="(max-width: 50em) 50vw, 600px"><img data-width="280" sizes="(max-width: 50em) 80vw, 700px" loading="lazy"></picture>');
    let mobile = true;
    (browser as unknown as Record<string, unknown>).matchMedia = (query: string) => ({ matches: query.includes('max-width') ? mobile : !mobile });
    const image = browser.document.querySelector('img')!, manual = browser.document.getElementById('manual')!;
    observer.callback([{ isIntersecting: true, target: image }]);
    expect(browser.document.getElementById('mobile')!.getAttribute('sizes')).toBe('280px');
    expect(browser.document.getElementById('desktop')!.getAttribute('sizes')).toBe('auto, 100vw');
    expect(image.getAttribute('sizes')).toBe('(max-width: 50em) 80vw, 700px');
    expect(manual.getAttribute('sizes')).toBe('(max-width: 50em) 50vw, 600px');
    mobile = false; image.setAttribute('data-width', '530');
    resizer!.callback([{ target: image }]); flush();
    expect(browser.document.getElementById('desktop')!.getAttribute('sizes')).toBe('530px');
    expect(browser.document.getElementById('mobile')!.getAttribute('media')).toBe('(max-width: 500px)');
    expect(browser.document.getElementById('desktop')!.getAttribute('type')).toBe('image/webp');
  });

  it('coalesces repeated resize callbacks, avoids duplicate writes and yields to later authored sizes', () => {
    const { browser, observer, resizer, frames, flush } = page('<img sizes="auto, 100vw" loading="lazy" data-width="320">');
    const image = browser.document.querySelector('img')!;
    observer.callback([{ isIntersecting: true, target: image }]);
    const writes: string[] = [], original = image.setAttribute.bind(image);
    image.setAttribute = (name, value) => { writes.push(name); original(name, value); };
    resizer!.callback([{ target: image }]); resizer!.callback([{ target: image }]);
    expect(frames).toHaveLength(1); flush(); expect(writes).toEqual([]);
    image.setAttribute('data-width', '640'); writes.length = 0;
    resizer!.callback([{ target: image }]); flush(); expect(image.getAttribute('sizes')).toBe('640px'); expect(writes).toEqual(['sizes']);
    image.setAttribute('sizes', '40vw'); image.setAttribute('data-width', '700');
    resizer!.callback([{ target: image }]); flush();
    expect(image.getAttribute('sizes')).toBe('40vw'); expect(resizer!.observed).toEqual([]);
  });

  it('does not re-promote after a later authored lazy choice or promote a zero-width image that left the early margin', () => {
    const { browser, observer, resizer, flush } = page('<img id="first" sizes="auto, 100vw" loading="lazy" data-width="320"><img id="hidden" sizes="auto, 100vw" loading="lazy" data-width="0">');
    const first = browser.document.getElementById('first')!, hidden = browser.document.getElementById('hidden')!;
    observer.callback([{ isIntersecting: true, target: first }, { isIntersecting: true, target: hidden }]);
    first.setAttribute('loading', 'lazy'); first.setAttribute('data-width', '640');
    observer.callback([{ isIntersecting: false, target: hidden }]); hidden.setAttribute('data-width', '240');
    resizer!.callback([{ target: first }, { target: hidden }]); flush();
    expect(first.getAttribute('loading')).toBe('lazy'); expect(first.getAttribute('sizes')).toBe('640px');
    expect(hidden.getAttribute('loading')).toBe('lazy');
    observer.callback([{ isIntersecting: true, target: hidden }]); expect(hidden.getAttribute('loading')).toBe('eager');
  });

  it.each(['NaN', 'Infinity', '-1'])('does not replace dimensions or auto sizing with an invalid measurement: %s', width => {
    const { browser, observer } = page(`<img width="900" height="600" sizes="auto, 100vw" loading="lazy" data-width="${width}">`);
    const image = browser.document.querySelector('img')!; observer.callback([{ isIntersecting: true, target: image }]);
    expect(image.getAttribute('sizes')).toBe('auto, 100vw'); expect(image.getAttribute('loading')).toBe('lazy');
    expect(image.getAttribute('width')).toBe('900'); expect(image.getAttribute('height')).toBe('600');
  });

  it('keeps hidden or zero-width automatic images lazy until a positive measurement is available', () => {
    const { browser, observer, resizer, flush } = page('<img width="900" height="600" sizes="auto, 100vw" loading="lazy" data-width="0">');
    const image = browser.document.querySelector('img')!;
    observer.callback([{ isIntersecting: true, target: image }]);
    expect(image.getAttribute('sizes')).toBe('auto, 100vw'); expect(image.getAttribute('loading')).toBe('lazy');
    expect(observer.observed).toEqual([image]);
    image.setAttribute('data-width', '270'); resizer!.callback([{ target: image }]); flush();
    expect(image.getAttribute('sizes')).toBe('270px'); expect(image.getAttribute('loading')).toBe('eager');
    expect(image.getAttribute('width')).toBe('900'); expect(image.getAttribute('height')).toBe('600');
  });

  it('uses resize/orientation and a timer when ResizeObserver and requestAnimationFrame are absent', async () => {
    const { browser, observer } = page('<img sizes="auto, 100vw" loading="lazy" data-width="300">', { resize: false, raf: false, mutation: false });
    const image = browser.document.querySelector('img')!;
    observer.callback([{ isIntersecting: true, target: image }]); expect(image.getAttribute('sizes')).toBe('300px');
    image.setAttribute('data-width', '600'); browser.dispatchEvent(new browser.Event('resize')); browser.dispatchEvent(new browser.Event('orientationchange'));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(image.getAttribute('sizes')).toBe('600px');
  });

  it('releases removed automatic images and does not rewrite foreign or unsupported source contexts', async () => {
    const { browser, observer, resizer } = page('<picture><source sizes="auto, 100vw" media="(min-width: 1px)"><img sizes="auto, 100vw" loading="lazy"><source id="after" sizes="auto, 100vw"></picture>', { media: false });
    const image = browser.document.querySelector('img')!;
    observer.callback([{ isIntersecting: true, target: image }]);
    expect(browser.document.querySelector('source')!.getAttribute('sizes')).toBe('auto, 100vw');
    expect(browser.document.getElementById('after')!.getAttribute('sizes')).toBe('auto, 100vw');
    image.remove(); await new Promise(resolve => setTimeout(resolve, 150)); expect(resizer!.observed).toEqual([]);
  });

  it('releases detached source attributes even while their former fallback image remains connected', async () => {
    const { browser, observer, resizer } = page('<picture><source sizes="auto, 100vw"><img loading="lazy"></picture>');
    const image = browser.document.querySelector('img')!, source = browser.document.querySelector('source')!;
    observer.callback([{ isIntersecting: true, target: image }]); expect(resizer!.observed).toEqual([image]);
    source.remove(); await new Promise(resolve => setTimeout(resolve, 150));
    expect(resizer!.observed).toEqual([]); expect(image.isConnected).toBe(true); expect(image.hasAttribute('sizes')).toBe(false);
  });
});
