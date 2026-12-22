// @vitest-environment happy-dom
// The page editor's top bar Save (F011), ⌘S from a text field, and an undo
// back to the saved page that leaves nothing to save (F063). Requests are
// mocked against an in-memory working copy.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Block, Page } from '@typeroll/shared';
import BlockPageEditor from '../../components/BlockPageEditor';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); });

const heading: Block = { id: 'h1', type: 'core/heading', data: { text: 'Hello', level: 'h2' } } as Block;
const page = { id: 'home', title: 'Home', slug: '', status: 'draft', content_mode: 'blocks', blocks: [heading] } as unknown as Page;

let root: Root | undefined;
let saved: Record<string, unknown>;
let copy: Record<string, unknown> | null;
let calls: string[];

beforeEach(() => {
  saved = { ...page };
  copy = null;
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${path.replace(/^https?:\/\/[^/]+/, '').split('?')[0]}`);
    if (path.includes('/working-copy/')) {
      if (method === 'GET') return reply(200, { working_copy: copy ? { fields: copy } : null });
      if (method === 'PUT') { copy = { ...copy, ...(JSON.parse(String(init!.body)).fields) }; return reply(200, { ok: true }); }
      if (method === 'POST') { saved = { ...saved, ...copy }; copy = null; return reply(200, { ok: true, committed: true }); }
      if (method === 'DELETE') { copy = null; return reply(200, { ok: true }); }
    }
    if (path.includes('/pages/home/blocks') && method === 'DELETE') {
      const blocks = ((copy?.blocks ?? saved.blocks) as Block[]).filter(block => block.id !== new URL(path, 'http://x').searchParams.get('block_id'));
      copy = { ...copy, blocks };
      return reply(200, { blocks });
    }
    if (path.endsWith('/pages/home') && method === 'GET') return reply(200, saved);
    if (path.endsWith('/blocks/list')) return reply(200, { block_types: [] });
    return reply(404, { error: 'Not found' });
  }));
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount(): Promise<void> {
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(BlockPageEditor, { siteId: 'bakery', page, previewUrl: 'about:blank', lastDeployedAt: null })));
  await flush();
}
const editButton = (name: string) => [...document.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === `Edit ${name}`)!;
const saveButton = () => document.querySelector('.block-editor__save') as HTMLButtonElement;
const status = () => document.querySelector('.block-editor__status')!.textContent ?? '';
async function typeTitle(value: string): Promise<HTMLInputElement> {
  const title = document.getElementById('block-page-title') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, value);
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return title;
}

describe('Save in the page editor top bar', () => {
  it('is a disabled "Saved" until there is something to save, then commits the working copy', async () => {
    await mount();
    expect(saveButton().textContent).toBe('Saved');
    expect(saveButton().disabled).toBe(true);

    await typeTitle('Renamed');
    expect(saveButton().getAttribute('aria-label')).toBe('Save draft');
    expect(saveButton().disabled).toBe(false);
    expect(status()).toContain('Unsaved changes');
    expect(status()).not.toContain('Publish');

    await act(async () => saveButton().click());
    await flush();
    expect(calls).toContain('POST /api/sites/bakery/working-copy/page/home');
    expect(saved.title).toBe('Renamed');
    expect(saveButton().textContent).toBe('Saved');
    expect(saveButton().disabled).toBe(true);
    expect(status()).toContain('Draft. Visitors do not see it.');
  });

  it('saves with ⌘S while a text field has focus', async () => {
    await mount();
    const title = await typeTitle('Typed then saved');
    await act(async () => { title.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true })); });
    await flush();
    expect(saved.title).toBe('Typed then saved');
    expect(saveButton().textContent).toBe('Saved');
  });

  it('does nothing on ⌘S with nothing to save', async () => {
    await mount();
    const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => { window.dispatchEvent(event); });
    await flush();
    expect(event.defaultPrevented).toBe(true);
    expect(calls.filter(call => call.startsWith('POST'))).toEqual([]);
  });

  it('has nothing to save after an undo back to the saved page (F063)', async () => {
    await mount();
    await act(async () => editButton('Hello').click());
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); });
    await flush();
    expect(copy?.blocks).toEqual([]);
    expect(status()).toContain('Unsaved changes');
    expect(saveButton().disabled).toBe(false);

    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true })); });
    await flush();
    expect(calls).toContain('DELETE /api/sites/bakery/working-copy/page/home');
    expect(copy).toBeNull();
    expect(status()).not.toContain('Unsaved changes');
    expect(saveButton().textContent).toBe('Saved');

    // Redo brings the change back, and with it something to save.
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })); });
    await flush();
    expect(copy?.blocks).toEqual([]);
    expect(status()).toContain('Unsaved changes');
    expect(saveButton().getAttribute('aria-label')).toBe('Save draft');
  });

  it('keeps the working copy when the undo does not reach the saved page', async () => {
    await mount();
    await typeTitle('A new title');
    await flush();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 800)); });
    expect(copy?.title).toBe('A new title');
    await act(async () => editButton('Hello').click());
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); });
    await flush();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })); });
    await flush();
    expect(calls).not.toContain('DELETE /api/sites/bakery/working-copy/page/home');
    expect(copy?.title).toBe('A new title');
    expect(status()).toContain('Unsaved changes');
  });
});

describe('Publish menu styles', () => {
  it('server-render without HTML entities, which would break the CSS and hydration', async () => {
    const { renderToString } = await import('react-dom/server');
    const { default: PublishMenu, PAGE_STATUS_OPTIONS } = await import('../../components/PublishMenu');
    const html = renderToString(createElement(PublishMenu, { siteId: 'site', pubStatus: 'draft', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: () => {}, onDiscard: () => {}, onStatusChange: () => {} }));
    const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(match => match[1]).join('\n');
    expect(css).toContain('.pmenu__panel');
    expect(css).not.toMatch(/&(?:gt|lt|quot|amp);|&#(?:x27|39);/);
  });
});
