// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCoreBlockRegistry, blockOutputForVersion, renderBlocks } from '../index';
import type { Block } from '../index';

// A looping drawing gets a pause button. The drawing's wrapper is hidden from
// assistive technology (no label) or one image (a label), and a button inside
// either cannot be announced (Lighthouse aria-hidden-focus): the drawing takes
// those attributes instead, on every render version, and nothing looks different.
const registry = buildCoreBlockRegistry();
const type = registry.get('core/svg_animation')!;
const svg = '<svg viewBox="0 0 10 10"><path d="M0 0L10 10" stroke="#000"/></svg>';

function mount(data: Record<string, unknown>, version: number): HTMLElement {
  const block: Block = { id: 'v', type: 'core/svg_animation', data: { svg, trigger: 'loop', effect: 'custom', ...data } };
  document.body.innerHTML = renderBlocks([block], { registry, renderVersion: version });
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: false, media: query })) as never;
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  let init: ((el: Element) => void) | undefined;
  vi.stubGlobal('TyperollBlocks', { register: (_id: string, fn: (el: Element) => void) => { init = fn; }, init() {} });
  new Function(blockOutputForVersion(type, version).script)();
  const el = document.querySelector<HTMLElement>('[data-block="svg_animation"]')!;
  init!(el);
  return el;
}

describe('svg animation pause button', () => {
  afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

  for (const version of [16, 28, 29]) {
    it(`is not inside a hidden wrapper; the decorative drawing is hidden instead (render version ${version})`, () => {
      const el = mount({}, version);
      const button = el.querySelector('button.block-svg-toggle')!;
      expect(button).not.toBeNull();
      expect(button.closest('[aria-hidden="true"], [role="img"]')).toBeNull();
      expect(el.querySelector('.block-svg-stage')!.hasAttribute('aria-hidden')).toBe(false);
      expect(el.querySelector('.block-svg-stage > svg')!.getAttribute('aria-hidden')).toBe('true');
    });
  }

  it('keeps a labelled drawing one image, beside the button', () => {
    const el = mount({ label: 'A roof is drawn' }, 29);
    const drawing = el.querySelector('.block-svg-stage > svg')!;
    expect(drawing.getAttribute('role')).toBe('img');
    expect(drawing.getAttribute('aria-label')).toBe('A roof is drawn');
    expect(el.querySelector('button.block-svg-toggle')!.closest('[aria-hidden="true"], [role="img"]')).toBeNull();
  });

  it('leaves a drawing without a button as it was rendered', () => {
    const el = mount({ trigger: 'enter' }, 29);
    expect(el.querySelector('button')).toBeNull();
    expect(el.querySelector('.block-svg-stage')!.getAttribute('aria-hidden')).toBe('true');
  });
});
