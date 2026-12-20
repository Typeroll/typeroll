import { beforeEach, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath } from '../../lib/publishing/connections';
import { OrganizationBuildQueue, buildTasksPath } from '../../lib/builds/queue';
import { engineConfigurationPath, buildInputPath, renderCachePath, assetCachePath } from '../../lib/builds/state';
import { enginePath } from '../../lib/builds/cloudflare';
import { runnerRequest } from '../../lib/builds/runner-http';
import { encodeSource, encodeArtifact, sha256, outputDigest, BUILD_PROTOCOL, BUILD_RUNTIME } from '../../lib/builds/contract.mjs';
import { freezeBuildMedia } from '../../lib/builds/media-source';
import { siteHostingGroup } from '../../lib/publishing/hosting-groups';
import { qualificationFiles } from '../../lib/builds/qualification';
import { CLOUDFLARE_ENGINE_SOURCE } from '../../lib/builds/setup';
const storage = vi.hoisted(() => ({ objects: new Map<string, Buffer>(), grants: vi.fn(async (key: string, write = false) => `https://storage.invalid/${key}?write=${write}`) }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (_org: string, fn: any) => fn({ account: 'a'.repeat(32), read: async (key: string) => { const bytes = storage.objects.get(key); if (!bytes) throw Error('missing'); return bytes; },
  // Small chunks exercise the incremental artifact reader across file boundaries.
  stream: async function* (key: string) { const bytes = storage.objects.get(key); if (!bytes) throw Error('missing'); for (let at = 0; at < bytes.length; at += 7) yield bytes.subarray(at, at + 7); }, grant: storage.grants,
  copy: async (from: string, to: string) => { const bytes = storage.objects.get(from); if (!bytes) throw Error('missing'); storage.objects.set(to, bytes); },
  remove: async (keys: string[]) => { for (const key of keys) storage.objects.delete(key); return { deleted: keys, failed: [] }; } }) }));
vi.mock('../../lib/publishing/r2-build-credentials', () => ({ customerBuildMediaAccess: vi.fn() }));
// Every test here claims; the per-organization claim limit is not what this file tests.
vi.mock('../../lib/rate-limit', () => ({ rateLimit: () => ({ allowed: true, remaining: 1, resetAt: 0 }) }));
const assetGrant = vi.hoisted(() => vi.fn(async () => ({ jwt: 'synthetic-asset-grant' })) );
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => assetGrant }));
const enqueuePublication = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../lib/deploy/queue', () => ({ getDeployQueue: () => ({ enqueue: enqueuePublication }) }));
const runnerToken = 'r'.repeat(43), org = 'org', revision = 'engine-1';
const identity = { org_id: org, site_id: 'site', version_id: 'main', job_id: 'job', publication_id: 'b'.repeat(64), commit: 'c'.repeat(40), branch: 'main', protocol: BUILD_PROTOCOL, node_version: BUILD_RUNTIME, source_sha256: '' };
const request = (action: string, token = runnerToken, data = {}, organization = org) => runnerRequest(new Request('https://app.example.invalid/api/builds/runner/org/' + action, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, ...data }) }), organization, action);
function validSeoReport(files: Record<string, Buffer>) {
  return { version: 1, publication_id: identity.publication_id, source_sha256: 'd'.repeat(64), configuration_sha256: 'e'.repeat(64),
    artifact_tree_sha256: outputDigest(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, { sha256: sha256(value), size: value.length }]))),
    checked_pages: 1, passed: true, error_count: 0, warning_count: 0, errors: [], warnings: [] };
}
async function prepare(kind = 'publication', mediaTotal = 0) {
  const source = encodeSource({ 'publication.json': JSON.stringify({ publication_id: identity.publication_id }) });
  const frozen = { ...identity, ...(kind === 'media_preparation' ? { job_id: 'media-request' } : {}), source_sha256: sha256(source) };
  const queued = await new OrganizationBuildQueue().enqueue(frozen, revision, mediaTotal);
  storage.objects.set('builds/org/sources/source.json', source);
  await getStore().setDoc(buildInputPath(org, queued.key), { validation_source_sha256: 'd'.repeat(64), validation_configuration_sha256: 'e'.repeat(64), source_key: 'builds/org/sources/source.json', kind, storage_account_id: 'a'.repeat(32) });
  await getStore().setDoc(engineConfigurationPath(org), { revision, status: kind === 'qualification' ? 'qualifying' : 'ready', account_id: 'a'.repeat(32), installation_id: 'installation', token_hash: sha256(runnerToken), qualification_key: queued.key });
  await getStore().setDoc(paths.deploy(org, 'site', 'job'), { status: 'running', version_id: 'main' });
  return { frozen, key: queued.key };
}
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); storage.objects.clear(); storage.grants.mockClear(); enqueuePublication.mockReset();
  await getStore().setDoc(connectionPath(org, 'cloudflare'), { status: 'connected', cloudflare: { account_id: 'a'.repeat(32) } });
  await getStore().setDoc(connectionPath(org, 'github'), { status: 'connected', github: { installation_id: 'installation' } });
  await getStore().setDoc(enginePath(org), { revision: 'public-revision', enabled: false, state: 'qualification_required' });
});
it('publishes a cache pointer and measured render report only after exact artifact completion', async () => {
  const { frozen, key } = await prepare();
  await getStore().updateDoc(paths.deploy(org, 'site', 'job'), { environment: 'production', git_publication: { publication_id: frozen.publication_id, commit: frozen.commit, build_task_key: key } });
  const claim = await (await request('claim', runnerToken, { protocol: 1, render_cache: true })).json();
  expect(claim.render_cache_supported).toBe(true);
  expect(claim.render_cache).toBeUndefined();
  const attempt = { key, lease_id: claim.lease_id };
  expect((await request('render-cache-upload', runnerToken, attempt)).status).toBe(409);
  expect((await request('render-cache-upload', claim.token, attempt)).status).toBe(200);
  expect(storage.grants).toHaveBeenLastCalledWith(`builds/org/tasks/${key}/${claim.lease_id}/render-cache.json`, true);
  expect(await getStore().getDoc(renderCachePath(frozen))).toBeNull();
  const files = Object.fromEntries(Object.entries(qualificationFiles(identity.publication_id)).map(([name, value]) => [name, Buffer.from(value)]));
  const artifact = encodeArtifact(frozen, files);
  const report = { format: 1, mode: 'partial', rendered: 1, reused: 49, total: 50, removed: 0, reason: 'unchanged_routes_reused' };
  const performance = { format: 1, source: 'runner', phases: { media: 1200, rendering: 5000 } };
  const complete = { ...attempt, seo_report: validSeoReport(files), sha256: sha256(artifact), render_report: { ...report, secret: 'excluded' }, build_report: { ...performance, secret: 'excluded' }, render_cache_sha256: 'd'.repeat(64) };
  expect((await request('complete', claim.token, complete)).status).not.toBe(200);
  expect(await getStore().getDoc(renderCachePath(frozen))).toBeNull();
  expect(enqueuePublication).not.toHaveBeenCalled();
  storage.objects.set(`builds/org/tasks/${key}/${claim.lease_id}/artifact.json`, artifact);
  storage.objects.set(`builds/org/tasks/${key}/${claim.lease_id}/render-cache.json`, Buffer.from('cache'));
  expect((await request('complete', claim.token, complete)).status).toBe(200);
  expect(enqueuePublication).not.toHaveBeenCalled();
  const { workPath } = await import('../../lib/scheduling/index');
  expect(await getStore().getDoc(workPath(paths.deploy('org', 'site', 'job'), 'publication'))).toMatchObject({ payload: { token: `result:${key}` } });
  expect(await getStore().getDoc(renderCachePath(frozen))).toMatchObject({ key, lease: claim.lease_id, sha256: 'd'.repeat(64), site_id: 'site', kept: true });
  expect(storage.objects.get(`builds/org/render-caches/${renderCachePath(frozen).split('/').pop()}/${'d'.repeat(64)}.json`)?.toString()).toBe('cache');
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ render_report: report });
  expect((await getStore().getDoc<any>(`${buildTasksPath(org)}/${key}`)).build_report).toEqual(performance);
  expect((await request('render-cache-upload', claim.token, attempt)).status).toBe(409);
});

it('scopes cache reads to the selected site/version and current storage account', async () => {
  const { frozen } = await prepare();
  const pointer = { key: 'e'.repeat(64), lease: '12345678-1234-1234-1234-123456789012', sha256: 'd'.repeat(64), account: 'a'.repeat(32), created_at: 1 };
  await getStore().setDoc(renderCachePath({ ...frozen, site_id: 'other' }), pointer);
  await getStore().setDoc(renderCachePath({ ...frozen, version_id: 'branch' }), pointer);
  await getStore().setDoc(renderCachePath(frozen), { ...pointer, account: 'f'.repeat(32) });
  const claim = await (await request('claim', runnerToken, { protocol: 1, render_cache: true })).json();
  expect(claim.render_cache).toBeUndefined();
  expect(storage.grants).toHaveBeenCalledTimes(1);
});

it('grants an exact cached object on opt-in without leaking storage credentials', async () => {
  const { frozen } = await prepare();
  const pointer = { key: 'e'.repeat(64), lease: '12345678-1234-1234-1234-123456789012', sha256: 'd'.repeat(64), account: 'a'.repeat(32), created_at: 1 };
  await getStore().setDoc(renderCachePath(frozen), pointer);
  const claim = await (await request('claim', runnerToken, { protocol: 1, render_cache: true })).json();
  expect(claim.render_cache).toEqual({ url: `https://storage.invalid/builds/org/tasks/${pointer.key}/${pointer.lease}/render-cache.json?write=false`, sha256: pointer.sha256 });
});

it('grants the lasting copy of a file that is kept, however old', async () => {
  const { frozen } = await prepare();
  const pointer = { key: 'e'.repeat(64), lease: '12345678-1234-1234-1234-123456789012', sha256: 'd'.repeat(64), account: 'a'.repeat(32), created_at: 1, kept: true };
  await getStore().setDoc(renderCachePath(frozen), pointer);
  const claim = await (await request('claim', runnerToken, { protocol: 1, render_cache: true })).json();
  expect(claim.render_cache).toEqual({ url: `https://storage.invalid/builds/org/render-caches/${renderCachePath(frozen).split('/').pop()}/${pointer.sha256}.json?write=false`, sha256: pointer.sha256 });
});

it.each(['qualification', 'static_verification'])('does not grant render cache writes to %s', async kind => {
  await prepare(kind);
  const claim = await (await request('claim', runnerToken, { protocol: 1, render_cache: true })).json();
  expect(claim.render_cache_supported).toBeUndefined();
  expect((await request('render-cache-upload', claim.token, { key: claim.key, lease_id: claim.lease_id })).status).toBe(409);
});
it('requires completed verification checkpoints and a receipt bound to the frozen source', async () => {
  const { frozen, key } = await prepare('static_verification', 2);
  let claim = await (await request('claim', runnerToken, { protocol: 1, static_verification: true })).json();
  const receipt = () => encodeArtifact(frozen, {
    '.well-known/typeroll/publication.json': Buffer.from(JSON.stringify({ id: frozen.publication_id })),
    'verification.json': Buffer.from(JSON.stringify({ publication_id: frozen.publication_id, source_sha256: frozen.source_sha256, completed: 2 })),
  });
  let artifact = receipt();
  storage.objects.set(`builds/org/tasks/${key}/${claim.lease_id}/artifact.json`, artifact);
  expect((await request('complete', claim.token, { key, lease_id: claim.lease_id, sha256: sha256(artifact) })).status).toBe(409);
  expect((await request('media-access', claim.token, { key, lease_id: claim.lease_id, cursor: 0 })).status).toBe(409);
  expect((await request('direct-upload', claim.token, { key, lease_id: claim.lease_id })).status).toBe(409);
  expect((await request('verification-checkpoint', claim.token, { key, lease_id: claim.lease_id, cursor: 1 })).status).toBe(200);
  expect((await request('heartbeat', claim.token, { key, lease_id: claim.lease_id })).status).toBe(409);
  claim = await (await request('claim', runnerToken, { protocol: 1, static_verification: true })).json();
  expect(claim).toMatchObject({ kind: 'static_verification', media_cursor: 1 });
  expect((await request('verification-checkpoint', claim.token, { key, lease_id: claim.lease_id, cursor: 2, continue_build: true })).status).toBe(200);
  artifact = receipt(); storage.objects.set(`builds/org/tasks/${key}/${claim.lease_id}/artifact.json`, artifact);
  expect((await request('complete', claim.token, { key, lease_id: claim.lease_id, sha256: sha256(artifact) })).status).toBe(200);
});

it('revokes verification work when its parent publication is cancelled', async () => {
  await prepare('static_verification', 1);
  const claim = await (await request('claim', runnerToken, { protocol: 1, static_verification: true })).json();
  await getStore().updateDoc(paths.deploy(org, 'site', 'job'), { status: 'failed' });
  expect((await request('verification-checkpoint', claim.token, { key: claim.key, lease_id: claim.lease_id, cursor: 1, continue_build: true })).status).toBe(409);
});
it('issues upload access only to an active attempt on demand', async () => {
  const { frozen, key } = await prepare();
  expect((await request('claim', 'x'.repeat(43), { protocol: 1 })).status).toBe(401);
  expect((await request('claim', runnerToken, { protocol: 1 }, 'other')).status).toBe(401);
  const response = await request('claim', runnerToken, { protocol: 1 });
  expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
  const claim = await response.json(); expect(claim.identity).toEqual(frozen); expect(claim.artifact_url).toBeUndefined();
  expect(storage.grants).toHaveBeenCalledTimes(1);
  const attempt = { key, lease_id: claim.lease_id };
  expect((await request('upload', runnerToken, attempt)).status).toBe(409);
  expect((await request('upload', claim.token, attempt)).status).toBe(200);
  expect(storage.grants).toHaveBeenLastCalledWith(`builds/org/tasks/${key}/${claim.lease_id}/artifact.json`, true, 'application/json');
  const binary = await request('upload', claim.token, { ...attempt, artifact_format: 2 });
  expect(binary.status).toBe(200); expect((await binary.json()).content_type).toBe('application/octet-stream');
  expect(storage.grants).toHaveBeenLastCalledWith(`builds/org/tasks/${key}/${claim.lease_id}/artifact.json`, true, 'application/octet-stream');
  expect((await request('upload', claim.token, { ...attempt, artifact_format: 3 })).status).toBe(400);
  await new OrganizationBuildQueue().cancel(org, key);
  expect((await request('upload', claim.token, attempt)).status).toBe(409);
});
it('rejects another version and accepts the verified exact artifact only once', async () => {
  const { frozen, key } = await prepare();
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  const artifactKey = `builds/org/tasks/${key}/${claim.lease_id}/artifact.json`;
  const files = Object.fromEntries(Object.entries(qualificationFiles(identity.publication_id)).map(([key, value]) => [key, Buffer.from(value)]));
  let artifact = encodeArtifact({ ...frozen, version_id: 'redesign', branch: 'version-redesign' }, files);
  storage.objects.set(artifactKey, artifact);
  const attempt = { key, lease_id: claim.lease_id };
  expect((await request('complete', claim.token, { ...attempt, seo_report: validSeoReport(files), sha256: sha256(artifact) })).status).toBe(502);
  artifact = encodeArtifact(frozen, files); storage.objects.set(artifactKey, artifact);
  expect((await request('complete', claim.token, { ...attempt, seo_report: validSeoReport(files), sha256: sha256(artifact) })).status).toBe(200);
  expect((await request('complete', claim.token, { ...attempt, seo_report: validSeoReport(files), sha256: sha256(artifact) })).status).toBe(409);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: 'completed', token_hash: null, artifact_sha256: sha256(artifact) });
});
it('revokes attempts immediately when publication is cancelled', async () => {
  await prepare(); const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  await getStore().updateDoc(paths.deploy(org, 'site', 'job'), { status: 'failed' });
  expect((await request('heartbeat', claim.token, { key: claim.key, lease_id: claim.lease_id })).status).toBe(409);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${claim.key}`)).toMatchObject({ status: 'cancelled' });
});
it('rejects missing, replayed and altered SEO proofs before completing or waking activation', async () => {
  const { frozen, key } = await prepare();
  await getStore().setDoc(paths.site(org, 'site'), { last_deployed_at: 'previous', deployment_url: 'https://live.invalid' });
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  const files = Object.fromEntries(Object.entries(qualificationFiles(identity.publication_id)).map(([name, value]) => [name, Buffer.from(value)]));
  const artifact = encodeArtifact(frozen, files);
  storage.objects.set(`builds/org/tasks/${key}/${claim.lease_id}/artifact.json`, artifact);
  const complete = { key, lease_id: claim.lease_id, sha256: sha256(artifact) };
  const proof = validSeoReport(files);
  for (const seo_report of [undefined, { ...proof, publication_id: 'f'.repeat(64) },
    { ...proof, source_sha256: 'f'.repeat(64) }, { ...proof, configuration_sha256: 'f'.repeat(64) },
    { ...proof, artifact_tree_sha256: 'f'.repeat(64) }, { ...proof, version: 0 }]) {
    expect((await request('complete', claim.token, { ...complete, seo_report })).status).not.toBe(200);
    expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: 'running' });
    expect(await getStore().getDoc(paths.site(org, 'site'))).toMatchObject({ last_deployed_at: 'previous', deployment_url: 'https://live.invalid' });
    expect(enqueuePublication).not.toHaveBeenCalled();
  }
  expect((await request('complete', claim.token, { ...complete, seo_report: proof })).status).toBe(200);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ seo_report: { ...proof, artifact_sha256: sha256(artifact) } });
});

it('retains actionable validation failures without changing the live site', async () => {
  const { key } = await prepare();
  await getStore().setDoc(paths.site(org, 'site'), { last_deployed_at: 'previous' });
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  const seo_report = { ...validSeoReport({}), passed: false, error_count: 1, errors: [{
    code: 'internal_target_missing', url: 'https://example.test/company/', source: { file: 'company/index.html', line: 3, block_id: 'card' },
    message: 'Broken internal target: /missing/', remediation: 'Correct the link or create the intended route.',
  }] };
  expect((await request('fail', claim.token, { key, lease_id: claim.lease_id, code: 'publication_validation_failed', stage: 'build', seo_report })).status).toBe(200);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: 'failed', seo_report });
  expect(await getStore().getDoc(paths.site(org, 'site'))).toMatchObject({ last_deployed_at: 'previous' });
});
it('activates only after the complete qualification artifact matches', async () => {
  const { frozen, key } = await prepare('qualification');
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  const artifactKey = `builds/org/tasks/${key}/${claim.lease_id}/artifact.json`;
  const files = Object.fromEntries(Object.entries(qualificationFiles(identity.publication_id)).map(([key, value]) => [key, Buffer.from(value)]));
  let artifact = encodeArtifact(frozen, { ...files, 'index.html': Buffer.from('wrong') }); storage.objects.set(artifactKey, artifact);
  const attempt = { key, lease_id: claim.lease_id };
  expect((await request('complete', claim.token, { ...attempt, sha256: sha256(artifact) })).status).toBe(409);
  expect(await getStore().getDoc(enginePath(org))).toMatchObject({ enabled: false });
  artifact = encodeArtifact(frozen, files); storage.objects.set(artifactKey, artifact);
  expect((await request('complete', claim.token, { ...attempt, sha256: sha256(artifact) })).status).toBe(200);
  expect(await getStore().getDoc(enginePath(org))).toMatchObject({ enabled: true, state: 'ready' });
});

it('checkpoints media through the authenticated endpoint and denies old leases', async () => {
  const { key } = await prepare('publication', 100);
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  const attempt = { key, lease_id: claim.lease_id, cursor: 25 };
  expect((await request('media-checkpoint', runnerToken, attempt)).status).toBe(409);
  expect((await request('media-checkpoint', claim.token, attempt)).status).toBe(200);
  expect((await request('upload', claim.token, attempt)).status).toBe(409);
  expect((await request('media-checkpoint', claim.token, attempt)).status).toBe(409);
  const next = await (await request('claim', runnerToken, { protocol: 1 })).json();
  expect(next).toMatchObject({ key, media_cursor: 25, media_total: 100, identity: claim.identity });
  expect(next.token).not.toBe(claim.token);
});

it.each(['media_transfer_interrupted', 'build_process_timeout'])('retries %s in media only three times without losing the frozen task', async code => {
  const { key } = await prepare('publication', 100);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
    expect((await request('fail', claim.token, { key, lease_id: claim.lease_id, stage: 'media', code })).status).toBe(200);
    expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: attempt < 3 ? 'queued' : 'failed', media_cursor: 0 });
  }
});

it('a media retry gets its own queue window instead of expiring on the first attempt\'s', async () => {
  const { key } = await prepare('publication', 100);
  const path = `${buildTasksPath(org)}/${key}`;
  // The first attempt waited 14 minutes in the provider's queue before it was claimed.
  await getStore().updateDoc(path, { queued_at: Date.now() - 14 * 60_000 });
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  const before = Date.now();
  expect((await request('fail', claim.token, { key, lease_id: claim.lease_id, stage: 'media', code: 'media_transfer_interrupted' })).status).toBe(200);
  const task = await getStore().getDoc<any>(path);
  expect(task).toMatchObject({ status: 'queued', error_code: 'media_media_transfer_interrupted' });
  expect(task.queued_at).toBeGreaterThanOrEqual(before);
  const { queuedBuildExpired } = await import('../../lib/builds/queue');
  expect(queuedBuildExpired(task, Date.now() + 2 * 60_000)).toBe(false);
});

it('does not retry integrity or rendering errors as media interruptions', async () => {
  const { key } = await prepare('publication', 100);
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  expect((await request('fail', claim.token, { key, lease_id: claim.lease_id, stage: 'rendering', code: 'build_process_timeout' })).status).toBe(200);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: 'failed' });
});

it('runs a publication build once more when build storage refused its artifact, and fails the second refusal', async () => {
  const { key } = await prepare('publication', 2);
  const path = `${buildTasksPath(org)}/${key}`;
  const first = await (await request('claim', runnerToken, { protocol: 1 })).json();
  // Media was prepared before the upload failed; the retry keeps it.
  expect((await request('media-checkpoint', first.token, { key, lease_id: first.lease_id, cursor: 2, continue_build: true, keep_lease: true })).status).toBe(200);
  expect((await request('fail', first.token, { key, lease_id: first.lease_id, stage: 'artifact', code: 'artifact_upload_failed' })).status).toBe(200);
  expect(await getStore().getDoc(path)).toMatchObject({ status: 'queued', artifact_upload_retried: true, media_cursor: 2, error_code: 'artifact_artifact_upload_failed' });
  const second = await (await request('claim', runnerToken, { protocol: 1 })).json();
  expect(second).toMatchObject({ key, media_cursor: 2, media_total: 2 });
  expect((await request('fail', second.token, { key, lease_id: second.lease_id, stage: 'artifact', code: 'artifact_upload_failed' })).status).toBe(200);
  expect(await getStore().getDoc(path)).toMatchObject({ status: 'failed', error_code: 'artifact_artifact_upload_failed' });
});

// moveria-fr (2026-11-11, mwccjpmuxkwrx5): an engine request timed out after 30 s while the built site was handed over.
it.each(['artifact', 'complete'])('recovers a timed-out publication handoff reported as %s only once', async stage => {
  const { key } = await prepare('publication');
  const path = `${buildTasksPath(org)}/${key}`;
  const timedOut = { cause: 'TimeoutError: The operation was aborted due to timeout', lines: ['TimeoutError: The operation was aborted due to timeout'] };
  const first = await (await request('claim', runnerToken, { protocol: 1 })).json();
  expect((await request('fail', first.token, { key, lease_id: first.lease_id, stage, code: 'build_failed', diagnostic: timedOut })).status).toBe(200);
  expect(await getStore().getDoc(path)).toMatchObject({ status: 'queued', artifact_upload_retried: true, error_code: 'artifact_transfer_timeout' });
  const second = await (await request('claim', runnerToken, { protocol: 1 })).json();
  expect((await request('fail', second.token, { key, lease_id: second.lease_id, stage, code: 'build_failed', diagnostic: timedOut })).status).toBe(200);
  expect(await getStore().getDoc(path)).toMatchObject({ status: 'failed', error_code: 'artifact_transfer_timeout' });
});

it.each(['artifact', 'complete'])('does not retry a permanent handoff failure reported as %s', async stage => {
  const { key } = await prepare('publication');
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  const diagnostic = { cause: 'Error: publication_validation_failed', lines: [] };
  expect((await request('fail', claim.token, { key, lease_id: claim.lease_id, stage, code: 'build_failed', diagnostic })).status).toBe(200);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: 'failed', error_code: 'artifact_build_failed' });
});

// autopilot-sverige-ab-4 (2026-11-16): an engine update's verification timed out handing over its artifact once and the update was discarded.
it.each(['artifact', 'complete'])('recovers an engine qualification handoff reported as %s only once', async stage => {
  const { key } = await prepare('qualification');
  const path = `${buildTasksPath(org)}/${key}`;
  const timedOut = { cause: 'TimeoutError: The operation was aborted due to timeout', lines: [] };
  const first = await (await request('claim', runnerToken, { protocol: 1 })).json();
  expect((await request('fail', first.token, { key, lease_id: first.lease_id, stage, code: 'build_failed', diagnostic: timedOut })).status).toBe(200);
  expect(await getStore().getDoc(path)).toMatchObject({ status: 'queued', artifact_upload_retried: true, error_code: 'artifact_transfer_timeout' });
  expect(await getStore().getDoc(engineConfigurationPath(org))).toMatchObject({ status: 'qualifying' });
  const second = await (await request('claim', runnerToken, { protocol: 1 })).json();
  expect(second).toMatchObject({ key });
  expect((await request('fail', second.token, { key, lease_id: second.lease_id, stage, code: 'build_failed', diagnostic: timedOut })).status).toBe(200);
  expect(await getStore().getDoc(path)).toMatchObject({ status: 'failed', error_code: 'artifact_transfer_timeout' });
  expect(await getStore().getDoc(engineConfigurationPath(org))).toMatchObject({ status: 'disabled' });
});

it.each([['qualification', 'artifact_format_unsupported'], ['publication', 'artifact_format_unsupported']])('does not retry a %s build that failed uploading with %s', async (kind, code) => {
  const { key } = await prepare(kind);
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  expect((await request('fail', claim.token, { key, lease_id: claim.lease_id, stage: 'artifact', code })).status).toBe(200);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: 'failed' });
});

it('keeps the redacted cause a build engine reports with a failure', async () => {
  const { key } = await prepare('publication', 1);
  const claim = await (await request('claim', runnerToken, { protocol: 1, diagnostics: true })).json();
  const diagnostic = { cause: 'Error: Invalid media completion receipt', lines: ['file:///work/.typeroll-runner/media-batch.mjs:1', 'Error: Invalid media completion receipt', '    at prepareEntry (file:///work/scripts/media.mjs:141:120)', 'GET https://r2.example/a?X-Amz-Signature=abc123', 7] };
  expect((await request('fail', claim.token, { key, lease_id: claim.lease_id, stage: 'media', code: 'build_process_exit_1', diagnostic })).status).toBe(200);
  const task = await getStore().getDoc<any>(`${buildTasksPath(org)}/${key}`);
  expect(task).toMatchObject({ status: 'failed', error_code: 'media_build_process_exit_1', error_detail: { cause: 'Error: Invalid media completion receipt' } });
  expect(task.error_detail.lines).toEqual(['file:///work/.typeroll-runner/media-batch.mjs:1', 'Error: Invalid media completion receipt', '    at prepareEntry (file:///work/scripts/media.mjs:141:120)', 'GET https://r2.example/a?X-Amz-Signature=[redacted]']);
});

it('stores no diagnostic from an engine that sends none or sends an invalid one', async () => {
  const { key } = await prepare('publication', 1);
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  expect((await request('fail', claim.token, { key, lease_id: claim.lease_id, stage: 'media', code: 'build_process_exit_1', diagnostic: 'Error: not an object' })).status).toBe(200);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: 'failed', error_detail: null });
});

it('finishes a small media library in the same build without an extra provider run', async () => {
  const { key } = await prepare('publication', 20);
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  const attempt = { key, lease_id: claim.lease_id, cursor: 20, continue_build: true };
  expect((await request('media-checkpoint', claim.token, { ...attempt, cursor: 10 })).status).toBe(400);
  expect((await request('media-checkpoint', claim.token, attempt)).status).toBe(200);
  expect((await request('upload', claim.token, attempt)).status).toBe(200);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: 'running', media_cursor: 20, media_batches: 0, attempt: 1 });
});

it('issues asset-only upload access for the frozen hosting group and denies changed targets', async () => {
  const { key } = await prepare();
  await getStore().setDoc(paths.site(org, 'site'), { name: 'Site' });
  const group = await siteHostingGroup(org, 'site');
  const publication = { build_task_key: key, publication_id: identity.publication_id, commit: identity.commit,
    branch: 'main', hosting_group_id: group.id, hosting_group_revision: group.revision, account_id: 'a'.repeat(32), project: 'generated-site' };
  await getStore().updateDoc(paths.deploy(org, 'site', 'job'), { git_publication: publication });
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  const attempt = { key, lease_id: claim.lease_id };
  const grant = await request('direct-upload', claim.token, attempt);
  expect(grant.status).toBe(200);
  expect(await grant.json()).toEqual({ jwt: 'synthetic-asset-grant', target: { account: 'a'.repeat(32), project: 'generated-site' } });
  expect(assetGrant).toHaveBeenLastCalledWith(`/accounts/${'a'.repeat(32)}/pages/projects/generated-site/upload-token`);
  await getStore().updateDoc(paths.deploy(org, 'site', 'job'), { git_publication: { ...publication, account_id: 'b'.repeat(32) } });
  expect((await request('direct-upload', claim.token, attempt)).status).toBe(409);
  await new OrganizationBuildQueue().cancel(org, key);
  expect((await request('direct-upload', claim.token, attempt)).status).toBe(409);
});

it('asks for the whole site, and issues no Pages upload access, for a build that is not hosted on Pages', async () => {
  const { key } = await prepare();
  assetGrant.mockClear();
  await getStore().updateDoc(buildInputPath(org, key), { direct_upload: false });
  await getStore().updateDoc(paths.deploy(org, 'site', 'job'), { git_publication: { provider: 'hosted', build_task_key: key, publication_id: identity.publication_id, commit: identity.commit, branch: 'main' } });
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  expect(claim.direct_upload).toBe(false);
  expect((await request('direct-upload', claim.token, { key, lease_id: claim.lease_id })).status).toBe(409);
  expect(assetGrant).not.toHaveBeenCalled();
});

it('issues media grants in bounded slices and retains frozen source integrity', async () => {
  const entries = Array.from({ length: 1000 }, (_, id) => ({ id: String(id) }));
  const publication = { publication_id: identity.publication_id, media_manifest: { entries } };
  const source = encodeSource({ 'publication.json': JSON.stringify(publication), 'scripts/media.mjs': 'export async function prepareMediaBatch(materialize = false) {}' });
  const frozen = { ...identity, source_sha256: sha256(source) };
  const queued = await new OrganizationBuildQueue().enqueue(frozen, revision, 1000);
  storage.objects.set('batch-source', source);
  await getStore().setDoc(buildInputPath(org, queued.key), { source_key: 'batch-source', kind: 'publication', storage_account_id: 'a'.repeat(32) });
  await getStore().setDoc(engineConfigurationPath(org), { revision, status: 'ready', account_id: 'a'.repeat(32), installation_id: 'installation', token_hash: sha256(runnerToken) });
  await getStore().setDoc(paths.deploy(org, 'site', 'job'), { status: 'running', version_id: 'main' });
  const { customerBuildMediaAccess } = await import('../../lib/publishing/r2-build-credentials');
  vi.mocked(customerBuildMediaAccess).mockClear();
  vi.mocked(customerBuildMediaAccess).mockResolvedValue({ grant_url: 'https://example.invalid/scoped', sha256: 'a'.repeat(64), publication_id: identity.publication_id });
  const claim = await (await request('claim', runnerToken, { protocol: 1, media_batch_access: true })).json();
  expect(claim.media_access_batched).toBe(true); expect(customerBuildMediaAccess).not.toHaveBeenCalled();
  const attempt = { key: queued.key, lease_id: claim.lease_id, cursor: 450 };
  expect((await request('media-access', claim.token, attempt)).status).toBe(200);
  const selected = vi.mocked(customerBuildMediaAccess).mock.calls[0][2].entries;
  expect(selected).toHaveLength(100); expect(selected[0].id).toBe('450'); expect(selected.at(-1).id).toBe('549');
  expect(vi.mocked(customerBuildMediaAccess).mock.calls[0][5]).toBe(false);
  await getStore().updateDoc(`${buildTasksPath(org)}/${queued.key}`, { media_cursor: 1000 });
  await getStore().updateDoc(buildInputPath(org, queued.key), { media_batched: true });
  expect((await request('media-access', claim.token, attempt)).status).toBe(200);
  expect(vi.mocked(customerBuildMediaAccess).mock.calls.at(-1)?.[5]).toBe(true);
  const index = freezeBuildMedia(publication, frozen.source_sha256), indexHash = sha256(index);
  storage.objects.set(`builds/org/sources/${indexHash}.media.json`, index);
  await getStore().updateDoc(buildInputPath(org, queued.key), { media_source_sha256: indexHash, media_batched: true });
  storage.objects.delete('batch-source'); // An installed old engine still calls the same media-access action.
  expect((await request('media-access', claim.token, attempt)).status).toBe(200);
  storage.objects.set(`builds/org/sources/${indexHash}.media.json`, Buffer.from('changed'));
  expect((await request('media-access', claim.token, attempt)).status).toBe(409);
  expect((await request('media-access', claim.token, { ...attempt, cursor: 1000 })).status).toBe(400);
  await new OrganizationBuildQueue().cancel(org, queued.key);
  expect((await request('media-access', claim.token, attempt)).status).toBe(409);
});

it('grants a media slice that spans retained and current manifests with each entry\'s own manifest', async () => {
  const retained = { media_host: 'old.example.com', entries: Array.from({ length: 30 }, (_, id) => ({ id: `r${id}` })) };
  const current = { media_host: 'media.example.com', entries: Array.from({ length: 200 }, (_, id) => ({ id: `c${id}` })) };
  const publication = { publication_id: identity.publication_id, media_manifest: current, retained_media_manifests: [retained] };
  const source = encodeSource({ 'publication.json': JSON.stringify(publication), 'scripts/media.mjs': 'export async function prepareMediaBatch() {}' });
  const frozen = { ...identity, source_sha256: sha256(source) };
  const queued = await new OrganizationBuildQueue().enqueue(frozen, revision, 230);
  storage.objects.set('batch-source', source);
  await getStore().setDoc(buildInputPath(org, queued.key), { source_key: 'batch-source', kind: 'publication', storage_account_id: 'a'.repeat(32) });
  await getStore().setDoc(engineConfigurationPath(org), { revision, status: 'ready', account_id: 'a'.repeat(32), installation_id: 'installation', token_hash: sha256(runnerToken) });
  await getStore().setDoc(paths.deploy(org, 'site', 'job'), { status: 'running', version_id: 'main' });
  const { customerBuildMediaAccess } = await import('../../lib/publishing/r2-build-credentials');
  vi.mocked(customerBuildMediaAccess).mockClear();
  vi.mocked(customerBuildMediaAccess).mockResolvedValue({ grant_url: 'https://example.invalid/scoped', sha256: 'a'.repeat(64), publication_id: identity.publication_id });
  const claim = await (await request('claim', runnerToken, { protocol: 1, media_batch_access: true })).json();
  vi.mocked(customerBuildMediaAccess).mockClear();
  expect((await request('media-access', claim.token, { key: queued.key, lease_id: claim.lease_id, cursor: 10 })).status).toBe(200);
  const [, , scoped, , others] = vi.mocked(customerBuildMediaAccess).mock.calls[0];
  expect(scoped).toMatchObject({ media_host: 'old.example.com' });
  expect(scoped.entries.map((entry: { id: string }) => entry.id)).toEqual(Array.from({ length: 20 }, (_, id) => `r${id + 10}`));
  expect(others).toHaveLength(1);
  expect(others![0]).toMatchObject({ media_host: 'media.example.com' });
  expect(others![0].entries.map((entry: { id: string }) => entry.id)).toEqual(Array.from({ length: 80 }, (_, id) => `c${id}`));
  // A slice within one manifest passes no others.
  expect((await request('media-access', claim.token, { key: queued.key, lease_id: claim.lease_id, cursor: 100 })).status).toBe(200);
  expect(vi.mocked(customerBuildMediaAccess).mock.calls[1][2]).toMatchObject({ media_host: 'media.example.com' });
  expect(vi.mocked(customerBuildMediaAccess).mock.calls[1][4]).toEqual([]);
});

const CURRENT_MEDIA_SCRIPT = 'export const PREPARED_ENTRY_KEY_FORMAT = 4;\nexport async function prepareMediaBatch(materialize = false) {}';
async function sparseMediaFixture({ kind = 'publication', batched = true, advertise = true, completed = true, engineSource = CLOUDFLARE_ENGINE_SOURCE as string | null, keyFormat = 4 as number | null } = {}) {
  const retained = { media_host: 'old.example.com', entries: Array.from({ length: 30 }, (_, id) => ({ id: `r${id}` })) };
  const current = { media_host: 'media.example.com', entries: Array.from({ length: 200 }, (_, id) => ({ id: `c${id}` })) };
  const publication = { publication_id: identity.publication_id, media_manifest: current, retained_media_manifests: [retained] };
  const source = encodeSource({ 'publication.json': JSON.stringify(publication), 'scripts/media.mjs': CURRENT_MEDIA_SCRIPT });
  const queued = await new OrganizationBuildQueue().enqueue({ ...identity, ...(kind === 'media_preparation' ? { job_id: 'media-request' } : {}), source_sha256: sha256(source) }, revision, 230);
  if (kind === 'media_preparation') {
    await getStore().setDoc(paths.site(org, 'site'), { name: 'Site' });
    await getStore().setDoc(`media_preparations/${sha256('org\0site')}`, { org, site: 'site', active_request: 'request', state: 'running' });
  }
  storage.objects.set('sparse-source', source);
  await getStore().setDoc(buildInputPath(org, queued.key), { source_key: 'sparse-source', kind, media_batched: batched, ...(keyFormat === null ? {} : { media_key_format: keyFormat }), storage_account_id: 'a'.repeat(32) });
  await getStore().setDoc(engineConfigurationPath(org), { revision, status: 'ready', account_id: 'a'.repeat(32), installation_id: 'installation', token_hash: sha256(runnerToken), ...(engineSource ? { engine_source_sha256: engineSource } : {}) });
  await getStore().setDoc(paths.deploy(org, 'site', 'job'), { status: 'running', version_id: 'main' });
  const { customerBuildMediaAccess } = await import('../../lib/publishing/r2-build-credentials');
  vi.mocked(customerBuildMediaAccess).mockReset();
  vi.mocked(customerBuildMediaAccess).mockResolvedValue({ grant_url: 'https://example.invalid/scoped', sha256: 'a'.repeat(64), publication_id: identity.publication_id });
  const claim = await (await request('claim', runnerToken, { protocol: 1, media_batch_access: true, ...(advertise ? { media_access_subset: true } : {}) })).json();
  if (completed) await getStore().updateDoc(`${buildTasksPath(org)}/${queued.key}`, { media_cursor: 230 });
  vi.mocked(customerBuildMediaAccess).mockClear();
  return { claim, key: queued.key, grant: vi.mocked(customerBuildMediaAccess), attempt: { key: queued.key, lease_id: claim.lease_id, cursor: 10 } };
}

it('negotiates sparse media access only for an explicitly capable batched publication engine', async () => {
  const f = await sparseMediaFixture(); expect(f.claim.media_access_subset).toBe(true);
  expect((await request('media-access', f.claim.token, { ...f.attempt, entry_indices: [53] })).status).toBe(200);
  expect(f.grant).toHaveBeenCalledTimes(1);
  expect(f.grant.mock.calls[0][2].entries).toEqual([{ id: 'c23' }]);
  expect(f.grant.mock.calls[0][4]).toEqual([]); expect(f.grant.mock.calls[0][5]).toBe(true);
  expect((await getStore().getDoc<any>(`${buildTasksPath(org)}/${f.key}`)).media_cursor).toBe(230);
});

it('preserves ordinary full100 grants for an older engine that does not advertise sparse access', async () => {
  const f = await sparseMediaFixture({ advertise: false }); expect(f.claim.media_access_subset).toBeUndefined();
  expect((await request('media-access', f.claim.token, f.attempt)).status).toBe(200);
  expect(f.grant.mock.calls[0][2].entries).toHaveLength(20); expect(f.grant.mock.calls[0][4]![0].entries).toHaveLength(80);
});

// An engine still on older generated code (for example Core 0.3.74, whose keys use the
// fixed v2 recipe) would omit entries the frozen v3 source cannot reuse, failing every retry.
it.each([['an older engine source', 'f'.repeat(64)], ['an engine with no recorded source', null]])('keeps full grants for %s building a current frozen source', async (_name, engineSource) => {
  const f = await sparseMediaFixture({ engineSource }); expect(f.claim.media_access_subset).toBeUndefined();
  expect((await request('media-access', f.claim.token, f.attempt)).status).toBe(200);
  expect(f.grant.mock.calls[0][2].entries).toHaveLength(20); expect(f.grant.mock.calls[0][4]![0].entries).toHaveLength(80);
});

it.each([['declares no key format', null], ['declares another key format', 3]])('keeps full grants for a current engine when the frozen source %s', async (_name, keyFormat) => {
  const f = await sparseMediaFixture({ keyFormat }); expect(f.claim.media_access_subset).toBeUndefined();
});

// The source can be tens of megabytes: opening it for every claim exhausted the coordinator's memory.
it('answers a batched publication claim without reading the frozen source', async () => {
  const read = vi.spyOn(storage.objects, 'get');
  const f = await sparseMediaFixture();
  expect(f.claim.media_access_subset).toBe(true);
  expect(read.mock.calls.filter(([key]) => key === 'sparse-source')).toEqual([]);
  read.mockRestore();
});

it('does not negotiate sparse access for non-batched snapshots or private media preparation', async () => {
  const f = await sparseMediaFixture({ batched: false }); expect(f.claim.media_access_subset).toBeUndefined();
  expect((await request('media-access', f.claim.token, { ...f.attempt, entry_indices: [53] })).status).toBe(400);
  expect(f.grant).not.toHaveBeenCalled();
});

it('keeps private preparation fully scoped even after its last preparation checkpoint', async () => {
  const f = await sparseMediaFixture({ kind: 'media_preparation' }); expect(f.claim.media_access_subset).toBeUndefined();
  expect((await request('media-access', f.claim.token, { ...f.attempt, entry_indices: [53] })).status).toBe(400);
  expect(f.grant).not.toHaveBeenCalled();
  expect((await request('media-access', f.claim.token, f.attempt)).status).toBe(200);
  expect(f.grant.mock.calls[0][5]).toBe(false);
});

it('refuses malformed, duplicate and cross-window sparse grants before storage reads or grant creation', async () => {
  const f = await sparseMediaFixture(); storage.objects.delete('sparse-source');
  for (const indices of [null, [], [10, 10], [9], [110], [230], [-1], [10.5], ['10'], [Number.MAX_SAFE_INTEGER + 1], Array.from({ length: 101 }, (_, i) => i + 10)]) {
    expect((await request('media-access', f.claim.token, { ...f.attempt, entry_indices: indices })).status).toBe(400);
    expect(f.grant).not.toHaveBeenCalled();
  }
  expect((await request('media-access', f.claim.token, { ...f.attempt, cursor: 229, entry_indices: [230] })).status).toBe(400);
  expect((await request('media-access', runnerToken, { ...f.attempt, entry_indices: [10] })).status).toBe(409);
});

it('keeps preparation grants complete until coordinator-owned media preparation has finished', async () => {
  const f = await sparseMediaFixture({ completed: false }); expect(f.claim.media_access_subset).toBe(true);
  expect((await request('media-access', f.claim.token, { ...f.attempt, entry_indices: [53] })).status).toBe(400);
  expect(f.grant).not.toHaveBeenCalled();
  expect((await request('media-access', f.claim.token, f.attempt)).status).toBe(200);
  expect(f.grant.mock.calls[0][2].entries.length + f.grant.mock.calls[0][4]![0].entries.length).toBe(100);
  expect(f.grant.mock.calls[0][5]).toBe(false);
});

it('retains frozen manifest ownership and ordering for sparse grants spanning current and retained media', async () => {
  const f = await sparseMediaFixture();
  expect((await request('media-access', f.claim.token, { ...f.attempt, entry_indices: [109, 29, 30, 10] })).status).toBe(200);
  const [, , scoped, , others, readOnly] = f.grant.mock.calls[0];
  expect(scoped).toMatchObject({ media_host: 'old.example.com', entries: [{ id: 'r10' }, { id: 'r29' }] });
  expect(others).toEqual([{ media_host: 'media.example.com', entries: [{ id: 'c0' }, { id: 'c79' }] }]); expect(readOnly).toBe(true);
  await getStore().updateDoc(buildInputPath(org, f.key), { media_batched: false });
  expect((await request('media-access', f.claim.token, { ...f.attempt, entry_indices: [53] })).status).toBe(400);
  expect(f.grant).toHaveBeenCalledTimes(1);
});

it('accepts a direct upload receipt only with its matching frozen publication marker', async () => {
  const { frozen, key } = await prepare();
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  const markerPath = '.well-known/typeroll/publication.json';
  const marker = Buffer.from(JSON.stringify({ id: frozen.publication_id }));
  const receipt = { format: 1, target: { account: 'a'.repeat(32), project: 'generated-site' }, files: { [markerPath]: { sha256: sha256(marker), size: marker.length }, 'index.html': { sha256: sha256('hello'), size: 5 } },
    controls: {}, manifest: { ['/' + markerPath]: 'a'.repeat(32), '/index.html': 'b'.repeat(32) } };
  const artifact = encodeArtifact(frozen, { '.typeroll-direct-upload.json': Buffer.from(JSON.stringify(receipt)), [markerPath]: marker });
  storage.objects.set(`builds/org/tasks/${key}/${claim.lease_id}/artifact.json`, artifact);
  expect((await request('complete', claim.token, { key, lease_id: claim.lease_id, seo_report: { ...validSeoReport({}), artifact_tree_sha256: outputDigest(receipt.files) }, sha256: sha256(artifact) })).status).toBe(200);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: 'completed' });
  expect(await getStore().getDoc(assetCachePath(frozen))).toMatchObject({ key, lease: claim.lease_id, sha256: sha256(artifact), identity: frozen, account: 'a'.repeat(32) });
});

it('completes private preparation with a verified marker and no static hosting action', async () => {
  const { frozen, key } = await prepare('media_preparation', 20);
  await getStore().setDoc(paths.site(org, 'site'), { name: 'Site' });
  // The preparation identity must match the coordinator's active private task.
  const store = getStore();
  await store.setDoc(`media_preparations/${sha256('org\0site')}`, { org: 'org', site: 'site', active_request: 'request', state: 'running' });
  const claim = await (await request('claim', runnerToken, { protocol: 1 })).json();
  expect(claim.kind).toBe('media_preparation');
  const attempt = { key, lease_id: claim.lease_id };
  expect((await request('direct-upload', claim.token, attempt)).status).toBe(409);
  expect((await request('media-checkpoint', claim.token, { ...attempt, cursor: 20, continue_build: true })).status).toBe(200);
  const artifact = encodeArtifact(frozen, { 'preparation.json': Buffer.from(JSON.stringify({ publication_id: frozen.publication_id, completed: 20 })),
    '.well-known/typeroll/publication.json': Buffer.from(JSON.stringify({ id: frozen.publication_id })) });
  storage.objects.set(`builds/org/tasks/${key}/${claim.lease_id}/artifact.json`, artifact);
  expect((await request('complete', claim.token, { ...attempt, sha256: sha256(artifact) })).status).toBe(200);
});

it('grants cached asset receipts only for the current organization, site, version and storage account', async () => {
  const { frozen } = await prepare();
  const pointer = { key: 'e'.repeat(64), lease: '12345678-1234-1234-1234-123456789012', sha256: 'd'.repeat(64), account: 'a'.repeat(32), created_at: 1, identity: frozen };
  await getStore().setDoc(assetCachePath(frozen), pointer);
  const claim = await (await request('claim', runnerToken, { protocol: 1, asset_cache: true })).json();
  expect(claim.asset_cache).toEqual({ url: `https://storage.invalid/builds/org/tasks/${pointer.key}/${pointer.lease}/artifact.json?write=false`, sha256: pointer.sha256, identity: frozen });
  expect(await getStore().getDoc(assetCachePath({ ...frozen, version_id: 'other' }))).toBeNull();
});

it.each(['account', 'org_id', 'site_id', 'version_id'])('does not grant a mismatched asset baseline: %s', async field => {
  const { frozen } = await prepare();
  const pointer = { key: 'e'.repeat(64), lease: '12345678-1234-1234-1234-123456789012', sha256: 'd'.repeat(64), account: 'a'.repeat(32), created_at: 1, identity: frozen };
  if (field === 'account') pointer.account = 'f'.repeat(32);
  else pointer.identity = { ...frozen, [field]: 'other' };
  await getStore().setDoc(assetCachePath(frozen), pointer);
  const claim = await (await request('claim', runnerToken, { protocol: 1, asset_cache: true })).json();
  expect(claim.asset_cache).toBeUndefined();
});

it.each(['complete', 'fail'])('accepts a valid SEO report larger than the admin body limit for %s only', async action => {
  const { frozen, key } = await prepare();
  const claim = (await new OrganizationBuildQueue().claim(org, revision, 1))!;
  const files = Object.fromEntries(Object.entries(qualificationFiles(identity.publication_id)).map(([name, value]) => [name, Buffer.from(value)]));
  const artifact = encodeArtifact(frozen, files);
  storage.objects.set(`builds/org/tasks/${key}/${claim.lease_id}/artifact.json`, artifact);
  const warning = { code: 'metadata_missing', url: 'https://fixture.invalid/', source: { file: 'index.html', line: 1 }, message: 'Review '.repeat(300), remediation: 'Review the source metadata.' };
  const report = { ...validSeoReport(files), warning_count: 20, warnings: Array.from({ length: 20 }, () => warning) };
  const input = { key, lease_id: claim.lease_id, sha256: sha256(artifact), seo_report: report, stage: 'artifact', code: 'synthetic_failure' };
  expect(Buffer.byteLength(JSON.stringify(input))).toBeGreaterThan(8192);
  expect((await request('heartbeat', claim.token, input)).status).toBe(413);
  expect((await request(action, runnerToken, input)).status).toBe(409);
  expect((await request(action, claim.token, input)).status).toBe(200);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: action === 'complete' ? 'completed' : 'failed', seo_report: { warning_count: 20 } });
});

it('recovers a TimeoutError reported by an installed engine and preserves the media checkpoint', async () => {
  const { key } = await prepare('publication', 100);
  const first = await (await request('claim', runnerToken, { protocol: 1 })).json();
  await request('media-checkpoint', first.token, { key, lease_id: first.lease_id, cursor: 25 });
  const claim = await (await request('claim', runnerToken, { protocol: 1, diagnostics: true })).json();
  const failure = { key, lease_id: claim.lease_id, stage: 'media', code: 'build_failed', diagnostic: { cause: 'TimeoutError: The operation was aborted due to timeout', lines: [] } };
  expect((await request('fail', claim.token, failure)).status).toBe(200);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: 'queued', media_cursor: 25, error_code: 'media_media_transfer_interrupted' });
  const next = await (await request('claim', runnerToken, { protocol: 1 })).json();
  expect(next).toMatchObject({ key, media_cursor: 25, identity: claim.identity });
  expect(next.lease_id).not.toBe(claim.lease_id);
  expect((await request('fail', claim.token, failure)).status).toBe(409);
});

it.each([false, true])('keeps a completed publication valid when saving cache diagnostics (pointer failure: %s)', async pointerFailure => {
  const { frozen, key } = await prepare();
  const claim = await (await request('claim', runnerToken, { protocol: 1, render_cache: true })).json();
  expect(claim.render_cache_state).toBe('pointer_missing');
  const files = Object.fromEntries(Object.entries(qualificationFiles(identity.publication_id)).map(([name, value]) => [name, Buffer.from(value)]));
  const artifact = encodeArtifact(frozen, files);
  storage.objects.set(`builds/org/tasks/${key}/${claim.lease_id}/artifact.json`, artifact);
  const cache = { read: 'hit', save: 'saved', storage: 'uploaded', retained_routes: 2,
    inputs: { renderer: '1'.repeat(64), globals: '2'.repeat(64), environment: '3'.repeat(64) }, url: 'secret-url' };
  const create = getStore().createDocIfMissing.bind(getStore());
  if (pointerFailure) vi.spyOn(getStore(), 'createDocIfMissing').mockImplementation(async (path, data) => {
    if (path === renderCachePath(frozen)) throw Error('private provider detail');
    return create(path, data);
  });
  const response = await request('complete', claim.token, { key, lease_id: claim.lease_id, seo_report: validSeoReport(files), sha256: sha256(artifact), render_cache_sha256: 'd'.repeat(64),
    render_report: { format: 1, mode: 'partial', rendered: 0, reused: 2, total: 2, removed: 0, reason: 'unchanged_routes_reused', cache } });
  expect(response.status).toBe(200);
  const pointer = await getStore().getDoc(renderCachePath(frozen));
  if (pointerFailure) {
    expect(pointer).toBeNull();
    expect(await getStore().getDoc(`${buildTasksPath(org)}/${key}`)).toMatchObject({ status: 'completed', render_report: { cache: { storage: 'pointer_failed' } } });
  } else {
    expect(pointer).toMatchObject({ diagnostics: { read: 'hit', retained_routes: 2, inputs: cache.inputs } });
    expect(JSON.stringify(pointer)).not.toContain('secret-url');
  }
});

// Optional graph-cache capability never changes the publication protocol or
// lets a legacy archive be recorded under the new install-only scope.
async function prepareDependencyScopes({ graph = true } = {}) {
  const prepared = await prepare('publication', 2);
  await getStore().updateDoc(buildInputPath(org, prepared.key), { dependency_cache_scope: '1'.repeat(64), ...(graph ? { dependency_cache_install_scope: '2'.repeat(64) } : {}) });
  await getStore().updateDoc(paths.deploy(org, 'site', 'job'), { environment: 'production', git_publication: { publication_id: prepared.frozen.publication_id, commit: prepared.frozen.commit, build_task_key: prepared.key } });
  const { dependencyCachePath } = await import('../../lib/builds/state');
  for (const scope of ['1'.repeat(64), '2'.repeat(64)]) await getStore().setDoc(dependencyCachePath(org, scope), { scope, key: scope, lease: '12345678-1234-1234-1234-123456789012', sha256: scope, account: 'a'.repeat(32), created_at: 1 });
  return { ...prepared, dependencyCachePath };
}
async function completeDependencyClaim(prepared: Awaited<ReturnType<typeof prepareDependencyScopes>>, claim: any, extra = {}) {
  const files = Object.fromEntries(Object.entries(qualificationFiles(identity.publication_id)).map(([name, value]) => [name, Buffer.from(value)]));
  const artifact = encodeArtifact(prepared.frozen, files);
  storage.objects.set(`builds/org/tasks/${prepared.key}/${claim.lease_id}/artifact.json`, artifact);
  return request('complete', claim.token, { key: prepared.key, lease_id: claim.lease_id, sha256: sha256(artifact), seo_report: validSeoReport(files), dependency_cache_sha256: 'd'.repeat(64), ...extra });
}
it('echoes install-graph format only on opt-in, grants its pointer and binds exact cache writes to the authenticated lease', async () => {
  const prepared = await prepareDependencyScopes();
  const claim = await (await request('claim', runnerToken, { protocol: 1, dependency_cache: true, dependency_cache_format: 3 })).json();
  expect(claim).toMatchObject({ dependency_cache_format: 3, dependency_cache_scope: '2'.repeat(64), dependency_cache: { scope: '2'.repeat(64), sha256: '2'.repeat(64) } });
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${prepared.key}`)).toMatchObject({ dependency_cache_lease: { lease_id: claim.lease_id, format: 3, scope: '2'.repeat(64) } });
  const attempt = { key: prepared.key, lease_id: claim.lease_id };
  storage.grants.mockClear();
  for (const extra of [{}, { dependency_cache_format: 3, dependency_cache_scope: '1'.repeat(64) }, { dependency_cache_format: 3 }]) expect((await request('dependency-cache-upload', claim.token, { ...attempt, ...extra })).status).toBe(409);
  expect(storage.grants).not.toHaveBeenCalled();
  const graph = { dependency_cache_format: 3, dependency_cache_scope: '2'.repeat(64) };
  expect((await request('dependency-cache-upload', claim.token, { ...attempt, ...graph })).status).toBe(200);
  expect((await completeDependencyClaim(prepared, claim)).status).toBe(409);
  expect((await completeDependencyClaim(prepared, claim, { ...graph, dependency_cache_scope: '1'.repeat(64) })).status).toBe(409);
  expect(await getStore().getDoc(`${buildTasksPath(org)}/${prepared.key}`)).toMatchObject({ status: 'running' });
  expect((await completeDependencyClaim(prepared, claim, graph)).status).toBe(200);
  expect(await getStore().getDoc(prepared.dependencyCachePath(org, '2'.repeat(64)))).toMatchObject({ key: prepared.key, sha256: 'd'.repeat(64) });
  expect(await getStore().getDoc(prepared.dependencyCachePath(org, '1'.repeat(64)))).toMatchObject({ key: '1'.repeat(64), sha256: '1'.repeat(64) });
});
it('old engines and old queued metadata retain the exact legacy pointer and cannot write the new scope', async () => {
  for (const requestFormat of [undefined, 3]) {
    // The second iteration simulates an older queued job without graph metadata.
    if (requestFormat === 3) { makeTmpFixtures(); await resetDatastore(); await getStore().setDoc(connectionPath(org, 'cloudflare'), { status: 'connected', cloudflare: { account_id: 'a'.repeat(32) } }); await getStore().setDoc(connectionPath(org, 'github'), { status: 'connected', github: { installation_id: 'installation' } }); }
    const prepared = await prepareDependencyScopes({ graph: requestFormat === undefined });
    const claim = await (await request('claim', runnerToken, { protocol: 1, dependency_cache: true, ...(requestFormat ? { dependency_cache_format: requestFormat } : {}) })).json();
    expect(claim.dependency_cache_format).toBeUndefined(); expect(claim.dependency_cache_scope).toBeUndefined(); expect(claim.dependency_cache.scope).toBe('1'.repeat(64));
    expect((await request('dependency-cache-upload', claim.token, { key: prepared.key, lease_id: claim.lease_id, dependency_cache_format: 3, dependency_cache_scope: '2'.repeat(64) })).status).toBe(409);
    expect((await request('dependency-cache-upload', claim.token, { key: prepared.key, lease_id: claim.lease_id })).status).toBe(200);
    expect((await completeDependencyClaim(prepared, claim)).status).toBe(200);
    expect(await getStore().getDoc(prepared.dependencyCachePath(org, '1'.repeat(64)))).toMatchObject({ key: prepared.key });
    expect(await getStore().getDoc(prepared.dependencyCachePath(org, '2'.repeat(64)))).toMatchObject({ key: '2'.repeat(64) });
  }
});
it('a new legacy lease cannot inherit format3 and stale graph cache uploads/completions stay rejected', async () => {
  const prepared = await prepareDependencyScopes();
  const old = await (await request('claim', runnerToken, { protocol: 1, dependency_cache: true, dependency_cache_format: 3 })).json();
  expect((await request('media-checkpoint', old.token, { key: prepared.key, lease_id: old.lease_id, cursor: 2 })).status).toBe(200);
  const next = await (await request('claim', runnerToken, { protocol: 1, dependency_cache: true })).json();
  expect(next.lease_id).not.toBe(old.lease_id); expect(next.dependency_cache_format).toBeUndefined(); expect(next.dependency_cache.scope).toBe('1'.repeat(64));
  const graph = { dependency_cache_format: 3, dependency_cache_scope: '2'.repeat(64) };
  expect((await request('dependency-cache-upload', old.token, { key: prepared.key, lease_id: old.lease_id, ...graph })).status).toBe(409);
  expect((await completeDependencyClaim(prepared, old, graph)).status).toBe(409);
  expect((await request('dependency-cache-upload', next.token, { key: prepared.key, lease_id: next.lease_id, ...graph })).status).toBe(409);
  expect((await completeDependencyClaim(prepared, next)).status).toBe(200);
});
it.each([2, 4, '3', null])('rejects unknown cache format %s before granting any cache access', async format => {
  await prepareDependencyScopes(); storage.grants.mockClear();
  expect((await request('claim', runnerToken, { protocol: 1, dependency_cache: true, dependency_cache_format: format })).status).toBe(400);
  expect(storage.grants).not.toHaveBeenCalled();
});
it('a graph lease completes the qualified artifact normally when optional cache capture failed', async () => {
  const prepared = await prepareDependencyScopes(), claim = await (await request('claim', runnerToken, { protocol: 1, dependency_cache: true, dependency_cache_format: 3 })).json();
  expect((await completeDependencyClaim(prepared, claim, { dependency_cache_sha256: undefined })).status).toBe(200);
  expect(await getStore().getDoc(prepared.dependencyCachePath(org, '2'.repeat(64)))).toMatchObject({ key: '2'.repeat(64) });
});
