// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import DeploymentNotice from '../../components/DeploymentNotice';
import PublishingDomains from '../../components/PublishingDomains';
import PublishMenu, { PAGE_STATUS_OPTIONS } from '../../components/PublishMenu';
import DeployHistory from '../../components/DeployHistory';
let root: Root;
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); });
async function mount(component: ReturnType<typeof createElement>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(component)); return container;
}
it('shows the observed publication failure when a user returns to the page list', async () => {
  const job = { id: 'job', status: 'running', phase: 'waiting for updated static files', verification_message: 'The hosting service still returns HTTP 200 at /removed/; this deployment requires HTTP 404.' };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.includes('/deploys/') ? job : { active_job: job })));
  const container = await mount(createElement(DeploymentNotice, { siteId: 'synthetic' }));
  expect(container.querySelector('[role="status"]')?.textContent).toBe(job.verification_message);
  expect(container.textContent).not.toContain('The link will appear');
});
it('keeps DNS instructions collapsed and confirms the observed domain blocker on refresh', async () => {
  const data = { revision: 'one', dns_mode: 'automatic', state: 'preparing', active: { website_host: 'old.example.com' }, desired: { website_host: 'www.example.com', media_host: null, media_path_prefix: '' }, preparation: { certificate_ready: false, has_existing_traffic: true, validation_blocker: { code: 'domain_prevalidation_unavailable', message: 'Keep the existing DNS records.' }, requirements: [{ phase: 'traffic', type: 'CNAME', name: 'www.example.com', content: 'project.pages.dev', status: 'required' }] } };
  const request = vi.fn(async (url: string) => Response.json(url.endsWith('/domain-guide') ? { ...data, checks: [{ id: 'certificate', status: 'action_required', message: 'Keep the existing DNS records.' }], current_phase: 'Waiting for validation', next_action: 'prepare', can_prepare: false, traffic_live: false } : data)); vi.stubGlobal('fetch', request);
  const container = await mount(createElement(PublishingDomains, { siteId: 'synthetic' }));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Keep the existing DNS records');
  expect(container.querySelector('details')?.open).toBe(false);
  expect(container.querySelector('dl')?.textContent).toContain('TypeCNAME');
  expect(container.querySelector('table')).toBeNull();
  const refresh = Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Refresh checks')!;
  await act(async () => refresh.click());
  expect(container.textContent).toContain('Checks refreshed. Review the current status below.');
  expect(container.textContent).toContain('Traffic has not been confirmed live');
  expect(request.mock.calls).toHaveLength(3);
});

it('does not show a distributing notice when there is no publication in progress', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ active_job: null, latest_job: null })));
  const container = await mount(createElement(DeploymentNotice, { siteId: 'synthetic' }));
  expect(container.textContent).toBe('');
});
it('retains the latest failed publication message after a fresh page load', async () => {
  const error = 'Publication verification stopped after 45 minutes. HTTP 200 at /removed/; expected HTTP 404.';
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ active_job: null, latest_job: { id: 'failed', status: 'failed', error } })));
  const container = await mount(createElement(DeploymentNotice, { siteId: 'synthetic' }));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(error);
});

const retainedJob = { id: 'retained', status: 'succeeded', environment: 'production', started_at: '2026-11-28T13:00:00Z',
  pages_cache_retention: [{ route: '/retired/', actual_status: 200, uncached_status: 404 }],
  warnings: ['The new deployment was verified. Removed /retired/ still served cached content; immediate removal is not confirmed.'] };

it('restores a completed publication cache warning on the page list without a false distributing notice', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ active_job: null, latest_job: retainedJob })));
  const container = await mount(createElement(DeploymentNotice, { siteId: 'synthetic' }));
  expect(container.querySelector('[role="status"]')?.textContent).toContain('Published with a cache warning');
  expect(container.textContent).toContain('immediate removal is not confirmed');
  expect(container.textContent).not.toContain('Distributing');
});

it('keeps the completed cache warning open in the Publish menu after navigation', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/deploy')
    ? { latest_job: retainedJob } : url.endsWith('changes-since-deploy?plan=1') ? { total: 0, changes: [] } : { ready: true, required: [] })));
  const container = await mount(createElement(PublishMenu, { siteId: 'synthetic', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() }));
  await act(async () => (container.querySelector('.pmenu__trigger') as HTMLButtonElement).click());
  const warning = [...container.querySelectorAll('details')].find(item => item.textContent?.includes('Published with a cache warning'));
  expect(warning?.open).toBe(true);
  expect(warning?.textContent).toContain('immediate removal is not confirmed');
  expect(container.textContent).toContain('Published with a cache warning');
  // A redeploy stays possible: it is how a cache problem is fixed.
  expect(container.textContent).toContain('Publish again');
});

it('labels a completed publication with retained URLs as a warning in deployment history', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ jobs: [retainedJob] })));
  const container = await mount(createElement(DeployHistory, { siteId: 'synthetic' }));
  expect(container.querySelector('.dh__status')?.textContent).toBe('Published · cache warning');
  expect(container.textContent).toContain('immediate removal is not confirmed');
});

it('labels removed content and does not present a net comparison as partial execution', async () => {
  const change = { kind: 'page', id: 'removed', title: 'Retired page', action: 'removed', will_deploy: true };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('changes-since-deploy?plan=1')
    ? { total: 1, changes: [change], impact: { comparison: 'verified_snapshot', changed_pages: 0, added_pages: 0, removed_pages: 1, metadata_only: 0, reasons: [] } }
    : { active_job: null, ready: true })));
  const container = await mount(createElement(PublishMenu, { siteId: 'synthetic', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() }));
  await act(async () => (container.querySelector('.pmenu__trigger') as HTMLButtonElement).click());
  expect(container.textContent).toContain('Leaves the site when it is published');
  expect(container.textContent).toContain('Unchanged pages may be reused; every publication is a complete site.');
  expect(container.textContent).toContain('Drafts and edits that were undone are left out.');
  expect(container.querySelector('.pmenu__summary')?.textContent).toBe('Since the last publication: 1 page removed.');
  expect(container.querySelector('details')?.open).toBe(false);
});

it('explains when a legacy publication lacks the verified comparison baseline', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('changes-since-deploy?plan=1')
    ? { total: 0, changes: [], impact: { comparison: 'baseline_unavailable', metadata_only: 0, reasons: [] } }
    : { active_job: null, ready: true })));
  const container = await mount(createElement(PublishMenu, { siteId: 'synthetic', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() }));
  await act(async () => (container.querySelector('.pmenu__trigger') as HTMLButtonElement).click());
  // The plain summary is what an editor reads; the comparison method stays under Technical details.
  expect(container.querySelector('.pmenu__summary')?.textContent).toBe('No saved changes since the last publication.');
  const technical = container.querySelector<HTMLDetailsElement>('[data-impact-details]')!;
  expect(technical.open).toBe(false);
  expect(technical.textContent).toContain('This list currently uses save dates.');
  expect(container.textContent).not.toContain('The live site is up to date');
});

// autopilot-sverige-ab-4 (2026-11-16): the owner had to ask around what "Extensions" and "Runtime connections" were.
it('shows what blocks the deploy, how long it takes and which settings changed by whom', async () => {
  const change = { kind: 'configuration', id: 'runtime_dependencies', title: 'Runtime connections', action: 'changed', will_deploy: true,
    details: [{ path: '[extension:se.example.engine].version', before: '0.2.11', after: '0.2.12' }],
    changed_by: [{ source: 'extension_release', at: null, summary: 'se.example.engine 0.2.12 was published by its developer and is used automatically; no one changed this site.' }] };
  const legacy = { kind: 'configuration', id: 'extensions', title: 'Extensions', action: 'changed', will_deploy: true, details_unavailable: 'baseline_predates_details' };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('changes-since-deploy?plan=1')
    ? { total: 2, changes: [change, legacy], impact: { comparison: 'verified_snapshot', changed_pages: 0, added_pages: 0, removed_pages: 0, metadata_only: 0, reasons: [] },
      plan: { verdict: 'blocked', blockers: [{ code: 'build_engine_update_required', message: 'The build engine runs Node.js 22.23.1; this Typeroll builds with Node.js 22.23.5.' }],
        notes: [{ code: 'site_wide_build', message: 'Every page is built again, not only the edited ones.' }], estimate: { typical_minutes: 6, based_on_publications: 3, longer_because: ['build_engine_update_first'] } } }
    : { active_job: null, ready: true })));
  const container = await mount(createElement(PublishMenu, { siteId: 'synthetic', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() }));
  await act(async () => (container.querySelector('.pmenu__trigger') as HTMLButtonElement).click());
  expect(container.textContent).toContain('The build engine runs Node.js 22.23.1; this Typeroll builds with Node.js 22.23.5.');
  expect(container.textContent).toContain('Every page is built again, not only the edited ones.');
  expect(container.textContent).toContain('Usually takes about 6 min; this one takes longer.');
  expect(container.textContent).toContain('[extension:se.example.engine].version: 0.2.11 → 0.2.12');
  expect(container.textContent).toContain('was published by its developer and is used automatically');
  expect(container.textContent).toContain('the last publication, which did not record which settings');
});

it('shows a compression rule that changed before go-live in deployment history', async () => {
  const job = { id: 'degraded', status: 'succeeded', environment: 'production', started_at: '2026-11-28T13:00:00Z',
    transport_compression: { state: 'degraded', code: 'rule_changed', hosts: ['www.example.com'], checked_at: '2026-11-28T13:01:00Z',
      message: 'Typeroll\'s Configuration Rule changed in Cloudflare after this publication verified it.' } };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ jobs: [job] })));
  const container = await mount(createElement(DeployHistory, { siteId: 'synthetic' }));
  const note = container.querySelector('[data-transport-compression="degraded"]');
  expect(note?.textContent).toContain('Compression rule changed before going live');
  expect(note?.textContent).toContain('changed in Cloudflare after this publication verified it');
});

it('lists the pre-build link warnings in the Publish menu, collapsed, with page, block and field', async () => {
  const longHref = 'https://www.example.com/' + 'very-long-segment/'.repeat(12) + '?utm_source=newsletter';
  const linkJob = { id: 'links', status: 'succeeded', environment: 'production', started_at: '2026-12-15T09:00:00Z',
    warnings: ['Links the build tolerates but visitors may not: 2 with a space (link_whitespace). job.link_warnings lists where they are; check_internal_links reports the same.'],
    link_warnings_total: 3,
    link_warnings: [
      { code: 'link_whitespace', message: 'The link contains a space.', href: '/contact us/', from: 'page:p1', page_id: 'p1', page_title: 'About us', path: '/about/', block_id: 'b1', block_type: 'Hero', field: 'cta_href' },
      { code: 'link_scheme_slashes', message: 'The link has missing or extra slashes.', href: longHref, from: 'menu:main', page_id: null, page_title: null, path: null, block_id: null, block_type: null, field: null },
    ] };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/deploy')
    ? { latest_job: linkJob } : url.endsWith('changes-since-deploy?plan=1') ? { total: 0, changes: [] } : { ready: true, required: [] })));
  const container = await mount(createElement(PublishMenu, { siteId: 'synthetic', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() }));
  await act(async () => (container.querySelector('.pmenu__trigger') as HTMLButtonElement).click());
  const list = container.querySelector<HTMLDetailsElement>('details[data-link-warnings]')!;
  expect(list.classList.contains('pmenu__validation')).toBe(true);
  expect(list.open).toBe(false);
  expect(list.querySelector('summary')?.textContent).toBe('Link warnings: 3 links to check');
  const items = [...list.querySelectorAll('li')];
  expect(items).toHaveLength(2);
  expect(items[0].textContent).toContain('The link contains a space.');
  expect(items[0].querySelector('code')?.textContent).toBe('/contact us/');
  const page = items[0].querySelector('a')!;
  expect(page.textContent).toBe('About us');
  expect(page.getAttribute('href')).toBe('/app/sites/synthetic/pages/p1?block=b1');
  expect(items[0].textContent).toContain('About us · /about/ · Hero block · field cta_href');
  // A link outside a page names where it is; a long address wraps instead of widening the menu.
  expect(items[1].textContent).toContain('Menu');
  expect(items[1].querySelector('code')?.textContent).toBe(longHref);
  expect(list.querySelector('style')?.textContent).toMatch(/\.pmenu-links__href \{[^}]*word-break: break-all/);
  expect(list.textContent).toContain('1 more link is not listed here.');
});
