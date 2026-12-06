// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"handleDisabledFileLoadingAsSuccess": true}}
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCoreBlockRegistry, blockOutputForVersion, renderBlocks, READABLE_TEXT_RENDER_VERSION } from '../index';
import type { Block } from '../index';

// Render version 29: story block text keeps WCAG 2 AA contrast. Scroll film
// captions sit on frames nobody can measure, so their panel (and, for the
// headline look, a scrim behind the text) is opaque enough for the worst
// frame: white for light text, black for dark text. Key figure descriptions
// and drawing captions take the text colour around them instead of the
// theme's unchecked light text colour. A film without a still image has no
// image with an empty address.
const registry = buildCoreBlockRegistry();
const film = registry.get('core/scroll_film')!;

const lum = (c: number[]) => {
  const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
};
const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const over = (top: number[], alpha: number, under: number[]) => under.map((c, i) => c + (top[i] - c) * alpha);
const WHITE = [255, 255, 255], BLACK = [0, 0, 0];

/** A custom property's value in a stylesheet rule whose selector is exactly `selector`. */
function property(styles: string, selector: string, name: string): number {
  const rule = styles.split('\n').find(line => line.startsWith(`${selector} {`) && line.includes(`${name}:`))!;
  return Number(new RegExp(`${name}:([\\d.]+)`).exec(rule)![1]);
}

describe('readable scroll film captions (render version 29)', () => {
  const v29 = blockOutputForVersion(film, 29).styles;
  const panel = property(v29, '[data-block="scroll_film"]', '--film-panel');
  const scrim = property(v29, '[data-block="scroll_film"]', '--film-scrim');

  it('is version 29', () => {
    expect(READABLE_TEXT_RENDER_VERSION).toBe(29);
  });

  it('gives white caption text and the light secondary text 4.5:1 on the panel over a white frame', () => {
    const ground = over(BLACK, panel, WHITE);
    expect(ratio(WHITE, ground)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(over(WHITE, 0.8, ground), ground)).toBeGreaterThanOrEqual(4.5);
    // Version 28's panel of .5 gave white text 3.98:1.
    expect(ratio(WHITE, over(BLACK, 0.5, WHITE))).toBeLessThan(4.5);
    expect(blockOutputForVersion(film, 29).styles).toContain('--color-text-light:rgb(255 255 255 / .8)');
  });

  it('puts a scrim behind headline text that gives large white and secondary text 3:1 over a white frame', () => {
    const ground = over(BLACK, scrim, WHITE);
    expect(ratio(WHITE, ground)).toBeGreaterThanOrEqual(3);
    expect(ratio(over(WHITE, 0.8, ground), ground)).toBeGreaterThanOrEqual(3);
    expect(v29).toMatch(/\[data-caption-look="headline"\]\[data-film-ready\] \.block-film-caption::before \{ content:""; [^}]*background:var\(--film-scrim-color\)/);
  });

  it('gives the dark tone the site text colour for secondary text', () => {
    expect(v29).toMatch(/\[data-block="scroll_film"\]\[data-caption-tone="dark"\] \{[^}]*--color-text-light:currentColor;/);
  });

  it('leaves render version 28 as it was', () => {
    const v28 = blockOutputForVersion(film, 28);
    expect(v28.styles).not.toContain('--film-panel');
    expect(v28.styles).toContain('background:rgb(0 0 0 / .5)');
    expect(v28.script).not.toContain('--film-panel');
    expect(v29.startsWith(v28.styles)).toBe(true);
  });
});

describe('scroll film caption panel measured at run time (render version 29)', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; document.head.innerHTML = ''; });

  function mount(data: Record<string, unknown>, css: string, version = 29): HTMLElement {
    const block: Block = { id: 'f', type: 'core/scroll_film', data: { video: '/media/film.mp4', poster: '/media/still.jpg', captions: [{ text: '<p>Write once</p>' }], ...data } };
    document.head.innerHTML = `<style>${blockOutputForVersion(film, version).styles}\n${css}</style>`;
    document.body.innerHTML = renderBlocks([block], { registry, renderVersion: version });
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: false, media: query })) as never;
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    let init: ((el: Element) => void) | undefined;
    vi.stubGlobal('TyperollBlocks', { register: (_id: string, fn: (el: Element) => void) => { init = fn; }, init() {} });
    new Function(blockOutputForVersion(film, version).script)();
    const el = document.querySelector<HTMLElement>('[data-block="scroll_film"]')!;
    init!(el);
    return el;
  }

  /** Lowest caption contrast over a black and a white frame for `text` on a `layer` panel of `alpha`. */
  const worst = (text: number[], layer: number[], alpha: number) => Math.min(...[BLACK, WHITE].map(frame => ratio(text, over(layer, alpha, frame))));

  it('raises a dark-tone panel until a barely passing site text colour reaches 4.5:1 over any frame', () => {
    const el = mount({ caption_tone: 'dark' }, '.block-film-caption, .block-film-caption p { color: rgb(118, 118, 118); font-size: 18px; }');
    const alpha = Number(el.style.getPropertyValue('--film-panel'));
    expect(alpha).toBeGreaterThan(0.6);
    expect(worst([118, 118, 118], WHITE, alpha)).toBeGreaterThanOrEqual(4.5);
    expect(worst([118, 118, 118], WHITE, alpha - 0.01)).toBeLessThan(4.5);
  });

  it('keeps the dark-tone default for a dark text colour', () => {
    const el = mount({ caption_tone: 'dark' }, '.block-film-caption, .block-film-caption p { color: rgb(17, 17, 17); font-size: 18px; }');
    expect(el.style.getPropertyValue('--film-panel')).toBe('');
    expect(worst([17, 17, 17], WHITE, 0.6)).toBeGreaterThanOrEqual(4.5);
  });

  it('raises a dark-tone headline scrim for large text to 3:1', () => {
    const el = mount({ caption_tone: 'dark', caption_look: 'headline' }, '.block-film-caption, .block-film-caption p { color: rgb(118, 118, 118); font-size: 48px; }');
    const alpha = Number(el.style.getPropertyValue('--film-scrim'));
    expect(el.style.getPropertyValue('--film-panel')).toBe('');
    expect(worst([118, 118, 118], WHITE, alpha)).toBeGreaterThanOrEqual(3);
    expect(worst([118, 118, 118], WHITE, alpha - 0.01)).toBeLessThan(3);
  });

  it('keeps the light panel for white text and ignores a colour no panel can help', () => {
    expect(mount({}, '.block-film-caption, .block-film-caption p { color: rgb(255, 255, 255); font-size: 18px; }').style.getPropertyValue('--film-panel')).toBe('');
    // Dark blue on a black panel fails even when the panel is solid: no use making it solid.
    expect(mount({}, '.block-film-caption, .block-film-caption p { color: rgb(20, 30, 120); font-size: 18px; }').style.getPropertyValue('--film-panel')).toBe('');
  });

  it('does not measure on render version 28', () => {
    const el = mount({ caption_tone: 'dark' }, '.block-film-caption, .block-film-caption p { color: rgb(118, 118, 118); font-size: 18px; }', 28);
    expect(el.style.getPropertyValue('--film-panel')).toBe('');
  });
});

describe('scroll film without a still image (render version 29)', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });
  const posterless = (data: Record<string, unknown> = {}): Block => ({ id: 'f', type: 'core/scroll_film', data: { video: '/media/film.mp4', ...data } });

  it('has no image with an empty address, and keeps the description', () => {
    const html = renderBlocks([posterless({ description: 'A house is built' })], { registry, renderVersion: 29 });
    expect(html).not.toContain('src=""');
    expect(html).toContain('<span class="block-film-poster" role="img" aria-label="A house is built"></span>');
    expect(renderBlocks([posterless()], { registry, renderVersion: 29 })).toContain('<span class="block-film-poster"></span>');
  });

  it('keeps the still image when there is one', () => {
    expect(renderBlocks([posterless({ poster: '/media/still.jpg' })], { registry, renderVersion: 29 })).toContain('<img class="block-film-poster" src="/media/still.jpg"');
  });

  it('plays the video in its place', () => {
    document.body.innerHTML = renderBlocks([posterless()], { registry, renderVersion: 29 });
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: false, media: query })) as never;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() { this.callback([{ isIntersecting: true }]); }
      disconnect() {}
    });
    let init: ((el: Element) => void) | undefined;
    vi.stubGlobal('TyperollBlocks', { register: (_id: string, fn: (el: Element) => void) => { init = fn; }, init() {} });
    new Function(blockOutputForVersion(film, 29).script)();
    const el = document.querySelector<HTMLElement>('[data-block="scroll_film"]')!;
    init!(el);
    expect(el.querySelector('.block-film-poster + video')!.getAttribute('src')).toBe('/media/film.mp4');
  });

  it('leaves render version 28 as it was', () => {
    expect(renderBlocks([posterless()], { registry, renderVersion: 28 })).toContain('<img class="block-film-poster" src="" alt=""');
  });
});

describe('readable secondary text in key figures and drawings (render version 29)', () => {
  for (const [id, selector] of [['core/stats', '[data-block="stats"] .block-stats-text'], ['core/svg_animation', '[data-block="svg_animation"] .block-svg-caption']]) {
    it(`gives ${id} its surrounding text colour from version 29 only`, () => {
      const type = registry.get(id)!;
      const v28 = blockOutputForVersion(type, 28).styles, v29 = blockOutputForVersion(type, 29).styles;
      expect(v28).toContain('color:var(--color-text-light');
      expect(v28).not.toContain(`${selector} { color:inherit; }`);
      expect(v29.startsWith(v28)).toBe(true);
      expect(v29.trim().endsWith(`${selector} { color:inherit; }`)).toBe(true);
    });
  }
});
