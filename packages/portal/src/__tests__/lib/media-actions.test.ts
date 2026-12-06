// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Media } from '@typeroll/shared';
import { createMediaVariant, deleteMediaFile, editMediaDetails, nextVariantName } from '../../lib/media/media-actions';
import { fitAspect, outputSize, resizeCrop, roundCrop } from '../../lib/media/crop-editor';
import { openMediaPicker } from '../../lib/media/media-picker-dialog';

const item = (id: string, extra: Partial<Media> = {}) => ({ id, filename: `${id}.jpg`, mime_type: 'image/jpeg', cdn_url: `/api/sites/site/media/${id}/content`,
  storage: { state: 'ready' }, created_at: '2026-01-01T00:00:00Z', alt_text: 'A hall', ...extra }) as Media;
const settle = async (times = 3) => { for (let i = 0; i < times; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const dialog = () => [...document.querySelectorAll<HTMLDialogElement>('dialog.tr-mp')].at(-1)!;
const visible = (root: ParentNode = dialog()) => [...root.querySelectorAll<HTMLButtonElement>('button')].filter(node => !node.closest('[hidden]'));
const press = (text: string | RegExp) => { const node = visible().find(button => typeof text === 'string' ? button.textContent === text : text.test(button.textContent ?? '')); if (!node) throw Error(`no button ${text}`); node.click(); };
const type = (control: HTMLInputElement | HTMLTextAreaElement, value: string) => { control.value = value; control.dispatchEvent(new Event('input')); };
const labelled = (text: string) => { const label = [...dialog().querySelectorAll('label')].find(node => node.textContent === text)!; return document.getElementById(label.htmlFor) as HTMLInputElement; };
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

describe('variant names', () => {
  it('counts the number at the end up, or adds one, past names already in the library', () => {
    expect(nextVariantName('hall.jpg')).toBe('hall-2');
    expect(nextVariantName('hall-2.jpg')).toBe('hall-3');
    expect(nextVariantName('IMG_0042.JPG')).toBe('IMG_0043');
    expect(nextVariantName('IMG_0099.jpg')).toBe('IMG_0100');
    expect(nextVariantName('2024.png')).toBe('2024-2');
    expect(nextVariantName('hall.jpg', ['hall.jpg', 'hall-2.jpg', 'HALL-3.webp'])).toBe('hall-4');
  });
});

describe('crop geometry', () => {
  it('fits a shape, resizes from a corner within the picture and keeps the canvas small enough', () => {
    expect(fitAspect(4000, 3000, 1)).toEqual({ x: 500, y: 0, w: 3000, h: 3000 });
    expect(fitAspect(4000, 3000, 16 / 9)).toEqual({ x: 0, y: 375, w: 4000, h: 2250 });
    const start = { x: 1000, y: 1000, w: 1000, h: 1000 };
    expect(resizeCrop(start, 'se', 500, 100, { width: 4000, height: 3000 }, 1)).toEqual({ x: 1000, y: 1000, w: 1500, h: 1500 });
    expect(resizeCrop(start, 'nw', -5000, -5000, { width: 4000, height: 3000 }, null)).toEqual({ x: 0, y: 0, w: 2000, h: 2000 });
    expect(resizeCrop(start, 'se', -2000, 0, { width: 4000, height: 3000 }, null, 16).w).toBe(16);
    expect(roundCrop({ x: -3, y: 10.4, w: 5000, h: 99.6 }, 4000, 3000)).toEqual({ x: 0, y: 10, w: 4000, h: 100 });
    expect(outputSize({ x: 0, y: 0, w: 8064, h: 6048 })).toEqual({ width: 4618, height: 3464, scaled: true });
    expect(outputSize({ x: 0, y: 0, w: 4000, h: 3000 }).scaled).toBe(false);
  });
});

describe('editing a file', () => {
  it('saves only what changed, keeping the extension', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { sent.push([url, init?.method, JSON.parse(String(init?.body))]); return Response.json({ ok: true }); }));
    const result = editMediaDetails({ siteId: 'site', item: item('hall') });
    expect(dialog().querySelector('h2')?.textContent).toBe('Edit hall.jpg');
    expect(labelled('File name').value).toBe('hall');
    type(labelled('File name'), 'great-hall');
    type(labelled('Title (optional)'), 'The great hall');
    press('Save');
    await settle();
    expect(sent).toEqual([['/api/sites/site/media/hall', 'PUT', { filename: 'great-hall.jpg', title: 'The great hall' }]]);
    expect(await result).toMatchObject({ id: 'hall', filename: 'great-hall.jpg', title: 'The great hall', alt_text: 'A hall' });
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('shows why a save failed and lets the person try again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Enter a filename of at most 255 characters.' }, { status: 400 })));
    void editMediaDetails({ siteId: 'site', item: item('hall') });
    type(labelled('File name'), 'x');
    press('Save');
    await settle();
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('Enter a filename of at most 255 characters.');
    expect(visible().find(node => node.textContent === 'Save')?.disabled).toBe(false);
  });
});

describe('making a variant', () => {
  it('copies a PDF under the next free name with its descriptions', async () => {
    class Upload { upload = { onprogress: null }; onload: null | (() => void) = null; onerror = null; onabort = null; status = 200; statusText = 'OK';
      open() {} setRequestHeader() {} abort() {} send() { queueMicrotask(() => this.onload?.()); } }
    vi.stubGlobal('XMLHttpRequest', Upload);
    const presigned: unknown[] = [], described: unknown[] = [];
    const pdf = item('menu', { filename: 'menu.pdf', mime_type: 'application/pdf', alt_text: undefined, title: 'Lunch menu' });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/search')) return Response.json({ media: [pdf, item('menu2', { filename: 'menu-2.pdf' })] });
      if (url === pdf.cdn_url) return new Response('%PDF-1.7', { headers: { 'Content-Type': 'application/pdf' } });
      if (url.endsWith('/upload-url')) { presigned.push(JSON.parse(String(init?.body))); return Response.json({ uploadUrl: 'https://upload.example/x', mediaId: 'copy', finalizeUrl: '/api/sites/site/media/copy/finalize' }); }
      if (url.endsWith('/finalize')) return Response.json({ result: { sha256: 'b'.repeat(64) } });
      if (url === '/api/sites/site/media/copy' && init?.method === 'PUT') { described.push(JSON.parse(String(init.body))); return Response.json({ ok: true }); }
      if (url === '/api/sites/site/media/copy') return Response.json(item('copy', { filename: 'menu-3.pdf', mime_type: 'application/pdf', alt_text: undefined }));
      throw Error(`unexpected ${url}`);
    }));
    const result = createMediaVariant({ siteId: 'site', item: pdf });
    await settle(5);
    expect(labelled('File name').value).toBe('menu-3');
    expect(dialog().querySelector('textarea[id]') && [...dialog().querySelectorAll('label')].map(node => node.textContent)).not.toContain('Alt text');
    press('Save variant');
    await settle(10);
    expect(presigned).toEqual([{ filename: 'menu-3.pdf', contentType: 'application/pdf', size: 8 }]);
    expect(described).toEqual([{ title: 'Lunch menu' }]);
    expect(await result).toMatchObject({ id: 'copy', title: 'Lunch menu' });
  });
});

describe('deleting a file', () => {
  const references = (body: Record<string, unknown>) => ({ content: [], content_total: 0, redirects: [], replaced_media: [], ...body });

  it('deletes an unused file and passes on what the server warns about', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${url}`);
      return url.endsWith('/references') ? Response.json(references({})) : Response.json({ warnings: ['Publish the site to remove the references.'] }, { status: 207 });
    }));
    const result = deleteMediaFile({ siteId: 'site', item: item('hall') });
    await settle();
    expect(dialog().textContent).toContain('It is not used on any page');
    press('Delete');
    expect(await result).toEqual({ deleted: true, warnings: ['Publish the site to remove the references.'] });
    expect(asked).toEqual(['GET /api/sites/site/media/hall/references', 'DELETE /api/sites/site/media/hall']);
  });

  it('lists the pages that use it and shows the chosen file there instead', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ` ${init.body}` : ''}`);
      return url.endsWith('/references')
        ? Response.json(references({ content: [{ kind: 'page', id: 'home', title: 'Home' }, { kind: 'menu', id: 'main' }], content_total: 3, redirects: [{ id: 'r1', from_path: '/old.jpg', to_path: '/hall.jpg' }] }))
        : Response.json({ media_id: 'hall', replacement_media_id: 'new' });
    }));
    const pick = vi.fn(async () => item('new', { title: 'New hall' }));
    const result = deleteMediaFile({ siteId: 'site', item: item('hall'), pickReplacement: pick });
    await settle();
    const text = dialog().textContent!;
    expect(text).toContain('It is used in 3 places:'); expect(text).toContain('Page: Home'); expect(text).toContain('Menu: main'); expect(text).toContain('and 1 more');
    expect(text).toContain('/old.jpg → /hall.jpg');
    const confirm = dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(confirm.textContent).toBe('Show it instead'); expect(confirm.disabled).toBe(true);
    press('Choose a file…');
    await settle();
    expect(pick).toHaveBeenCalledWith('image');
    expect(confirm.disabled).toBe(false);
    confirm.click();
    expect(await result).toEqual({ replacedBy: expect.objectContaining({ id: 'new' }) });
    expect(asked.at(-1)).toBe('POST /api/sites/site/media/hall/replace {"replacement_media_id":"new"}');
  });

  it('can delete a used file anyway, and refuses one that stands in for others', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/references')
      ? Response.json(references({ content: [{ kind: 'page', id: 'home', title: 'Home' }], content_total: 1 }))
      : Response.json({ ok: true })));
    const result = deleteMediaFile({ siteId: 'site', item: item('hall'), pickReplacement: async () => null });
    await settle();
    const anyway = [...dialog().querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(node => node.value === 'delete')!;
    anyway.checked = true; anyway.dispatchEvent(new Event('change'));
    const confirm = dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(confirm.textContent).toBe('Delete'); expect(confirm.className).toBe('tr-mp__danger');
    confirm.click();
    expect(await result).toEqual({ deleted: true, warnings: [] });

    vi.stubGlobal('fetch', vi.fn(async () => Response.json(references({ replaced_media: [{ id: 'old', filename: 'old.jpg' }] }))));
    void deleteMediaFile({ siteId: 'site', item: item('hall') });
    await settle();
    expect(dialog().textContent).toContain('shown in place of old.jpg');
    expect(dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
  });
});

describe('file actions in the picker', () => {
  it('edits a file from its menu and shows the new name on its tile', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => init?.method === 'PUT' ? Response.json({ ok: true }) : Response.json({ media: [item('hall'), item('yard')], next_cursor: null })));
    void openMediaPicker({ siteId: 'site' });
    await settle();
    const menuButton = document.querySelector<HTMLButtonElement>('.tr-mp__menu-button')!;
    expect(menuButton.getAttribute('aria-label')).toBe('Edit, make a variant of or delete hall.jpg');
    menuButton.click();
    expect([...document.querySelectorAll('[role="menuitem"]')].map(node => node.textContent)).toEqual(['Edit…', 'Create variant and crop…', 'Delete…']);
    (document.querySelector('[role="menuitem"]') as HTMLButtonElement).click();
    type(labelled('Title (optional)'), 'Great hall');
    press('Save');
    await settle();
    expect(document.querySelectorAll('dialog')).toHaveLength(1);
    expect(document.querySelector('.tr-mp__tile .tr-mp__name')?.textContent).toBe('Great hall');
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('offers no file actions when an app turns them off', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ media: [item('hall')], next_cursor: null })));
    void openMediaPicker({ siteId: 'site', manage: false });
    await settle();
    expect(document.querySelector('.tr-mp__menu-button')).toBeNull();
  });
});
