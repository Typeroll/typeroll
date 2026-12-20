// Lists that update without a publication, and records without their own page.
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, contentPagePath, createPageSource, DEFAULT_CONTENT_TYPE, isLiveList, liveListProblem, LIST_VIEW_RUNTIME, LIVE_LIST_RUNTIME, LIVE_LIST_SANITIZE_SOURCE, renderBlocks, sharedRecordLists, shareRecordLists, type Block, type ContentType, type LiveListFile, type Page, type RenderedLiveList } from '../index.js';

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
    for (const data of [{ paginate: 5 }, { group_by: 'city' }, { exclude_current: true, visitor_filters: [{ field: 'city' }] }, { layout: 'carousel' }, { content_type: 'page' }, { content_type: '' }, { source_type: 'related' }]) {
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

describe('a page and its list file', () => {
  it('agree on what the list holds when the build names the source of each block', () => {
    const cards = { id: 'cards', type: 'core/repeater', data: { source_type: 'pages', content_type: 'event', live_updates: true }, children: [{ id: 'card', type: 'core/post_card', data: { title: '{{item.title}}' } }] } as unknown as Block;
    const html = renderBlocks([cards], options(published, { provenance: true }));
    expect(html).toContain('data-source-block-id="card');
    expect(html).toContain(`data-tr-live-hash="${file(published, cards).file.hash}"`);
  });
  it('are compared with the current file at every visit, not with a copy the browser kept', async () => {
    const page = await visit(renderBlocks([list()], options(published)), null);
    expect(page.fetcher).toHaveBeenCalledWith(file(published).url, { credentials: 'omit', cache: 'no-cache' });
  });
  it('are compared only when the page loads, not when the visitor returns to its tab', async () => {
    const page = await visit(renderBlocks([list()], options(published)), null);
    const show = (state: string, at: number) => {
      vi.spyOn(Date, 'now').mockReturnValue(at);
      Object.defineProperty(page.document, 'visibilityState', { value: state, configurable: true });
      page.document.dispatchEvent(new (page.document.defaultView as unknown as typeof globalThis).Event('visibilitychange'));
    };
    show('hidden', now.getTime());
    show('visible', now.getTime() + 3_600_000);
    expect(page.fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('a live list without the current page', () => {
  const more = (data: Record<string, unknown> = {}) => list({ date_condition: undefined, date_start_field: undefined, visitor_filters: undefined, exclude_current: true, limit: 2, sort_by: 'title', ...data });
  const records = ['a', 'b', 'c', 'd'].map(id => record(id, `Post ${id}`));
  const on = (id: string, pages = records, block = more(), extra: Record<string, unknown> = {}) => renderBlocks([block], options(pages, { context: { site: { language: 'sv', live_base_url: base }, page: { id, language: 'sv' } }, ...extra }));
  const shown = (html: string) => [...html.matchAll(/data-tr-item="([^"]+)"/g)].map(match => match[1]);

  it('has one file for every page, and each page leaves itself out', () => {
    let held: RenderedLiveList | undefined;
    const collect = { onLiveList: (rendered: RenderedLiveList) => { held = rendered; } };
    expect(shown(on('a', records, more(), collect))).toEqual(['b', 'c']);
    expect(held!.items).toHaveLength(3);
    expect(shown(on('d'))).toEqual(['a', 'b']);
    expect(address(on('a'))).toBe(address(on('d')));
    expect(/data-tr-live-hash="([^"]+)"/.exec(on('d'))![1]).toBe(held!.hash);
  });
  it('follows the file without showing the current page or more than its limit', async () => {
    const newer = [record('0', 'Newest'), ...records].map(page => ({ ...page, title: page.id === '0' ? 'Newest' : page.title }));
    let held: RenderedLiveList | undefined;
    on('x', newer, more(), { onLiveList: (rendered: RenderedLiveList) => { held = rendered; } });
    const data = { format: 1, updated_at: now.toISOString(), ...held! };
    expect((await visit(on('a'), data)).visible().map(text => text.slice(0, 6))).toEqual(['Newest', 'Post b']);
    expect((await visit(on('c'), data)).visible().map(text => text.slice(0, 6))).toEqual(['Newest', 'Post a']);
  });
  it('counts upcoming records without the current one', async () => {
    const block = list({ exclude_current: true, visitor_filters: undefined, limit: 1 });
    const html = on('a', published, block);
    expect(shown(html)).toEqual(['b']);
    let held: RenderedLiveList | undefined;
    on('b', published, block, { onLiveList: (rendered: RenderedLiveList) => { held = rendered; } });
    const page = await visit(html.replace(/data-tr-live-hash="[^"]+"/, 'data-tr-live-hash="old"'), { format: 1, updated_at: now.toISOString(), ...held! });
    expect(page.visible()).toHaveLength(1);
    expect(page.visible()[0]).toContain('Beta');
  });
});

describe('a live file from before the page was published', () => {
  const since = '2026-12-19T21:40:00.000Z';
  const block = list({ visitor_filters: undefined });
  const page = (value?: string) => renderBlocks([block], options(published, {}, value ? { live_since: value } : {}));
  const held = (published_at?: string): LiveListFile => ({ ...file(published.slice(0, 1), block).file, ...(published_at ? { published_at } : {}) });

  it('does not replace what the page holds', async () => {
    const before = (await visit(page(since), null)).visible();
    expect(before.length).toBeGreaterThan(1);
    expect((await visit(page(since), held('2026-12-18T10:00:00.000Z'))).visible()).toEqual(before);
    expect((await visit(page(since), held())).visible()).toEqual(before);
  });
  it('is used when it is from the same publication or a later one, and on pages that name none', async () => {
    for (const [value, published_at] of [[since, since], [since, '2026-12-20T10:00:00.000Z'], [undefined, undefined]] as const) expect((await visit(page(value), held(published_at))).visible()).toHaveLength(1);
  });
});

describe('lists that many pages share', () => {
  const block = (data: Record<string, unknown>, extra: Partial<Block> = {}): Block => ({ id: 'more', type: 'core/repeater', data: { source_type: 'pages', content_type: 'event', item_block: 'core/post_card', limit: 3, live_updates: false, ...data }, ...extra });
  const section = (...children: Block[]): Block[] => [{ id: 's', type: 'core/section', data: {}, children }];
  const shares = (tree: Block[], version = 38) => sharedRecordLists(shareRecordLists(tree, version)).length;

  it('are dynamic by themselves from render version 38, and before it where editors chose so', () => {
    expect(shares(section(block({})))).toBe(1);
    expect(shares(section(block({})), 37)).toBe(0);
    expect(shares(section(block({ live_updates: true })), 37)).toBe(1);
    expect(shares(section({ id: 'l', type: 'core/page_list', data: { content_type: 'event' } }))).toBe(1);
    const tree = section(block({ paginate: 5 }));
    expect(shareRecordLists(tree, 38)).toBe(tree);
  });
  it('are left alone where pages would differ', () => {
    for (const data of [{ paginate: 5 }, { group_by: 'city' }, { layout: 'carousel' }, { content_type: 'page' }, { source_type: 'related' }, { filter_field: 'city', filter_value: '{{page.city}}' }]) expect(shares(section(block(data)))).toBe(0);
    expect(shares(section(block({}, { route_overrides: { home: { limit: 1 } } } as Partial<Block>)))).toBe(0);
  });
  it('have the file of the same list elsewhere, and say so to the page source', () => {
    const asked: Array<Record<string, unknown>> = [];
    const source = createPageSource([event], published);
    const render = (tree: Block[], site: Record<string, unknown> = {}) => renderBlocks(tree, options(published, { renderVersion: 38, pageSource: Object.assign((config: Record<string, unknown>) => { asked.push(config); return source(config); }, source) }, site));
    const explicit = section(block({ live_updates: true }));
    expect(address(render(shareRecordLists(explicit, 38)))).toBe(address(render(explicit)));
    expect(asked.map(config => [config.shared_list, config.as_published])).toEqual([[true, undefined], [undefined, undefined]]);
    render(shareRecordLists(section(block({})), 38));
    expect(asked.at(-1)).toMatchObject({ shared_list: true, as_published: true });
    render(shareRecordLists(section(block({})), 38), { live_base_url: null });
    expect(asked.at(-1)).not.toHaveProperty('shared_list');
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
