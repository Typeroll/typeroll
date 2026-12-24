// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DeployButton } from '../../components/EditorStatus';
import PublishMenu, { PAGE_STATUS_OPTIONS } from '../../components/PublishMenu';
// Whether the signed-in person may publish, as the deploy status reports it (undefined: not read yet).
const progress = vi.hoisted(() => ({ canPublish: undefined as boolean | undefined }));
vi.mock('../../components/useDeployProgress', () => ({ useDeployProgress: () => ({ job: null, setJob: vi.fn(), watch: vi.fn(), canPublish: progress.canPublish }) }));
let root: Root;
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); progress.canPublish = undefined; });
const blocked = { ready: false, mode: 'customer_git', required: [{ code: 'build_engine_update_required', message: 'Update the build engine', settings_url: '/app/settings/publishing#publishing-builds' }] };
for (const surface of ['overview', 'editor'] as const) {
  it(`${surface} blocks loading and missing setup, recovers on focus and rechecks before submitting`, async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let resolve!: (response: Response) => void;
    let current = blocked;
    let initial = true;
    const request = vi.fn(async (url: string) => {
      if (url.endsWith('/changes-since-deploy?plan=1')) return Response.json({ changes: [], total: 0, never_deployed: true });
      if (initial) { initial = false; return new Promise<Response>(done => { resolve = done; }); }
      return Response.json(current);
    });
    vi.stubGlobal('fetch', request);
    const confirm = vi.fn(() => true); vi.stubGlobal('confirm', confirm);
    const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
    await act(async () => root.render(surface === 'overview' ? createElement(DeployButton, { siteId: 'site' }) : createElement(PublishMenu, { siteId: 'site', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() })));
    if (surface === 'editor') await act(async () => container.querySelector<HTMLButtonElement>('[aria-haspopup]')!.click());
    const button = () => [...container.querySelectorAll('button')].find(item => /Checking setup|Publishing setup required|Publish →|Publish the site/.test(item.textContent!))!;
    expect(button().disabled).toBe(true);
    await act(async () => resolve(Response.json(blocked)));
    expect(button().disabled).toBe(true);
    expect(container.querySelector<HTMLAnchorElement>('a[href="/app/settings/publishing#publishing-builds"]')?.style.color).toBe('inherit');
    current = { ...blocked, ready: true, required: [] };
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(button().disabled).toBe(false);
    current = blocked;
    await act(async () => button().click());
    expect(confirm).not.toHaveBeenCalled();
    expect(button().disabled).toBe(true);
    expect(request.mock.calls.every(([url]) => !url.endsWith('/deploy'))).toBe(true);
    // Showing the setup (on open and on focus) does not read the site's content; the click before a deploy does.
    expect(request.mock.calls.map(([url]) => url).filter(url => url.includes('/publishing'))).toEqual(
      ['/api/sites/site/publishing?content=unchecked', '/api/sites/site/publishing?content=unchecked', '/api/sites/site/publishing']);
  });
  it(`${surface} fails closed when the check fails and offers retry`, async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 503 })));
    const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
    await act(async () => root.render(surface === 'overview' ? createElement(DeployButton, { siteId: 'site' }) : createElement(PublishMenu, { siteId: 'site', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() })));
    if (surface === 'editor') await act(async () => container.querySelector<HTMLButtonElement>('[aria-haspopup]')!.click());
    expect(container.textContent).toContain('Publishing setup could not be checked');
    expect([...container.querySelectorAll('button')].find(item => item.textContent === 'Checking setup…')?.disabled).toBe(true);
    expect([...container.querySelectorAll('button')].find(item => item.textContent === 'Check again')).toBeDefined();
  });
}

it('keeps the deploy button off while the saved content cannot be published, and says why', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.includes('/changes-since-deploy')
    ? { error: 'Saved content could not be compared.', plan: { verdict: 'blocked', blockers: [{ code: 'content_export_invalid', message: 'pages/broken.blocks[0].id: Missing block id' }], notes: [], estimate: null } }
    : { ready: true, required: [] }, { status: url.includes('/changes-since-deploy') ? 409 : 200 })));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishMenu, { siteId: 'site', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() })));
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-haspopup]')!.click());
  expect(container.textContent).toContain('pages/broken.blocks[0].id: Missing block id');
  expect(container.querySelector<HTMLButtonElement>('.pmenu__deploy-footer .pmenu__btn--primary')!.disabled).toBe(true);
});

it('lists each Publishing setup requirement once in the menu, and keeps what only the plan knows', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const required = [
    { code: 'github_connection_required', message: 'Connect GitHub', settings_url: '/app/settings/publishing#github' },
    { code: 'cloudflare_connection_required', message: 'Connect Cloudflare', settings_url: '/app/settings/publishing#cloudflare' },
  ];
  // The plan repeats the setup requirements as blockers and adds what it found in the content.
  const plan = { verdict: 'blocked', notes: [], estimate: null,
    blockers: [...required.map(({ code, message }) => ({ code, message })), { code: 'media_unreadable', message: 'The site cannot be published: one picture is unreadable.' }] };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.includes('/changes-since-deploy')
    ? { changes: [], total: 0, never_deployed: true, plan } : { ready: false, mode: 'customer_git', required })));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishMenu, { siteId: 'site', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() })));
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-haspopup]')!.click());
  const count = (text: string) => container.textContent!.split(text).length - 1;
  for (const item of required) expect(count(item.message), item.message).toBe(1);
  // The one copy is the link to where the requirement is met.
  expect(container.querySelector('.pmenu__setup a[href="/app/settings/publishing#github"]')?.textContent).toBe('Connect GitHub');
  expect(container.querySelector('.pmenu__plan')?.textContent).toBe('The site cannot be published: one picture is unreadable.');
});

it('still names the requirements for a person who may not publish and has no setup list', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const blockers = [{ code: 'github_connection_required', message: 'Connect GitHub' }];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.includes('/changes-since-deploy')
    ? { changes: [], total: 0, never_deployed: true, plan: { verdict: 'blocked', blockers, notes: [], estimate: null } }
    : { ready: false, mode: 'customer_git', required: [{ ...blockers[0], settings_url: '/app/settings/publishing#github' }] })));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  progress.canPublish = false;
  await act(async () => root.render(createElement(PublishMenu, { siteId: 'site', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() })));
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-haspopup]')!.click());
  expect(container.textContent!.split('Connect GitHub').length - 1).toBe(1);
  expect(container.querySelector('.pmenu__setup')).toBeNull();
});
