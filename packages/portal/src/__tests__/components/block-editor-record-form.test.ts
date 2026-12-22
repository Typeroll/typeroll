// @vitest-environment happy-dom
// A record without a page of its own (its content type has no URL pattern, or
// own_page is off) opens as a form of its fields: no canvas, address, template
// or SEO settings. It is the same Page editor and save path. Requests are mocked.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ContentType, Page } from '@typeroll/shared';
import BlockPageEditor, { isRecordOnly } from '../../components/BlockPageEditor';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)); });

let root: Root | undefined;
let requests: Array<{ url: string; method: string; body: unknown }>;

beforeEach(() => {
  requests = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url);
    const method = init?.method ?? 'GET';
    requests.push({ url: path, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path.includes('/working-copy/')) return reply(200, { ok: true });
    if (path.endsWith('/pages/match-1') && method === 'PUT') return reply(200, { ok: true });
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

const matches: ContentType = {
  id: 'matches', name: 'matches', label_singular: 'Match', label_plural: 'Matches', route_template: '', created_at: '2026-12-01T00:00:00Z',
  fields: [{ name: 'opponent', label: 'Opponent', type: 'text' }],
};
const articles: ContentType = { ...matches, id: 'articles', name: 'articles', label_singular: 'Article', label_plural: 'Articles', route_template: '/articles/{slug}' };
const record = (extra: Partial<Page> = {}) => ({
  id: 'match-1', title: 'Home game', slug: 'match-1', status: 'draft', content_type: 'matches', content_mode: 'blocks',
  fields: { opponent: 'Rivals' }, blocks: [{ id: 'h1', type: 'core/heading', data: { text: 'Body' } }], ...extra,
}) as unknown as Page;

async function open(page: Page, contentType: ContentType): Promise<void> {
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(BlockPageEditor, { siteId: 'club', page, contentType, previewUrl: '/api/sites/club/preview/browse/match-1', liveUrl: null, lastDeployedAt: null })));
  await flush();
}

const button = (name: string) => [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === name) as HTMLButtonElement | undefined;
const labelled = (text: string) => [...document.querySelectorAll('label')].some(label => label.textContent?.trim() === text);
async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const saveDraft = () => document.querySelector<HTMLButtonElement>('button[aria-label="Save draft"], button[aria-label="Save"]');

describe('records without a page of their own', () => {
  it('decides by the content type and own_page, never for ordinary pages', () => {
    expect(isRecordOnly(record(), matches)).toBe(true);
    expect(isRecordOnly(record(), articles)).toBe(false);
    expect(isRecordOnly(record({ own_page: false }), articles)).toBe(true);
    expect(isRecordOnly(record(), undefined)).toBe(false);
    expect(isRecordOnly(record({ own_page: false }), { id: 'page', route_template: '/{slug}' })).toBe(false);
  });

  it('opens a form of the fields with status and Save, without canvas, address, template or SEO', async () => {
    await open(record(), matches);
    expect(document.querySelector('[data-record-form]')).not.toBeNull();
    expect(document.querySelector('iframe')).toBeNull();
    expect(document.body.textContent).not.toContain('No page at');
    expect(document.querySelector('.block-editor__slug')).toBeNull();
    expect(document.querySelector('#block-editor-blocks')).toBeNull();
    for (const hidden of ['SEO title', 'Meta description', 'Canonical URL', 'Breadcrumb label', 'Sharing title']) expect(labelled(hidden)).toBe(false);
    expect(document.body.textContent).not.toContain('Edit default template');
    expect(button('Page settings')).toBeUndefined();
    expect(document.body.textContent).toContain('This match has no page of its own.');
    expect((document.getElementById('block-page-title') as HTMLInputElement).value).toBe('Home game');
    expect(labelled('Opponent')).toBe(true);
    // A type without a URL pattern offers no own page to turn on.
    expect(document.body.textContent).not.toContain('Has its own page');
    expect(button('Saved')).toBeDefined();
    expect(button('Publish')).toBeDefined();
  });

  it('saves edits through the working copy and changes status on the saved page', async () => {
    await open(record(), matches);
    await type(document.getElementById('block-page-title') as HTMLInputElement, 'Away game');
    const save = saveDraft()!;
    expect(save.disabled).toBe(false);
    await act(async () => save.click());
    await flush();
    const writes = requests.filter(request => request.url === '/api/sites/club/working-copy/page/match-1');
    expect(writes.find(request => request.method === 'PUT')?.body).toEqual({ fields: { title: 'Away game' } });
    expect(writes.at(-1)?.method).toBe('POST');
    expect(button('Saved')).toBeDefined();

    await act(async () => button('Publish')!.click());
    // No preview of an address the record does not have.
    expect([...document.querySelectorAll('a')].some(link => link.textContent?.includes('Preview'))).toBe(false);
    const status = document.querySelector('select[aria-label="Visibility"]') as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(status, 'published');
      status.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(requests.find(request => request.url === '/api/sites/club/pages/match-1' && request.method === 'PUT')?.body).toEqual({ status: 'published' });
  });

  it('offers its own page back when only own_page is off, and opens the full editor once saved', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
    await open(record({ content_type: 'articles', own_page: false }), articles);
    expect(document.querySelector('[data-record-form]')).not.toBeNull();
    const ownPage = [...document.querySelectorAll('label')].find(label => label.textContent?.trim() === 'Has its own page')!.querySelector('input')!;
    await act(async () => ownPage.click());
    await act(async () => saveDraft()!.click());
    await flush();
    expect(requests.find(request => request.method === 'PUT' && request.url.includes('/working-copy/'))?.body).toEqual({ fields: { own_page: true } });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('keeps the full editor for a record with its own page', async () => {
    await open(record({ content_type: 'articles' }), articles);
    expect(document.querySelector('[data-record-form]')).toBeNull();
    expect(document.querySelector('iframe[title="Preview"]')).not.toBeNull();
  });
});
