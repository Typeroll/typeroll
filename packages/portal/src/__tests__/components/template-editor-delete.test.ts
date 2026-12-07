// @vitest-environment happy-dom
// Deleting a block in the template and global block editor asks nothing: it
// deletes at once and the notice offers Undo while the deletion is the latest
// change. Delete/Backspace and Cmd/Ctrl+D act on the selected block except in
// text fields and dialogs, and a field edit typed just before the deletion is
// saved first. Every request is a mocked fetch, so nothing reaches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Block, PageTemplate } from '@typeroll/shared';
import TemplateEditor from '../../components/TemplateEditor';
import { blockShortcutBlocked, deletedBlockLine, installBlockKeyShortcuts } from '../../components/block-delete';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); });

let root: Root | undefined;
let request: ReturnType<typeof vi.fn>;
let confirmSpy: ReturnType<typeof vi.fn>;

const heading = (id: string, text: string): Block => ({ id, type: 'core/heading', data: { text, level: 'h2' } });
const saved = () => request.mock.calls
  .filter(call => (call[1] as RequestInit | undefined)?.method === 'PUT')
  .map(call => JSON.parse(String((call[1] as RequestInit).body)) as { blocks: Block[] });
const ids = (blocks: Block[]) => blocks.map(block => block.id);

function key(target: EventTarget, keyName: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  request = vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/blocks/list')) return reply(200, { block_types: [] });
    if (path.endsWith('/usage')) return reply(200, { pages: [], templates: [], global_blocks: [] });
    if (path.includes('/partials/promo') && init?.method === 'PUT') return reply(200, {});
    return reply(404, { error: 'Not found' });
  });
  vi.stubGlobal('fetch', request);
  confirmSpy = vi.fn(() => false);
  vi.stubGlobal('confirm', confirmSpy);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mountEditor(blocks: Block[] = [heading('keep', 'Keep this'), heading('drop', 'Delete this')]) {
  document.body.innerHTML = '';
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const template = { id: 'promo', name: 'promo', label: 'Promo', status: 'published', blocks } as unknown as PageTemplate;
  await act(async () => root!.render(createElement(TemplateEditor, { siteId: 'bakery', template, kind: 'global_block', partialKind: 'free' })));
  await flush();
  return container;
}
const row = (container: HTMLElement, label: string) => [...container.querySelectorAll('.block-editor__tree-row')].find(item => item.textContent?.includes(label)) as HTMLElement;
const notice = (container: HTMLElement) => container.querySelector('.block-editor__clip-notice');
const button = (container: HTMLElement, name: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.trim() === name) as HTMLButtonElement;

describe('deleting blocks in the template editor', () => {
  it('deletes the selected block with Delete without asking, and Undo restores it', async () => {
    const container = await mountEditor();
    await act(async () => row(container, 'Delete this').click());
    expect(key(document.body, 'Delete').defaultPrevented).toBe(true);
    await flush();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(ids(saved().at(-1)!.blocks)).toEqual(['keep']);
    expect(notice(container)?.textContent).toContain('Deleted Delete this.');

    await act(async () => button(container, 'Undo').click());
    await flush();
    expect(ids(saved().at(-1)!.blocks)).toEqual(['keep', 'drop']);
    expect(notice(container)).toBeNull();
    expect(row(container, 'Delete this')).toBeTruthy();
  });

  it('Undo does nothing once a later change was made, and says what to use instead', async () => {
    const container = await mountEditor();
    await act(async () => row(container, 'Delete this').click());
    await act(async () => button(container, 'Delete').click());
    await flush();
    expect(ids(saved().at(-1)!.blocks)).toEqual(['keep']);
    // A later change: duplicate the remaining block with Cmd/Ctrl+D.
    await act(async () => row(container, 'Keep this').click());
    expect(key(document.body, 'd', { metaKey: true }).defaultPrevented).toBe(true);
    await flush();
    expect(saved().at(-1)!.blocks).toHaveLength(2);
    const writes = saved().length;

    await act(async () => button(container, 'Undo').click());
    await flush();
    expect(saved()).toHaveLength(writes);
    expect(notice(container)?.getAttribute('role')).toBe('alert');
    expect(notice(container)?.textContent).toContain('Use History to restore an earlier version.');
  });

  it('saves a field edit typed just before the deletion first', async () => {
    const container = await mountEditor();
    await act(async () => row(container, 'Delete this').click());
    const input = [...container.querySelectorAll('input')].find(item => item.value === 'Delete this') as HTMLInputElement;
    expect(input).toBeTruthy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Edited heading');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // The edit is still in the form's debounce when Delete is pressed.
    expect(saved()).toHaveLength(0);
    await act(async () => button(container, 'Delete').click());
    await flush();
    const writes = saved();
    expect(writes).toHaveLength(2);
    expect(writes[0]!.blocks.find(block => block.id === 'drop')?.data.text).toBe('Edited heading');
    expect(ids(writes[1]!.blocks)).toEqual(['keep']);
    // Undo brings back the block with the edit.
    await act(async () => button(container, 'Undo').click());
    await flush();
    expect(saved().at(-1)!.blocks.find(block => block.id === 'drop')?.data.text).toBe('Edited heading');
  });

  it('leaves Delete and Backspace in text fields and dialogs alone', async () => {
    const container = await mountEditor();
    await act(async () => row(container, 'Delete this').click());
    const input = container.querySelector('input') as HTMLInputElement;
    expect(key(input, 'Backspace').defaultPrevented).toBe(false);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const inside = document.createElement('button');
    dialog.append(inside);
    document.body.append(dialog);
    expect(key(inside, 'Delete').defaultPrevented).toBe(false);
    await flush();
    expect(saved()).toHaveLength(0);
  });
});

describe('block delete helpers', () => {
  it('blocks shortcuts in editable targets and while a dialog is open', () => {
    document.body.innerHTML = '';
    const make = (html: string) => { const host = document.createElement('div'); host.innerHTML = html; document.body.append(host); return host.firstElementChild as HTMLElement; };
    expect(blockShortcutBlocked(make('<input>'), document)).toBe(true);
    expect(blockShortcutBlocked(make('<textarea></textarea>'), document)).toBe(true);
    expect(blockShortcutBlocked(make('<select></select>'), document)).toBe(true);
    expect(blockShortcutBlocked(make('<div contenteditable="true"><b>x</b></div>').firstElementChild, document)).toBe(true);
    expect(blockShortcutBlocked(make('<div aria-modal="true"><button>x</button></div>').firstElementChild, document)).toBe(true);
    expect(blockShortcutBlocked(make('<div class="pmenu__panel"><button>x</button></div>').firstElementChild, document)).toBe(true);
    const plain = make('<button>Row</button>');
    expect(blockShortcutBlocked(plain, document)).toBe(false);
    expect(blockShortcutBlocked(document.body, document)).toBe(false);
    make('<dialog open></dialog>');
    expect(blockShortcutBlocked(plain, document)).toBe(true);
  });

  it('shortens long labels in the notice', () => {
    expect(deletedBlockLine('Hero')).toBe('Deleted Hero.');
    expect(deletedBlockLine('x'.repeat(80))).toBe(`Deleted ${'x'.repeat(59)}….`);
  });

  it('acts only with a selected block', () => {
    document.body.innerHTML = '';
    let selected: string | null = null;
    const remove = vi.fn();
    const duplicate = vi.fn();
    const off = installBlockKeyShortcuts(window, { selectedId: () => selected, remove, duplicate });
    expect(key(document.body, 'Backspace').defaultPrevented).toBe(false);
    selected = 'b1';
    key(document.body, 'Backspace');
    key(document.body, 'd', { ctrlKey: true });
    key(document.body, 'Delete', { altKey: true });
    expect(remove.mock.calls).toEqual([['b1']]);
    expect(duplicate.mock.calls).toEqual([['b1']]);
    off();
    key(document.body, 'Delete');
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
