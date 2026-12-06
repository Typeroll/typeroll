// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCESSIBLE_MOTION_RENDER_VERSION, buildCoreBlockRegistry, blockOutputForVersion, renderBlocks } from '../index';
import type { Block } from '../index';

// SVG animation motion. A loop stops while the drawing is entirely off screen
// on every version (no visible difference). From render version 29 reduced
// motion shows the finished drawing also to site CSS that reads --svg-progress
// or [data-svg-state], turning reduced motion on mid-animation finishes the
// drawing at once (a drawing may run up to 20 s), and a paused loop shows the
// finished drawing instead of one frozen half drawn or half transparent.
const registry = buildCoreBlockRegistry();
const type = registry.get('core/svg_animation')!;
const svg = '<svg viewBox="0 0 10 10"><g><text x="0" y="5">Roof</text></g><g><text x="0" y="9">Walls</text></g></svg>';

function mount(data: Record<string, unknown>, version: number, options: { reduced?: boolean; site?: boolean; visible?: boolean } = {}) {
  const block: Block = { id: 'v', type: 'core/svg_animation', data: { svg, effect: 'custom', duration: 20, ...data } };
  document.body.innerHTML = renderBlocks([block], { registry, renderVersion: version });
  // A site with reduced motion renders data-static="true" (prepareStoryBlock).
  if (options.site) document.querySelector('[data-block="svg_animation"]')!.setAttribute('data-static', 'true');
  const listeners: Array<() => void> = [];
  const query = { matches: options.reduced === true, media: '(prefers-reduced-motion: reduce)', addEventListener: (_: string, fn: () => void) => listeners.push(fn) };
  window.matchMedia = vi.fn().mockReturnValue(query) as never;
  const frames: Array<(now: number) => void> = [];
  vi.stubGlobal('requestAnimationFrame', (fn: (now: number) => void) => frames.push(fn));
  const cancel = vi.fn();
  vi.stubGlobal('cancelAnimationFrame', cancel);
  const observers: Array<(entries: Array<{ isIntersecting: boolean; boundingClientRect: { top: number } }>) => void> = [];
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly callback: (typeof observers)[number]) { observers.push(callback); }
    observe() { this.callback([{ isIntersecting: options.visible !== false, boundingClientRect: { top: 0 } }]); }
    disconnect() {}
  });
  let init: ((el: Element) => void) | undefined;
  vi.stubGlobal('TyperollBlocks', { register: (_id: string, fn: (el: Element) => void) => { init = fn; }, init() {} });
  new Function(blockOutputForVersion(type, version).script)();
  const el = document.querySelector<HTMLElement>('[data-block="svg_animation"]')!;
  init!(el);
  /** Run queued animation frames at `now` milliseconds. */
  const tick = (now: number) => { const run = frames.splice(0); run.forEach(fn => fn(now)); };
  const progress = () => el.style.getPropertyValue('--svg-progress');
  const reduce = () => { query.matches = true; listeners.forEach(fn => fn()); };
  return { el, tick, progress, reduce, cancel, observers, frames };
}

describe('svg animation motion', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

  it('is version 29', () => {
    expect(ACCESSIBLE_MOTION_RENDER_VERSION).toBe(29);
  });

  for (const version of [16, 28, 29]) {
    it(`stops a loop while it is off screen and starts it again on screen (render version ${version})`, () => {
      const { tick, cancel, observers, frames, progress } = mount({ trigger: 'loop' }, version);
      tick(performance.now() + 1000);
      expect(Number(progress())).toBeGreaterThan(0);
      observers[0]([{ isIntersecting: false, boundingClientRect: { top: 900 } }]);
      expect(cancel).toHaveBeenCalled();
      // Off screen nothing is scheduled again.
      frames.splice(0);
      observers[0]([{ isIntersecting: false, boundingClientRect: { top: 900 } }]);
      expect(frames.length).toBe(0);
      observers[0]([{ isIntersecting: true, boundingClientRect: { top: 0 } }]);
      expect(frames.length).toBe(1);
    });
  }

  for (const trigger of ['load', 'enter', 'loop']) {
    it(`shows the finished drawing with reduced motion, to site CSS too (${trigger}, render version 29)`, () => {
      const { el, progress, frames } = mount({ trigger }, 29, { reduced: true });
      expect(Number(progress())).toBe(1);
      expect(el.getAttribute('data-svg-state')).toBe('done');
      expect(frames.length).toBe(0);
      expect(el.querySelector('button')).toBeNull();
    });
  }

  it('shows the finished drawing on a site with reduced motion (render version 29)', () => {
    const { el, progress } = mount({ trigger: 'load' }, 29, { site: true });
    expect(Number(progress())).toBe(1);
    expect(el.getAttribute('data-svg-state')).toBe('done');
  });

  it('leaves render version 28 without the finished state for reduced motion', () => {
    const { el, progress } = mount({ trigger: 'load' }, 28, { reduced: true });
    expect(progress()).toBe('');
    expect(el.hasAttribute('data-svg-state')).toBe(false);
  });

  for (const trigger of ['load', 'enter']) {
    it(`finishes a long ${trigger} animation at once when reduced motion is turned on (render version 29)`, () => {
      const { el, tick, progress, reduce } = mount({ trigger }, 29);
      tick(performance.now() + 2000);
      expect(Number(progress())).toBeLessThan(1);
      reduce();
      expect(Number(progress())).toBe(1);
      expect(el.getAttribute('data-svg-state')).toBe('done');
      // Frames already queued keep it finished.
      tick(performance.now() + 2100);
      expect(Number(progress())).toBe(1);
    });
  }

  it('finishes and stops a loop when reduced motion is turned on, hiding its button (render version 29)', () => {
    const { el, tick, progress, reduce, observers, frames } = mount({ trigger: 'loop' }, 29);
    tick(performance.now() + 1000);
    reduce();
    expect(Number(progress())).toBe(1);
    expect(el.querySelector<HTMLButtonElement>('.block-svg-toggle')!.hidden).toBe(true);
    frames.splice(0);
    observers[0]([{ isIntersecting: true, boundingClientRect: { top: 0 } }]);
    expect(frames.length).toBe(0);
  });

  it('shows the finished drawing while a loop is paused and starts over on play (render version 29)', () => {
    const { el, tick, progress, frames } = mount({ trigger: 'loop', effect: 'reveal' }, 29);
    tick(performance.now() + 4000);
    expect(Number(progress())).toBeLessThan(1);
    const toggle = el.querySelector<HTMLButtonElement>('.block-svg-toggle')!;
    toggle.click();
    expect(Number(progress())).toBe(1);
    // Every part fully shown, none half transparent.
    el.querySelectorAll<SVGElement>('svg > g').forEach(part => expect(part.style.opacity).toBe('1'));
    frames.splice(0);
    tick(performance.now() + 5000);
    expect(Number(progress())).toBe(1);
    toggle.click();
    expect(Number(progress())).toBe(0);
    expect(frames.length).toBe(1);
  });

  it('keeps a paused loop where it was on render version 28', () => {
    const { el, tick, progress } = mount({ trigger: 'loop' }, 28);
    tick(performance.now() + 4000);
    const at = progress();
    el.querySelector<HTMLButtonElement>('.block-svg-toggle')!.click();
    expect(progress()).toBe(at);
  });
});
