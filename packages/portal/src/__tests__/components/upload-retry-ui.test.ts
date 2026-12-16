// @vitest-environment happy-dom
// The portal's "Retry upload" (P37): shown for a failed publication whose job.failure.retry
// allows an upload without building, only to people who may publish; it calls the same retry as
// the API and MCP, shows the upload progress, and offers a normal publication when refused.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DeployButton } from '../../components/EditorStatus';
import DeployBanner from '../../components/DeployBanner';
import PublishMenu, { PAGE_STATUS_OPTIONS } from '../../components/PublishMenu';
import DeployHistory from '../../components/DeployHistory';
import { canRetryUpload, retryKind, uploadMismatch, uploadRecoveryText, uploadRetryRefusal, uploadedPartsText, DEPLOY_RETRY_EVENT, NO_PUBLISH_TEXT, UPLOAD_RETRY_PHASE } from '../../components/publicationRetry';

let root: Root;
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.useRealTimers(); });
async function mount(component: ReturnType<typeof createElement>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(component));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  return container;
}

const retry = { without_build: true as const, action: 'retry_publication_upload', rest: 'POST /api/v1/sites/{site_id}/deploy', body: { retry_upload_job_id: 'job-1' }, scope: 'upload' as const };
const failed = { id: 'job-1', status: 'failed', phase: 'failed', error: 'The build failed while uploading the built site: build storage did not accept the built site.',
  failure: { code: 'artifact_artifact_upload_failed', retry } };
const recovery = (uploading_again: boolean, uploaded_parts = 1) => ({ kept: true, parts: 3, files: 2400, uploaded_parts, uploading_again, upload_retries: 0,
  message: uploading_again ? 'The upload stopped, so the build engine uploads the same built site again without building it. Parts that already arrived are skipped. Keep waiting; the live site is unchanged.' : 'The built site is kept until its upload succeeds, so a stopped upload is retried without building.' });

const verificationFailed = { id: 'job-v', status: 'failed', phase: 'failed', error: 'Public verification timed out.', failure: { code: 'publication_observation_timeout' } };

interface Api { latest?: unknown; jobs?: unknown[]; canPublish?: boolean; post?: () => Response; poll?: () => unknown }
function stubApi(api: Api) {
  const posts: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('/deploys/')) return Response.json(api.poll?.() ?? api.latest);
    if (url.endsWith('/deploy') && init?.method === 'POST') { posts.push(JSON.parse(String(init.body))); return api.post?.() ?? Response.json({ job_id: 'job-1', upload_only: true }, { status: 202 }); }
    if (url.endsWith('/deploy')) return Response.json({ jobs: api.jobs ?? (api.latest ? [api.latest] : []), latest_job: api.latest ?? null, active_job: null, ...(api.canPublish === undefined ? {} : { can_publish: api.canPublish }) });
    if (url.endsWith('/changes-since-deploy')) return Response.json({ total: 0, changes: [], never_deployed: false, last_deployed_at: '2026-12-06T10:00:00Z' });
    if (url.endsWith('/publication-plan')) return Response.json({}, { status: 404 });
    return Response.json({ ready: true, required: [] });
  }));
  return posts;
}
const button = (container: HTMLElement, name: string) => [...container.querySelectorAll('button')].find(b => b.textContent === name) ?? null;
const text = (container: HTMLElement) => container.textContent ?? '';

it('reads job.failure.retry and the upload progress', () => {
  expect(canRetryUpload(failed as any)).toBe(true);
  expect(canRetryUpload({ ...failed, failure: { code: 'publication_observation_timeout', retry: { ...retry, action: 'retry_deploy_verification', scope: 'verification' } } } as any)).toBe(false);
  expect(canRetryUpload({ ...failed, status: 'running' } as any)).toBe(false);
  expect(canRetryUpload({ ...failed, failure: { code: 'artifact_artifact_upload_failed' } } as any)).toBe(false);
  expect(uploadMismatch({ status: 'failed', failure: { code: 'artifact_upload_artifact_mismatch' } } as any)).toBe(true);
  expect(uploadRecoveryText({ status: 'running', build_progress: { upload_recovery: recovery(false) } } as any)).toBeNull();
  expect(uploadRecoveryText({ status: 'running', build_progress: { upload_recovery: recovery(true, 2) } } as any)).toMatch(/uploads the same built site again.*2 of 3 parts uploaded\.$/);
  expect(uploadedPartsText({ status: 'failed', build_progress: { upload_recovery: recovery(false, 2) } } as any)).toBe('2 of 3 parts already arrived; the retry skips them.');
  // A job list entry carries it at the top level (GET /deploy), before the job is polled.
  expect(uploadedPartsText({ status: 'failed', upload_recovery: recovery(false, 2) } as any)).toBe('2 of 3 parts already arrived; the retry skips them.');
  expect(retryKind(failed as any)).toBe('upload');
  expect(retryKind(verificationFailed as any)).toBe('verification');
  expect(retryKind({ status: 'failed', failure: { code: 'build_failed' } } as any)).toBeNull();
  expect(uploadRetryRefusal('upload_retry_engine_changed', undefined)).toMatch(/build engine changed.*Publish again/);
  expect(uploadRetryRefusal('upload_retry_unavailable', 'Server text. Publish again.')).toBe('Server text. Publish again.');
  expect(uploadRetryRefusal(undefined, undefined)).toMatch(/Publish again/);
});

it('offers Retry upload to a person who may publish and uploads the same job again', async () => {
  let polled = false;
  const posts = stubApi({ latest: failed, canPublish: true, poll: () => { polled = true; return { id: 'job-1', status: 'running', phase: UPLOAD_RETRY_PHASE, build_progress: { status: 'running', attempt: 1, step: 'artifact', completed: 0, total: 0, upload_recovery: recovery(true) } }; } });
  const container = await mount(createElement(DeployBanner, { siteId: 'site', pendingPages: 0, pendingPartials: 0, totalPending: 0, lastDeployedAt: '2026-12-01T10:00:00Z' }));
  expect(text(container)).toContain('Publication needs attention — the site was built, but its upload stopped.');
  expect(text(container)).toContain('Retry the upload to send the same built site again, without rebuilding.');
  const retryButton = button(container, 'Retry upload')!;
  expect(retryButton).not.toBeNull();
  await act(async () => retryButton.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(posts).toEqual([{ retry_upload_job_id: 'job-1' }]);
  expect(polled).toBe(true);
  expect(button(container, 'Retry upload')).toBeNull();
  expect(text(container)).toContain('Publication in progress — uploading the built site again.');
  expect(container.querySelector('[role="status"]')?.textContent).toMatch(/uploads the same built site again without building it.*1 of 3 parts uploaded\./);
});

it('hides Retry upload from a person without publish and from an older server', async () => {
  stubApi({ latest: failed, canPublish: false });
  let container = await mount(createElement(DeployButton, { siteId: 'site' }));
  expect(button(container, 'Retry upload')).toBeNull();
  await act(async () => root.unmount()); document.body.innerHTML = '';
  stubApi({ latest: failed });
  container = await mount(createElement(DeployButton, { siteId: 'site' }));
  expect(button(container, 'Retry upload')).toBeNull();
});

for (const [code, error, expected] of [
  ['upload_retry_engine_changed', 'The build engine changed since this upload, so the kept site cannot be uploaded by it. Publish again.', /build engine changed/],
  ['upload_retry_unavailable', 'This publication cannot retry its upload without building: a newer publication of this version replaced it. Publish again.', /newer publication/],
] as const) it(`says why a retry was refused (${code}) and offers a normal publication`, async () => {
  stubApi({ latest: failed, canPublish: true, post: () => Response.json({ error, code }, { status: 409 }) });
  const container = await mount(createElement(DeployButton, { siteId: 'site' }));
  await act(async () => button(container, 'Retry upload')!.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const alert = container.querySelector('[role="alert"]')!;
  expect(alert.textContent).toMatch(expected);
  expect(button(container, 'Retry upload')).toBeNull();
  expect(button(container, 'Publish again')).not.toBeNull();
  // One action: the deploy button does not repeat it.
  expect(button(container, 'Rebuild…')).toBeNull();
  expect(text(container)).not.toContain('Retry the upload to send the same built site again');
});

it('explains a kept site that did not match and offers a normal publication', async () => {
  stubApi({ latest: { id: 'job-2', status: 'failed', error: 'upload_artifact_mismatch', failure: { code: 'artifact_upload_artifact_mismatch' } }, canPublish: true });
  const container = await mount(createElement(DeployButton, { siteId: 'site' }));
  expect(button(container, 'Retry upload')).toBeNull();
  expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/did not match what was checked, so nothing was uploaded\. Publish again/);
  expect(button(container, 'Rebuild…')).not.toBeNull();
});

it('offers the same retry in the editor Publish menu, only with publish', async () => {
  const menu = () => createElement(PublishMenu, { siteId: 'site', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() });
  const posts = stubApi({ latest: failed, canPublish: true, poll: () => ({ id: 'job-1', status: 'running', phase: UPLOAD_RETRY_PHASE }) });
  let container = await mount(menu());
  await act(async () => (container.querySelector('.pmenu__trigger') as HTMLButtonElement).click());
  expect(text(container)).toContain('Retry the upload to send the same built site again');
  await act(async () => button(container, 'Retry upload')!.click());
  expect(posts).toEqual([{ retry_upload_job_id: 'job-1' }]);
  await act(async () => root.unmount()); document.body.innerHTML = '';
  stubApi({ latest: failed, canPublish: false });
  container = await mount(menu());
  await act(async () => (container.querySelector('.pmenu__trigger') as HTMLButtonElement).click());
  expect(button(container, 'Retry upload')).toBeNull();
});

it('hides the deploy controls from a person who may not publish and says why', async () => {
  stubApi({ latest: { id: 'done', status: 'succeeded' }, canPublish: false });
  const container = await mount(createElement(DeployButton, { siteId: 'site' }));
  expect(container.querySelectorAll('button')).toHaveLength(0);
  expect(text(container)).toContain(NO_PUBLISH_TEXT);
});

it('shows the part count from the job list on first load', async () => {
  stubApi({ latest: { ...failed, upload_recovery: recovery(false, 2) }, canPublish: true });
  const container = await mount(createElement(DeployButton, { siteId: 'site' }));
  expect(text(container)).toContain('2 of 3 parts already arrived; the retry skips them.');
});

it('offers Retry verification in the editor Publish menu and hides its deploy button without publish', async () => {
  const menu = () => createElement(PublishMenu, { siteId: 'site', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() });
  const posts = stubApi({ latest: verificationFailed, canPublish: true, poll: () => ({ id: 'job-v', status: 'running', phase: 'retrying public verification' }) });
  let container = await mount(menu());
  await act(async () => (container.querySelector('.pmenu__trigger') as HTMLButtonElement).click());
  expect(text(container)).toContain('The files have been published, but the final checks have not passed.');
  await act(async () => button(container, 'Retry verification')!.click());
  expect(posts).toEqual([{ retry_verification_job_id: 'job-v' }]);
  await act(async () => root.unmount()); document.body.innerHTML = '';
  stubApi({ latest: verificationFailed, canPublish: false });
  container = await mount(menu());
  await act(async () => (container.querySelector('.pmenu__trigger') as HTMLButtonElement).click());
  expect(button(container, 'Retry verification')).toBeNull();
  expect(container.querySelector('.pmenu__deploy-footer .pmenu__btn--primary')).toBeNull();
  expect(text(container)).toContain(NO_PUBLISH_TEXT);
});

it('the editor Publish menu leaves one action after a refused retry', async () => {
  stubApi({ latest: failed, canPublish: true, post: () => Response.json({ error: 'A newer publication of this version exists. Publish again.', code: 'upload_retry_unavailable' }, { status: 409 }) });
  const container = await mount(createElement(PublishMenu, { siteId: 'site', pubStatus: 'published', statusOptions: PAGE_STATUS_OPTIONS, hasUnsaved: false, onSave: vi.fn(), onDiscard: vi.fn(), onStatusChange: vi.fn() }));
  await act(async () => (container.querySelector('.pmenu__trigger') as HTMLButtonElement).click());
  await act(async () => button(container, 'Retry upload')!.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(text(container)).toContain('A newer publication of this version exists. Publish again.');
  expect(button(container, 'Retry upload')).toBeNull();
  expect(container.querySelector('.pmenu__deploy-footer .pmenu__btn--primary')?.textContent).toBe('Publish again');
});

describe('Recent deploys', () => {
  const older = { ...failed, id: 'job-0', started_at: '2026-12-01T09:00:00Z' };
  const latest = { ...failed, started_at: '2026-12-01T10:00:00Z', upload_recovery: recovery(false, 1) };
  it('offers the retry on the latest publication only, to people who may publish, and hands the job to the deploy button', async () => {
    const posts = stubApi({ latest, jobs: [latest, older], canPublish: true });
    const followed: unknown[] = [];
    const follow = (event: Event) => followed.push((event as CustomEvent).detail);
    window.addEventListener(DEPLOY_RETRY_EVENT, follow);
    try {
      const container = await mount(createElement(DeployHistory, { siteId: 'site' }));
      const rows = container.querySelectorAll('.dh__row');
      expect(rows).toHaveLength(2);
      expect(button(rows[0] as HTMLElement, 'Retry upload')).not.toBeNull();
      expect(button(rows[1] as HTMLElement, 'Retry upload')).toBeNull();
      expect(rows[0].textContent).toContain('1 of 3 parts already arrived; the retry skips them.');
      await act(async () => button(rows[0] as HTMLElement, 'Retry upload')!.click());
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(posts).toEqual([{ retry_upload_job_id: 'job-1' }]);
      expect(followed).toEqual([{ id: 'job-1', phase: UPLOAD_RETRY_PHASE }]);
    } finally { window.removeEventListener(DEPLOY_RETRY_EVENT, follow); }
  });

  it('offers Retry verification for a verification failure and nothing without publish', async () => {
    stubApi({ latest: verificationFailed, jobs: [verificationFailed], canPublish: true });
    let container = await mount(createElement(DeployHistory, { siteId: 'site' }));
    expect(button(container, 'Retry verification')).not.toBeNull();
    await act(async () => root.unmount()); document.body.innerHTML = '';
    stubApi({ latest, jobs: [latest], canPublish: false });
    container = await mount(createElement(DeployHistory, { siteId: 'site' }));
    expect(button(container, 'Retry upload')).toBeNull();
  });

  it('says why a retry was refused', async () => {
    stubApi({ latest, jobs: [latest], canPublish: true, post: () => Response.json({ error: 'The build engine changed since this upload, so the kept site cannot be uploaded by it. Publish again.', code: 'upload_retry_engine_changed' }, { status: 409 }) });
    const container = await mount(createElement(DeployHistory, { siteId: 'site' }));
    await act(async () => button(container, 'Retry upload')!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/build engine changed/);
    expect(button(container, 'Retry upload')).toBeNull();
  });
});

it('the deploy button follows a retry started in Recent deploys', async () => {
  let polled = 0;
  stubApi({ latest: failed, canPublish: true, poll: () => { polled++; return { id: 'job-1', status: 'running', phase: UPLOAD_RETRY_PHASE }; } });
  const container = await mount(createElement(DeployButton, { siteId: 'site' }));
  await act(async () => { window.dispatchEvent(new CustomEvent(DEPLOY_RETRY_EVENT, { detail: { id: 'job-1', phase: UPLOAD_RETRY_PHASE } })); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(polled).toBeGreaterThan(0);
  expect(button(container, 'Retry upload')).toBeNull();
  expect(button(container, 'retrying the upload of the built site…')?.disabled).toBe(true);
});
