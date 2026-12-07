// The editor canvas bridge on touch screens and with the keyboard: a tap
// selects a block, a tap on the selected block's editable text edits it in
// place, a touch that moves (a scroll) does nothing, and Delete/⌘D reach the
// editor as shortcuts while the canvas has focus.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Window } from 'happy-dom';
import { editorCanvasBridgeScript } from '../../lib/editor-canvas-bridge';

const CANVAS = 'canvas-touch-test';
let sent: Array<Record<string, unknown>> = [];
// A fresh window per test: the bridge installs its listeners once per page.
let win: Window;
let document: Window['document'];
let PointerEvent: Window['PointerEvent'];
let MouseEvent: Window['MouseEvent'];
let KeyboardEvent: Window['KeyboardEvent'];
let FocusEvent: Window['FocusEvent'];
let MessageEvent: Window['MessageEvent'];

beforeEach(() => {
  sent = [];
  win = new Window();
  ({ document, PointerEvent, MouseEvent, KeyboardEvent, FocusEvent, MessageEvent } = win);
  document.body.innerHTML = `
    <section data-block-id="hero">
      <h1 data-block-id="title" data-edit="title:text">Rostade rödbetor</h1>
      <p data-block-id="body">Med krämig getost.</p>
      <ul data-block-id="menu"><li data-edit-locked="panel"><span>Locked item text</span></li></ul>
    </section>`;
  // The canvas is its own top window here, so `parent` is the window itself.
  win.postMessage = ((message: Record<string, unknown>) => {
    if (message?.channel === 'typeroll.editor-canvas' && message.type) sent.push(message);
  }) as Window['postMessage'];
  win.eval(editorCanvasBridgeScript(CANVAS, true));
});

afterEach(() => {
  void win.happyDOM.close();
});

type Target = { dispatchEvent(event: never): boolean };

function pointer(type: string, target: Target, init: { x?: number; y?: number; pointerType?: string; id?: number } = {}) {
  const event = new PointerEvent(type, {
    bubbles: true, cancelable: true, composed: true,
    pointerId: init.id ?? 1, pointerType: init.pointerType ?? 'touch', isPrimary: true,
    clientX: init.x ?? 10, clientY: init.y ?? 10,
  });
  target.dispatchEvent(event as never);
}

function tap(target: Target, moveBy = 0) {
  pointer('pointerdown', target);
  pointer('pointerup', target, { y: 10 + moveBy });
}

function highlight(selected: string | null) {
  win.dispatchEvent(new MessageEvent('message', {
    source: win.eval('parent') as never,
    data: { channel: 'typeroll.editor-canvas', version: 1, canvas_id: CANVAS, action: 'highlight', selected_id: selected, hover_id: null },
  }));
}

const of = (type: string) => sent.filter(message => message.type === type);

it('selects the tapped block on a touch tap', () => {
  tap(document.querySelector('[data-block-id="body"]')!);
  expect(of('select')).toEqual([expect.objectContaining({ ancestor_ids: ['body', 'hero'] })]);
});

it('does not select when the finger moved (a scroll)', () => {
  tap(document.querySelector('[data-block-id="body"]')!, 40);
  const body = document.querySelector('[data-block-id="body"]')!;
  pointer('pointerdown', body);
  body.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1, pointerType: 'touch' }));
  pointer('pointerup', body);
  expect(of('select')).toEqual([]);
});

it('edits the selected block’s text on a second tap, and stores it like a double-click edit', () => {
  const title = document.querySelector('[data-edit="title:text"]')!;
  tap(title);
  expect(title.getAttribute('contenteditable')).toBeNull();
  highlight('title');
  tap(title);
  expect(title.getAttribute('contenteditable')).not.toBeNull();
  title.textContent = 'Rödbetssallad';
  title.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  expect(of('edit')).toEqual([expect.objectContaining({ block_id: 'title', field: 'text', value: 'Rödbetssallad' })]);
});

it('does not start editing text of a block that is not selected', () => {
  highlight('body');
  const title = document.querySelector('[data-edit="title:text"]')!;
  tap(title);
  expect(title.getAttribute('contenteditable')).toBeNull();
  expect(of('select').at(-1)).toEqual(expect.objectContaining({ ancestor_ids: ['title', 'hero'] }));
});

it('says where locked text of the selected block is edited', () => {
  highlight('menu');
  tap(document.querySelector('[data-edit-locked] span')!);
  expect(of('edit_locked')).toEqual([expect.objectContaining({ lock: 'panel' })]);
});

it('leaves mouse clicks to the click handler', () => {
  pointer('pointerdown', document.querySelector('[data-block-id="body"]')!, { pointerType: 'mouse' });
  pointer('pointerup', document.querySelector('[data-block-id="body"]')!, { pointerType: 'mouse' });
  expect(of('select')).toEqual([]);
  document.querySelector('[data-block-id="body"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  expect(of('select')).toHaveLength(1);
});

it('swallows the click that follows a handled tap', () => {
  const body = document.querySelector('[data-block-id="body"]')!;
  tap(body);
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  body.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
  expect(of('select')).toHaveLength(1);
});

it('forwards Delete, Backspace and ⌘D as shortcuts, but not while typing', () => {
  const key = (target: Target, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init } as never);
    target.dispatchEvent(event as never);
    return event;
  };
  expect(key(document.body, { key: 'Delete' }).defaultPrevented).toBe(true);
  key(document.body, { key: 'Backspace' });
  expect(key(document.body, { key: 'd', metaKey: true }).defaultPrevented).toBe(true);
  const input = document.createElement('input');
  document.body.appendChild(input);
  key(input, { key: 'Backspace' });
  expect(of('shortcut').map(message => message.action)).toEqual(['remove', 'remove', 'duplicate']);
});

it('turns off double-tap zoom in the interactive canvas only', () => {
  expect(document.documentElement.style.touchAction).toBe('manipulation');
});
