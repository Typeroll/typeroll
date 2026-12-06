// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Media } from '@typeroll/shared';
import MediaPicker from '../../components/MediaPicker';
import { openMediaDetail } from '../../lib/media/media-detail-dialog';
import MediaLibrary from '../../components/MediaLibrary';

let root: Root;
const item = (id: string, failed = false) => ({ id, filename: `${id}.jpg`, cdn_url: `https://cms.example.com/api/sites/site/media/${id}/content`,
  created_at: '2026-01-01T00:00:00Z', mime_type: 'image/jpeg', source_url: 'https://source.example.com/a.jpg',
  import_pending: id !== 'ready', storage: { state: id === 'ready' ? 'ready' : 'uploading' }, migration_failed: failed } as unknown as Media);
const items = [item('ready'), item('pending'), item('failed', true)];
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); });
async function render(component: ReturnType<typeof createElement>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(component)); return container;
}

const page = (media: Media[]) => Response.json({ media, next_cursor: null });
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

it('disables unavailable picker entries without requesting their image URLs', async () => {
  const change = vi.fn(); vi.stubGlobal('fetch', vi.fn(async () => page(items)));
  const container = await render(createElement(MediaPicker, { value: '', onChange: change, siteId: 'site' }));
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Choose image')!.click());
  await flush();
  const tiles = [...document.querySelectorAll<HTMLButtonElement>('.tr-mp__tile')];
  expect(tiles.map(tile => tile.getAttribute('aria-disabled') === 'true')).toEqual([false, true, true]);
  expect(document.querySelectorAll('.tr-mp img')).toHaveLength(1);
  expect(document.querySelector<HTMLImageElement>('.tr-mp img')?.getAttribute('src')).toBe(items[0].cdn_url);
  // An unavailable file's details say why, and it cannot be chosen there.
  await act(async () => tiles[2].click());
  const details = [...document.querySelectorAll('dialog')].at(-1)!;
  expect(details.querySelector('[role="alert"]')?.textContent).toContain('could not be imported');
  expect([...details.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Choose')?.disabled).toBe(true);
  await act(async () => [...details.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Close')!.click()); await flush();
  expect(change).not.toHaveBeenCalled();
  await act(async () => tiles[0].click());
  await act(async () => [...[...document.querySelectorAll('dialog')].at(-1)!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Choose')!.click()); await flush();
  expect(change).toHaveBeenCalledExactlyOnceWith(items[0].cdn_url);
  expect(document.querySelector('.tr-mp')).toBeNull();
});

it('reports a stopped import in details without promising a finishing upload or preview', async () => {
  void openMediaDetail({ siteId: 'site', item: items[2] });
  const container = document.querySelector('dialog')!;
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('could not be imported or copied');
  expect(container.textContent).not.toContain('Finishing upload');
  expect(container.textContent).toContain('No verified file is available');
  expect(container.textContent).not.toContain('Publish a page that uses this file');
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('a[href="' + items[2].cdn_url + '"]')).toBeNull();
});

it('refreshes a completed pending import when the picker is reopened', async () => {
  let current = [item('pending')];
  const fetcher = vi.fn(async (_url: string) => page(current)); vi.stubGlobal('fetch', fetcher);
  const change = vi.fn();
  const container = await render(createElement(MediaPicker, { value: '', onChange: change, siteId: 'site' }));
  const choose = () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Choose image')!;
  await act(async () => choose().click()); await flush();
  expect(document.querySelector('.tr-mp__tile')?.getAttribute('aria-disabled')).toBe('true');
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('.tr-mp button')].find(button => button.textContent === 'Close')!.click()); await flush();
  current = [{ ...item('pending'), storage: { state: 'ready' } } as Media];
  await act(async () => choose().click()); await flush();
  const tile = document.querySelector<HTMLButtonElement>('.tr-mp__tile')!;
  expect(tile.getAttribute('aria-disabled')).toBeNull();
  await act(async () => tile.click());
  await act(async () => [...[...document.querySelectorAll('dialog')].at(-1)!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Choose')!.click()); await flush();
  expect(change).toHaveBeenCalledExactlyOnceWith(current[0].cdn_url);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(String(fetcher.mock.calls[0]![0])).toBe('/api/sites/site/media/search?type=image');
});


it('also refuses unavailable files in the selectable library', async () => {
  const select = vi.fn(); vi.stubGlobal('fetch', vi.fn(async () => Response.json({ enabled: true, state: 'complete', completed: 0, total: 0 })));
  const container = await render(createElement(MediaLibrary, { siteId: 'site', initialItems: items, selectable: true, onSelect: select }));
  const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')].filter(button => button.textContent === 'Select');
  expect(buttons.map(button => button.disabled)).toEqual([false, true, true]);
  await act(async () => { buttons[1].click(); buttons[2].click(); }); expect(select).not.toHaveBeenCalled();
});

it('tells the editor when the chosen file was deleted and offers to replace it', async () => {
  const value = 'https://cms.example.com/api/sites/site/media/gone/content';
  const fetcher = vi.fn(async (url: string) => {
    if (url === '/api/sites/site/media/gone') return Response.json({ error: 'not found' }, { status: 404 });
    if (url === '/api/sites/site/media/gone/references') return Response.json({ deleted: true, deleted_at: '2026-12-01T00:00:00Z', filename: 'gone.jpg', had_public_address: true, content: [], redirects: [], replaced_media: [] });
    return page([]);
  });
  vi.stubGlobal('fetch', fetcher);
  const container = await render(createElement(MediaPicker, { value, onChange: vi.fn(), siteId: 'site' }));
  await flush(); await flush();
  const status = container.querySelector('[role="status"]');
  expect(status?.textContent).toContain('gone.jpg was deleted. The site cannot be published until it is replaced.');
  expect([...status!.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Replace…']);
});
