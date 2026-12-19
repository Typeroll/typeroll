// @vitest-environment happy-dom
// I034: Archive and Restore under Site settings › Advanced left the browser
// on the lifecycle route's raw JSON, and archiving asked nothing. The page
// script now submits in place, asks before archiving and shows the outcome;
// a form post without the script returns to the settings page.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ change: vi.fn() }));
vi.mock('../../lib/access', () => ({
  requireSiteAccess: async () => ({ ok: true, value: { session: { userId: 'u1' }, site: { id: 'cafe' }, versionId: 'main', owner_org_id: 'org', permission: 'admin', is_owner: true } }),
  requireSiteLifecycleChange: (value: unknown) => ({ ok: true, value }),
  json: (data: unknown, status = 200) => Response.json(data, { status }),
}));
vi.mock('../../lib/site-lifecycle', () => ({ changeSiteLifecycle: mocks.change }));

import { POST } from '../../pages/api/sites/[siteId]/lifecycle';
import { initializeSiteLifecycleForms, lifecycleFailureMessage, lifecycleNotice, lifecycleReturnUrl } from '../../lib/site-lifecycle-form';
import { answerQuestion, openQuestion } from '../helpers/confirm-dialog';

const post = (init: RequestInit) => POST({
  request: new Request('https://portal.example/api/sites/cafe/lifecycle', { method: 'POST', ...init }),
  params: { siteId: 'cafe' }, cookies: {}, locals: {},
} as never) as Promise<Response>;

beforeEach(() => { mocks.change.mockReset(); });

describe('lifecycle route', () => {
  it('returns a plain form post to the settings page with the outcome', async () => {
    mocks.change.mockResolvedValue({ status: 200, body: { status: 'archived', site: 'cafe' } });
    const archived = await post({ body: new URLSearchParams({ action: 'archive', reason: 'Old' }) });
    expect(archived.status).toBe(303);
    expect(archived.headers.get('location')).toBe('/app/sites/cafe/settings?section=advanced&lifecycle=archived');
    expect(mocks.change).toHaveBeenCalledWith(expect.objectContaining({ action: 'archive', reason: 'Old', actor: 'u1' }));

    mocks.change.mockResolvedValue({ status: 409, body: { error: 'This site still serves www.example.com.' } });
    const refused = await post({ body: new URLSearchParams({ action: 'archive' }) });
    expect(refused.headers.get('location')).toBe('/app/sites/cafe/settings?section=advanced&lifecycle=failed');
  });

  it('answers the page script with JSON, as before', async () => {
    mocks.change.mockResolvedValue({ status: 200, body: { status: 'active', site: 'cafe' } });
    const res = await post({ headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ action: 'restore' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'active', site: 'cafe' });
  });
});

describe('lifecycle messages', () => {
  it('says what happened', () => {
    expect(lifecycleNotice('archived')?.text).toMatch(/^Site archived\./);
    expect(lifecycleNotice('restored')?.text).toMatch(/^Site restored\./);
    expect(lifecycleNotice('other')).toBeNull();
    expect(lifecycleReturnUrl('a b', 'restore', true)).toBe('/app/sites/a%20b/settings?section=advanced&lifecycle=restored');
  });

  it('makes a 409 readable', () => {
    expect(lifecycleFailureMessage('archive', 409, { error: 'This site still serves www.example.com. Move or remove the domain before archiving.' }))
      .toBe('The site could not be archived: This site still serves www.example.com. Move or remove the domain before archiving.');
    expect(lifecycleFailureMessage('restore', 409, {})).toMatch(/could not be restored in its current state/);
    expect(lifecycleFailureMessage('restore', 403, {})).toMatch(/permission to restore/);
  });
});

describe('settings page script', () => {
  const fetchMock = vi.fn();
  const assign = vi.fn();
  function page(action: 'archive' | 'restore') {
    document.body.innerHTML = `
      <form method="POST" action="/api/sites/cafe/lifecycle" data-site-lifecycle="${action}" data-site-id="cafe" data-confirm-dialog="archive-confirm" data-confirm-text="Archive Café?">
        <input type="hidden" name="action" value="${action}"><input name="reason" value=" Superseded ">
        <button type="submit">Go</button><p data-lifecycle-status hidden></p>
      </form>`;
    const form = document.querySelector('form')!;
    // Browsers let the hidden <input name="action"> shadow form.action; happy-dom does not.
    Object.defineProperty(form, 'action', { configurable: true, get: () => form.querySelector('input[name="action"]') });
    initializeSiteLifecycleForms();
    return form;
  }
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
  const submit = async (form: HTMLFormElement) => { form.dispatchEvent(new Event('submit', { cancelable: true })); await settle(); };

  beforeEach(() => {
    fetchMock.mockReset(); assign.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('location', { ...window.location, href: 'https://portal.example/app/sites/cafe/settings?section=advanced', assign });
  });
  afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

  it('asks before archiving and does nothing when cancelled', async () => {
    await submit(page('archive'));
    expect(openQuestion()!.textContent).toContain('Archive Café?');
    answerQuestion(false);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('archives in place after confirmation and returns to the settings with the result', async () => {
    fetchMock.mockResolvedValue(Response.json({ status: 'archived', site: 'cafe' }));
    await submit(page('archive'));
    answerQuestion(true);
    await settle();
    expect(fetchMock).toHaveBeenCalledWith('https://portal.example/api/sites/cafe/lifecycle', expect.objectContaining({ method: 'POST', body: JSON.stringify({ action: 'archive', reason: 'Superseded' }) }));
    expect(assign).toHaveBeenCalledWith('/app/sites/cafe/settings?section=advanced&lifecycle=archived');
  });

  it('restores without asking and shows a refusal in the page', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: 'This site is being permanently deleted and cannot be restored.' }, { status: 409 }));
    const form = page('restore');
    await submit(form);
    expect(openQuestion()).toBeNull();
    expect(assign).not.toHaveBeenCalled();
    const status = form.querySelector('[data-lifecycle-status]') as HTMLElement;
    expect(status.hidden).toBe(false);
    expect(status.textContent).toBe('The site could not be restored: This site is being permanently deleted and cannot be restored.');
    expect(status.hasAttribute('data-error')).toBe(true);
    expect((form.querySelector('button') as HTMLButtonElement).disabled).toBe(false);
  });
});
