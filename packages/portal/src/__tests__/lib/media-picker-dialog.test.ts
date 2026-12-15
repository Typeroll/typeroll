// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Media } from '@typeroll/shared';
import { openMediaPicker } from '../../lib/media/media-picker-dialog';
import { libraryFilename, sendToLibrary, uploadContentType, uploadProblem } from '../../lib/media/library-upload';
import { appMediaFile, appPickOptions } from '../../lib/extensions/native-admin-client';

const item = (id: string, extra: Partial<Media> = {}) => ({ id, filename: `${id}.jpg`, mime_type: 'image/jpeg', cdn_url: `/api/sites/site/media/${id}/content`,
  storage: { state: 'ready' }, created_at: '2026-01-01T00:00:00Z', width: 800, height: 600, size_bytes: 120_000, ...extra }) as Media;
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const tiles = () => [...document.querySelectorAll<HTMLButtonElement>('.tr-mp__tile')];
function library(pages: Record<string, Media[] | { media: Media[]; next_cursor: string | null }>) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked.push(url);
    const page = pages[url] ?? [];
    return Response.json(Array.isArray(page) ? { media: page, next_cursor: null } : page);
  }));
  return asked;
}
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the media picker', () => {
  it('searches on the server as you type and resolves with the file clicked', async () => {
    const asked = library({
      '/api/sites/site/media/search?type=image': [item('cans', { title: 'Printer with cans' }), item('stir')],
      '/api/sites/site/media/search?q=stir&type=image': [item('stir')],
    });
    const picked = openMediaPicker({ siteId: 'site', kinds: ['image'], marks: { cans: 'Print' }, manage: false });
    await settle();
    expect(document.querySelector('dialog.tr-mp h2')?.textContent).toBe('Choose an image');
    expect(tiles().map(tile => tile.dataset.id)).toEqual(['cans', 'stir']);
    expect(tiles()[0]!.getAttribute('aria-label')).toBe('Printer with cans, Print');
    expect(document.querySelector('.tr-mp__kinds')).toBeNull();
    const search = document.querySelector<HTMLInputElement>('.tr-mp__search')!;
    search.value = 'stir';
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle();
    expect(asked).toEqual(['/api/sites/site/media/search?type=image', '/api/sites/site/media/search?q=stir&type=image']);
    tiles()[0]!.click();
    expect((await picked)!.map(file => file.id)).toEqual(['stir']);
    expect(document.querySelector('dialog.tr-mp')).toBeNull();
  });

  it('loads more, filters by kind and returns several files', async () => {
    const asked = library({
      '/api/sites/site/media/search?type=image%2Cvideo': { media: [item('a')], next_cursor: 'c2' },
      '/api/sites/site/media/search?type=image%2Cvideo&cursor=c2': [item('b'), item('late', { storage: { state: 'uploading' } } as never)],
      '/api/sites/site/media/search?type=video': [item('film', { filename: 'film.mp4', mime_type: 'video/mp4' })],
    });
    const picked = openMediaPicker({ siteId: 'site', kinds: ['image', 'video'], multiple: true, selected: ['/api/sites/site/media/b/content'], manage: false });
    await settle();
    document.querySelector<HTMLButtonElement>('.tr-mp__more')!.click();
    await settle();
    expect(tiles().map(tile => tile.dataset.id)).toEqual(['a', 'b', 'late']);
    expect(tiles()[1]!.getAttribute('aria-selected')).toBe('true');
    expect(tiles()[2]!.querySelector('img')).toBeNull();
    tiles()[2]!.click();
    expect(tiles()[2]!.getAttribute('aria-selected')).toBe('false');
    tiles()[0]!.click();
    expect(document.querySelector('.tr-mp__count')!.textContent).toBe('2 chosen');
    const kinds = [...document.querySelectorAll<HTMLButtonElement>('.tr-mp__kinds button')];
    expect(kinds.map(node => node.textContent)).toEqual(['All', 'Images', 'Videos']);
    kinds[2]!.click();
    await settle();
    expect(asked.at(-1)).toBe('/api/sites/site/media/search?type=video');
    expect(tiles()[0]!.querySelector('video')?.getAttribute('src')).toBe('/api/sites/site/media/film/content#t=0.5');
    tiles()[0]!.click();
    document.querySelector<HTMLButtonElement>('.tr-mp__primary')!.click();
    expect((await picked)!.map(file => file.id).sort()).toEqual(['a', 'b', 'film']);
  });

  it('moves between files with the keyboard, and closes without a choice on Escape or abort', async () => {
    library({ '/api/sites/site/media/search': [item('a'), item('b'), item('c')] });
    const picked = openMediaPicker({ siteId: 'site' });
    await settle();
    const search = document.querySelector<HTMLInputElement>('.tr-mp__search')!;
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    expect(document.activeElement).toBe(tiles()[0]);
    tiles()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(tiles()[1]);
    expect(tiles().map(tile => tile.tabIndex)).toEqual([-1, 0, -1]);
    tiles()[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement).toBe(tiles()[2]);
    document.querySelector('dialog.tr-mp')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(await picked).toBeNull();
    const controller = new AbortController();
    const aborted = openMediaPicker({ siteId: 'site', signal: controller.signal });
    controller.abort();
    expect(await aborted).toBeNull();
    expect(document.querySelector('dialog.tr-mp')).toBeNull();
  });

  it('centres the dialog although the portal resets every margin', async () => {
    library({});
    void openMediaPicker({ siteId: 'site' });
    await settle();
    // The UA centres a modal dialog with margin:auto; the portal's `* { margin: 0 }` would pin it top-left.
    expect(document.getElementById('tr-mp-css')?.textContent).toMatch(/\.tr-mp\{[^}]*margin:auto/);
  });

  it('says when nothing matches and when the library cannot be read', async () => {
    library({});
    void openMediaPicker({ siteId: 'site' });
    await settle();
    expect(document.querySelector('.tr-mp__status')!.textContent).toMatch(/no files here yet/);
    document.body.replaceChildren();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    void openMediaPicker({ siteId: 'site' });
    await settle();
    expect(document.querySelector('.tr-mp__status')!.textContent).toMatch(/could not be loaded/);
  });
});

describe('uploading from the picker', () => {
  const pickFile = async (file: File) => {
    const input = document.querySelector<HTMLInputElement>('.tr-mp input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change'));
    await settle();
  };
  const visibleButtons = () => [...document.querySelectorAll<HTMLButtonElement>('.tr-mp button')].filter(node => !node.closest('[hidden]')).map(node => node.textContent);

  it('offers upload for the kinds the library takes, accepting only those files', async () => {
    library({});
    void openMediaPicker({ siteId: 'site', kinds: ['video'] });
    await settle();
    expect(document.querySelector('.tr-mp button[aria-label="Upload from this device"]')).toBeTruthy();
    expect(document.querySelector<HTMLInputElement>('.tr-mp input[type="file"]')!.accept).toBe('video/mp4,video/webm');
    expect(document.querySelector('.tr-mp__status')?.textContent).toBe('There are no files here yet. Upload one from this device.');
    document.body.replaceChildren();
    // Sound files upload too: an Audio block's field opens the picker with kinds ['audio'].
    void openMediaPicker({ siteId: 'site', kinds: ['audio'] });
    await settle();
    expect(document.querySelector('.tr-mp button[aria-label="Upload from this device"]')).toBeTruthy();
    expect(document.querySelector<HTMLInputElement>('.tr-mp input[type="file"]')!.accept).toBe('audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,.mp3,.m4a,.ogg,.oga');
    expect(document.querySelector('.tr-mp__status')?.textContent).toBe('There are no files here yet. Upload one from this device.');
    document.body.replaceChildren();
    void openMediaPicker({ siteId: 'site' });
    await settle();
    expect(document.querySelector<HTMLInputElement>('.tr-mp input[type="file"]')!.accept).toContain('audio/mpeg');
    document.body.replaceChildren();
    void openMediaPicker({ siteId: 'site', kinds: ['image'], upload: false });
    await settle();
    expect(document.querySelector('.tr-mp button[aria-label="Upload from this device"]')).toBeNull();
  });

  it('uploads a sound file and previews it before sending', async () => {
    library({});
    void openMediaPicker({ siteId: 'site', kinds: ['audio'] });
    await settle();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:sound');
    await pickFile(new File(['ID3'], 'jingle.mp3', { type: 'audio/mpeg' }));
    expect(document.querySelector('.tr-mp h2')?.textContent).toBe('Upload a sound file');
    expect(document.querySelector('.tr-mp__problem')?.hasAttribute('hidden')).toBe(true);
    expect(document.querySelector<HTMLAudioElement>('.tr-mp__preview audio')?.src).toBe('blob:sound');
    expect(document.querySelector<HTMLButtonElement>('.tr-mp button[type="submit"]')!.disabled).toBe(false);
  });

  it('says next to the file when a field that takes one kind is given another', async () => {
    const asked = library({});
    void openMediaPicker({ siteId: 'site', kinds: ['image'] });
    await settle();
    await pickFile(new File(['ID3'], 'jingle.mp3', { type: 'audio/mpeg' }));
    expect(document.querySelector('.tr-mp__problem')?.textContent).toBe('jingle.mp3 is a sound file, and this asks for an image. Choose an image instead.');
    expect(document.querySelector<HTMLButtonElement>('.tr-mp button[type="submit"]')!.disabled).toBe(true);
    expect(asked.some(url => url.includes('upload-url'))).toBe(false);
  });

  it('refuses a text file named like a photo before sending it, without asking for its name or alt text', async () => {
    const asked = library({});
    void openMediaPicker({ siteId: 'site', kinds: ['image'] });
    await settle();
    await pickFile(new File(['not an image\n'], 'broken.jpg', { type: 'image/jpeg' }));
    await vi.waitFor(() => expect(document.querySelector('.tr-mp__problem')?.textContent).toContain('broken.jpg is not a picture'));
    expect(document.querySelector<HTMLButtonElement>('.tr-mp button[type="submit"]')!.disabled).toBe(true);
    const fields = [...document.querySelectorAll<HTMLElement>('.tr-mp__field')];
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.every(field => field.hidden)).toBe(true);
    expect(asked.some(url => url.includes('upload-url'))).toBe(false);
  });

  it('explains what to do with a phone video the library cannot take, without sending it', async () => {
    const asked = library({});
    void openMediaPicker({ siteId: 'site' });
    await settle();
    await pickFile(new File(['x'], 'IMG_4410.MOV', { type: 'video/quicktime' }));
    expect(document.querySelector('.tr-mp h2')?.textContent).toBe('Upload a video');
    expect(document.querySelector('.tr-mp__problem')?.textContent).toContain('MOV videos are not supported. Export the video as MP4 (H.264) or WebM and upload that.');
    expect(document.querySelector('.tr-mp__name-row')).toBeNull();
    expect(document.querySelector<HTMLButtonElement>('.tr-mp button[type="submit"]')!.disabled).toBe(true);
    expect(asked.some(url => url.includes('upload-url'))).toBe(false);
    // Escape goes back to the library, not out of the picker.
    document.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(document.querySelector('.tr-mp')).toBeTruthy();
    expect(document.querySelector('.tr-mp h2')?.textContent).toBe('Choose a file');
    expect(visibleButtons()).toContain('Upload');
  });

  describe('a HEIC photo', () => {
    // The first 40 bytes of an iPhone HEIC photo; Safari decodes the rest, happy-dom cannot, so decoding is stubbed.
    const heic = () => new File([Uint8Array.from(Buffer.from('00000024667479706865696300000000' + '6d6966314d6950726d6961664d694842' + '686569630000' + '0c236d657461', 'hex'))], 'IMG_2043.HEIC', { type: 'image/heic' });

    it('is converted to a JPEG where the browser can decode it (Safari), and the person is told', async () => {
      library({});
      const drawn: unknown[] = [];
      vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4032, height: 3024, close() {} })));
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillStyle: '', fillRect() {}, drawImage(...args: unknown[]) { drawn.push(args.slice(1)); } } as never);
      vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback, type) => callback(new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])], { type })));
      void openMediaPicker({ siteId: 'site', kinds: ['image'] });
      await settle();
      await pickFile(heic());
      await vi.waitFor(() => expect(document.querySelector('.tr-mp__note')?.textContent).toBe('Converted from HEIC to JPEG.'));
      expect(drawn).toEqual([[0, 0, 4032, 3024]]);
      expect(document.querySelector('.tr-mp__warning')).toBeNull();
      expect(document.querySelector<HTMLInputElement>('.tr-mp__name-row input')?.value).toBe('IMG_2043');
      expect(document.querySelector('.tr-mp__ext')?.textContent).toBe('.jpg');
      expect(document.querySelector('.tr-mp textarea')).toBeTruthy();
    });

    it('is uploaded as it is, with the HEIC warning, where the browser cannot decode it', async () => {
      library({});
      vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new DOMException('The source image could not be decoded.', 'InvalidStateError'); }));
      vi.stubGlobal('Image', class { onload: (() => void) | null = null; onerror: (() => void) | null = null; set src(_url: string) { queueMicrotask(() => this.onerror?.()); } });
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:heic');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      void openMediaPicker({ siteId: 'site', kinds: ['image'] });
      await settle();
      await pickFile(heic());
      await vi.waitFor(() => expect(document.querySelector('.tr-mp__warning')?.textContent).toContain('HEIC pictures don’t show in most browsers'));
      expect(document.querySelector('.tr-mp__note')).toBeNull();
      expect(document.querySelector('.tr-mp__ext')?.textContent).toBe('.heic');
      expect(document.querySelector<HTMLButtonElement>('.tr-mp button[type="submit"]')!.disabled).toBe(false);
    });
  });

  it('adds an uploaded file to a multiple choice and returns to the library', async () => {
    class Upload { static last: Upload; upload = { onprogress: null }; onload: null | (() => void) = null; onerror = null; onabort = null; status = 200; statusText = 'OK';
      constructor() { Upload.last = this; } open() {} setRequestHeader() {} abort() {} send() { queueMicrotask(() => this.onload?.()); } }
    vi.stubGlobal('XMLHttpRequest', Upload);
    const uploaded = item('new', { filename: 'poster.pdf', mime_type: 'application/pdf' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/upload-url')) return Response.json({ uploadUrl: 'https://upload.example/new', mediaId: 'new', finalizeUrl: '/api/sites/site/media/new/finalize' });
      if (url.endsWith('/finalize')) return Response.json({ result: { sha256: 'verified' } });
      if (url === '/api/sites/site/media/new') return Response.json(uploaded);
      return Response.json({ media: url.includes('/search') ? [uploaded] : [], next_cursor: null });
    }));
    const result = openMediaPicker({ siteId: 'site', multiple: true });
    await settle();
    await pickFile(new File(['%PDF'], 'poster.pdf', { type: 'application/pdf' }));
    // A PDF has a name but no alt text.
    expect(document.querySelector('.tr-mp textarea')).toBeNull();
    document.querySelector<HTMLButtonElement>('.tr-mp button[type="submit"]')!.click();
    for (let i = 0; i < 6; i++) await settle();
    expect(document.querySelector<HTMLElement>('.tr-mp__up')!.hidden).toBe(true);
    expect(document.querySelector('.tr-mp__count')?.textContent).toBe('1 chosen');
    expect(document.querySelector('.tr-mp__tile')?.getAttribute('aria-selected')).toBe('true');
    [...document.querySelectorAll<HTMLButtonElement>('.tr-mp__foot button')].find(node => node.textContent === 'Choose')!.click();
    expect((await result)?.map(file => file.id)).toEqual(['new']);
  });

  it('keeps the file\'s own extension and refuses files over the limit with a reason', () => {
    expect(libraryFilename(' Red bike.JPG ', { name: 'IMG_1.jpeg' })).toBe('Red bike.jpeg');
    expect(libraryFilename('', { name: 'image.png' })).toBe('image.png');
    expect(libraryFilename('a/b', { name: 'x.webp' })).toBe('a-b.webp');
    expect(uploadProblem({ name: 'clip.mp4', type: 'video/mp4', size: 80 * 1024 * 1024 })).toContain('up to 25 MB. Shorten the video');
    expect(uploadProblem({ name: 'clip.mp4', type: 'video/mp4', size: 1024 })).toBeNull();
    for (const [name, type] of [['song.mp3', 'audio/mpeg'], ['song.mp3', 'audio/mp3'], ['memo.m4a', 'audio/x-m4a'], ['memo.m4a', ''], ['take.ogg', 'audio/ogg']]) {
      expect(uploadProblem({ name, type, size: 1024 }), `${name} ${type}`).toBeNull();
    }
    expect(uploadProblem({ name: 'song.mp3', type: 'audio/mpeg', size: 30 * 1024 * 1024 })).toContain('up to 25 MB. Export the sound at a lower bit rate');
    expect(uploadProblem({ name: 'take.wav', type: 'audio/wav', size: 1024 })).toBe('WAV audio is not supported. Export the sound as MP3, M4A or OGG and upload that.');
    expect(uploadProblem({ name: 'IMG_2050.MOV', type: 'video/quicktime', size: 1024 })).toMatch(/^MOV videos are not supported\. Export the video as MP4 \(H\.264\) or WebM/);
    expect(uploadProblem({ name: 'page.html', type: 'text/html', size: 1024 })).toContain('It takes pictures (JPEG, PNG, WebP, AVIF, GIF or SVG), PDFs, Word, Excel or PowerPoint documents (DOCX, DOC, XLSX or PPTX), MP4 or WebM videos and MP3, M4A or OGG audio');
    for (const [name, type] of [['plan.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], ['form.doc', 'application/msword'], ['budget.xlsx', ''], ['slides.pptx', 'application/zip']]) {
      expect(uploadProblem({ name, type, size: 1024 }), `${name} ${type}`).toBeNull();
    }
    expect(uploadProblem({ name: 'plan.docm', type: 'application/vnd.ms-word.document.macroEnabled.12', size: 1024 })).toMatch(/^Office files with macros \(\.docm\)/);
    expect(uploadProblem({ name: 'budget.xlsm', type: '', size: 1024 })).toMatch(/^Office files with macros \(\.xlsm\)/);
  });

  it('uploads a file under the type the library takes it as', () => {
    expect(uploadContentType({ name: 'memo.m4a', type: '' })).toBe('audio/mp4');
    expect(uploadContentType({ name: 'song.mp3', type: 'audio/mp3' })).toBe('audio/mpeg');
    expect(uploadContentType({ name: 'memo.m4a', type: 'audio/x-m4a' })).toBe('audio/x-m4a');
    expect(uploadContentType({ name: 'x.bin', type: '' })).toBe('application/octet-stream');
    expect(uploadContentType({ name: 'plan.docx', type: '' })).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(uploadContentType({ name: 'plan.DOCX', type: 'application/x-zip-compressed' })).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(uploadContentType({ name: 'form.doc', type: 'application/octet-stream' })).toBe('application/msword');
    expect(uploadContentType({ name: 'archive.zip', type: 'application/zip' })).toBe('application/zip');
  });

  it('refuses a file the library cannot take before asking for an upload address', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(sendToLibrary('site', new File(['x'], 'IMG_2050.MOV', { type: 'video/quicktime' }))).rejects.toThrow('MOV videos are not supported');
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('the picker for app admins', () => {
  it('keeps only options an app may set, within bounds', () => {
    expect(appPickOptions({ kinds: ['image', 'script', 'video'], multiple: 'yes', title: '  Pick  ', selected: ['a', 3, 'b'], marks: { a: 'Print', b: 7, c: 'x'.repeat(40) }, extra: true }))
      .toEqual({ kinds: ['image', 'video'], multiple: false, title: 'Pick', confirmLabel: undefined, selected: ['a', 'b'], marks: { a: 'Print', c: 'x'.repeat(24) }, upload: true, manage: true });
    expect(appPickOptions(null)).toEqual({ multiple: false, title: undefined, confirmLabel: undefined, selected: [], marks: {}, upload: true, manage: true });
    expect(appPickOptions({ upload: false }).upload).toBe(false);
  });

  it('gives an app what a chosen file is, never its storage details', () => {
    const file = appMediaFile({ ...item('a'), r2_key: 'secret/key', storage: { state: 'ready', key: 'k' }, title: 'Hall' } as never);
    expect(file).toEqual({ id: 'a', url: '/api/sites/site/media/a/content', filename: 'a.jpg', title: 'Hall', alt_text: null, caption: null,
      mime_type: 'image/jpeg', kind: 'image', width: 800, height: 600, size_bytes: 120_000, created_at: '2026-01-01T00:00:00Z' });
  });
});
