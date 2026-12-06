// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Media } from '@typeroll/shared';
import MediaPicker from '../../components/MediaPicker';
import MediaLibrary from '../../components/MediaLibrary';

let root: Root;
const ready = (id: string) => ({ id, filename: `${id}.jpg`, mime_type: 'image/jpeg', cdn_url: `/api/sites/site/media/${id}/content`, storage: { state: 'ready' }, created_at: '2026-01-01T00:00:00Z' }) as Media;
const pending = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.useRealTimers(); });
async function render(element: ReturnType<typeof createElement>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(element)); return container;
}
async function chooseFiles(container: Element, files: File[]) {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
}

it('keeps choose/upload/preview primary, binds external labels to the visible choose button and retains advanced URLs', async () => {
  const change = vi.fn(), value = 'https://external.example/photo.jpg';
  const container = await render(createElement(Fragment, null,
    createElement('label', { htmlFor: 'hero-image' }, 'Hero image'),
    createElement(MediaPicker, { id: 'hero-image', label: 'Hero image', value, onChange: change, siteId: 'site' })));
  const choose = container.querySelector('#hero-image')!;
  expect(choose.tagName).toBe('BUTTON'); expect(choose.textContent).toBe('Change image');
  const details = container.querySelector('details')!;
  expect(details.open).toBe(false); expect(details.querySelector('summary')?.textContent).toBe('Use a URL instead');
  const address = details.querySelector<HTMLInputElement>('input')!;
  expect(address.id).toBe('hero-image-address'); expect(details.querySelector('label')?.htmlFor).toBe(address.id);
  expect(address.value).toBe(value); expect(container.querySelector('img')?.getAttribute('src')).toBe(value);
  expect(container.textContent).toContain('prepares smaller website versions automatically');
  details.open = true;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(address, 'https://other.example/new.jpg');
    address.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(change).toHaveBeenCalledExactlyOnceWith('https://other.example/new.jpg');
});

it('uses the selected library thumbnail without changing its original field address', async () => {
  const item = { ...ready('one'), variants: [{ width: 320, format: 'webp', cdn_url: '/small-verified.webp' }] } as Media;
  const change = vi.fn();
  const fetcher = vi.fn(async () => Response.json(item));
  vi.stubGlobal('fetch', fetcher);
  // The chosen file's own record is read without opening the picker.
  const container = await render(createElement(MediaPicker, { value: item.cdn_url, onChange: change, siteId: 'site' }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(fetcher).toHaveBeenCalledWith('/api/sites/site/media/one');
  expect(container.querySelector('.media-picker__chosen')?.getAttribute('src')).toBe('/small-verified.webp');
  expect(container.querySelector<HTMLInputElement>('.media-picker__advanced input')?.value).toBe(item.cdn_url);
  expect(change).not.toHaveBeenCalled();
});

it('selects only the actual finalized picker record and distinguishes upload from verification', async () => {
  const put = pending<Response>(), record = pending<Response>(), change = vi.fn();
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.endsWith('/upload-url')) return Response.json({ uploadUrl: 'https://upload.example/one', finalizeUrl: '/api/sites/site/media/one/finalize', mediaId: 'one', cdnUrl: 'https://stale.example/not-finalized' });
    if (init?.method === 'PUT') return put.promise;
    if (url.endsWith('/finalize')) return Response.json({ result: { sha256: 'verified' } });
    if (url === '/api/sites/site/media/one') return record.promise;
    throw Error('unexpected test request');
  });
  vi.stubGlobal('fetch', fetcher);
  const container = await render(createElement(MediaPicker, { value: '', onChange: change, siteId: 'site' }));
  await chooseFiles(container, [new File(['image'], 'one.jpg', { type: 'image/jpeg' })]);
  expect(container.textContent).toContain('Uploading…'); expect(change).not.toHaveBeenCalled();
  await act(async () => put.resolve(new Response(null, { status: 200 })));
  expect(container.textContent).toContain('Verifying upload…'); expect(change).not.toHaveBeenCalled();
  await act(async () => record.resolve(Response.json(ready('one'))));
  expect(change).toHaveBeenCalledExactlyOnceWith(ready('one').cdn_url);
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
  expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/upload-url'))).toHaveLength(1);
});

it('retries verification for the same picker upload after temporary failure without another PUT or media record', async () => {
  vi.useFakeTimers(); let finalizations = 0;
  const change = vi.fn(), fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.endsWith('/upload-url')) return Response.json({ uploadUrl: 'https://upload.example/one', finalizeUrl: '/api/sites/site/media/one/finalize', mediaId: 'one' });
    if (init?.method === 'PUT') return new Response(null, { status: 200 });
    if (url.endsWith('/finalize')) return ++finalizations <= 3 ? Response.json({ error: 'Temporary storage problem.' }, { status: 503 }) : Response.json({ result: { sha256: 'verified' } });
    if (url === '/api/sites/site/media/one') return Response.json(ready('one'));
    throw Error('unexpected test request');
  });
  vi.stubGlobal('fetch', fetcher);
  const container = await render(createElement(MediaPicker, { value: '', onChange: change, siteId: 'site' }));
  await chooseFiles(container, [new File(['image'], 'one.jpg', { type: 'image/jpeg' })]);
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  expect(change).not.toHaveBeenCalled(); expect(container.querySelector('[role="alert"]')?.textContent).toContain('upload has been kept');
  const retry = [...container.querySelectorAll('button')].find(button => button.textContent === 'Retry verification')!;
  expect(retry).toBeTruthy(); await act(async () => retry.click());
  expect(change).toHaveBeenCalledExactlyOnceWith(ready('one').cdn_url);
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
  expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/upload-url'))).toHaveLength(1);
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
});

it('shows a finished library image while a later file is still being verified', async () => {
  const slow = pending<Response>();
  class Upload {
    static instances: Upload[] = [];
    upload = { onprogress: null as null | ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) };
    onload: null | (() => void) = null; onerror: null | (() => void) = null;
    status = 200; statusText = 'OK';
    constructor() { Upload.instances.push(this); }
    open() {} setRequestHeader() {} send() {}
    complete() { this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 5 }); this.onload?.(); }
  }
  vi.stubGlobal('XMLHttpRequest', Upload);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.endsWith('/upload-status')) return Response.json({ enabled: true });
    if (url.endsWith('/preparation')) return Response.json(null);
    if (url.endsWith('/upload-url')) { const id = JSON.parse(String(init?.body)).filename.split('.')[0]; return Response.json({ uploadUrl: `https://upload.example/${id}`, mediaId: id, finalizeUrl: `/api/sites/site/media/${id}/finalize` }); }
    if (url === '/api/sites/site/media/slow/finalize') return slow.promise;
    if (url.endsWith('/finalize')) return Response.json({ result: { sha256: 'verified' } });
    if (url === '/api/sites/site/media/fast') return Response.json(ready('fast'));
    if (url === '/api/sites/site/media/slow') return Response.json(ready('slow'));
    throw Error('unexpected test request');
  }));
  const container = await render(createElement(MediaLibrary, { siteId: 'site', initialItems: [] }));
  await chooseFiles(container, ['fast', 'slow'].map(id => new File(['image'], `${id}.jpg`, { type: 'image/jpeg' })));
  expect(Upload.instances).toHaveLength(2);
  await act(async () => Upload.instances.forEach(upload => upload.complete()));
  expect(container.querySelector('img')?.getAttribute('src')).toBe(ready('fast').cdn_url);
  expect(container.textContent).toContain('Verifying upload…');
  expect(container.querySelectorAll('.media__upload-status')).toHaveLength(2);
  await act(async () => slow.resolve(Response.json({ result: { sha256: 'verified' } })));
  expect(container.querySelectorAll('.mthumb--image')).toHaveLength(2);
});

it('bounds library uploads across drops, shows queued files and continues after one terminal refusal', async () => {
  class Upload {
    static instances: Upload[] = [];
    upload = { onprogress: null as null | ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) };
    onload: null | (() => void) = null; onerror: null | (() => void) = null;
    status = 200; statusText = 'OK';
    constructor() { Upload.instances.push(this); }
    open() {} setRequestHeader() {} send() {}
    complete() { this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 5 }); this.onload?.(); }
  }
  const presigned: string[] = [];
  vi.stubGlobal('XMLHttpRequest', Upload);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.endsWith('/upload-status')) return Response.json({ enabled: true });
    if (url.endsWith('/preparation')) return Response.json(null);
    if (url.endsWith('/upload-url')) {
      const id = JSON.parse(String(init?.body)).filename.split('.')[0]; presigned.push(id);
      return Response.json({ uploadUrl: `https://upload.example/${id}`, mediaId: id, finalizeUrl: `/api/sites/site/media/${id}/finalize` });
    }
    if (url === '/api/sites/site/media/two/finalize') return Response.json({ error: 'Corrupt file.' }, { status: 422 });
    if (url.endsWith('/finalize')) return Response.json({ result: { sha256: 'verified' } });
    if (url === '/api/sites/site/media/two' && init?.method === 'DELETE') return Response.json({ ok: true });
    const id = /^\/api\/sites\/site\/media\/([^/]+)$/.exec(url)?.[1];
    if (id) return Response.json(ready(id));
    throw Error('unexpected test request');
  }));
  const container = await render(createElement(MediaLibrary, { siteId: 'site', initialItems: [] }));
  const file = (id: string) => new File(['image'], `${id}.jpg`, { type: 'image/jpeg' });
  await chooseFiles(container, ['one', 'two', 'three', 'four', 'five'].map(file));
  await chooseFiles(container, [file('six')]);
  expect(presigned).toEqual(['one', 'two', 'three', 'four']);
  expect(Upload.instances).toHaveLength(4);
  expect([...container.querySelectorAll('.media__upload-status')].map(row => row.textContent)).toEqual(['0%', '0%', '0%', '0%', 'Waiting to upload…', 'Waiting to upload…']);

  await act(async () => Upload.instances[0].complete());
  expect(presigned).toEqual(['one', 'two', 'three', 'four', 'five']);
  expect(Upload.instances).toHaveLength(5);
  expect(container.querySelector('.mthumb--image')?.getAttribute('src')).toBe(ready('one').cdn_url);
  expect(container.textContent).toContain('Waiting to upload…');

  await act(async () => Upload.instances[1].complete());
  expect(presigned).toEqual(['one', 'two', 'three', 'four', 'five', 'six']);
  expect(Upload.instances).toHaveLength(6);
  expect(container.textContent).toContain('Corrupt file.');
  expect(container.textContent).not.toContain('Waiting to upload…');
  await act(async () => Upload.instances.slice(2).forEach(upload => upload.complete()));
  expect(container.querySelectorAll('.mthumb--image')).toHaveLength(5);
});
