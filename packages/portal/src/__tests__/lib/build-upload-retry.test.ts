// P37: a publication whose upload stops is retried without building. An engine that claimed with
// `upload_retry` keeps the validated output (direct-upload.mjs); the coordinator records it only after
// checking it against the frozen step, queues the step to upload it again, and deletes it once the upload
// succeeded or a newer publication of the Site version replaced it.
import { beforeEach, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath } from '../../lib/publishing/connections';
import { OrganizationBuildQueue, buildTasksPath, MAX_UPLOAD_RETRIES, uploadArtifactKey, type BuildTask } from '../../lib/builds/queue';
import { engineConfigurationPath, buildInputPath } from '../../lib/builds/state';
import { enginePath } from '../../lib/builds/cloudflare';
import { runnerRequest } from '../../lib/builds/runner-http';
import { uploadArtifactPointerPath, releaseReplacedUploadArtifact } from '../../lib/builds/upload-artifact';
import { failureRetry, retryPublicationUpload } from '../../lib/publishing/upload-retry';
import { refreshBuildFailure } from '../../lib/builds/failure-status';
import { uploadRecovery, withUploadRecovery } from '../../lib/builds/public-progress';
import { encodeSource, encodeArtifact, sha256, outputDigest, BUILD_PROTOCOL, BUILD_RUNTIME } from '../../lib/builds/contract.mjs';
import { DIRECT_RECEIPT, uploadArtifactIndex } from '../../lib/builds/direct-upload.mjs';

const storage = vi.hoisted(() => ({ objects: new Map<string, Buffer>(), removed: [] as string[][], grants: vi.fn(async (key: string, write = false) => `https://storage.invalid/${key}?write=${write}`) }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (_org: string, fn: any) => fn({ account: 'a'.repeat(32),
  read: async (key: string) => { const bytes = storage.objects.get(key); if (!bytes) throw Error('missing'); return bytes; },
  head: async (key: string) => { const bytes = storage.objects.get(key); if (!bytes) throw Error('missing'); return { bytes: bytes.length }; },
  stream: async function* (key: string) { const bytes = storage.objects.get(key); if (!bytes) throw Error('missing'); yield bytes; },
  remove: async (keys: string[]) => { storage.removed.push(keys); for (const key of keys) storage.objects.delete(key); return { deleted: keys, failed: [], requests: 1, method: 'batch' }; },
  grant: storage.grants }) }));
vi.mock('../../lib/publishing/r2-build-credentials', () => ({ customerBuildMediaAccess: vi.fn() }));
vi.mock('../../lib/rate-limit', () => ({ rateLimit: () => ({ allowed: true, remaining: 1, resetAt: 0 }) }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => vi.fn(async () => ({ status: 'queued' })) }));
vi.mock('../../lib/deploy/queue', () => ({ getDeployQueue: () => ({ enqueue: vi.fn(async () => {}) }) }));
vi.mock('../../lib/api-auth', async original => ({ ...await original<typeof import('../../lib/api-auth')>(),
  requireApiKey: async (request: Request) => ({ ok: true, value: { orgId: 'org', siteId: 'site', permission: 'read', request } }) }));
import { GET as listDeploys } from '../../pages/api/v1/sites/[siteId]/deploys/index';

const runnerToken = 'r'.repeat(43), org = 'org', revision = 'engine-1', publicationId = 'b'.repeat(64);
const identity = { org_id: org, site_id: 'site', version_id: 'main', job_id: 'job', publication_id: publicationId, commit: 'c'.repeat(40), branch: 'main', protocol: BUILD_PROTOCOL, node_version: BUILD_RUNTIME, source_sha256: '' };
const request = (action: string, token = runnerToken, data = {}) => runnerRequest(new Request('https://app.example.invalid/api/builds/runner/org/' + action,
  { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, ...data }) }), org, action);
const capable = { protocol: 1, render_cache: true, render_checkpoint: true, upload_retry: true };
const legacy = { protocol: 1, render_cache: true, render_checkpoint: true };
const taskOf = (key: string) => getStore().getDoc<BuildTask>(`${buildTasksPath(org)}/${key}`) as Promise<BuildTask>;
const claim = async (body: Record<string, unknown> = capable) => (await request('claim', runnerToken, body)).json();

const marker = Buffer.from(JSON.stringify({ id: publicationId, routes: ['/'] }));
const files = { 'index.html': { sha256: sha256('<h1>Home</h1>'), size: 13 }, '.well-known/typeroll/publication.json': { sha256: sha256(marker), size: marker.length } };
const reused = { files: {}, manifest: {} };
const validation = (overrides = {}) => ({ version: 1, publication_id: publicationId, source_sha256: 'd'.repeat(64), configuration_sha256: 'e'.repeat(64),
  artifact_tree_sha256: outputDigest(files), checked_pages: 1, passed: true, error_count: 0, warning_count: 0, errors: [], warnings: [], ...overrides });

async function prepare() {
  const source = encodeSource({ 'publication.json': JSON.stringify({ publication_id: publicationId }) });
  const frozen = { ...identity, source_sha256: sha256(source) };
  const queued = await new OrganizationBuildQueue().enqueue(frozen, revision);
  storage.objects.set('builds/org/sources/source.json', source);
  await getStore().setDoc(buildInputPath(org, queued.key), { validation_source_sha256: 'd'.repeat(64), validation_configuration_sha256: 'e'.repeat(64), source_key: 'builds/org/sources/source.json', kind: 'publication', storage_account_id: 'a'.repeat(32) });
  await getStore().setDoc(engineConfigurationPath(org), { revision, status: 'ready', account_id: 'a'.repeat(32), installation_id: 'installation', token_hash: sha256(runnerToken) });
  await getStore().setDoc(paths.deploy(org, 'site', 'job'), { status: 'running', version_id: 'main', environment: 'production', started_at: '2026-12-16T04:00:00.000Z',
    git_publication: { publication_id: frozen.publication_id, commit: frozen.commit, build_task_key: queued.key } });
  return { frozen, key: queued.key };
}

/** What a capable engine stores before its upload: two parts and the index that binds them. */
async function keepArtifact(frozen: typeof identity, key: string, lease: string, token: string, overrides: { validation?: object; partBytes?: number } = {}) {
  const parts = [{ names: ['index.html'], sha256: '1'.repeat(64), bytes: 100 }, { names: ['.well-known/typeroll/publication.json'], sha256: '2'.repeat(64), bytes: 200 }];
  const index = Buffer.from(JSON.stringify(uploadArtifactIndex({ identity: frozen, description: { files, controls: {} }, reused, validation: { ...validation(), ...overrides.validation }, marker, parts })));
  for (const [i, part] of parts.entries()) {
    const grant = await (await request('upload-artifact', token, { key, lease_id: lease, object: 'part', index: i })).json();
    expect(grant.url).toContain(`builds/org/tasks/${key}/${lease}/upload/part-${i}.bin`);
    storage.objects.set(uploadArtifactKey(org, key, lease, `part-${i}.bin`), Buffer.alloc(i === 1 && overrides.partBytes ? overrides.partBytes : part.bytes));
  }
  await request('upload-artifact', token, { key, lease_id: lease, object: 'index' });
  storage.objects.set(uploadArtifactKey(org, key, lease, 'index.json'), index);
  return request('upload-checkpoint', token, { key, lease_id: lease, mode: 'artifact', index_sha256: sha256(index), parts: parts.length });
}

/** The receipt artifact a finished (re)upload hands over. */
function receiptArtifact(frozen: typeof identity) {
  const receipt = { format: 1, target: { account: 'a'.repeat(32), project: 'site-project' }, files, controls: {},
    manifest: { '/index.html': '3'.repeat(32), '/.well-known/typeroll/publication.json': '4'.repeat(32) } };
  return encodeArtifact(frozen, { [DIRECT_RECEIPT]: Buffer.from(JSON.stringify(receipt)), '.well-known/typeroll/publication.json': marker });
}
async function completeWith(frozen: typeof identity, key: string, lease: string, token: string) {
  const artifact = receiptArtifact(frozen);
  storage.objects.set(`builds/org/tasks/${key}/${lease}/artifact.json`, artifact);
  return request('complete', token, { key, lease_id: lease, sha256: sha256(artifact), seo_report: validation() });
}

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); storage.objects.clear(); storage.removed.length = 0; storage.grants.mockClear();
  await getStore().setDoc(connectionPath(org, 'cloudflare'), { status: 'connected', cloudflare: { account_id: 'a'.repeat(32) } });
  await getStore().setDoc(connectionPath(org, 'github'), { status: 'connected', github: { installation_id: 'installation' } });
  await getStore().setDoc(enginePath(org), { revision: 'public-revision', enabled: false, state: 'qualification_required' });
});

it('an engine without upload_retry works as before: no artifact is kept and a failed upload builds again', async () => {
  const { key } = await prepare();
  const first = await claim(legacy);
  expect(first.upload_retry_supported).toBeUndefined();
  expect(first.upload_retry).toBeUndefined();
  const refused = await request('upload-artifact', first.token, { key, lease_id: first.lease_id, object: 'index' });
  expect(refused.status).toBe(409);
  await request('fail', first.token, { key, lease_id: first.lease_id, code: 'artifact_upload_failed', stage: 'artifact' });
  // The existing hand-over retry: the same frozen step builds once more.
  expect(await taskOf(key)).toMatchObject({ status: 'queued', artifact_upload_retried: true });
  expect((await taskOf(key)).upload_retry_pending).toBeUndefined();
});

it('keeps the checked artifact, retries a stopped upload without building, and deletes the artifact when the upload succeeds', async () => {
  const { frozen, key } = await prepare();
  const first = await claim();
  expect(first.direct_upload).toBe(true);
  expect(first.upload_retry_supported).toBe(true);
  expect(first.upload_retry).toBeUndefined();
  expect(await (await keepArtifact(frozen, key, first.lease_id, first.token)).json()).toEqual({ ok: true, retained: true });
  const kept = await taskOf(key);
  expect(kept.upload_artifact).toMatchObject({ lease: first.lease_id, parts: 2, files: 2, bytes: 300, tree_sha256: outputDigest(files), uploaded: {} });
  expect(kept.seo_report).toMatchObject({ passed: true, artifact_tree_sha256: outputDigest(files) });
  expect(await getStore().getDoc(uploadArtifactPointerPath(frozen))).toMatchObject({ key, lease: first.lease_id });
  // A kept artifact is never replaced by its own step.
  expect((await request('upload-artifact', first.token, { key, lease_id: first.lease_id, object: 'part', index: 0 })).status).toBe(409);
  // The first upload run finished before the uploader stopped.
  await request('upload-artifact', first.token, { key, lease_id: first.lease_id, object: 'manifest', index: 0 });
  expect((await request('upload-checkpoint', first.token, { key, lease_id: first.lease_id, mode: 'part', index: 0, manifest_sha256: '5'.repeat(64) })).status).toBe(200);
  expect((await request('fail', first.token, { key, lease_id: first.lease_id, code: 'build_process_exit_1', stage: 'artifact' })).status).toBe(200);
  const queued = await taskOf(key);
  expect(queued).toMatchObject({ status: 'queued', upload_retry_pending: true, upload_retries: 1, error_code: 'artifact_build_process_exit_1' });
  expect(queued.artifact_upload_retried).toBeUndefined();
  expect(uploadRecovery(queued)).toMatchObject({ kept: true, uploading_again: true, upload_retries: 1, uploaded_parts: 1 });

  // The retry claim gets the recorded digests and reads each object through a fresh grant.
  const second = await claim();
  expect(second.upload_retry).toEqual({ index_sha256: kept.upload_artifact!.index_sha256, tree_sha256: outputDigest(files), parts: ['1'.repeat(64), '2'.repeat(64)], uploaded: { 0: '5'.repeat(64) } });
  const read = await (await request('upload-artifact', second.token, { key, lease_id: second.lease_id, object: 'part', index: 1, read: true })).json();
  expect(read.url).toContain(`builds/org/tasks/${key}/${first.lease_id}/upload/part-1.bin?write=false`);
  const manifest = await (await request('upload-artifact', second.token, { key, lease_id: second.lease_id, object: 'manifest', index: 0, read: true })).json();
  expect(manifest.url).toContain(`/${first.lease_id}/upload/manifest-0.json?write=false`);
  expect((await request('upload-artifact', second.token, { key, lease_id: second.lease_id, object: 'manifest', index: 1, read: true })).status).toBe(409);
  // The retry run records its own finished run, then completes with exactly the approved tree.
  await request('upload-checkpoint', second.token, { key, lease_id: second.lease_id, mode: 'part', index: 1, manifest_sha256: '6'.repeat(64) });
  storage.objects.set(uploadArtifactKey(org, key, second.lease_id, 'manifest-1.json'), Buffer.from('{}'));
  expect((await completeWith(frozen, key, second.lease_id, second.token)).status).toBe(200);
  const done = await taskOf(key);
  expect(done.status).toBe('completed');
  expect(done.upload_artifact).toBeNull();
  expect(storage.removed.flat().sort()).toEqual([
    uploadArtifactKey(org, key, first.lease_id, 'index.json'), uploadArtifactKey(org, key, first.lease_id, 'manifest-0.json'),
    uploadArtifactKey(org, key, first.lease_id, 'part-0.bin'), uploadArtifactKey(org, key, first.lease_id, 'part-1.bin'),
    uploadArtifactKey(org, key, second.lease_id, 'manifest-1.json')].sort());
  expect(await getStore().getDoc(uploadArtifactPointerPath(frozen))).toBeNull();
});

it('refuses an artifact that does not match the frozen step or is incomplete, and never retries without one', async () => {
  const { frozen, key } = await prepare();
  const first = await claim();
  // Validation of other frozen source.
  const other = await keepArtifact(frozen, key, first.lease_id, first.token, { validation: { source_sha256: '0'.repeat(64) } });
  expect(other.status).toBe(409);
  expect(await other.json()).toMatchObject({ code: 'upload_artifact_mismatch' });
  // A part that storage does not hold whole.
  const short = await keepArtifact(frozen, key, first.lease_id, first.token, { partBytes: 10 });
  expect(short.status).toBe(409);
  expect((await taskOf(key)).upload_artifact).toBeUndefined();
  // A failed upload without a kept artifact builds again, as before.
  await request('fail', first.token, { key, lease_id: first.lease_id, code: 'artifact_upload_failed', stage: 'artifact' });
  expect(await taskOf(key)).toMatchObject({ status: 'queued', artifact_upload_retried: true });
  expect((await taskOf(key)).upload_retry_pending).toBeUndefined();
});

it('a run that ended during the upload is queued to upload again; refusals and the retry limit fail the step', async () => {
  const { frozen, key } = await prepare();
  const first = await claim();
  await keepArtifact(frozen, key, first.lease_id, first.token);
  // The provider stopped the run: its lease expires.
  await getStore().updateDoc(`${buildTasksPath(org)}/${key}`, { lease_until: Date.now() - 1 });
  const second = await claim();
  expect(second.upload_retry).toBeDefined();
  expect(await taskOf(key)).toMatchObject({ status: 'running', upload_retry_pending: true, upload_retries: 1 });
  // A refused artifact is never retried.
  await request('fail', second.token, { key, lease_id: second.lease_id, code: 'upload_artifact_mismatch', stage: 'artifact' });
  expect(await taskOf(key)).toMatchObject({ status: 'failed', error_code: 'artifact_upload_artifact_mismatch' });
  expect(failureRetry('job', 'artifact_upload_artifact_mismatch', await taskOf(key))).toBeUndefined();
});

it('stops automatic upload retries at the limit, within the attempt limit', async () => {
  expect(await prepareRetried()).toBe(MAX_UPLOAD_RETRIES);
});

/** Retryable failures stop after MAX_UPLOAD_RETRIES; the failure then names the explicit retry. */
async function prepareRetried() {
  const { frozen, key } = await prepare();
  let run = await claim();
  await keepArtifact(frozen, key, run.lease_id, run.token);
  for (let i = 0; i < MAX_UPLOAD_RETRIES; i++) {
    await request('fail', run.token, { key, lease_id: run.lease_id, code: 'transfer_timeout', stage: 'artifact' });
    expect((await taskOf(key)).status).toBe('queued');
    run = await claim();
  }
  await request('fail', run.token, { key, lease_id: run.lease_id, code: 'transfer_timeout', stage: 'artifact' });
  const failed = await taskOf(key);
  expect(failed).toMatchObject({ status: 'failed', error_code: 'artifact_transfer_timeout' });
  expect(failureRetry('job', failed.error_code!, failed)).toEqual({ without_build: true, action: 'retry_publication_upload', rest: 'POST /api/v1/sites/{site_id}/deploy',
    body: { retry_upload_job_id: 'job' }, scope: 'upload' });
  return failed.upload_retries;
}

it('job.failure names the upload retry, and retry_publication_upload queues the same step to upload again', async () => {
  await prepareRetried();
  const key = (await getStore().getDoc<any>(paths.deploy(org, 'site', 'job')))!.git_publication.build_task_key;
  // The status read marks the job failed with the retry it can take.
  const job = await refreshBuildFailure(org, 'site', { ...(await getStore().getDoc<any>(paths.deploy(org, 'site', 'job'))), id: 'job' });
  expect(job.status).toBe('failed');
  expect(job.failure?.retry).toMatchObject({ without_build: true, action: 'retry_publication_upload', scope: 'upload', body: { retry_upload_job_id: 'job' } });
  // A job list (GET /api/sites/{site}/deploy) carries the kept site's part count before the job is polled.
  expect((await withUploadRecovery(org, 'site', job)).upload_recovery).toMatchObject({ kept: true, parts: 2, uploading_again: false });
  expect((await withUploadRecovery(org, 'site', { ...job, failure: { stage: 'building', code: 'other' } })).upload_recovery).toBeUndefined();
  // So does the public deploy list (GET /api/v1/sites/{site}/deploys, MCP list_deploys); every other field is unchanged.
  const listed = await (await listDeploys({ request: new Request('https://app.example.invalid/api/v1/sites/site/deploys?full=true'), params: { siteId: 'site' } } as any)).json();
  expect(listed.jobs).toHaveLength(1);
  // Without full=true the job is a summary: the same job without its lists of findings.
  const summary = (await (await listDeploys({ request: new Request('https://app.example.invalid/api/v1/sites/site/deploys'), params: { siteId: 'site' } } as any)).json()).jobs[0];
  expect(summary.upload_recovery).toMatchObject({ kept: true, parts: 2 });
  expect(summary.seo_report).not.toHaveProperty('errors');
  expect(listed.jobs[0]).toEqual({ ...job, upload_recovery: expect.objectContaining({ kept: true, parts: 2, uploaded_parts: expect.any(Number), uploading_again: false }) });

  const result = await retryPublicationUpload(org, 'site', 'job', 'main');
  expect(result).toMatchObject({ job_id: 'job', upload_only: true, publication_id: publicationId, parts: 2 });
  const task = await taskOf(key);
  expect(task).toMatchObject({ status: 'queued', attempt: 0, upload_retry_pending: true, upload_retries: 0, error_code: null });
  const running = await getStore().getDoc<any>(paths.deploy(org, 'site', 'job'));
  expect(running).toMatchObject({ status: 'running', phase: 'retrying the upload of the built site', failure: null, continuation: { reason: 'retry_publication_upload' } });
  expect(running.upload_retry.failure.retry.action).toBe('retry_publication_upload');
  expect(await retryPublicationUpload(org, 'site', 'job', 'main')).toEqual({ job_id: 'job', already_running: true });
  const next = await claim();
  expect(next.upload_retry.parts).toHaveLength(2);
});

it('an explicit retry is refused after a newer publication replaced the kept site, and the replaced artifact is deleted', async () => {
  await prepareRetried();
  const job = (await getStore().getDoc<any>(paths.deploy(org, 'site', 'job')))!;
  const key = job.git_publication.build_task_key;
  await getStore().updateDoc(paths.deploy(org, 'site', 'job'), { status: 'failed' });
  const lease = (await taskOf(key)).upload_artifact!.lease;
  // A newer publication of the same Site version queues its build.
  await releaseReplacedUploadArtifact(identity, 'f'.repeat(64));
  expect(storage.removed.flat()).toContain(uploadArtifactKey(org, key, lease, 'index.json'));
  expect((await taskOf(key)).upload_artifact).toBeNull();
  await expect(retryPublicationUpload(org, 'site', 'job', 'main')).rejects.toMatchObject({ code: 'upload_retry_unavailable' });
  expect(failureRetry('job', 'artifact_transfer_timeout', await taskOf(key))).toBeUndefined();
});

it('names verification-only recovery in job.failure.retry too', () => {
  expect(failureRetry('job', 'publication_observation_timeout', null)).toEqual({ without_build: true, action: 'retry_deploy_verification', rest: 'POST /api/v1/sites/{site_id}/deploy',
    body: { retry_verification_job_id: 'job' }, scope: 'verification' });
  expect(failureRetry('job', 'publication_validation_failed', null)).toBeUndefined();
});
