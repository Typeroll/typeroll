// The editor canvas bridge shows empty blocks as an empty state with the
// block's name and what to add (F040), marks the empty column of a slot
// container, hides empty buttons as the live site does (I007), and answers
// "sync" once earlier commands are applied (the double-buffered canvas, F007).
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Window } from 'happy-dom';
import { EDITOR_CANVAS_CSS, EMPTY_STATE_CSS, editorCanvasBridgeScript } from '../../lib/editor-canvas-bridge';

const CANVAS = 'canvas-empty-test';
let sent: Array<Record<string, unknown>> = [];
let win: Window;

beforeEach(() => {
  sent = [];
  win = new Window();
  win.document.body.innerHTML = `
    <figure data-block-id="audio"><audio controls src=""></audio></figure>
    <div data-block-id="cols"><div class="block-columns-col"><p data-block-id="text">Left text</p></div><div class="block-columns-col"></div></div>
    <section data-block="hero" data-block-id="hero"><a class="block-btn" href="/x"><span data-edit="hero:secondary_label"></span></a></section>`;
  win.postMessage = ((message: Record<string, unknown>) => {
    if (message?.channel === 'typeroll.editor-canvas' && message.type) sent.push(message);
  }) as Window['postMessage'];
  win.eval(editorCanvasBridgeScript(CANVAS, true));
});

afterEach(() => { void win.happyDOM.close(); });

function command(data: Record<string, unknown>) {
  win.dispatchEvent(new win.MessageEvent('message', {
    source: win.eval('parent') as never,
    data: { channel: 'typeroll.editor-canvas', version: 1, canvas_id: CANVAS, ...data },
  }));
}

it('adds the editor-only style that hides buttons with an empty label', () => {
  expect(win.document.getElementById('__tr_editor_style')?.textContent).toBe(EDITOR_CANVAS_CSS);
  expect(EDITOR_CANVAS_CSS).toContain('.block-btn:has(> [data-edit]:only-child:empty)');
});

it('marks empty blocks with their name, call to action and whether to hide their markup', () => {
  command({ action: 'placeholders', labels: { audio: 'Audio' }, actions: { audio: 'Choose an audio file' }, hide: { audio: true }, slots: { cols: [{ index: 1, count: 2, label: 'Right' }] } });
  const audio = win.document.querySelector('[data-block-id="audio"]')!;
  expect(audio.getAttribute('data-empty-label')).toBe('Audio');
  expect(audio.getAttribute('data-empty-action')).toBe('Choose an audio file');
  expect(audio.hasAttribute('data-empty-hide')).toBe(true);
  const [left, right] = Array.from(win.document.querySelectorAll('.block-columns-col'));
  expect(left!.hasAttribute('data-empty-label')).toBe(false);
  expect(right!.getAttribute('data-empty-label')).toBe('Right');
  expect(right!.getAttribute('data-empty-action')).toBe('Add blocks here');
  expect(win.document.getElementById('__tr_ph_style')?.textContent).toBe(EMPTY_STATE_CSS);

  // A later update clears what no longer applies.
  command({ action: 'placeholders', labels: {} });
  expect(audio.hasAttribute('data-empty-label')).toBe(false);
  expect(audio.hasAttribute('data-empty-hide')).toBe(false);
  expect(right!.hasAttribute('data-empty-label')).toBe(false);
});

it('ignores slot marks when the markup does not have one wrapper per slot', () => {
  command({ action: 'placeholders', labels: {}, slots: { cols: [{ index: 1, count: 3, label: 'Right' }] } });
  expect(win.document.querySelectorAll('[data-empty-label]')).toHaveLength(0);
});

it('answers sync after the commands sent before it', () => {
  command({ action: 'scroll', scroll_y: 0 });
  command({ action: 'geometry' });
  command({ action: 'sync' });
  const types = sent.map((message) => message.type);
  expect(types.lastIndexOf('synced')).toBeGreaterThan(types.lastIndexOf('geometry'));
});
