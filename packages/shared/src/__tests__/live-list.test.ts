// Lists that update without a publication, and records without their own page.
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, contentPagePath, createPageSource, DEFAULT_CONTENT_TYPE, isLiveList, liveListProblem, LIST_VIEW_RUNTIME, LIVE_LIST_RUNTIME, LIVE_LIST_SANITIZE_SOURCE, renderBlocks, type Block, type ContentType, type LiveListFile, type Page, type RenderedLiveList } from '../index.js';

const registry = buildCoreBlockRegistry();
const now = new Date('2026-12-03T11:00:00Z');
const event: ContentType = { id: 'event', name: 'event', label_singular: 'Event', label_plural: 'Events', route_template: '/event/{slug}', created_at: '2026-01-01T00:00:00Z',
  fields: [{ name: 'starts', type: 'datetime', label: 'Starts' }, { name: 'city', type: 'text', label: 'City' }] as ContentType['fields'] };
const record = (id: string, title: string, fields: Record<string, unknown> = {}, extra: Partial<Page> = {}) =>
  ({ id, content_type: 'event', title, slug: id, status: 'published', fields, created_at: '2026-01-01T00:00:00Z', ...extra }) as unknown as Page;
const published = [record('a', 'Alfa', { starts: '2026-12-10T18:00', city: 'Lund' }), record('b', 'Beta', { starts: '2026-12-20T18:00', city: 'Malmö' })];
const base = 'https://media.example.test/live';
const options = (pages: Page[], extra: Record<string, unknown> = {}, site: Record<string, unknown> = {}) =>
  ({ registry, renderVersion: 22, now, pageSource: createPageSource([event], pages), context: { site: { language: 'sv', live_base_url: base, ...site }, page: { id: 'start', language: 'sv' } }, ...extra }) as never;
const list = (data: Record<string, unknown> = {}): Block => ({ id: 'list', type: 'core/page_list', data: { content_type: 'event', date_condition: 'upcoming', date_start_field: 'starts', live_updates: true, visitor_filters: [{ field: 'city', label: 'Ort' }], empty_state: 'Inga event', ...data } });
const address = (html: string) => /data-tr-live="([^"]+)"/.exec(html)?.[1];

function file(pages: Page[], block = list()): { file: LiveListFile; url: string } {
  let found: RenderedLiveList | undefined;
  const html = renderBlocks([block], options(pages, { onLiveList: (rendered: RenderedLiveList) => { found = rendered; } }));
  return { url: address(html)!, file: { format: 1, updated_at: now.toISOString(), ...found! } };
}

const windows: Window[] = [];
async function visit(html: string, response: unknown) {
  vi.spyOn(Date, 'now').mockReturnValue(now.getTime());
  const opened = new Window({ url: 'https://example.test/' });
  windows.push(opened);
  const window = opened as unknown as globalThis.Window & typeof globalThis;
  window.document.body.innerHTML = html;
  const fetcher = vi.fn(async () => ({ ok: response !== null, json: async () => response }));
  const run = (source: string) => new Function('document', 'window', 'location', 'history', 'CustomEvent', 'URL', 'DOMParser', 'fetch', 'setTimeout', 'clearTimeout', source)(
    window.document, window, window.location, window.history, window.CustomEvent, window.URL, window.DOMParser, fetcher, () => 0, () => {});
  run(LIST_VIEW_RUNTIME); run(LIVE_LIST_RUNTIME);
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));
  return { document: window.document, fetcher, visible: () => [...window.document.querySelectorAll<HTMLElement>('[data-tr-item]')].filter(item => !item.hidden).map(item => item.textContent!.replace(/\s+/g, ' ').trim()) };
}
afterEach(async () => { vi.restoreAllMocks(); for (const opened of windows.splice(0)) await opened.happyDOM.close(); });

describe('a record without its own page', () => {
  it('has no address, while ordinary pages always have one', () => {
    expect(contentPagePath(published[0]!, event)).toBe('/event/a');
    expect(contentPagePath({ ...published[0]!, own_page: false, path: '/custom' }, event)).toBeNull();
    expect(contentPagePath({ ...published[0]!, own_page: true }, event)).toBe('/event/a');
    expect(contentPagePath({ id: 'p', title: 'P', slug: 'p', own_page: false } as Page, DEFAULT_CONTENT_TYPE)).toBe('/p');
  });
  it('is listed without a link', () => {
    const html = renderBlocks([list({ live_updates: false })], options([published[0]!, { ...published[1]!, own_page: false }]));
    expect(html).toContain('Beta');
    expect(html).toContain('href="/event/a"');
    expect(html).not.toContain('/event/b');
    expect(html).not.toMatch(/href=""/);
  });
});

describe('a live list', () => {
  it('names its file and ships the script only where the site has live files', () => {
    const html = renderBlocks([list()], options(published));
    expect(address(html)).toMatch(/^https:\/\/media\.example\.test\/live\/_list-[0-9a-f]{16}\.json$/);
    expect(renderBlocks([list()], options(published, {}, { live_base_url: null }))).not.toContain('data-tr-live');
    expect(renderBlocks([list()], options(published, {}, { live_lists: false }))).not.toContain('data-tr-live');
    const assets = (liveBaseUrl?: string) => collectBlockAssets([list()], registry, { renderVersion: 22, liveBaseUrl }).js;
    expect(assets(base)).toContain('live lists');
    expect(assets()).not.toContain('live lists');
    expect(collectBlockAssets([list({ live_updates: false })], registry, { renderVersion: 22, liveBaseUrl: base }).js).not.toContain('live lists');
  });
  it('is refused where a shared file cannot hold it, and says why', () => {
    expect(isLiveList({ live_updates: true, source_type: 'pages', content_type: 'event' })).toBe(true);
    for (const data of [{ paginate: 5 }, { group_by: 'city' }, { exclude_current: true }, { layout: 'carousel' }, { content_type: 'page' }, { content_type: '' }, { source_type: 'related' }]) {
      const all = { live_updates: true, source_type: 'pages', content_type: 'event', ...data };
      expect(isLiveList(all)).toBe(false);
      expect(liveListProblem(all)).toContain('next publication');
    }
    expect(liveListProblem({ source_type: 'related' })).toBeNull();
    const facet = { context: { site: { live_base_url: base }, facet: { filters: [{ field: 'city', value: 'Lund' }] } } };
    expect(renderBlocks([list()], options(published, facet))).not.toContain('data-tr-live');
    const block: Block = { id: 'r', type: 'core/repeater', data: { source_type: 'pages', content_type: 'event', live_updates: true }, children: [{ id: 't', type: 'core/prose', data: { html: '<p>{{page.title}}</p>' } }] };
    expect(renderBlocks([block], options(published))).not.toContain('data-tr-live');
  });
  it('keeps its file name when records change, not when settings do', () => {
    const first = file(published), second = file([...published, record('c', 'Gamma', { starts: '2026-12-12' })]);
    expect(second.url).toBe(first.url);
    expect(second.file.hash).not.toBe(first.file.hash);
    expect(file(published, list({ limit: 1 })).url).not.toBe(first.url);
  });
  it('shows new, changed and removed records, in order, with new filter choices', async () => {
    const html = renderBlocks([list()], options(published));
    const next = file([{ ...published[1]!, title: 'Beta ny' }, record('c', 'Gamma', { starts: '2026-12-12', city: 'Ystad' }, { own_page: false })]);
    const page = await visit(html, next.file);
    expect(page.visible()).toEqual(['Gamma', 'Beta ny']);
    expect([...page.document.querySelectorAll('option')].map(option => option.textContent)).toEqual(['Alla', 'Malmö', 'Ystad']);
    const select = page.document.querySelector('select')!;
    select.value = 'Ystad'; select.dispatchEvent(new (page.document.defaultView as never as typeof globalThis).Event('change', { bubbles: true }));
    expect(page.visible()).toEqual(['Gamma']);
  });
  it('leaves the page alone when it already shows the file, or there is none', async () => {
    const html = renderBlocks([list()], options(published));
    for (const response of [file(published).file, null, { format: 2 }, { ...file([]).file, key: '0000000000000000' }, { ...file([]).file, items: 'x' }]) {
      const page = await visit(html, response);
      expect(page.visible()).toEqual(['Alfa', 'Beta']);
    }
  });
  it('follows the file from empty to filled and back, with its section', async () => {
    const section = (pages: Page[]) => renderBlocks([{ id: 's', type: 'core/section', data: {}, children: [{ id: 'h', type: 'core/heading', data: { text: 'Event', level: 'h2' } }, list({ hide_section_when_empty: true })] }], options(pages));
    const hidden = (document: Document) => document.querySelector<HTMLElement>('[data-tr-list-section]')!.hidden;
    expect(section([])).toContain('data-tr-live=');
    let page = await visit(section([]), file(published, list({ hide_section_when_empty: true })).file);
    expect(hidden(page.document)).toBe(false);
    expect(page.visible()).toEqual(['Alfa', 'Beta']);
    page = await visit(section(published), file([], list({ hide_section_when_empty: true })).file);
    expect(hidden(page.document)).toBe(true);
  });
});

describe('the browser cleans what it reads', () => {
  const clean = (html: string) => {
    const opened = new Window(); windows.push(opened);
    return (new Function('DOMParser', `return (${LIVE_LIST_SANITIZE_SOURCE})`)(opened.DOMParser) as (html: string) => { innerHTML: string })(html).innerHTML;
  };
  it('keeps markup, classes, images and safe links', () => {
    const html = '<article class="card" data-block="x" style="color:red"><picture><source type="image/webp" srcset="https://m.test/a.webp 320w, https://m.test/b.webp 640w" sizes="50vw"><img src="/a.jpg" alt="A" loading="lazy"></picture><a href="/event/a" aria-label="A">A</a></article>';
    expect(clean(html)).toBe(html);
  });
  it('drops script, handlers, foreign documents and unsafe addresses', () => {
    const out = clean('<div onclick="x()"><script>x()</script><iframe src="https://e.test"></iframe><a href="java&#10;script:x()">a</a><a href=" JAVASCRIPT:x()">b</a><a href="//e.test">c</a><img src="data:text/html,x" srcset="javascript:x 1x" onerror="x()"><svg><path d="M0 0"></path></svg><form action="/x"><input></form><p style="background:url(https://e.test)">t</p><custom-tag onfocus="x()">kept text</custom-tag></div>');
    expect(out).not.toMatch(/script|onclick|onerror|onfocus|iframe|javascript|e\.test|data:|<form|<input|custom-tag/i);
    expect(out).toContain('kept text');
    expect(out).toContain('<path d="M0 0"');
  });
});
