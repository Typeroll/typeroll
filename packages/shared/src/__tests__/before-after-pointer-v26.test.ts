// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"handleDisabledFileLoadingAsSuccess": true}}
import { describe, it, expect, beforeEach } from 'vitest';
import { buildCoreBlockRegistry, blockOutputForVersion, collectBlockAssets, renderBlocks } from '../index';
import type { Block } from '../index';

// Render version 26: the before/after stage follows the pointer (a tap or a
// sideways drag), because iOS Safari drags a range only by its own, here
// invisible, thumb. The range stays for the keyboard.
const registry = buildCoreBlockRegistry();
const type = registry.get('core/before_after')!;
const block: Block = { id: 'b', type: 'core/before_after', data: { before_image: '/before.jpg', after_image: '/after.jpg', start: 50 } };

function mount(): { el: HTMLElement; stage: HTMLElement; range: HTMLInputElement } {
  document.body.innerHTML = renderBlocks([block], { registry, renderVersion: 26 });
  let init: ((el: Element) => void) | undefined;
  (window as unknown as { TyperollBlocks: unknown }).TyperollBlocks = { register: (_id: string, fn: (el: Element) => void) => { init = fn; }, init() {} };
  new Function(blockOutputForVersion(type, 26).script)();
  const el = document.querySelector<HTMLElement>('[data-block="before_after"]')!;
  init!(el);
  const stage = el.querySelector<HTMLElement>('.block-ba-stage')!;
  // A 400px wide stage at x 100.
  stage.getBoundingClientRect = () => ({ left: 100, right: 500, width: 400, top: 0, bottom: 300, height: 300, x: 100, y: 0, toJSON() {} }) as DOMRect;
  stage.setPointerCapture = () => {};
  return { el, stage, range: el.querySelector<HTMLInputElement>('.block-ba-range')! };
}
const pointer = (stage: HTMLElement, kind: string, clientX: number, clientY = 150, pointerType = 'touch') =>
  stage.dispatchEvent(new PointerEvent(kind, { bubbles: true, cancelable: true, pointerId: 1, pointerType, clientX, clientY, button: 0 }));
const position = (el: HTMLElement) => el.style.getPropertyValue('--ba-position');

describe('before and after on touch screens (render version 26)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('moves the divider to where a finger taps', () => {
    const { el, stage, range } = mount();
    expect(position(el)).toBe('50%');
    pointer(stage, 'pointerdown', 200);
    expect(position(el)).toBe('50%');
    pointer(stage, 'pointerup', 200);
    expect(range.value).toBe('25');
    expect(position(el)).toBe('25%');
  });

  it('follows a sideways drag and reports the change', () => {
    const { el, stage, range } = mount();
    const changes: string[] = [];
    range.addEventListener('change', () => changes.push(range.value));
    pointer(stage, 'pointerdown', 300);
    pointer(stage, 'pointermove', 320, 152);
    expect(el.hasAttribute('data-dragging')).toBe(true);
    expect(position(el)).toBe('55%');
    pointer(stage, 'pointermove', 460, 160);
    expect(position(el)).toBe('90%');
    pointer(stage, 'pointermove', 900, 160);
    expect(position(el)).toBe('100%');
    pointer(stage, 'pointerup', 900, 160);
    expect(el.hasAttribute('data-dragging')).toBe(false);
    expect(changes).toEqual(['100']);
  });

  it('leaves the divider alone when the finger swipes to scroll the page', () => {
    const { el, stage } = mount();
    pointer(stage, 'pointerdown', 300, 100);
    pointer(stage, 'pointermove', 304, 160);
    pointer(stage, 'pointermove', 380, 220);
    pointer(stage, 'pointerup', 380, 220);
    expect(position(el)).toBe('50%');
    pointer(stage, 'pointerdown', 300, 100);
    pointer(stage, 'pointercancel', 300, 100);
    expect(position(el)).toBe('50%');
  });

  it('moves at once for a mouse press', () => {
    const { el, stage } = mount();
    pointer(stage, 'pointerdown', 400, 150, 'mouse');
    expect(position(el)).toBe('75%');
    pointer(stage, 'pointermove', 140, 150, 'mouse');
    expect(position(el)).toBe('10%');
    pointer(stage, 'pointerup', 140, 150, 'mouse');
  });

  it('still moves with the keyboard through the range', () => {
    const { el, range } = mount();
    range.value = '60';
    range.dispatchEvent(new Event('input', { bubbles: true }));
    expect(position(el)).toBe('60%');
    expect(range.hidden).toBe(false);
    expect(range.getAttribute('aria-label')).toBe('Before / After');
  });

  it('gives the pointer to the stage and a 44px knob from version 26 only', () => {
    const css26 = collectBlockAssets([block], registry, { renderVersion: 26 }).css;
    expect(css26).toContain('[data-block="before_after"][data-enhanced] .block-ba-range { pointer-events:none; }');
    expect(css26).toContain('min-inline-size:44px; min-block-size:44px;');
    const css25 = collectBlockAssets([block], registry, { renderVersion: 25 });
    expect(css25.css).not.toContain('.block-ba-range { pointer-events:none; }');
    expect(css25.js).not.toContain('pointerdown');
    expect(collectBlockAssets([block], registry, { renderVersion: 26 }).js).toContain("stage.addEventListener('pointerdown'");
  });
});
