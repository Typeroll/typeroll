// @vitest-environment happy-dom
// The media library with more files than its first page: the server searches and gives a page at a time.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Media } from '@typeroll/shared';
import MediaLibrary from '../../components/MediaLibrary';

let root: Root, searches: string[], answer: (params: URLSearchParams) => Response | Promise<Response>;
const file = (id: string, mime_type = 'image/jpeg') => ({ id, filename: `${id}.${mime_type.split('/')[1]}`, mime_type, cdn_url: `/api/sites/site/media/${id}/content`, storage: { state: 'ready' }, created_at: '2026-01-01T00:00:00Z' }) as Media;
const page = (media: Media[], next_cursor: string | null = null) => Response.json({ media, next_cursor });

beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('IntersectionObserver', undefined);
  searches = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.endsWith('/upload-status')) return Response.json({ enabled: true });
    if (url.pathname.endsWith('/preparation')) return Response.json(null);
    if (!url.pathname.endsWith('/media/search')) throw Error(`unexpected request ${url}`);
    searches.push(url.search);
    return answer(url.searchParams);
  }));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.useRealTimers(); });

async function render(props: Partial<Parameters<typeof MediaLibrary>[0]>) {
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(MediaLibrary, { siteId: 'site', initialItems: [file('a'), file('b')], ...props })));
  return container;
}
const counts = { total: 5, demo: 0, kinds: { image: 4, pdf: 1 } };
const names = (container: Element) => [...container.querySelectorAll('.media__meta [title$="peg"],.media__meta [title$="pdf"]')].map(node => node.textContent);
const button = (container: Element, text: string) => [...container.querySelectorAll('button')].find(node => node.textContent!.includes(text))!;
const click = (node: Element) => act(async () => { (node as HTMLElement).click(); });
async function type(container: Element, value: string) {
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
}
const pause = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });

it('counts the whole library and adds the next files after the first ones', async () => {
  const container = await render({ initialCursor: 'after-b', initialCounts: counts });
  expect([...container.querySelectorAll('.mfilter__count')].map(node => node.textContent)).toEqual(['5', '4', '1']);
  expect(searches).toEqual([]);
  answer = () => page([file('b'), file('c')], null);
  await click(button(container, 'Show more files'));
  expect(searches).toEqual(['?cursor=after-b']);
  expect(names(container)).toEqual(['a.jpeg', 'b.jpeg', 'c.jpeg']);
  expect(button(container, 'Show more files')).toBeUndefined();
  // Everything is here now, so the browser searches.
  await type(container, 'c'); await pause();
  expect(names(container)).toEqual(['c.jpeg']);
  expect(searches).toHaveLength(1);
});

it('asks the server for a kind and a search, once typing pauses, and shows only the last answer', async () => {
  const container = await render({ initialCursor: 'after-b', initialCounts: counts });
  answer = params => page(params.get('type') === 'pdf' ? [file('menu', 'application/pdf')] : [file('a'), file('b')], params.get('type') ? null : 'after-b');
  await click(button(container, 'PDFs')); await pause();
  expect(searches).toEqual(['?type=pdf']);
  expect(names(container)).toEqual(['menu.pdf']);
  await type(container, 'x'); await type(container, 'me'); await pause();
  expect(searches).toEqual(['?type=pdf', '?q=me&type=pdf']);
  // Back to what was shown before the pause: it is asked for again, never left loading.
  await type(container, 'men'); await type(container, 'me'); await pause();
  expect(names(container)).toEqual(['menu.pdf']);
  expect(container.textContent).not.toContain('Loading files');
});

it('says when the files could not be loaded, and tries again', async () => {
  const container = await render({ initialCursor: 'after-b', initialCounts: counts });
  answer = () => new Response('', { status: 503 });
  await click(button(container, 'Show more files'));
  expect(container.textContent).toContain('The files could not be loaded.');
  expect(names(container)).toEqual(['a.jpeg', 'b.jpeg']);
  answer = () => page([file('c')]);
  await click(button(container, 'Try again'));
  expect(searches).toEqual(['?cursor=after-b', '?cursor=after-b']);
  expect(names(container)).toEqual(['a.jpeg', 'b.jpeg', 'c.jpeg']);
});

it('filters a library that fits its first page without asking the server', async () => {
  const container = await render({ initialItems: [file('a'), file('menu', 'application/pdf'), file('b')] });
  await click(button(container, 'PDFs')); await pause();
  expect(names(container)).toEqual(['menu.pdf']);
  expect(searches).toEqual([]);
});
