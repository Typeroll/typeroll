// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PublishingBuilds from '../../components/PublishingBuilds';
import { OrgLabels } from '../../components/org-i18n';
import { coreT } from '../../components/publishing-text';
import { customerQueueNotice } from '../../lib/publishing/customer-messages';
import { labelsFor } from '../../i18n';
let root: Root;
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.innerHTML = ''; vi.useRealTimers(); vi.unstubAllGlobals(); });

it('recovers automatic verification polling when the completed build changes the revision', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const pending = { provider: 'cloudflare', state: 'qualification_required', revision: 'pending', enabled: false, worker_name: 'builder', issue: { code: 'build_verification_running', message: 'Running a test build…' } };
  const ready = { ...pending, state: 'ready', revision: 'completed', enabled: true, issue: null };
  let posts = 0;
  const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts++;
      return posts === 1 ? Response.json({ code: 'build_settings_changed', error: 'Build settings changed. Reload and try again.' }, { status: 409 }) : Response.json(ready);
    }
    return Response.json(posts ? ready : pending);
  });
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(container.querySelector('section')?.dataset.state).toBe('ready');
  expect(container.textContent).toContain('Shared build engine ready');
  expect(container.textContent).not.toContain('Running a test build');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(posts).toBe(1);
  await act(async () => { [...container.querySelectorAll('button')].find(b => b.textContent === 'Refresh status')!.click(); });
  expect(JSON.parse(request.mock.calls.filter(([, init]) => init?.method === 'POST')[1][1]!.body as string).revision).toBe('completed');
});

it('adopts concurrent setup progress without repeating a setup mutation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const initial = { provider: 'cloudflare', state: 'setup_required', revision: 'old', enabled: false, worker_name: 'builder' };
  let posted = false;
  const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') { posted = true; return Response.json({ code: 'build_settings_changed', error: 'Build settings changed. Check again.' }, { status: 409 }); }
    return Response.json(posted ? { ...initial, revision: 'new', state: 'qualification_required', issue: { code: 'build_verification_running', message: 'Running a test build…' } } : initial);
  });
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  await act(async () => { [...container.querySelectorAll('button')].find(b => b.textContent === 'Finish build setup')!.click(); });
  expect(container.querySelector('section')?.dataset.state).toBe('waiting');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain('Running a test build');
  expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

it('keeps refresh failures visible and recovers on the next status check', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const initial = { provider: 'cloudflare', state: 'qualification_required', revision: 'old', enabled: false, worker_name: 'builder', issue: { code: 'build_verification_running' } };
  let posts = 0;
  const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') { posts++; return Response.json({ code: 'build_settings_changed' }, { status: 409 }); }
    if (posts === 1) return Response.json({ error: 'Status service unavailable. Try again.' }, { status: 503 });
    return Response.json(posts ? { ...initial, revision: 'new', state: 'ready', enabled: true, issue: null } : initial);
  });
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  const refresh = () => [...container.querySelectorAll('button')].find(b => b.textContent === 'Refresh status')!.click();
  await act(async () => { refresh(); });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Status service unavailable. Try again.');
  expect(container.querySelector('.publishing-card__status')?.textContent).toBe('Build setup needs attention');
  expect(container.querySelector('section')?.dataset.state).toBe('error');
  await act(async () => { refresh(); });
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('section')?.dataset.state).toBe('ready');
  expect(posts).toBe(2);
});
it('guides token setup in the right account and rechecks on return without claiming the engine is ready', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const account = 'a'.repeat(32), worker = 'typeroll-builder-123';
  const initial = { state: 'build_token_required', revision: 'one', account_id: account, account_name: 'Build account', worker_name: worker, runner_repo: worker, worker_found: true, enabled: false };
  const request = vi.fn(async (_url: unknown, options?: RequestInit) => Response.json(options?.method === 'POST'
    ? { ...initial, revision: 'two', state: 'qualification_required', issue: { message: 'Build token found. Verification is still required.' } }
    : initial));
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  const link = container.querySelector<HTMLAnchorElement>('a.btn')!;
  expect(link.href).toBe(`https://dash.cloudflare.com/${account}/workers/services/view/${worker}/production/settings`);
  expect(link.rel).toContain('noopener');
  expect(container.querySelector('details')?.open).toBe(false);
  expect(container.textContent).toContain('npm run qualify:artifact');
  // Suppress external navigation while preserving the real click and return handlers.
  link.addEventListener('click', event => event.preventDefault());
  await act(async () => { link.click(); window.dispatchEvent(new Event('focus')); });
  expect(request).toHaveBeenCalledWith('/api/orgs/publishing/builds', expect.objectContaining({ method: 'POST', body: JSON.stringify({ revision: 'one' }) }));
  expect(container.querySelector('[role="status"]')?.textContent).toContain('Build token found');
  expect(container.querySelector('section')?.dataset.state).toBe('waiting');
  expect(container.textContent).not.toContain('Shared build engine ready');
  expect(container.querySelector('a.btn')).toBeNull();
});
it('prepares a missing build project by itself, once, without sending the user to Cloudflare', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const request = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json({ state: 'build_token_required', revision: 'one', account_id: 'a'.repeat(32), account_name: 'Build account', worker_name: 'typeroll-builder-123', worker_found: false, enabled: false }));
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(container.querySelector('a.btn')).toBeNull();
  expect(container.textContent).toContain('The build project is being prepared.');
  const setups = request.mock.calls.filter(([, init]) => init?.method === 'POST' && JSON.parse(String(init.body)).action === 'setup');
  expect(setups).toHaveLength(1);
  expect([...container.querySelectorAll('button')].map(button => button.textContent)).not.toContain('Refresh status');
});
it('previews a saved GitHub engine without switching providers until the explicit save action', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const cloudflare = { provider: 'cloudflare', state: 'ready', enabled: true, revision: 'cf-engine', account_name: 'CF account', worker_name: 'builder' };
  const github = { ...cloudflare, provider: 'github', revision: 'github-engine', account_name: 'Example-Org', worker_name: '' };
  const settings = { ...cloudflare, engines: { cloudflare, github }, selection: { provider: 'cloudflare', revision: 'selection-1' }, active_jobs: [] };
  const request = vi.fn(async (_url: unknown, init?: RequestInit) => Response.json(init?.method === 'POST'
    ? { ...settings, ...github, selection: { provider: 'github', revision: 'selection-2' } } : settings));
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  const select = container.querySelector<HTMLSelectElement>('#build-provider')!;
  await act(async () => { select.value = 'github'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(request).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain('This engine is ready. Select it below');
  expect(container.textContent).not.toContain('One-time setup in Cloudflare');
  const save = [...container.querySelectorAll('button')].find(button => button.textContent === 'Use GitHub Actions for new builds')!;
  await act(async () => { save.click(); });
  expect(request).toHaveBeenLastCalledWith('/api/orgs/publishing/builds', expect.objectContaining({ body: JSON.stringify({ action: 'select', provider: 'github', revision: 'selection-1' }) }));
  expect(container.querySelector('[role="status"]')?.textContent).toContain('Saved. New publications will build on GitHub Actions');
  expect(container.textContent).not.toContain('Use GitHub Actions for new builds');
});
it('offers setup as the next action and switches to automatic test progress after starting', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const initial = { provider: 'cloudflare', state: 'qualification_required', revision: 'one', enabled: false, worker_name: 'builder', issue: { code: 'build_qualification_required', message: 'Build token found.' } };
  const request = vi.fn(async (_url: unknown, init?: RequestInit) => Response.json(init?.method === 'POST'
    ? { ...initial, issue: { code: 'build_verification_running', message: 'Verifying execution.' } } : initial));
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  const buttons = [...container.querySelectorAll('button')];
  expect(buttons[0].textContent).toBe('Finish build setup');
  expect(container.textContent).toContain('run a test build automatically');
  expect(container.textContent).not.toContain('Build token found');
  await act(async () => { buttons[0].click(); });
  expect(request).toHaveBeenLastCalledWith('/api/orgs/publishing/builds', expect.objectContaining({ body: JSON.stringify({ action: 'setup', revision: 'one' }) }));
  expect(container.textContent).toContain('You can leave this page');
  expect([...container.querySelectorAll('button')].some(button => button.textContent === 'Finish build setup')).toBe(false);
  expect(container.querySelector('section')?.dataset.state).toBe('waiting');
});
it('replaces setup progress with the permission action returned by preflight', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const initial = { provider: 'cloudflare', state: 'not_configured', revision: 'initial', enabled: false, worker_name: 'builder' };
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => Response.json(init?.method === 'POST'
    ? { ...initial, revision: 'denied', state: 'approval_required', issue: { code: 'build_permission_required', message: 'Click Approve build permissions to allow Workers Builds.' } } : initial)));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  await act(async () => { [...container.querySelectorAll('button')].find(b => b.textContent === 'Finish build setup')!.click(); });
  expect(container.textContent).not.toContain('Preparing the shared build engine');
  expect(container.querySelector('[role="status"]')?.textContent).toContain('Click Approve build permissions');
  expect([...container.querySelectorAll('button')].some(b => b.textContent === 'Approve build permissions' && !b.disabled)).toBe(true);
  expect(container.querySelector('section')?.dataset.state).toBe('error');
});
it('clears failed setup progress and reloads the saved revision before retrying', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const initial = { provider: 'cloudflare', state: 'ready', revision: 'one', enabled: true, worker_name: 'builder' };
  let failed = false;
  const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') { failed = true; return Response.json({ error: 'Build storage could not be prepared.' }, { status: 502 }); }
    return Response.json(failed ? { ...initial, state: 'error', enabled: false, revision: 'two', issue: { message: 'Build storage could not be prepared.' } } : initial);
  });
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  await act(async () => { [...container.querySelectorAll('button')].find(b => b.textContent === 'Update build engine')!.click(); });
  expect(container.textContent).not.toContain('Preparing the shared build engine');
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Build storage could not be prepared.');
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(container.querySelector('section')?.dataset.state).toBe('error');
  expect(request).toHaveBeenCalledTimes(3);
  await act(async () => { [...container.querySelectorAll('button')].find(b => b.textContent === 'Finish build setup')!.click(); });
  expect(JSON.parse(request.mock.calls.filter(([, init]) => init?.method === 'POST')[1][1]!.body as string).revision).toBe('two');
});
it('rechecks the server-captured OAuth return after another island clears the callback URL', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const stale = { provider: 'cloudflare', state: 'approval_required', revision: 'old-check', enabled: false, worker_name: 'builder', issue: { message: 'Old denied access message' } };
  const request = vi.fn(async (_url: unknown, init?: RequestInit) => Response.json(init?.method === 'POST'
    ? { ...stale, revision: 'fresh-check', state: 'qualification_required', issue: { message: 'Permissions verified.' } } : stale));
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  // The connection island may remove query parameters before this island hydrates.
  expect(window.location.search).toBe('');
  await act(async () => root.render(createElement(PublishingBuilds, { refreshAfterCloudflareReturn: true })));
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith('/api/orgs/publishing/builds', expect.objectContaining({ method: 'POST', body: JSON.stringify({ revision: 'old-check' }) }));
  expect(container.textContent).not.toContain('Old denied access message');
  expect(container.querySelector('[role="status"]')?.textContent).toBe('Permissions verified.');
  expect(container.querySelector('section')?.dataset.state).toBe('waiting');
});

it('shows durable media progress with a clear explanation that the browser can be closed', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const engine = { provider: 'cloudflare', state: 'ready', enabled: true, revision: 'cf-engine', account_name: 'CF account', worker_name: 'builder' };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...engine, engines: { cloudflare: engine, github: engine }, selection: { provider: 'cloudflare', revision: 'selection' },
    active_jobs: [{ key: 'job', site_name: 'Example site', version_id: 'redesign', provider: 'cloudflare', status: 'queued', media_preparation: { completed: 750, total: 1001 } }] })));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  expect(container.querySelector('[aria-label="Active builds"] [role="status"]')?.textContent).toContain('Preparing media: 750 of 1001 files ready');
  expect(container.textContent).toContain('Continues automatically; you can close this page.');
  expect(container.textContent).toContain('redesign');
});

it('says why a queued build waits in the reader’s language, from the queue’s state and not the server’s English sentence', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const engine = { provider: 'cloudflare', state: 'ready', enabled: true, revision: 'cf-engine', account_name: 'CF account', worker_name: 'builder' };
  const queue = { state: 'waiting_for_other_builds', ahead: 2, provider: 'cloudflare', queued_for_seconds: 185, message: 'waiting for 2 other builds in this organization (queued 3 min; x)' };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...engine, engines: { cloudflare: engine, github: engine }, selection: { provider: 'cloudflare', revision: 'selection' },
    active_jobs: [{ key: 'job', site_name: 'Example site', version_id: 'main', provider: 'cloudflare', status: 'queued', queue },
      { key: 'other', site_name: 'Other site', version_id: 'main', provider: 'cloudflare', status: 'queued', queue: { message: 'waiting for something new' } }] })));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  const lines = () => [...container.querySelectorAll('[aria-label] li [role="status"]')].map(line => line.textContent);
  expect(lines()[0]).toBe(customerQueueNotice({ status: 'queued', build_progress: { queue } }));
  expect(lines()[0]).toContain('2 other builds are ahead of this one');
  // A queue state this portal does not know keeps the server's sentence.
  expect(lines()[1]).toBe('Waiting for something new. Starts automatically; you can close this page.');
  await act(async () => root.unmount());
  const labels = labelsFor('sv', 'org.', 'core.publish.queue.');
  root = createRoot(container);
  await act(async () => root.render(createElement(OrgLabels.Provider, { value: labels }, createElement(PublishingBuilds))));
  expect(lines()[0]).toBe(customerQueueNotice({ status: 'queued', build_progress: { queue } }, coreT(labels)));
  expect(lines()[0]).toContain('2 andra byggen');
  expect(lines()[0]).not.toContain('other builds');
});

it('turns automatic engine updates on with the current selection revision', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const engine = { provider: 'cloudflare', state: 'ready', revision: 'engine', enabled: true, worker_name: 'builder', issue: null, update_available: true };
  const settings = (auto_update: boolean, revision: string) => ({ ...engine, selection: { provider: 'cloudflare', revision, auto_update }, engines: { cloudflare: engine, github: { provider: 'github', state: 'not_configured', revision: 'initial', enabled: false, worker_name: '' } }, active_jobs: [], awaiting_approval: [] });
  const request = vi.fn(async (_url: unknown, init?: RequestInit) => Response.json(init?.method === 'POST' ? settings(true, 'selection-2') : settings(false, 'selection-1')));
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  expect(container.textContent).toContain('Select Update build engine when no build is running');
  const toggle = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(toggle.checked).toBe(false);
  await act(async () => { toggle.click(); });
  expect(JSON.parse(request.mock.calls.find(([, init]) => init?.method === 'POST')![1]!.body as string)).toEqual({ action: 'auto_update', enabled: true, revision: 'selection-1' });
  expect(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
  expect(container.textContent).toContain('Automatic updates are on: the next publication installs the new engine');
});

it.each([
  [{ state: 'ready', enabled: true, issue: null, update_reason: 'engine_source_changed' }, 'Publishing still works.'],
  [{ state: 'setup_required', enabled: false, issue: { code: 'build_engine_update_required', message: 'Update the build engine before publishing.' }, update_reason: 'capability_missing' }, 'cannot be published until it is updated'],
])('shows that a build engine update is available (%#)', async (state, sentence) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const engine = { provider: 'cloudflare', revision: 'engine', worker_name: 'builder', update_available: true, ...state };
  const settings = (auto_update: boolean) => ({ ...engine, selection: { provider: 'cloudflare', revision: 'selection', auto_update }, engines: { cloudflare: engine, github: { provider: 'github', state: 'not_configured', revision: 'initial', enabled: false, worker_name: '', update_available: false, update_reason: null } }, active_jobs: [], awaiting_approval: [] });
  for (const auto of [false, true]) {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(settings(auto))));
    const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
    await act(async () => root.render(createElement(PublishingBuilds)));
    const notice = container.querySelector<HTMLElement>('[data-reason]');
    expect(notice?.textContent).toContain('Build engine update available.');
    expect(notice?.dataset.reason).toBe(state.update_reason);
    expect(notice?.textContent).toContain(sentence);
    expect(notice?.textContent).toContain(auto ? 'Automatic updates are on: the next publication installs the new engine' : 'Select Update build engine');
    expect([...container.querySelectorAll('button')].some(button => button.textContent === 'Update build engine')).toBe(true);
    await act(async () => root.unmount()); container.remove();
  }
});

it('shows no update notice for a current engine', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const engine = { provider: 'cloudflare', state: 'ready', revision: 'engine', enabled: true, worker_name: 'builder', issue: null, update_available: false, update_reason: null };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...engine, selection: { provider: 'cloudflare', revision: 'selection', auto_update: true }, engines: { cloudflare: engine, github: { provider: 'github', state: 'not_configured', revision: 'initial', enabled: false, worker_name: '' } }, active_jobs: [], awaiting_approval: [] })));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingBuilds)));
  expect(container.textContent).toContain('Shared build engine ready');
  expect(container.textContent).not.toContain('Build engine update available');
});
