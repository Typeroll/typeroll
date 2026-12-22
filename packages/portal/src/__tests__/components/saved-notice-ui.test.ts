// @vitest-environment happy-dom
// The notice after a save: publish now or go on editing. Every API call is a mocked fetch.
import { publicationVisibility, visibleTime } from '../../lib/visibility';
import { VISIBILITY_EVENT } from '../../components/useVisibility';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import SavedNotice, { SAVED_NOTICE_VISIBLE_MS } from '../../components/SavedNotice';
import { announceSaved, announceSavedOnNextPage, PUBLISHED_EVENT, type SavedDetail } from '../../components/saved-notice';

let observer: MutationObserver, answer: boolean, asked: string[];
let root: Root, container: HTMLDivElement, jobs: Array<Record<string, unknown>>, deploys: Array<Record<string, unknown>>, deployAnswer: () => Response, ready: boolean;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const next = () => act(async () => { await vi.advanceTimersByTimeAsync(3000); });
const button = (text: string) => [...container.querySelectorAll('button')].find(item => item.textContent === text);
const save = async (detail: SavedDetail = {}) => { await act(async () => announceSaved(detail)); await flush(); };
const click = async (text: string) => { await act(async () => button(text)!.click()); await flush(); };

async function mount(props: Partial<Parameters<typeof SavedNotice>[0]> = {}) {
  await act(async () => root.render(createElement(SavedNotice, { siteId: 's', canPublish: true, ...props })));
}

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  jobs = []; deploys = []; ready = true;
  deployAnswer = () => reply(200, { jobId: 'job' });
  // The in-page confirmation (lib/confirm-dialog.ts) is answered as soon as it opens.
  answer = true; asked = [];
  vi.stubGlobal('confirm', vi.fn(() => { throw new Error('the native confirm() is not used'); }));
  observer = new MutationObserver(() => {
    for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog[data-confirmation]')) {
      if (dialog.dataset.answered) continue;
      dialog.dataset.answered = '1';
      asked.push(dialog.querySelector('h2')!.textContent!);
      const [cancel, accept] = dialog.querySelectorAll('button');
      (answer ? accept : cancel).click();
    }
  });
  observer.observe(document.body, { childList: true });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/publishing') || url.endsWith('/publishing?content=unchecked')) return reply(200, { ready, mode: 'hosted', required: ready ? [] : [{ code: 'x', message: 'Connect a host', settings_url: '/setup' }] });
    if (url.endsWith('/deploy')) { deploys.push(JSON.parse(String(init!.body))); return deployAnswer(); }
    if (url.includes('/deploys/')) return reply(200, jobs.length > 1 ? jobs.shift() : jobs[0]);
    throw new Error(`unexpected ${url}`);
  }));
});
afterEach(async () => { observer.disconnect(); await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('shows nothing and asks nothing until something is saved', async () => {
  await mount();
  expect(container.textContent).toBe('');
  expect(fetch).not.toHaveBeenCalled();
});

it('publishes from the notice and tells the editors', async () => {
  jobs = [{ status: 'running', phase: 'building' }, { status: 'succeeded' }];
  const published = vi.fn();
  window.addEventListener(PUBLISHED_EVENT, published);
  await mount(); await save({ status: 'published' });
  expect(container.textContent).toContain('Visitors see it when the site is published.');
  await click('Publish now');
  expect(deploys).toEqual([{ environment: 'production' }]);
  expect(container.textContent).toContain('You can keep working.');
  expect(button('Publish now')).toBeUndefined();
  await next();
  expect(container.textContent).toContain('Published. Visitors see the saved changes.');
  expect(published).toHaveBeenCalledOnce();
  window.removeEventListener(PUBLISHED_EVENT, published);
});

it('goes away on Make more changes and returns at the next save', async () => {
  await mount(); await save();
  await click('Make more changes');
  expect(container.textContent).toBe('');
  await save({ auto: true });
  expect(container.textContent).toBe('');
  await save();
  expect(button('Publish now')).toBeDefined();
  expect(deploys).toEqual([]);
});

it('does nothing when the person does not confirm', async () => {
  answer = false;
  await mount(); await save(); await click('Publish now');
  expect(asked).toEqual(['Publish the site?']);
  expect(deploys).toEqual([]);
  expect(document.querySelector('dialog')).toBeNull();
  expect(button('Publish now')).toBeDefined();
});

it('offers another publication for what was saved meanwhile', async () => {
  jobs = [{ status: 'running' }, { status: 'succeeded' }];
  await mount(); await save(); await click('Publish now');
  await save({ status: 'published' });
  expect(container.textContent).toContain('Publishing…');
  await next();
  expect(button('Publish now')).toBeDefined();
});

it('keeps that offer when the notice is closed during a publication', async () => {
  jobs = [{ status: 'running' }, { status: 'succeeded' }];
  await mount(); await save(); await click('Publish now'); await click('Close');
  expect(container.textContent).toBe('');
  await save();
  await next();
  expect(button('Publish now')).toBeDefined();
});

it('publishes what was saved during a publication right after it, and follows that one', async () => {
  jobs = [{ status: 'running' }, { status: 'queued', phase: 'waiting for the previous publication' }, { status: 'succeeded' }];
  const published = vi.fn();
  window.addEventListener(PUBLISHED_EVENT, published);
  await mount(); await save(); await click('Publish now');
  expect(button('Publish it too')).toBeUndefined();
  await save({ status: 'published' });
  expect(container.textContent).toContain('saved after this publication started');
  deployAnswer = () => reply(200, { ok: true, jobId: 'next', waiting_for_job_id: 'job' });
  await click('Publish it too');
  expect(container.textContent).toContain('starts when the one before it has finished');
  expect(button('Publish it too')).toBeUndefined();
  expect(published).not.toHaveBeenCalled();
  await next();
  expect(container.textContent).toContain('Published. Visitors see the saved changes.');
  expect(published).toHaveBeenCalledTimes(1);
  window.removeEventListener(PUBLISHED_EVENT, published);
});

it('goes on following the running publication when the next one cannot start', async () => {
  jobs = [{ status: 'running' }, { status: 'running' }, { status: 'succeeded' }];
  await mount(); await save(); await click('Publish now'); await save();
  deployAnswer = () => reply(500, { error: 'Not now' });
  await click('Publish it too');
  expect(container.querySelector('[role="alert"]')!.textContent).toBe('Not now');
  expect(button('Publish it too')).toBeDefined();
  expect(container.textContent).toContain('Publishing…');
});

it('shows why a publication failed and can try again', async () => {
  jobs = [{ status: 'failed', error: 'No space left' }];
  await mount(); await save(); await click('Publish now');
  expect(container.querySelector('[role="alert"]')!.textContent).toBe('No space left');
  expect(container.textContent).toContain('The changes are saved, but the site was not published.');
  expect(button('Try again')).toBeDefined();
  expect(button('Close')).toBeDefined();
  deployAnswer = () => reply(500, { error: 'Not now' });
  await click('Try again');
  expect(container.querySelector('[role="alert"]')!.textContent).toBe('Not now');
});

it('comes back when a publication fails after it was closed', async () => {
  jobs = [{ status: 'running' }, { status: 'failed', error: 'No space left' }];
  await mount(); await save(); await click('Publish now'); await click('Close');
  await next();
  expect(container.querySelector('[role="alert"]')!.textContent).toBe('No space left');
});

it('asks before leaving out unsaved edits', async () => {
  let first = true;
  deployAnswer = () => { if (first) { first = false; return reply(409, { code: 'unsaved_content', unsaved: [{ kind: 'page', id: 'home' }] }); } return reply(200, { jobId: 'job' }); };
  jobs = [{ status: 'running' }];
  await mount(); await save(); await click('Publish now');
  expect(asked).toEqual(['Publish the site?', 'Publish without your unsaved edits?']);
  expect(deploys[1]).toEqual({ environment: 'production', allow_unsaved: true });
});

it('does not offer to publish without the right or the setup', async () => {
  await mount({ canPublish: false }); await save();
  expect(button('Publish now')).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  ready = false;
  await mount({ canPublish: true }); await save();
  expect(button('Publish now')).toBeUndefined();
  expect(container.querySelector('a')!.getAttribute('href')).toBe('/setup');
});

it('follows a save until it is known that visitors see it', async () => {
  const at = new Date().toISOString(), visible = publicationVisibility({ status: 'published', publishedAt: at });
  await mount(); await save({ status: 'published', page_id: 'match', visibility: { ...visible, state: 'updating', visible_since: null, settled: false } });
  expect(container.textContent).toContain('It is being shown on the live site now');
  expect(container.textContent).not.toContain('Visible on the site');
  const outcome = (page_id: string) => act(async () => { window.dispatchEvent(new CustomEvent(VISIBILITY_EVENT, { detail: { page_id, visibility: visible } })); });
  await outcome('another');
  expect(container.textContent).toContain('It is being shown on the live site now');
  await outcome('match');
  expect(container.textContent).toContain(`Visible on the site since ${visibleTime(at)}.`);
  expect(button('Publish now')).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it('tells about a deletion on the page that opens next, once', async () => {
  announceSavedOnNextPage({ action: 'deleted' });
  await mount(); await flush();
  expect(container.textContent).toContain('Deleted.');
  expect(sessionStorage.length).toBe(0);
});

it('shows a queued publication in plain words, with the way to follow it', async () => {
  jobs = [{ status: 'queued', phase: 'waiting for 1 other build in this organization (queued 1 min)',
    build_progress: { queue: { state: 'waiting_for_other_builds', message: 'waiting for 1 other build in this organization (queued 1 min)', queued_for_seconds: 75, provider: 'cloudflare', ahead: 1 } } }];
  await mount(); await save(); await click('Publish now');
  expect(container.textContent).toContain('Publishing… You can keep working.');
  expect(container.textContent).toContain('1 other build is ahead of this one');
  expect(container.textContent).not.toContain('in this organization (queued');
  expect(container.querySelector('a')!.getAttribute('href')).toBe('/app/sites/s');
});

// UX audit P007/F026/I021: the notice must not stay over the editor until someone closes it.
it('goes away on its own after a save, but not while it is pointed at or focused', async () => {
  await mount(); await save();
  await act(async () => { await vi.advanceTimersByTimeAsync(SAVED_NOTICE_VISIBLE_MS - 1000); });
  expect(button('Publish now')).toBeDefined();
  const notice = container.querySelector('section')!;
  notice.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  await act(async () => { await vi.advanceTimersByTimeAsync(SAVED_NOTICE_VISIBLE_MS * 2); });
  expect(button('Publish now')).toBeDefined();
  notice.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
  button('Publish now')!.focus();
  await act(async () => { await vi.advanceTimersByTimeAsync(SAVED_NOTICE_VISIBLE_MS * 2); });
  expect(button('Publish now')).toBeDefined();
  button('Publish now')!.blur();
  await act(async () => { await vi.advanceTimersByTimeAsync(SAVED_NOTICE_VISIBLE_MS); });
  expect(container.textContent).toBe('');
  // Like a closed notice: an autosave does not bring it back, a deliberate save does.
  await save({ auto: true });
  expect(container.textContent).toBe('');
  await save();
  expect(button('Publish now')).toBeDefined();
  expect(container.querySelector('[role="status"]')).not.toBeNull();
  expect(document.activeElement).toBe(document.body);
});

it('stays while a publication runs and after it fails', async () => {
  jobs = [{ status: 'running' }];
  await mount(); await save(); await click('Publish now');
  await act(async () => { await vi.advanceTimersByTimeAsync(SAVED_NOTICE_VISIBLE_MS * 2); });
  expect(container.textContent).toContain('Publishing…');
  jobs = [{ status: 'failed', error: 'No space left' }];
  await next();
  await act(async () => { await vi.advanceTimersByTimeAsync(SAVED_NOTICE_VISIBLE_MS * 2); });
  expect(container.textContent).toContain('The changes are saved, but the site was not published.');
});

// UX audit F019: "Publish now" looked disabled for a second or two while the setup was checked.
it('keeps Publish now enabled while the publishing setup is checked', async () => {
  let answerSetup: (() => void) | undefined;
  const base = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => /\/publishing(\?content=unchecked)?$/.test(String(url))
    ? new Promise<Response>(resolve => { answerSetup = () => resolve(reply(200, { ready: true, mode: 'hosted', required: [] })); })
    : base(url, init));
  jobs = [{ status: 'running' }];
  await mount(); await save();
  expect(button('Publish now')!.disabled).toBe(false);
  await act(async () => { button('Publish now')!.click(); });
  expect(deploys).toEqual([]);
  await act(async () => { answerSetup?.(); answerSetup = undefined; await vi.advanceTimersByTimeAsync(0); });
  // The click waited for the check (refresh) and then asked.
  await act(async () => { answerSetup?.(); await vi.advanceTimersByTimeAsync(0); });
  await flush();
  expect(deploys).toEqual([{ environment: 'production' }]);
});
