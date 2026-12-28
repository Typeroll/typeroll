// @vitest-environment happy-dom
import { jpeg } from '../helpers/pictures';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Media } from '@typeroll/shared';
import MediaPicker from '../../components/MediaPicker';
import MediaLibrary from '../../components/MediaLibrary';

/** A whole JPEG: uploads check that a picture is image data and complete. */
const JPEG = jpeg() as Uint8Array<ArrayBuffer>;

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

class Upload {
  static instances: Upload[] = [];
  static bodies: unknown[] = [];
  upload = { onprogress: null as null | ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) };
  onload: null | (() => void) = null; onerror: null | (() => void) = null; onabort: null | (() => void) = null;
  status = 200; statusText = 'OK';
  constructor() { Upload.instances.push(this); }
  open() {} setRequestHeader() {} abort() { this.onabort?.(); }
  send(body: unknown) { Upload.bodies.push(body); }
  progress(loaded: number) { this.upload.onprogress?.({ lengthComputable: true, loaded, total: 10 }); }
  complete() { this.progress(10); this.onload?.(); }
}
const pickerDialog = () => document.querySelector<HTMLDialogElement>('dialog.tr-mp')!;
const typeInto = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => { field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); };
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

it('names, describes and verifies a field upload in the picker before choosing the finalized record', async () => {
  Upload.instances = []; vi.stubGlobal('XMLHttpRequest', Upload);
  const record = pending<Response>(), change = vi.fn(), presigns: unknown[] = [], described: unknown[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.includes('/media/search')) return Response.json({ media: [], next_cursor: null });
    if (url.endsWith('/upload-url')) { presigns.push(JSON.parse(String(init?.body))); return Response.json({ uploadUrl: 'https://upload.example/one', finalizeUrl: '/api/sites/site/media/one/finalize', mediaId: 'one', cdnUrl: 'https://stale.example/not-finalized' }); }
    if (url.endsWith('/finalize')) return Response.json({ result: { sha256: 'verified' } });
    if (url === '/api/sites/site/media/one' && init?.method === 'PUT') { described.push(JSON.parse(String(init.body))); return Response.json({ ok: true }); }
    if (url === '/api/sites/site/media/one') return record.promise;
    throw Error('unexpected test request');
  });
  vi.stubGlobal('fetch', fetcher);
  const container = await render(createElement(MediaPicker, { value: '', onChange: change, siteId: 'site' }));
  await chooseFiles(container, [new File([JPEG], 'image.jpg', { type: 'image/jpeg' })]);
  const dialog = pickerDialog();
  const name = dialog.querySelector<HTMLInputElement>('.tr-mp__name-row input')!;
  // A phone calls the photo "image.jpg": the name is offered without its extension, to be replaced.
  expect(name.value).toBe('image'); expect(dialog.querySelector('.tr-mp__ext')?.textContent).toBe('.jpg');
  expect(dialog.querySelector('.tr-mp__preview img')).toBeTruthy();
  typeInto(name, 'red-bike');
  typeInto(dialog.querySelector('textarea')!, '  A red bicycle against a white wall ');
  await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  await settle();
  expect(presigns).toEqual([{ filename: 'red-bike.jpg', contentType: 'image/jpeg', size: JPEG.length }]);
  expect(dialog.textContent).toContain('Uploading…'); expect(change).not.toHaveBeenCalled();
  await act(async () => Upload.instances[0]!.progress(4));
  expect(dialog.querySelector('.tr-mp__progress [role="status"]')?.textContent).toBe('Uploading… 40 %');
  await act(async () => Upload.instances[0]!.complete());
  await settle();
  expect(dialog.textContent).toContain('Verifying upload…'); expect(change).not.toHaveBeenCalled();
  await act(async () => record.resolve(Response.json(ready('one'))));
  await settle();
  expect(described).toEqual([{ alt_text: 'A red bicycle against a white wall' }]);
  expect(change).toHaveBeenCalledExactlyOnceWith(ready('one').cdn_url);
  expect(document.querySelector('dialog.tr-mp')).toBeNull();
  expect(Upload.instances).toHaveLength(1);
});

it('retries verification for the same picker upload after temporary failure without another PUT or media record', async () => {
  Upload.instances = []; vi.stubGlobal('XMLHttpRequest', Upload);
  vi.useFakeTimers(); let finalizations = 0;
  const change = vi.fn(), fetcher = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url.includes('/media/search')) return Response.json({ media: [], next_cursor: null });
    if (url.endsWith('/upload-url')) return Response.json({ uploadUrl: 'https://upload.example/one', finalizeUrl: '/api/sites/site/media/one/finalize', mediaId: 'one' });
    if (url.endsWith('/finalize')) return ++finalizations <= 3 ? Response.json({ error: 'Temporary storage problem.' }, { status: 503 }) : Response.json({ result: { sha256: 'verified' } });
    if (url === '/api/sites/site/media/one') return Response.json(ready('one'));
    throw Error('unexpected test request');
  });
  vi.stubGlobal('fetch', fetcher);
  const container = await render(createElement(MediaPicker, { value: '', onChange: change, siteId: 'site' }));
  await chooseFiles(container, [new File([JPEG], 'one.jpg', { type: 'image/jpeg' })]);
  const dialog = pickerDialog();
  await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  await act(async () => vi.advanceTimersByTimeAsync(0));
  await act(async () => Upload.instances[0]!.complete());
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  expect(change).not.toHaveBeenCalled(); expect(dialog.querySelector('.tr-mp__problem')?.textContent).toContain('upload has been kept');
  const retry = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(retry.textContent).toBe('Retry verification');
  await act(async () => retry.click());
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(change).toHaveBeenCalledExactlyOnceWith(ready('one').cdn_url);
  expect(Upload.instances).toHaveLength(1);
  expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/upload-url'))).toHaveLength(1);
});

it('uploads one file chosen in the library through the naming form, and several at once without it', async () => {
  Upload.instances = []; vi.stubGlobal('XMLHttpRequest', Upload);
  const presigns: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.endsWith('/upload-status')) return Response.json({ enabled: true });
    if (url.endsWith('/preparation')) return Response.json(null);
    if (url.endsWith('/upload-url')) { const name = JSON.parse(String(init?.body)).filename; presigns.push(name); const id = name.split('.')[0]; return Response.json({ uploadUrl: `https://upload.example/${id}`, mediaId: id, finalizeUrl: `/api/sites/site/media/${id}/finalize` }); }
    if (url.endsWith('/finalize')) return Response.json({ result: { sha256: 'verified' } });
    const id = /^\/api\/sites\/site\/media\/([^/]+)$/.exec(url)?.[1];
    if (id) return Response.json(ready(id));
    throw Error('unexpected test request');
  }));
  const container = await render(createElement(MediaLibrary, { siteId: 'site', initialItems: [] }));
  await chooseFiles(container, [new File([JPEG], 'IMG_0001.jpg', { type: 'image/jpeg' })]);
  const dialog = pickerDialog();
  // Only the form: no library to choose from around it.
  expect(dialog.querySelector('.tr-mp__grid')?.closest('[hidden]')).toBeTruthy();
  expect([...dialog.querySelectorAll('button')].filter(button => !button.closest('[hidden]')).map(button => button.textContent)).toEqual(['Close', 'Cancel', 'Upload']);
  typeInto(dialog.querySelector<HTMLInputElement>('.tr-mp__name-row input')!, 'hall');
  await act(async () => dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  await settle();
  await act(async () => Upload.instances[0]!.complete());
  await settle(); await settle();
  expect(presigns).toEqual(['hall.jpg']);
  expect(document.querySelector('dialog.tr-mp')).toBeNull();
  expect(container.querySelector('.mthumb--image')?.getAttribute('src')).toBe(ready('hall').cdn_url);
  await chooseFiles(container, ['a', 'b'].map(id => new File([JPEG], `${id}.jpg`, { type: 'image/jpeg' })));
  expect(document.querySelector('dialog.tr-mp')).toBeNull();
  expect(presigns).toEqual(['hall.jpg', 'a.jpg', 'b.jpg']);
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
  await chooseFiles(container, ['fast', 'slow'].map(id => new File([JPEG], `${id}.jpg`, { type: 'image/jpeg' })));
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
  const file = (id: string) => new File([JPEG], `${id}.jpg`, { type: 'image/jpeg' });
  await chooseFiles(container, ['one', 'two', 'three', 'four', 'five'].map(file));
  await act(async () => { const drop = new Event('drop', { cancelable: true }); Object.defineProperty(drop, 'dataTransfer', { value: { files: [file('six')] } }); window.dispatchEvent(drop); });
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

it('gives an audio field Upload, for the sound files the library takes', async () => {
  const container = await render(createElement(MediaPicker, { value: '', onChange: vi.fn(), siteId: 'site', kind: 'audio', label: 'Audio file' }));
  expect([...container.querySelectorAll('.media-picker__row > *')].map(node => node.textContent?.trim())).toEqual(['Choose audio', 'Upload']);
  expect(container.querySelector<HTMLInputElement>('input[type="file"]')!.accept).toBe('audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,.mp3,.m4a,.ogg,.oga');
  expect(container.querySelector<HTMLInputElement>('input[type="file"]')!.getAttribute('aria-label')).toBe('Upload audio');
});

it('explains a refused file in the library\'s upload list without sending it', async () => {
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => { asked.push(String(input)); return Response.json({ enabled: true }); }));
  const container = await render(createElement(MediaLibrary, { siteId: 'site', initialItems: [] }));
  await chooseFiles(container, [new File(['x'], 'IMG_2050.MOV', { type: 'video/quicktime' }), new File(['x'], 'take.wav', { type: 'audio/wav' })]);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(container.textContent).toContain('MOV videos are not supported. Export the video as MP4 (H.264) or WebM and upload that.');
  expect(container.textContent).toContain('WAV audio is not supported. Export the sound as MP3, M4A or OGG and upload that.');
  expect(asked.some(url => url.includes('upload-url'))).toBe(false);
});

it('refuses a large film for the missing storage, not for its size, and opens no upload form', async () => {
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input); asked.push(url);
    if (url.endsWith('/upload-status')) return Response.json({ enabled: false, reason: 'Connect media storage in Publishing.', settings_url: '/app/settings/publishing' });
    if (url.endsWith('/media/films')) return Response.json({ available: false, code: 'film_storage_required' });
    return Response.json(null);
  }));
  const container = await render(createElement(MediaLibrary, { siteId: 'site', initialItems: [] }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const film = new File(['x'], 'launch.mp4', { type: 'video/mp4' });
  Object.defineProperty(film, 'size', { value: 40 * 1024 * 1024 });
  await chooseFiles(container, [film]);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(document.querySelector('dialog.tr-mp')).toBeNull();
  const row = container.querySelector('.media__upload--error')!;
  expect(row.textContent).toContain('Not uploaded. This film cannot be saved: media storage is not connected.');
  expect(row.textContent).not.toMatch(/25 MB|Shorten|resolution/);
  expect(row.querySelector('a')?.getAttribute('href')).toBe('/app/settings/publishing');
  // A picture gets the same answer, and nothing is sent.
  await chooseFiles(container, [new File([JPEG], 'hall.jpg', { type: 'image/jpeg' })]);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(document.querySelector('dialog.tr-mp')).toBeNull();
  expect(container.textContent).toContain('This file cannot be saved: media storage is not connected.');
  expect(asked.some(url => url.includes('upload-url'))).toBe(false);
});
