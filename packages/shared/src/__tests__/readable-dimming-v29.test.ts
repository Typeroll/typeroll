// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCoreBlockRegistry, blockOutputForVersion, renderBlocks, READABLE_DIMMING_RENDER_VERSION } from '../index';
import type { Block } from '../index';

// Render version 29: inactive scroll steps are faded only as far as their
// text keeps WCAG 2 AA contrast on the colour behind it. Lighthouse measured
// #a0a0a0 on #fafaf7 (2.5:1) for the default fade of .4.
const registry = buildCoreBlockRegistry();
const type = registry.get('core/scroll_steps')!;
const steps: Block = { id: 's', type: 'core/scroll_steps', data: { items: [
  { title: 'Write', text: '<p>Draft the page.</p>' },
  { title: 'Publish', text: '<p>Send it <a href="/live/">live</a>.</p>' },
] } };

function mount(version: number, css: string): HTMLElement {
  document.head.innerHTML = `<style>${css}</style>`;
  document.body.innerHTML = renderBlocks([steps], { registry, renderVersion: version });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  let init: ((el: Element) => void) | undefined;
  vi.stubGlobal('TyperollBlocks', { register: (_id: string, fn: (el: Element) => void) => { init = fn; }, init() {} });
  new Function(blockOutputForVersion(type, version).script)();
  const el = document.querySelector<HTMLElement>('[data-block="scroll_steps"]')!;
  init!(el);
  return el;
}

/** WCAG 2 contrast of `text` faded to `alpha` over `ground`, for checking the result. */
function faded(text: number[], ground: number[], alpha: number): number {
  const lum = (c: number[]) => {
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const mixed = text.map((c, i) => ground[i] + (c - ground[i]) * alpha);
  const [a, b] = [lum(mixed), lum(ground)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const LIGHT_PAGE = 'body { background-color: rgb(250, 250, 247); color: rgb(17, 17, 17); } .block-steps-title { font-size: 24px; font-weight: 700; } .block-steps-text { font-size: 16px; }';

describe('readable inactive scroll steps (render version 29)', () => {
  afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; document.head.innerHTML = ''; });

  it('is version 29', () => {
    expect(READABLE_DIMMING_RENDER_VERSION).toBe(29);
  });

  it('raises the fade until body text reaches 4.5:1 on the page background', () => {
    const el = mount(29, LIGHT_PAGE);
    const fade = Number(el.style.getPropertyValue('--steps-inactive'));
    expect(fade).toBeGreaterThan(0.4);
    expect(faded([17, 17, 17], [250, 250, 247], fade)).toBeGreaterThanOrEqual(4.5);
    // The faintest such fade, not simply full strength.
    expect(faded([17, 17, 17], [250, 250, 247], fade - 0.01)).toBeLessThan(4.5);
    expect(fade).toBeLessThan(1);
  });

  it('measures each text with its own colour and size, links included', () => {
    const plain = Number(mount(29, LIGHT_PAGE).style.getPropertyValue('--steps-inactive'));
    const el = mount(29, `${LIGHT_PAGE} a { color: rgb(40, 60, 160); }`);
    const fade = Number(el.style.getPropertyValue('--steps-inactive'));
    expect(fade).toBeGreaterThan(plain);
    expect(faded([40, 60, 160], [250, 250, 247], fade)).toBeGreaterThanOrEqual(4.5);
  });

  it('does not fade at all when a text is below AA even at full strength', () => {
    const el = mount(29, `${LIGHT_PAGE} a { color: rgb(120, 120, 200); }`);
    expect(el.style.getPropertyValue('--steps-inactive')).toBe('1');
  });

  it('measures against the colour of the section the steps sit in', () => {
    document.head.innerHTML = '';
    const el = mount(29, 'body { background-color: rgb(16, 39, 30); color: rgb(243, 242, 233); } .block-steps-text, .block-steps-title { font-size: 16px; }');
    const fade = Number(el.style.getPropertyValue('--steps-inactive'));
    expect(faded([243, 242, 233], [16, 39, 30], fade)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps a fade from site CSS that is already readable', () => {
    const el = mount(29, `${LIGHT_PAGE} [data-block="scroll_steps"] { --steps-inactive: .9; }`);
    expect(el.style.getPropertyValue('--steps-inactive')).toBe('');
  });

  it('leaves text over a picture as it was, since no colour can be measured', () => {
    const el = mount(29, `${LIGHT_PAGE} body { background-image: url(/media/still.jpg); }`);
    expect(el.style.getPropertyValue('--steps-inactive')).toBe('');
  });

  it('does not change sites on render version 28', () => {
    const el = mount(28, LIGHT_PAGE);
    expect(el.hasAttribute('data-enhanced')).toBe(true);
    expect(el.style.getPropertyValue('--steps-inactive')).toBe('');
    expect(blockOutputForVersion(type, 28).script).not.toContain('--steps-inactive');
    // The styles differ only in how a step's own picture leaves wide screens (see scroll-steps-alt-v29.test.ts).
    const hidden = '.block-steps-step-media { display:none; }';
    expect(blockOutputForVersion(type, 28).styles).toContain(hidden);
    expect(blockOutputForVersion(type, 29).styles).toBe(blockOutputForVersion(type, 28).styles.replace(hidden,
      '.block-steps-step-media { position:absolute; inline-size:1px; block-size:1px; margin:0; overflow:hidden; clip-path:inset(50%); }'));
  });
});
