// @vitest-environment happy-dom
// The Delete this site dialog under Site settings › Advanced
// (lib/site-deletion-form.ts): it reads the summary when opened, offers
// Delete site only once the exact name is typed and nothing blocks, and lands
// on the dashboard notice when the route says the site is deleted.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initializeSiteDeletion, type DeletionSummary } from '../../lib/site-deletion-form';

// The markup of settings.astro's Delete this site card, reduced to what the script reads.
const MARKUP = `
  <div data-site-deletion data-deletion-url="/api/sites/cafe/deletion">
    <button type="button" data-deletion-open>Delete this site…</button>
    <dialog>
      <form method="dialog">
        <p data-deletion-loading>Reading what will be deleted…</p>
        <div data-deletion-details hidden>
          <div data-deletion-section hidden><ul data-deletion-blockers></ul></div>
          <p data-deletion-content></p>
          <div data-deletion-section hidden><ul data-deletion-removed></ul></div>
          <div data-deletion-section hidden><ul data-deletion-untouched></ul></div>
          <p data-deletion-steps></p>
          <strong data-deletion-expected></strong>
          <input type="text" data-deletion-name />
        </div>
        <p data-deletion-status hidden></p>
        <button type="button" data-deletion-cancel>Cancel</button>
        <button type="submit" data-deletion-confirm disabled>Delete site</button>
      </form>
    </dialog>
  </div>`;

const summary = (overrides: Partial<DeletionSummary> = {}): DeletionSummary => ({
  site: 'cafe', name: 'Café', status: 'blocked', archived: false, media_records: 2, pages: 3, versions: 1, forms: 0, submissions: 0, documents: 12, api_keys: 0,
  removed: [{ kind: 'pages_project', name: 'typeroll-abc', message: 'Typeroll deletes it.' }],
  untouched: [{ kind: 'git_repository', name: 'cafe', message: 'Not deleted.' }],
  blockers: [], ...overrides,
});

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe('Delete this site dialog', () => {
  it('reads the summary, waits for the exact name, deletes and opens the dashboard notice', async () => {
    document.body.innerHTML = MARKUP;
    const posts: unknown[] = [];
    const answers = [Response.json({ status: 'in_progress', step: 'purging_media', message: 'Removing media: 2 removed.' }, { status: 202 }), Response.json({ status: 'deleted' })];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init?.method) return Response.json(summary());
      posts.push(JSON.parse(String(init.body)));
      return answers.shift()!;
    }));
    const assign = vi.fn();
    vi.stubGlobal('location', { ...location, assign, href: location.href });
    initializeSiteDeletion();

    $<HTMLButtonElement>('[data-deletion-open]').click();
    await flush(); await flush();
    expect($<HTMLElement>('[data-deletion-details]').hidden).toBe(false);
    expect($('[data-deletion-content]').textContent).toContain('3 pages, 1 version, 2 media files');
    expect($('[data-deletion-removed]').textContent).toContain('typeroll-abc');
    expect($('[data-deletion-untouched]').textContent).toContain('Not deleted.');
    expect($<HTMLElement>('[data-deletion-blockers]').closest<HTMLElement>('[data-deletion-section]')!.hidden).toBe(true);

    const input = $<HTMLInputElement>('[data-deletion-name]');
    const confirm = $<HTMLButtonElement>('[data-deletion-confirm]');
    input.value = 'Cafe';
    input.dispatchEvent(new Event('input'));
    expect(confirm.disabled).toBe(true);
    input.value = 'Café';
    input.dispatchEvent(new Event('input'));
    expect(confirm.disabled).toBe(false);

    $<HTMLFormElement>('form').dispatchEvent(new Event('submit', { cancelable: true }));
    for (let i = 0; i < 5; i++) await flush();
    expect(posts).toEqual([{ confirm_name: 'Café' }, { confirm_name: 'Café' }]);
    expect(assign).toHaveBeenCalledWith('/app?deleted=1');
  });

  it('lists blockers and never offers Delete site while any remains', async () => {
    document.body.innerHTML = MARKUP;
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(summary({ blockers: [{ code: 'domain_serving', message: 'A custom domain still serves this site.' }] }))));
    initializeSiteDeletion();
    $<HTMLButtonElement>('[data-deletion-open]').click();
    await flush(); await flush();
    expect($('[data-deletion-blockers]').textContent).toContain('A custom domain still serves this site.');
    const input = $<HTMLInputElement>('[data-deletion-name]');
    expect(input.disabled).toBe(true);
    input.value = 'Café';
    input.dispatchEvent(new Event('input'));
    expect($<HTMLButtonElement>('[data-deletion-confirm]').disabled).toBe(true);
  });
});
