// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Media } from '@typeroll/shared';
import { deleteMediaFile, nextVariantName } from '../../lib/media/media-actions';
import { openDeletedFiles } from '../../lib/media/deleted-files-dialog';
import { aspectText, openMediaDetail } from '../../lib/media/media-detail-dialog';
import { coverCrop, outputSize, panCrop, roundCrop, zoomCrop } from '../../lib/media/crop-editor';
import { openMediaPicker } from '../../lib/media/media-picker-dialog';

const item = (id: string, extra: Partial<Media> = {}) => ({ id, filename: `${id}.jpg`, mime_type: 'image/jpeg', cdn_url: `/api/sites/site/media/${id}/content`,
  storage: { state: 'ready' }, created_at: '2026-01-01T00:00:00Z', alt_text: 'A hall', ...extra }) as Media;
const settle = async (times = 3) => { for (let i = 0; i < times; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const dialog = () => [...document.querySelectorAll<HTMLDialogElement>('dialog.tr-mp')].at(-1)!;
const visible = (root: ParentNode = dialog()) => [...root.querySelectorAll<HTMLButtonElement>('button')].filter(node => !node.closest('[hidden]'));
const press = (text: string | RegExp) => { const node = visible().find(button => typeof text === 'string' ? button.textContent === text : text.test(button.textContent ?? '')); if (!node) throw Error(`no button ${text}`); node.click(); };
const type = (control: HTMLInputElement | HTMLTextAreaElement, value: string) => { control.value = value; control.dispatchEvent(new Event('input')); };
const labelled = (text: string) => { const label = [...dialog().querySelectorAll('label')].find(node => node.textContent === text && !node.closest('[hidden]'))!; return document.getElementById(label.htmlFor) as HTMLInputElement; };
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
  const picture = { width: 4000, height: 3000 };
  it('covers a shape, moves and scales the picture under the frame within its edges', () => {
    expect(coverCrop(picture, 1)).toEqual({ x: 500, y: 0, w: 3000, h: 3000 });
    expect(coverCrop(picture, 16 / 9)).toEqual({ x: 0, y: 375, w: 4000, h: 2250 });
    expect(coverCrop(picture, 1, { x: 0, y: 0 })).toEqual({ x: 0, y: 0, w: 3000, h: 3000 });
    const start = { x: 1000, y: 1000, w: 1000, h: 1000 };
    expect(panCrop(start, 200, -100, picture)).toEqual({ x: 800, y: 1100, w: 1000, h: 1000 });
    expect(panCrop(start, -9000, 9000, picture)).toEqual({ x: 3000, y: 0, w: 1000, h: 1000 });
    expect(zoomCrop(start, 2, picture, 16)).toEqual({ x: 1250, y: 1250, w: 500, h: 500 });
    expect(zoomCrop(start, 2, picture, 16, { x: 1000, y: 1000 })).toEqual({ x: 1000, y: 1000, w: 500, h: 500 });
    expect(zoomCrop(start, 0.01, picture, 16)).toEqual({ x: 0, y: 0, w: 3000, h: 3000 });
    expect(zoomCrop(start, 1000, picture, 16).w).toBe(16);
    expect(roundCrop({ x: -3, y: 10.4, w: 5000, h: 99.6 }, picture)).toEqual({ x: 0, y: 10, w: 4000, h: 100 });
  });

  it('writes the crop at its own size, an exact size, or smaller when a browser could not draw it', () => {
    expect(outputSize({ x: 0, y: 0, w: 4000, h: 3000 })).toEqual({ width: 4000, height: 3000, scaled: false, enlarged: false });
    expect(outputSize({ x: 0, y: 0, w: 8064, h: 6048 })).toEqual({ width: 4618, height: 3464, scaled: true, enlarged: false });
    expect(outputSize({ x: 0, y: 0, w: 2400, h: 1260 }, { width: 1200, height: 630 })).toEqual({ width: 1200, height: 630, scaled: false, enlarged: false });
    expect(outputSize({ x: 0, y: 0, w: 600, h: 315 }, { width: 1200, height: 630 })).toMatchObject({ width: 1200, height: 630, enlarged: true });
  });
});

describe('a file\'s details', () => {
  it('shows the file in its proportions with its pixels, address and tabs', () => {
    void openMediaDetail({ siteId: 'site', item: item('hall', { width: 4000, height: 3000, size_bytes: 2_400_000, published_url: 'https://media.example.com/hall.jpg' }) });
    expect(dialog().querySelector('h2')?.textContent).toBe('hall.jpg');
    expect([...dialog().querySelectorAll('[role="tab"]')].map(tab => [tab.textContent, tab.getAttribute('aria-selected')])).toEqual([['Edit', 'true'], ['Create variant', 'false']]);
    expect(dialog().querySelector<HTMLElement>('.tr-md__preview')!.style.getPropertyValue('--tr-md-aspect')).toBe('4000 / 3000');
    const facts = Object.fromEntries([...dialog().querySelectorAll('.tr-md__facts div')].map(row => [row.firstChild!.textContent, row.lastChild!.textContent]));
    expect(facts).toMatchObject({ Pixels: '4000 × 3000', Proportions: '4:3', Type: 'image/jpeg', Size: '2.3 MB' });
    expect(dialog().querySelector('.tr-md__address code')?.textContent).toBe('https://media.example.com/hall.jpg');
    expect(dialog().querySelector<HTMLAnchorElement>('.tr-md__link')).toMatchObject({ href: 'https://media.example.com/hall.jpg', target: '_blank' });
    expect(visible().map(node => node.textContent)).toEqual(expect.arrayContaining(['Copy address', 'Delete…', 'Save']));
    expect(aspectText(1920, 1080)).toBe('16:9'); expect(aspectText(1200, 628)).toBe('1.91:1');
  });

  it('saves only what changed, keeping the extension, and closes with the saved file', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { sent.push([url, init?.method, JSON.parse(String(init?.body))]); return Response.json({ ok: true }); }));
    const result = openMediaDetail({ siteId: 'site', item: item('hall') });
    expect(labelled('File name').value).toBe('hall');
    const save = visible().find(node => node.textContent === 'Save')!;
    expect(save.disabled).toBe(true);
    type(labelled('File name'), 'great-hall');
    type(labelled('Title (optional)'), 'The great hall');
    expect(save.disabled).toBe(false);
    press('Save');
    await settle();
    expect(sent).toEqual([['/api/sites/site/media/hall', 'PUT', { filename: 'great-hall.jpg', title: 'The great hall' }]]);
    expect(dialog().querySelector('h2')?.textContent).toBe('The great hall');
    expect(dialog().querySelector('.tr-md__status')?.textContent).toBe('Saved.');
    press('Close');
    expect(await result).toEqual({ action: 'closed', changed: true, item: expect.objectContaining({ id: 'hall', filename: 'great-hall.jpg', title: 'The great hall', alt_text: 'A hall' }) });
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('shows why a save failed and lets the person try again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Enter a filename of at most 255 characters.' }, { status: 400 })));
    void openMediaDetail({ siteId: 'site', item: item('hall') });
    type(labelled('File name'), 'x');
    press('Save');
    await settle();
    expect(dialog().querySelector('.tr-mp__problem')?.textContent).toBe('Enter a filename of at most 255 characters.');
    expect(visible().find(node => node.textContent === 'Save')?.disabled).toBe(false);
  });

  it('offers Publish PDF to Site administrators only', () => {
    const pdf = item('doc', { filename: 'doc.pdf', mime_type: 'application/pdf' });
    void openMediaDetail({ siteId: 'site', item: pdf, canPublishFiles: false });
    expect(visible().some(node => node.textContent === 'Publish PDF')).toBe(false);
    expect(dialog().textContent).toContain('A Site administrator with the publish permission can publish this PDF.');
    document.body.replaceChildren();
    void openMediaDetail({ siteId: 'site', item: pdf, canPublishFiles: true });
    expect(visible().some(node => node.textContent === 'Publish PDF')).toBe(true);
  });

  it('offers Publish file for a Word document, like a PDF', () => {
    const word = item('plan', { filename: 'plan.docx', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    void openMediaDetail({ siteId: 'site', item: word, canPublishFiles: false });
    expect(dialog().textContent).toContain('A Site administrator with the publish permission can publish this file.');
    document.body.replaceChildren();
    void openMediaDetail({ siteId: 'site', item: word, canPublishFiles: true });
    expect(visible().some(node => node.textContent === 'Publish file')).toBe(true);
    expect(dialog().textContent).toContain('Publish the file to give it a public address; visitors download it.');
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
    const result = openMediaDetail({ siteId: 'site', item: pdf });
    press('Create variant');
    await settle(5);
    expect(labelled('File name').value).toBe('menu-3');
    expect(dialog().querySelector('textarea[id]') && [...dialog().querySelectorAll('label')].map(node => node.textContent)).not.toContain('Alt text');
    press('Save variant');
    await settle(10);
    expect(presigned).toEqual([{ filename: 'menu-3.pdf', contentType: 'application/pdf', size: 8 }]);
    expect(described).toEqual([{ title: 'Lunch menu' }]);
    expect(await result).toMatchObject({ action: 'created', item: { id: 'copy', title: 'Lunch menu' }, original: { id: 'menu' } });
  });
});

describe('deleting a file', () => {
  const references = (body: Record<string, unknown>) => ({ content: [], content_total: 0, redirects: [], replaced_media: [], ...body });
  /** The server: references, publishing setup, other changes, deletion and deploy. */
  const server = (refs: Record<string, unknown>, asked: string[], deleted: unknown = { deleted: true, warnings: [] }, status = 200) => vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/references')) return Response.json(references(refs));
    if (url.endsWith('/publishing')) return Response.json({ ready: true, required: [], publication: { production: true, live_domains: ['example.com'], targets: ['example.com'] } });
    if (url.endsWith('/changes-since-deploy')) return Response.json({ total: 2 });
    asked.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ` ${init.body}` : ''}`);
    if (url.endsWith('/deploy')) return Response.json({ jobId: 'job1' });
    return Response.json(deleted, { status });
  });

  it('deletes an unused file and passes on what the server warns about', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', server({}, asked, { warnings: ['Publish the site to remove the references.'] }, 207));
    const result = deleteMediaFile({ siteId: 'site', item: item('hall') });
    await settle(5);
    expect(dialog().textContent).toContain('It is not used on any page');
    expect(dialog().querySelector('.tr-del__summary')?.textContent).toContain('hall.jpg is deleted from the library');
    press('Delete');
    expect(await result).toEqual({ deleted: true, warnings: ['Publish the site to remove the references.'] });
    expect(asked).toEqual(['DELETE /api/sites/site/media/hall']);
  });

  it('forwards its address, shows the target where it is used, and publishes only once that is confirmed', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', server({ content: [{ kind: 'page', id: 'home', title: 'Home' }, { kind: 'menu', id: 'main' }], content_total: 3, redirects: [{ id: 'r1', from_path: '/old.jpg', to_path: '/hall.jpg' }] }, asked));
    const pick = vi.fn(async () => item('new', { title: 'New hall' }));
    const result = deleteMediaFile({ siteId: 'site', item: item('hall', { published_url: 'https://media.example.com/hall.jpg' }), pickReplacement: pick });
    await settle(5);
    const text = dialog().textContent!;
    expect(text).toContain('It is used in 3 places:'); expect(text).toContain('Page: Home'); expect(text).toContain('Menu: main'); expect(text).toContain('and 1 more');
    expect(text).toContain('/old.jpg → /hall.jpg');
    const confirm = dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(confirm.disabled).toBe(true);
    const forward = dialog().querySelector<HTMLInputElement>('fieldset input[type="checkbox"]')!;
    forward.checked = true; forward.dispatchEvent(new Event('change'));
    expect(dialog().querySelector<HTMLInputElement>('input[data-usages="forward"]')!.checked).toBe(true);
    visible().find(node => node.textContent === 'Choose a file…')!.click();
    await settle();
    expect(pick).toHaveBeenCalledWith('image');
    const steps = [...dialog().querySelectorAll('.tr-del__summary li')].map(node => node.textContent);
    expect(steps).toEqual(['hall.jpg is deleted from the library, with its stored copies.', 'Its address forwards to New hall.', 'The places that use it show New hall instead.',
      'The site is built and published to example.com straight away, together with 2 other saved changes not yet published.']);
    expect(confirm.textContent).toBe('Delete and publish');
    expect(confirm.disabled).toBe(true);
    const consent = dialog().querySelector<HTMLInputElement>('.tr-del__consent input')!;
    consent.checked = true; consent.dispatchEvent(new Event('change'));
    expect(confirm.disabled).toBe(false);
    confirm.click();
    expect(await result).toEqual({ deleted: true, warnings: [], forward: expect.objectContaining({ id: 'new' }), usages: expect.objectContaining({ id: 'new' }), publication: { job_id: 'job1' } });
    expect(asked).toEqual(['POST /api/sites/site/media/hall/delete {"forward":{"media_id":"new"},"usages":{"media_id":"new"}}',
      'POST /api/sites/site/deploy {"environment":"production","confirm_live_domains":true}']);
  });

  it('can show an address in the pages instead, checking it first', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', server({ content: [{ kind: 'page', id: 'home', title: 'Home' }], content_total: 1 }, asked));
    const result = deleteMediaFile({ siteId: 'site', item: item('hall'), pickReplacement: async () => null });
    await settle(5);
    expect(dialog().querySelector('fieldset input[type="checkbox"]')).toBeNull();
    const address = [...dialog().querySelectorAll<HTMLInputElement>('input[type="url"]')].find(node => !node.closest('[hidden]'))!;
    type(address, 'ftp://x');
    const confirm = dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(confirm.disabled).toBe(true);
    type(address, 'https://cdn.example.com/new.jpg');
    expect(confirm.disabled).toBe(true);
    const consent = dialog().querySelector<HTMLInputElement>('.tr-del__consent input')!;
    consent.checked = true; consent.dispatchEvent(new Event('change'));
    confirm.click();
    expect(await result).toMatchObject({ deleted: true, usages: 'https://cdn.example.com/new.jpg', publication: { job_id: 'job1' } });
    expect(asked[0]).toBe('POST /api/sites/site/media/hall/delete {"usages":{"url":"https://cdn.example.com/new.jpg"}}');
  });

  it('can delete a used file anyway, and refuses one that stands in for others', async () => {
    vi.stubGlobal('fetch', server({ content: [{ kind: 'page', id: 'home', title: 'Home' }], content_total: 1 }, []));
    const result = deleteMediaFile({ siteId: 'site', item: item('hall'), pickReplacement: async () => null });
    await settle(5);
    const leave = dialog().querySelector<HTMLInputElement>('input[data-usages="leave"]')!;
    leave.checked = true; leave.dispatchEvent(new Event('change'));
    const confirm = dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(confirm.textContent).toBe('Delete'); expect(confirm.className).toBe('tr-mp__danger'); expect(confirm.disabled).toBe(false);
    confirm.click();
    expect(await result).toEqual({ deleted: true, warnings: [] });

    vi.stubGlobal('fetch', vi.fn(async () => Response.json(references({ replaced_media: [{ id: 'old', filename: 'old.jpg' }] }))));
    void deleteMediaFile({ siteId: 'site', item: item('hall') });
    await settle();
    expect(dialog().textContent).toContain('shown in place of old.jpg');
    expect(dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
  });
});

describe('replacing a deleted file', () => {
  it('lists deleted files and points one at a new file, publishing once confirmed', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/media/deleted')) return Response.json({ media: [{ id: 'hall', filename: 'hall.jpg', mime_type: 'image/jpeg', kind: 'image', deleted_at: '2026-12-01T00:00:00Z', references_total: 2, had_public_address: true }], next_cursor: null });
      if (url.endsWith('/references')) return Response.json({ content: [{ kind: 'page', id: 'home', title: 'Home' }], content_total: 2, redirects: [], replaced_media: [] });
      if (url.endsWith('/publishing')) return Response.json({ ready: true, required: [], publication: { production: false, live_domains: [], targets: ['test.example.dev'] } });
      if (url.endsWith('/changes-since-deploy')) return Response.json({ total: 0 });
      asked.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ` ${init.body}` : ''}`);
      return url.endsWith('/deploy') ? Response.json({ jobId: 'job2' }) : Response.json({ ok: true });
    }));
    const pick = vi.fn(async () => item('new', { filename: 'hall-new.jpg' }));
    const closed = openDeletedFiles({ siteId: 'site', pickReplacement: pick });
    await settle();
    expect(document.querySelector('.tr-del__row')?.textContent).toContain('still used in 2 places');
    press('Replace…');
    await settle(5);
    expect(dialog().querySelector('h2')?.textContent).toBe('Replace the deleted file hall.jpg');
    const confirm = dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(confirm.textContent).toBe('Replace');
    expect(confirm.disabled).toBe(true);
    const forward = dialog().querySelector<HTMLInputElement>('fieldset input[type="checkbox"]')!;
    forward.checked = true; forward.dispatchEvent(new Event('change'));
    visible().find(node => node.textContent === 'Choose a file…')!.click();
    await settle();
    expect([...dialog().querySelectorAll('.tr-del__summary li')].map(node => node.textContent)).toEqual(['Its address forwards to hall-new.jpg.', 'The places that use it show hall-new.jpg instead.',
      'The site is built and published to test.example.dev straight away.']);
    const consent = dialog().querySelector<HTMLInputElement>('.tr-del__consent input')!;
    consent.checked = true; consent.dispatchEvent(new Event('change'));
    expect(confirm.textContent).toBe('Replace and publish');
    confirm.click();
    await settle(5);
    expect(asked).toEqual(['POST /api/sites/site/media/hall/forward {"forward":{"media_id":"new"},"usages":{"media_id":"new"}}', 'POST /api/sites/site/deploy {"environment":"production"}']);
    expect(document.querySelector('.tr-mp__status')?.textContent).toContain('hall.jpg is replaced. The site is being built and published');
    press('Close');
    expect(await closed).toEqual([expect.objectContaining({ publication: { job_id: 'job2' } })]);
  });
});

describe('file actions in the picker', () => {
  it('opens a file\'s details on click, and shows its new name on its tile', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => init?.method === 'PUT' ? Response.json({ ok: true }) : Response.json({ media: [item('hall', { size_bytes: 2_000_000, width: 800, height: 600 }), item('yard')], next_cursor: null })));
    const picked = openMediaPicker({ siteId: 'site' });
    await settle();
    expect(document.querySelector('.tr-mp__tile .tr-mp__meta')?.textContent).toBe('800 × 600');
    document.querySelector<HTMLButtonElement>('.tr-mp__tile')!.click();
    expect(document.querySelectorAll('dialog')).toHaveLength(2);
    type(labelled('Title (optional)'), 'Great hall');
    press('Save');
    await settle();
    press('Close');
    await settle();
    expect(document.querySelectorAll('dialog')).toHaveLength(1);
    expect(document.querySelector('.tr-mp__tile .tr-mp__name')?.textContent).toBe('Great hall');
    document.querySelector<HTMLButtonElement>('.tr-mp__tile')!.click();
    press('Choose');
    expect(await picked).toEqual([expect.objectContaining({ id: 'hall', title: 'Great hall' })]);
  });

  it('chooses with Space, or with the round button when several can be chosen', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ media: [item('hall'), item('yard')], next_cursor: null })));
    const picked = openMediaPicker({ siteId: 'site', multiple: true });
    await settle();
    const [hall, yard] = [...document.querySelectorAll<HTMLButtonElement>('.tr-mp__tile')];
    hall!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    yard!.closest('li')!.querySelector<HTMLButtonElement>('.tr-mp__select')!.click();
    expect([hall, yard].map(tile => tile!.getAttribute('aria-selected'))).toEqual(['true', 'true']);
    expect(document.querySelectorAll('dialog')).toHaveLength(1);
    press('Choose');
    expect((await picked)?.map(file => file.id)).toEqual(['hall', 'yard']);
  });

  it('chooses on click when an app turns file actions off', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ media: [item('hall')], next_cursor: null })));
    const picked = openMediaPicker({ siteId: 'site', manage: false });
    await settle();
    document.querySelector<HTMLButtonElement>('.tr-mp__tile')!.click();
    expect((await picked)?.map(file => file.id)).toEqual(['hall']);
  });
});

describe('detail screen saves', () => {
  it('clears the public path and announces the save when the screen closes', async () => {
    const { SAVED_EVENT } = await import('../../components/saved-notice');
    const announced = vi.fn(); window.addEventListener(SAVED_EVENT, announced);
    const item = { id: 'm1', filename: 'm1.jpg', mime_type: 'image/jpeg', cdn_url: '/api/sites/site/media/m1/content', created_at: '2026-01-01T00:00:00Z', public_path: '/old.jpg', storage: { state: 'ready' } } as unknown as Media;
    const fetcher = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', fetcher);
    const pending = openMediaDetail({ siteId: 'site', item });
    await Promise.resolve();
    const path = [...document.querySelectorAll<HTMLInputElement>('dialog input')].find(input => input.placeholder === '/m1.jpg')!;
    path.value = ''; path.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector<HTMLFormElement>('dialog form')!.requestSubmit();
    await vi.waitFor(() => expect(document.querySelector('dialog')!.textContent).toContain('Saved.'));
    expect(JSON.parse(String((fetcher.mock.calls.at(-1) as unknown as [string, RequestInit])[1].body))).toEqual({ public_path: null });
    expect(path.value).toBe('');
    expect(announced).not.toHaveBeenCalled();
    [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find(button => button.textContent === 'Close')!.click();
    const outcome = await pending;
    expect(outcome).toMatchObject({ action: 'closed', changed: true });
    expect((outcome as { item: Media }).item.public_path).toBeUndefined();
    expect(announced).toHaveBeenCalledTimes(1);
    window.removeEventListener(SAVED_EVENT, announced);
  });
});
