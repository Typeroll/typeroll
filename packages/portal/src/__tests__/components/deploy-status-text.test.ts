// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PublishMenu, { PAGE_STATUS_OPTIONS, deployButtonState } from '../../components/PublishMenu';
import DeploymentNotice from '../../components/DeploymentNotice';
import { DeployButton } from '../../components/EditorStatus';
import { pagesDomainIssue } from '../../lib/publishing/pages-domain-status';

let root: Root;
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); });
async function mount(component: ReturnType<typeof createElement>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(component)); return container;
}
type Routes = { latest?: unknown; active?: unknown; poll?: unknown; changes?: unknown; plan?: unknown };
function stubApi(routes: Routes) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/deploys/')) return Response.json(routes.poll ?? routes.active);
    if (url.endsWith('/deploy')) return Response.json({ latest_job: routes.latest ?? routes.active ?? null, active_job: routes.active ?? null });
    if (url.endsWith('/changes-since-deploy')) return Response.json(routes.changes ?? { total: 0, changes: [], never_deployed: false, last_deployed_at: '2026-12-06T10:00:00Z' });
    if (url.endsWith('/publication-plan')) return routes.plan ? Response.json(routes.plan) : Response.json({}, { status: 404 });
    return Response.json({ ready: true, required: [] });
  }));
}
const menu = (props: Partial<Parameters<typeof PublishMenu>[0]> = {}) => createElement(PublishMenu, { siteId: 'site', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS,
  hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn(), ...props });
async function openMenu(container: HTMLElement) { await act(async () => (container.querySelector('.pmenu__trigger') as HTMLButtonElement).click()); }
const deployButton = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('.pmenu__deploy-footer .pmenu__btn--primary')!;

const project = 'typeroll-1d26113688340fae';
const assigned = 'site-1d26113688340fae.sites.example.com';
const pendingMessage = (host: string) => `${pagesDomainIssue({ host, status: 'pending', validation_method: null, validation_status: null, error_message: null, checked_at: '2026-12-06T10:00:00Z', retried_at: null, retry: null }, project)!.message} Public verification will retry automatically.`;
const succeeded = { id: 'done', status: 'succeeded', seo_report: { checked_pages: 9, error_count: 0, warning_count: 0, errors: [], warnings: [] } };
const change = (id: string, will_deploy = true) => ({ kind: 'page', id, title: id, date_updated: '2026-12-06T10:00:00Z', will_deploy, status: will_deploy ? 'published' : 'draft' });

it('offers to deploy the pending changes after an earlier successful deploy', async () => {
  stubApi({ latest: succeeded, changes: { total: 4, never_deployed: false, last_deployed_at: '2026-12-06T10:00:00Z', changes: [change('a'), change('b'), change('c'), change('d', false)] } });
  const container = await mount(menu()); await openMenu(container);
  expect(deployButton(container).textContent).toBe('Deploy 3 changes');
  expect(deployButton(container).disabled).toBe(false);
});

it('keeps a redeploy possible after an earlier deploy when nothing is known to be pending', async () => {
  // The change list can miss settings, media or a new Core release: only a deploy watched here is known to be complete.
  stubApi({ latest: succeeded });
  const container = await mount(menu()); await openMenu(container);
  expect(deployButton(container).textContent).toBe('Redeploy site');
  expect(deployButton(container).disabled).toBe(false);
});

it('labels the deploy button from the job and the pending changes', () => {
  const changes = (total: number, never_deployed = false) => ({ total, never_deployed, last_deployed_at: null, changes: Array.from({ length: total }, (_, index) => change(`p${index}`)) });
  expect(deployButtonState({ job: null, changes: changes(0, true), ranHere: false }).label).toBe('Deploy site');
  expect(deployButtonState({ job: null, changes: changes(1), ranHere: false }).label).toBe('Deploy 1 change');
  expect(deployButtonState({ job: null, changes: changes(0), ranHere: false })).toEqual({ label: 'Redeploy site', done: false });
  expect(deployButtonState({ job: { status: 'failed' }, changes: changes(0), ranHere: false }).label).toBe('Retry deploy');
  expect(deployButtonState({ job: { status: 'failed' }, changes: changes(2), ranHere: false }).label).toBe('Deploy 2 changes');
  // The change list predates a deploy that just finished in this menu.
  expect(deployButtonState({ job: { status: 'succeeded' }, changes: changes(2), ranHere: true })).toEqual({ label: 'Deployed ✓', done: true });
  expect(deployButtonState({ job: { status: 'succeeded' }, changes: changes(0), ranHere: false })).toEqual({ label: 'Redeploy site', done: false });
  expect(deployButtonState({ job: { status: 'succeeded', pages_cache_retention: [{}] }, changes: changes(0), ranHere: true }).done).toBe(false);
  expect(deployButtonState({ job: { status: 'running', phase: `waiting for Cloudflare Pages to validate ${assigned}` }, changes: null, ranHere: true }).label).toBe('Activating your address…');
});

it('says a deployed page has unpublished changes instead of claiming there is no live URL yet', async () => {
  stubApi({ changes: { total: 1, never_deployed: false, last_deployed_at: '2026-12-06T10:00:00Z', changes: [change('page')] } });
  const container = await mount(menu({ previewUrl: '/preview', liveUrl: null, lastDeployedAt: '2026-12-06T10:00:00Z', docUpdatedAt: '2026-12-06T10:05:00Z' }));
  await openMenu(container);
  expect(container.textContent).toContain('Last deployed');
  expect(container.textContent).not.toContain('No live URL yet');
  expect(container.textContent).toContain('Your latest saved changes to this page are not on the live site yet.');
});

it('shows a short activation note for the assigned address while a deploy runs', async () => {
  const job = { id: 'run', status: 'running', phase: `waiting for Cloudflare Pages to validate ${assigned}`, verification_message: pendingMessage(assigned), git_publication: { project, website_host: assigned } };
  stubApi({ active: job });
  const container = await mount(menu()); await openMenu(container);
  expect(container.textContent).toContain(`Your site address ${assigned} is being activated.`);
  expect(deployButton(container).textContent).toBe('Activating your address…');
  expect(container.textContent).not.toMatch(/guide_publishing_domain_change|MyKinsta|CNAME/);

  await act(async () => root.unmount()); document.body.innerHTML = '';
  const list = await mount(createElement(DeploymentNotice, { siteId: 'site' }));
  expect(list.querySelector('[role="status"]')?.textContent).toBe(`Your site address ${assigned} is being activated. This usually takes a few minutes; the publication finishes on its own.`);
});

const validationFailure = { id: 'failed', status: 'failed', failure: { code: 'rendering_publication_validation_failed', stage: 'building' },
  error: 'Publication validation failed: Broken internal target: /kontakt/ (https://example.com/). Fix the link or create the intended route. Build log: Error: publication_validation_failed',
  seo_report: { checked_pages: 3, error_count: 2, warning_count: 0, warnings: [], errors: ['home', 'about'].map(page_id => ({ code: 'internal_target_missing', url: `https://example.com/${page_id === 'home' ? '' : `${page_id}/`}`,
    source: { file: 'index.html', line: 4, page_id }, message: 'Broken internal target: /kontakt/', remediation: 'Fix the link or create the intended route.' })) } };

it('lists validation problems in the Publish menu with links to the pages', async () => {
  stubApi({ latest: validationFailure });
  const container = await mount(menu()); await openMenu(container);
  const alert = container.querySelector('.pmenu__error [role="alert"]')!;
  expect(alert.textContent).toContain('The site was not published: one problem needs fixing first.');
  expect(alert.textContent).toContain('A link points to /kontakt/, but no published page has that address.');
  expect([...alert.querySelectorAll('a')].map(link => [link.textContent, link.getAttribute('href')])).toEqual([['/', '/app/sites/site/pages/home'], ['/about/', '/app/sites/site/pages/about']]);
  expect(alert.querySelector('details')?.open).toBe(false);
  expect(deployButton(container).textContent).toBe('Retry deploy');
});

it('puts the Overview error under the deploy controls, with links to the pages', async () => {
  stubApi({ latest: validationFailure });
  const container = await mount(createElement('div', { className: 'deploy-banner' }, createElement(DeployButton, { siteId: 'site' })));
  const details = container.querySelector('.deploy-control__details')!;
  expect(container.querySelector('.deploy-control__buttons')?.textContent).toBe('Rebuild…');
  expect(details.querySelector('[role="alert"]')?.textContent).toContain('A link points to /kontakt/');
  expect(details.querySelector('a')?.getAttribute('href')).toBe('/app/sites/site/pages/home');
});

it('explains a stopped background image preparation in plain language', async () => {
  stubApi({ plan: { verdict: 'ready_with_notes', blockers: [], estimate: null,
    notes: [{ code: 'media_preparation_stopped', message: 'Background image preparation stopped (media_build_process_exit_1); the publication prepares the remaining images itself, which takes longer.' }] } });
  const container = await mount(menu()); await openMenu(container);
  const plan = container.querySelector('.pmenu__plan')!;
  expect(plan.textContent).toContain('Image preparation in the background stopped, so this deploy prepares the remaining images itself.');
  expect(plan.querySelector('.pmenu__technical')?.textContent).toBe('Technical details: media_build_process_exit_1');
});
