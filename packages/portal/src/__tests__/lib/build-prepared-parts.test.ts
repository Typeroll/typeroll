import { beforeEach, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath } from '../../lib/publishing/connections';
import { OrganizationBuildQueue, buildTasksPath } from '../../lib/builds/queue';
import { engineConfigurationPath, buildInputPath, assetCachePath } from '../../lib/builds/state';
import { enginePath } from '../../lib/builds/cloudflare';
import { runnerRequest } from '../../lib/builds/runner-http';
import { encodeSource, encodeArtifact, sha256, outputDigest, BUILD_PROTOCOL, BUILD_RUNTIME } from '../../lib/builds/contract.mjs';
import { preparedEntryParts } from '../../lib/builds/direct-upload.mjs';

// Prepared media metadata parts (executor.mjs storePreparedParts / readPreparedParts): the coordinator's grants.
const storage = vi.hoisted(() => ({ objects: new Map<string, Buffer>(), grants: vi.fn(async (key: string, write = false) => `https://storage.invalid/${key}?write=${write}`) }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (_org: string, fn: any) => fn({ account: 'a'.repeat(32), read: async (key: string) => { const bytes = storage.objects.get(key); if (!bytes) throw Error('missing'); return bytes; },
  stream: async function* (key: string) { const bytes = storage.objects.get(key); if (!bytes) throw Error('missing'); yield bytes; }, grant: storage.grants }) }));
vi.mock('../../lib/publishing/r2-build-credentials', () => ({ customerBuildMediaAccess: vi.fn() }));
vi.mock('../../lib/rate-limit', () => ({ rateLimit: () => ({ allowed: true, remaining: 1, resetAt: 0 }) }));
vi.mock('../../lib/deploy/queue', () => ({ getDeployQueue: () => ({ enqueue: vi.fn(async () => {}) }) }));
const runnerToken = 'r'.repeat(43), org = 'org', revision = 'engine-1';
const identity = { org_id: org, site_id: 'site', version_id: 'main', job_id: 'job', publication_id: 'b'.repeat(64), commit: 'c'.repeat(40), branch: 'main', protocol: BUILD_PROTOCOL, node_version: BUILD_RUNTIME, source_sha256: '' };
const request = (action: string, token = runnerToken, data = {}) => runnerRequest(new Request('https://app.example.invalid/api/builds/runner/org/' + action,
  { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, ...data }) }), org, action);
/** The capabilities an engine from before prepared parts claims with, and the current one. */
const OLD_ENGINE = { protocol: 1, asset_cache: true, upload_retry: true };
const NEW_ENGINE = { ...OLD_ENGINE, prepared_parts: true };

async function prepare(job = 'job') {
  const source = encodeSource({ 'publication.json': JSON.stringify({ publication_id: identity.publication_id }) });
  const frozen = { ...identity, job_id: job, source_sha256: sha256(source) };
  const queued = await new OrganizationBuildQueue().enqueue(frozen, revision, 0);
  storage.objects.set('builds/org/sources/source.json', source);
  await getStore().setDoc(buildInputPath(org, queued.key), { validation_source_sha256: 'd'.repeat(64), validation_configuration_sha256: 'e'.repeat(64),
    source_key: 'builds/org/sources/source.json', kind: 'publication', storage_account_id: 'a'.repeat(32) });
  await getStore().setDoc(engineConfigurationPath(org), { revision, status: 'ready', account_id: 'a'.repeat(32), installation_id: 'installation', token_hash: sha256(runnerToken), qualification_key: 'none' });
  await getStore().setDoc(paths.deploy(org, 'site', job), { status: 'running', version_id: 'main' });
  return { frozen, key: queued.key };
}

/** Complete a claimed step with a direct upload receipt carrying `prepared` (inline entries or part references). */
async function complete(frozen: typeof identity, key: string, claim: { token: string; lease_id: string }, prepared: Record<string, unknown>) {
  const markerPath = '.well-known/typeroll/publication.json', marker = Buffer.from(JSON.stringify({ id: frozen.publication_id }));
  const receipt = { format: 1, target: { account: 'a'.repeat(32), project: 'site' }, files: { [markerPath]: { sha256: sha256(marker), size: marker.length }, 'index.html': { sha256: sha256('hello'), size: 5 } },
    controls: {}, manifest: { ['/' + markerPath]: 'a'.repeat(32), '/index.html': 'b'.repeat(32) }, ...prepared };
  const artifact = encodeArtifact(frozen, { '.typeroll-direct-upload.json': Buffer.from(JSON.stringify(receipt)), [markerPath]: marker });
  storage.objects.set(`builds/org/tasks/${key}/${claim.lease_id}/artifact.json`, artifact);
  const seo = { version: 1, publication_id: frozen.publication_id, source_sha256: 'd'.repeat(64), configuration_sha256: 'e'.repeat(64), artifact_tree_sha256: outputDigest(receipt.files),
    checked_pages: 1, passed: true, error_count: 0, warning_count: 0, errors: [], warnings: [] };
  const response = await request('complete', claim.token, { key, lease_id: claim.lease_id, seo_report: seo, sha256: sha256(artifact) });
  expect(response.status).toBe(200);
  return sha256(artifact);
}

/** Prepared metadata for `count` media items, split into parts of at most 2 KiB. */
function parts(count: number) {
  const entries = Object.fromEntries(Array.from({ length: count }, (_, i) => [sha256(`entry-${i}`), { media: [{ id: `m${i}` }],
    files: [{ path: `/media/m${i}.webp`, sha256: sha256(`file-${i}`), size: 100 }] }]));
  return preparedEntryParts(entries, { partBytes: 2048 });
}

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); storage.objects.clear(); storage.grants.mockClear();
  await getStore().setDoc(connectionPath(org, 'cloudflare'), { status: 'connected', cloudflare: { account_id: 'a'.repeat(32) } });
  await getStore().setDoc(connectionPath(org, 'github'), { status: 'connected', github: { installation_id: 'installation' } });
  await getStore().setDoc(enginePath(org), { revision: 'public-revision', enabled: false, state: 'qualification_required' });
});

it('answers only a claim that declares prepared_parts and grants part writes under the attempt\'s own lease', async () => {
  const { key } = await prepare();
  const claim = await (await request('claim', runnerToken, NEW_ENGINE)).json();
  expect(claim.prepared_parts_supported).toBe(true);
  const digest = 'f'.repeat(64);
  const grant = await request('prepared-part', claim.token, { key, lease_id: claim.lease_id, sha256: digest });
  expect(await grant.json()).toEqual({ url: `https://storage.invalid/builds/org/tasks/${key}/${claim.lease_id}/prepared/${digest}.json?write=true` });
  expect(storage.grants).toHaveBeenLastCalledWith(`builds/org/tasks/${key}/${claim.lease_id}/prepared/${digest}.json`, true, 'application/octet-stream');
  for (const value of ['F'.repeat(64), '../x', 'a'.repeat(63), undefined]) expect((await request('prepared-part', claim.token, { key, lease_id: claim.lease_id, sha256: value })).status).toBe(400);
  // Only the step's own lease token writes.
  expect((await request('prepared-part', runnerToken, { key, lease_id: claim.lease_id, sha256: digest })).status).toBe(409);
});

it('keeps an older engine\'s claim, receipt pointer and asset cache answer exactly as before', async () => {
  const { frozen, key } = await prepare();
  const claim = await (await request('claim', runnerToken, OLD_ENGINE)).json();
  expect(claim).not.toHaveProperty('prepared_parts_supported');
  const artifact = await complete(frozen, key, claim, { prepared_entries: {} });
  const pointer = await getStore().getDoc<Record<string, unknown>>(assetCachePath(frozen));
  expect(pointer).toMatchObject({ key, lease: claim.lease_id, sha256: artifact });
  expect(pointer).not.toHaveProperty('prepared_parts');
  const next = await prepare('job-2');
  const again = await (await request('claim', runnerToken, OLD_ENGINE)).json();
  expect(again.key).toBe(next.key);
  expect(again.asset_cache).toEqual({ url: `https://storage.invalid/builds/org/tasks/${key}/${claim.lease_id}/artifact.json?write=false`, sha256: artifact, identity: frozen });
});

it('records where a receipt\'s parts are and lists read grants for them to the next engine that reads parts', async () => {
  const { frozen, key } = await prepare();
  const claim = await (await request('claim', runnerToken, NEW_ENGINE)).json();
  const { refs } = parts(30);
  expect(refs.length).toBeGreaterThan(1);
  await complete(frozen, key, claim, { prepared_parts: refs });
  expect(await getStore().getDoc(assetCachePath(frozen))).toMatchObject({ key, lease: claim.lease_id, prepared_parts: { key, lease: claim.lease_id, refs } });
  await prepare('job-2');
  const next = await (await request('claim', runnerToken, NEW_ENGINE)).json();
  expect(next.asset_cache.prepared_parts).toEqual(refs.map(ref => ({ sha256: ref.sha256,
    url: `https://storage.invalid/builds/org/tasks/${key}/${claim.lease_id}/prepared/${ref.sha256}.json?write=false` })));
});

it('does not list parts to an engine that cannot read them, or parts a later pointer does not own', async () => {
  const { frozen, key } = await prepare();
  const claim = await (await request('claim', runnerToken, NEW_ENGINE)).json();
  await complete(frozen, key, claim, { prepared_parts: parts(30).refs });
  const second = await prepare('job-2');
  const older = await (await request('claim', runnerToken, OLD_ENGINE)).json();
  expect(older.key).toBe(second.key);
  expect(older.asset_cache).not.toHaveProperty('prepared_parts');
  // The older engine's completion replaces the pointer; the parts it still names belong to the previous step.
  await complete(second.frozen, second.key, older, { prepared_entries: {} });
  expect((await getStore().getDoc<any>(assetCachePath(frozen))).prepared_parts.key).toBe(key);
  await prepare('job-3');
  const next = await (await request('claim', runnerToken, NEW_ENGINE)).json();
  expect(next.asset_cache).toMatchObject({ sha256: expect.any(String) });
  expect(next.asset_cache).not.toHaveProperty('prepared_parts');
});

it('names the attempt that kept the upload artifact when a retried upload completes with its parts', async () => {
  const { frozen, key } = await prepare();
  const claim = await (await request('claim', runnerToken, NEW_ENGINE)).json();
  const { refs } = parts(30), kept = '12345678-1234-1234-1234-123456789012';
  const markerPath = '.well-known/typeroll/publication.json', marker = Buffer.from(JSON.stringify({ id: frozen.publication_id }));
  const tree = outputDigest({ [markerPath]: { sha256: sha256(marker), size: marker.length }, 'index.html': { sha256: sha256('hello'), size: 5 } });
  // This attempt uploads the artifact an earlier attempt kept (executeBuild's upload_retry path), copying its part references.
  await getStore().updateDoc(`${buildTasksPath(org)}/${key}`, { upload_retry_pending: true,
    upload_artifact: { lease: kept, index_sha256: 'c'.repeat(64), tree_sha256: tree, parts: 1, part_sha256: ['d'.repeat(64)], files: 2, bytes: 10, recorded_at: 1, uploaded: {} } });
  await complete(frozen, key, claim, { prepared_parts: refs });
  expect(await getStore().getDoc(assetCachePath(frozen))).toMatchObject({ key, lease: claim.lease_id, prepared_parts: { key, lease: kept, refs } });
});
