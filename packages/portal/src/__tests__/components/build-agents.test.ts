// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import BuildAgents from '../../components/BuildAgents';
import DeployHistory from '../../components/DeployHistory';
import PublishingBuilds from '../../components/PublishingBuilds';
import { answerQuestion, openQuestion } from '../helpers/confirm-dialog';
let root: Root;
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.innerHTML = ''; vi.useRealTimers(); vi.unstubAllGlobals(); });

const NOW = Date.parse('2026-12-02T12:00:00Z');
const agent = (overrides: Record<string, unknown> = {}) => ({
  id: 'ba' + 'a'.repeat(24), name: 'Studio Mac', platform: 'macos', arch: 'arm64', app_version: '0.1.0', concurrency: 2,
  scope: { type: 'organization' }, created_by: 'user-1', created_by_email: 'ada@example.com', created_at: '2026-12-01T10:00:00Z',
  status: 'busy', online: true, reported_state: 'busy', last_heartbeat_at: new Date(NOW - 5000).toISOString(), slots_total: 2, slots_free: 1,
  container: { ok: true, engine: 'docker', version: '27.0' },
  current_work: [{ task: 'f'.repeat(64), site_id: 'shop', site_name: 'Shop', kind: 'publication', stage: 'render', progress: 0.42 }],
  revoked_at: null, ...overrides,
});
const AGENTS = [
  agent(),
  agent({ id: 'ba' + 'b'.repeat(24), name: 'Office PC', platform: 'windows', arch: 'x64', status: 'offline', online: false, reported_state: null,
    last_heartbeat_at: new Date(NOW - 3 * 3600_000).toISOString(), slots_free: 0, current_work: [], scope: { type: 'site', site_id: 'blog', site_name: 'Blog' } }),
  agent({ id: 'ba' + 'c'.repeat(24), name: 'Old laptop', platform: 'linux', arch: 'x64', status: 'revoked', online: false, reported_state: null,
    current_work: [], revoked_at: '2026-11-30T10:00:00Z', revoked_reason: 'revoked' }),
];
const settings = (revision: string, local_builds: Record<string, unknown> = { enabled: true, sites: 'all', fallback_ms: 60000 }) => ({ selection: { provider: 'cloudflare', revision }, local_builds });
const SITES = { sites: [{ site_id: 'shop', name: 'Shop' }, { site_id: 'blog', name: 'Blog' }] };

function route(handlers: { agents?: () => unknown; builds?: () => unknown; post?: (body: Record<string, unknown>) => Response; remove?: () => Response; active?: (body: Record<string, unknown>) => Response }) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/orgs/publishing/build-agents/') && init?.method === 'DELETE') return handlers.remove!();
    if (url.startsWith('/api/orgs/publishing/build-agents/') && init?.method === 'POST') return handlers.active!(JSON.parse(init.body as string));
    if (url === '/api/orgs/publishing/build-agents') return Response.json(handlers.agents?.() ?? { agents: AGENTS, local_builds: { enabled: true, sites: 'all', fallback_ms: 60000 }, online_window_ms: 30000 });
    if (url === '/api/orgs/publishing/builds' && init?.method === 'POST') return handlers.post!(JSON.parse(init.body as string));
    if (url === '/api/orgs/publishing/builds') return Response.json(handlers.builds?.() ?? settings('rev-1'));
    if (url === '/api/orgs/analytics') return Response.json(SITES);
    throw Error(`Unexpected request ${url}`);
  });
}
async function mount(component: ReactElement = createElement(BuildAgents)) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(component));
  return container;
}
const button = (container: HTMLElement, text: string) => [...container.querySelectorAll('button')].find(b => b.textContent === text)!;

it('lists build agents with their status, computer, scope, last heartbeat, approver and current work', async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval'] });
  const request = route({});
  vi.stubGlobal('fetch', request);
  const container = await mount();
  expect(container.querySelector('h2')?.textContent).toBe('Build agents');
  expect(container.querySelector('.publishing-card__status')?.textContent).toBe('1 of 2 build agents online · Local builds on');
  expect(container.querySelector('section')?.dataset.state).toBe('ready');
  const busy = container.querySelector<HTMLElement>('[data-agent="ba' + 'a'.repeat(24) + '"]')!;
  expect(busy.querySelector('.build-agents__badge')?.textContent).toBe('Busy');
  expect(busy.textContent).toContain('macOS · arm64');
  expect(busy.textContent).toContain('1 of 2 free');
  expect(busy.textContent).toContain('Organization');
  expect(busy.textContent).toContain('Just now');
  expect(busy.textContent).toContain('ada@example.com');
  expect(busy.querySelector('[aria-label="Current work of Studio Mac"]')?.textContent).toBe('Building Shop · Publication · render · 42%');
  const offline = container.querySelector<HTMLElement>('[data-agent="ba' + 'b'.repeat(24) + '"]')!;
  expect(offline.querySelector('.build-agents__badge')?.textContent).toBe('Offline');
  expect(offline.textContent).toContain('Site: Blog');
  expect(offline.textContent).toContain('3 h ago');
  expect(offline.textContent).toContain('Windows · x64');
  // Revoked agents are listed separately, collapsed, and cannot be revoked again.
  const revoked = container.querySelector('details')!;
  expect(revoked.open).toBe(false);
  expect(revoked.querySelector('summary')?.textContent).toBe('Revoked build agents (1)');
  expect(revoked.querySelector('.build-agents__badge')?.textContent).toBe('Revoked');
  expect(revoked.querySelector('button')).toBeNull();
  expect(container.querySelector('[aria-label="Build agents"]')?.querySelectorAll(':scope > li')).toHaveLength(2);
  expect(container.textContent).not.toMatch(/agency/i);

  // The list is polled while the page is visible.
  const reads = () => request.mock.calls.filter(([url]) => url === '/api/orgs/publishing/build-agents').length;
  expect(reads()).toBe(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(reads()).toBe(2);
});

it('revokes an agent after confirmation and reloads the list', async () => {
  let revoked = false;
  const request = route({
    agents: () => ({ agents: revoked ? [{ ...AGENTS[0], status: 'revoked', online: false, current_work: [], revoked_at: '2026-12-02T12:00:00Z', revoked_reason: 'revoked' }] : [AGENTS[0]], local_builds: {}, online_window_ms: 30000 }),
    remove: () => { revoked = true; return Response.json({ revoked: true }); },
  });
  vi.stubGlobal('fetch', request);
  const container = await mount();
  await act(async () => { button(container, 'Revoke').click(); });
  expect(openQuestion()!.textContent).toContain('Studio Mac');
  await act(async () => answerQuestion(false));
  expect(request.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);

  await act(async () => { button(container, 'Revoke').click(); });
  await act(async () => answerQuestion(true));
  expect(request).toHaveBeenCalledWith(`/api/orgs/publishing/build-agents/ba${'a'.repeat(24)}`, expect.objectContaining({ method: 'DELETE' }));
  expect(container.querySelector('[role="status"]')?.textContent).toBe('Build agent “Studio Mac” revoked.');
  expect(container.querySelector('[aria-label="Build agents"]')).toBeNull();
  expect(container.querySelector('details summary')?.textContent).toBe('Revoked build agents (1)');
});

it('shows a failed revocation as an alert', async () => {
  vi.stubGlobal('fetch', route({ agents: () => ({ agents: [AGENTS[0]] }), remove: () => Response.json({ error: 'Only Organization owners and admins can revoke build agents.' }, { status: 403 }) }));
  const container = await mount();
  await act(async () => { button(container, 'Revoke').click(); });
  await act(async () => answerQuestion(true));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Only Organization owners and admins can revoke build agents.');
  expect(container.querySelector('section')?.dataset.state).toBe('error');
});

it('saves local build settings with the selection revision', async () => {
  const posts: Array<Record<string, unknown>> = [];
  const request = route({
    builds: () => settings('rev-1', { enabled: false, sites: 'all', fallback_ms: 60000 }),
    post: body => { posts.push(body); return Response.json(settings('rev-2', { enabled: true, sites: ['blog'], fallback_ms: 90000 })); },
  });
  vi.stubGlobal('fetch', request);
  const announced = vi.fn();
  window.addEventListener('typeroll:build-settings', announced);
  const container = await mount();
  const save = () => button(container, 'Save local build settings');
  expect(save().disabled).toBe(true);
  const enable = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(input => input.parentElement?.textContent?.includes('Build on members’ computers'))!;
  expect(enable.checked).toBe(false);
  await act(async () => { enable.click(); });
  const only = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(input => input.parentElement?.textContent?.includes('Only these Sites'))!;
  await act(async () => { only.click(); });
  const sites = container.querySelector('[aria-label="Sites built on members’ computers"]')!;
  expect(sites.textContent).toContain('Shop');
  // Choosing no Site is refused before anything is sent.
  await act(async () => { save().click(); });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Choose at least one Site, or choose All Sites.');
  expect(posts).toHaveLength(0);
  const blog = [...sites.querySelectorAll<HTMLInputElement>('input')].find(input => input.parentElement?.textContent?.includes('Blog'))!;
  await act(async () => { blog.click(); });
  const fallback = container.querySelector<HTMLInputElement>('#local-builds-fallback')!;
  expect(fallback.value).toBe('60');
  expect(container.querySelector('label[for="local-builds-fallback"]')?.textContent).toBe('Wait for a build agent (seconds)');
  expect(container.textContent).toContain('If no build agent starts a build within this time, the Organization’s cloud build engine builds it.');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(fallback, '90');
    fallback.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { save().click(); });
  expect(posts).toEqual([{ action: 'local_builds', revision: 'rev-1', enabled: true, sites: ['blog'], fallback_ms: 90000 }]);
  expect(request).toHaveBeenCalledWith('/api/orgs/publishing/builds', expect.objectContaining({ method: 'POST', headers: { 'Content-Type': 'application/json' } }));
  expect(container.querySelector('[role="status"]')?.textContent).toContain('Saved. Build agents build the chosen Sites');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(save().disabled).toBe(true);
  expect(announced).toHaveBeenCalledTimes(1);
  window.removeEventListener('typeroll:build-settings', announced);
});

it('rejects a fallback time outside 15 to 600 seconds', async () => {
  const post = vi.fn();
  vi.stubGlobal('fetch', route({ post }));
  const container = await mount();
  const fallback = container.querySelector<HTMLInputElement>('#local-builds-fallback')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(fallback, '5');
    fallback.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { button(container, 'Save local build settings').click(); });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Enter a whole number of seconds from 15 to 600.');
  expect(post).not.toHaveBeenCalled();
});

it('reloads settings after a stale revision and keeps changes that did not conflict', async () => {
  const posts: Array<Record<string, unknown>> = [];
  let revision = 'rev-1';
  vi.stubGlobal('fetch', route({
    builds: () => settings(revision, { enabled: false, sites: 'all', fallback_ms: 60000 }),
    post: body => {
      posts.push(body);
      if (body.revision !== revision) return Response.json({ code: 'build_settings_changed', error: 'Build settings changed. Retry with current_revision.' }, { status: 409 });
      return Response.json(settings('rev-3', { enabled: true, sites: 'all', fallback_ms: 60000 }));
    },
  }));
  const container = await mount();
  // Another administrator changed an unrelated build setting meanwhile.
  revision = 'rev-2';
  const enable = container.querySelector<HTMLInputElement>('.build-agents__settings input[type="checkbox"]')!;
  await act(async () => { enable.click(); });
  await act(async () => { button(container, 'Save local build settings').click(); });
  expect(posts.map(post => post.revision)).toEqual(['rev-1']);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toContain('Your changes are kept; select Save again');
  expect(container.querySelector<HTMLInputElement>('.build-agents__settings input[type="checkbox"]')!.checked).toBe(true);
  await act(async () => { button(container, 'Save local build settings').click(); });
  expect(posts.map(post => post.revision)).toEqual(['rev-1', 'rev-2']);
  expect(container.querySelector('[role="status"]')?.textContent).toContain('Saved.');
});

it('shows the current local build settings when they were changed elsewhere', async () => {
  let current = settings('rev-1', { enabled: false, sites: 'all', fallback_ms: 60000 });
  vi.stubGlobal('fetch', route({
    builds: () => current,
    post: () => Response.json({ code: 'build_settings_changed', error: 'Build settings changed.' }, { status: 409 }),
  }));
  const container = await mount();
  current = settings('rev-2', { enabled: true, sites: ['shop'], fallback_ms: 120000 });
  const enable = container.querySelector<HTMLInputElement>('.build-agents__settings input[type="checkbox"]')!;
  await act(async () => { enable.click(); });
  await act(async () => { button(container, 'Save local build settings').click(); });
  expect(container.querySelector('[role="status"]')?.textContent).toContain('The current settings are shown');
  expect(container.querySelector<HTMLInputElement>('#local-builds-fallback')!.value).toBe('120');
  const shop = [...container.querySelectorAll<HTMLInputElement>('[aria-label="Sites built on members’ computers"] input')].find(input => input.parentElement?.textContent?.includes('Shop'))!;
  expect(shop.checked).toBe(true);
});

it('adopts the selection revision the Builds card saved', async () => {
  const posts: Array<Record<string, unknown>> = [];
  const engine = { provider: 'cloudflare', state: 'ready', revision: 'engine', enabled: true, worker_name: 'builder', issue: null };
  const builds = (revision: string, auto_update: boolean) => ({ ...engine, engines: { cloudflare: engine, github: { ...engine, provider: 'github', state: 'not_configured' } },
    selection: { provider: 'cloudflare', revision, auto_update }, local_builds: { enabled: false, sites: 'all', fallback_ms: 60000 }, active_jobs: [], awaiting_approval: [] });
  vi.stubGlobal('fetch', route({
    builds: () => builds('rev-1', false),
    post: body => { posts.push(body); return Response.json(body.action === 'auto_update' ? builds('rev-2', true) : { ...builds('rev-3', true), local_builds: { enabled: true, sites: 'all', fallback_ms: 60000 } }); },
  }));
  const container = await mount(createElement('div', null, createElement(PublishingBuilds), createElement(BuildAgents)));
  const autoUpdate = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(input => input.parentElement?.textContent?.includes('Keep the build engine updated automatically'))!;
  await act(async () => { autoUpdate.click(); });
  await act(async () => { container.querySelector<HTMLInputElement>('.build-agents__settings input[type="checkbox"]')!.click(); });
  await act(async () => { button(container, 'Save local build settings').click(); });
  expect(posts.map(post => [post.action, post.revision])).toEqual([['auto_update', 'rev-1'], ['local_builds', 'rev-2']]);
});

it('names the runner that built each deployment', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ jobs: [
    { id: 'a', status: 'succeeded', environment: 'production', started_at: '2026-12-02T11:00:00Z', finished_at: '2026-12-02T11:01:00Z', execution_backend: 'organization_cloudflare', runner: { type: 'agent', agent_id: 'ba' + 'a'.repeat(24), name: 'Studio Mac' } },
    { id: 'b', status: 'succeeded', environment: 'production', started_at: '2026-12-02T10:00:00Z', finished_at: '2026-12-02T10:01:00Z', execution_backend: 'organization_github', runner: null },
    { id: 'c', status: 'failed', environment: 'production', started_at: '2026-12-02T09:00:00Z', finished_at: '2026-12-02T09:01:00Z', execution_backend: 'organization_cloudflare' },
    { id: 'd', status: 'succeeded', environment: 'production', started_at: '2026-12-02T08:00:00Z', finished_at: '2026-12-02T08:01:00Z', execution_backend: 'customer_git' },
  ] })));
  const container = await mount(createElement(DeployHistory, { siteId: 'synthetic' }));
  expect([...container.querySelectorAll('[data-runner]')].map(line => line.textContent)).toEqual([
    'Built on Studio Mac (build agent)', 'Built on GitHub Actions', 'Built on Cloudflare',
  ]);
});

it('labels an active build that a build agent runs', async () => {
  const engine = { provider: 'cloudflare', state: 'ready', enabled: true, revision: 'cf-engine', account_name: 'CF account', worker_name: 'builder' };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...engine, engines: { cloudflare: engine, github: engine }, selection: { provider: 'cloudflare', revision: 'selection' },
    active_jobs: [
      { key: 'one', site_name: 'Shop', version_id: 'main', provider: 'cloudflare', status: 'running', runner: { type: 'agent', agent_id: 'ba' + 'a'.repeat(24), name: 'Studio Mac' } },
      { key: 'two', site_name: 'Blog', version_id: 'main', provider: 'cloudflare', status: 'running', runner: null },
    ] })));
  const container = await mount(createElement(PublishingBuilds));
  const items = [...container.querySelectorAll('[aria-label="Active builds"] li')].map(item => item.textContent);
  expect(items[0]).toContain('main · Build agent: Studio Mac · Building');
  expect(items[0]).not.toContain('Cloudflare');
  expect(items[1]).toContain('main · Cloudflare · Building');
});

it('deactivates a computer after asking, and activates it again', async () => {
  const bodies: unknown[] = [];
  let deactivated = false;
  vi.stubGlobal('fetch', route({ agents: () => ({ agents: [agent(deactivated ? { status: 'deactivated', deactivated_at: new Date().toISOString(), current_work: [] } : {})], local_builds: { enabled: true, sites: 'all', fallback_ms: 60000 }, online_window_ms: 30000 }),
    active: body => { bodies.push(body); deactivated = body.active === false; return Response.json({ agent: {} }); } }));
  const container = await mount();
  await act(async () => { button(container, 'Deactivate').click(); });
  await act(async () => answerQuestion(false));
  expect(bodies).toEqual([]);
  await act(async () => { button(container, 'Deactivate').click(); });
  await act(async () => answerQuestion(true));
  expect(bodies).toEqual([{ active: false }]);
  expect(container.querySelector('.build-agents__badge')?.textContent).toBe('Deactivated');
  expect(container.querySelector('.publishing-card__status')?.textContent).toContain('0 of 1 build agent online');
  expect(container.textContent).toContain('It is still signed in.');
  expect(container.textContent).not.toMatch(/90 days|Expires/);
  await act(async () => { button(container, 'Activate').click(); });
  expect(bodies).toEqual([{ active: false }, { active: true }]);
  expect(button(container, 'Deactivate')).toBeTruthy();
});
