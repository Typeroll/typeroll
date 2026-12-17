// Large build sources (Core 0.3.134): a source over 32 MiB or 10,000 files is queued only for an
// engine that advertises `source_bytes`, a claim re-checks it, and engines from before keep
// reading every source they read before, byte for byte.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath } from '../../lib/publishing/connections';
import { encodeSource, decodeSource, sha256, legacySource, BUILD_PROTOCOL, BUILD_RUNTIME, MAX_SOURCE_BYTES, MAX_SOURCE_FILES, MAX_LARGE_SOURCE_BYTES, MAX_LARGE_SOURCE_FILES } from '../../lib/builds/contract.mjs';
import { CLAIM_CAPABILITIES, downloadSource } from '../../lib/builds/executor.mjs';
import { encodeBuildSource, engineSourceBytes, claimReadsSource } from '../../lib/builds/source-size';
import { engineUpdateFixes, buildFailureMessage } from '../../lib/builds/failure-message';
import { OrganizationBuildQueue, buildTasksPath, type BuildTask } from '../../lib/builds/queue';
import { buildInputPath, engineConfigurationPath, selectionPath, type BuildInput, type EngineConfiguration } from '../../lib/builds/state';

const mocks = vi.hoisted(() => ({ objects: new Map<string, Buffer>(), dispatch: vi.fn(async () => 'dispatch-1'),
  grant: vi.fn(async (key: string) => `https://storage.invalid/${key}`) }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (_org: string, work: any) => work({ account: 'a'.repeat(32),
  put: async (key: string, bytes: Buffer) => { mocks.objects.set(key, bytes); }, grant: mocks.grant,
  read: async (key: string) => { const bytes = mocks.objects.get(key); if (!bytes) throw Error('missing'); return bytes; } }) }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => async () => ({ status: 'queued' }) }));
vi.mock('../../lib/builds/cloudflare', async original => ({ ...await original<typeof import('../../lib/builds/cloudflare')>(), dispatchCloudflareBuild: mocks.dispatch }));
vi.mock('../../lib/publishing/r2-build-credentials', () => ({ customerBuildMediaAccess: vi.fn() }));
vi.mock('../../lib/rate-limit', () => ({ rateLimit: () => ({ allowed: true, remaining: 1, resetAt: 0 }) }));
const { enqueueBuild } = await import('../../lib/builds/jobs');
const { runnerRequest } = await import('../../lib/builds/runner-http');

/** The encoder every Core before 0.3.134 used, and every engine before it re-encodes with. */
const previousEncode = (files: Record<string, string>) => Buffer.from(JSON.stringify({ protocol: BUILD_PROTOCOL, files }));
/** A source just over 32 MiB: three plain files, quick to build and hash. */
const largeFiles = () => ({ 'publication.json': JSON.stringify({ publication_id: 'b'.repeat(64), settings: {}, contentTypes: [] }), 'publication-manifest.json': '{"files":{}}',
  'packages/site-template/src/lib/publication-validation.mjs': 'export const SEO_VALIDATOR_VERSION = 1;',
  'content/a.txt': 'a'.repeat(12 * 1024 * 1024), 'content/b.txt': 'b'.repeat(12 * 1024 * 1024), 'content/c.txt': 'c'.repeat(9 * 1024 * 1024) });

describe('build source encoding', () => {
  it('writes the same bytes as before, so source_sha256 of an existing source does not change', () => {
    const files = { 'publication.json': JSON.stringify({ title: 'Café “quoted” \\ \u2028 😀', html: '<p>\n\t"x"</p>' }), '10': 'numeric name sorts first',
      'pages/ä/ö.md': '# Ünïcödé\r\n', 'lone.txt': 'lone \ud800 surrogate', 'empty.txt': '', 'scripts/build.mjs': 'console.log("\\u0000")' };
    const bytes = encodeSource(files);
    expect(bytes.equals(previousEncode(files))).toBe(true);
    expect(sha256(bytes)).toBe(sha256(previousEncode(files)));
    expect(decodeSource(bytes, sha256(bytes))).toEqual(files);
    expect(Object.keys(decodeSource(bytes, sha256(bytes), { maxBytes: MAX_LARGE_SOURCE_BYTES }))).toEqual(Object.keys(files));
  });

  it('decodes a source over 32 MiB only with a larger limit, identically to JSON.parse', () => {
    const files = largeFiles(), bytes = encodeSource(files);
    expect(bytes.length).toBeGreaterThan(MAX_SOURCE_BYTES);
    expect(bytes.equals(previousEncode(files))).toBe(true);
    expect(() => decodeSource(bytes, sha256(bytes))).toThrow('Build source integrity mismatch');
    const decoded = decodeSource(bytes, sha256(bytes), { maxBytes: MAX_LARGE_SOURCE_BYTES });
    expect(Object.keys(decoded)).toEqual(Object.keys(files));
    expect(decoded['content/c.txt']).toBe(files['content/c.txt']);
  });

  it('refuses a large source that is not in the exact encoded form', () => {
    const files = largeFiles(), canonical = encodeSource(files).toString('utf8');
    const variants = [canonical.replace('{"protocol":1,"files":{', '{"protocol":1, "files":{'), canonical.replace('"publication.json"', '"content/a.txt"'),
      canonical.slice(0, -1) + '} ', canonical.replace('{"protocol":1', '{"protocol":2')];
    for (const variant of variants) {
      const bytes = Buffer.from(variant);
      expect(() => decodeSource(bytes, sha256(bytes), { maxBytes: MAX_LARGE_SOURCE_BYTES })).toThrow();
    }
  });

  it('allows 200,000 files for current engines and 10,000 for older ones', () => {
    const many = Object.fromEntries(Array.from({ length: MAX_SOURCE_FILES + 1 }, (_, i) => [`p/${i}.md`, 'x']));
    const bytes = encodeBuildSource(many);
    expect(legacySource(bytes.length, MAX_SOURCE_FILES + 1)).toBe(false);
    expect(() => decodeSource(bytes, sha256(bytes))).toThrow();
    expect(Object.keys(decodeSource(bytes, sha256(bytes), { maxBytes: MAX_LARGE_SOURCE_BYTES }))).toHaveLength(MAX_SOURCE_FILES + 1);
    const tooMany = Object.fromEntries(Array.from({ length: MAX_LARGE_SOURCE_FILES + 1 }, (_, i) => [`p/${i}`, '']));
    let failure: any;
    try { encodeBuildSource(tooMany); } catch (error) { failure = error; }
    expect(failure).toMatchObject({ status: 409, code: 'build_source_too_large', details: { source_files: MAX_LARGE_SOURCE_FILES + 1, limit_files: MAX_LARGE_SOURCE_FILES } });
  });

  it('names a source over the hard cap of current engines', () => {
    expect(MAX_LARGE_SOURCE_BYTES).toBe(512 * 1024 * 1024);
    expect(() => encodeSource(largeFiles(), { maxBytes: MAX_SOURCE_BYTES })).toThrow(expect.objectContaining({ code: 'build_source_too_large', limit: MAX_SOURCE_BYTES }));
  });
});

describe('engine capability', () => {
  it('advertises source_bytes from the executor; engines without it read 32 MiB', () => {
    expect(CLAIM_CAPABILITIES.source_bytes).toBe(MAX_LARGE_SOURCE_BYTES);
    expect(engineSourceBytes(undefined)).toBe(MAX_SOURCE_BYTES);
    expect(engineSourceBytes({ source_bytes: MAX_LARGE_SOURCE_BYTES * 2 })).toBe(MAX_LARGE_SOURCE_BYTES);
    expect(claimReadsSource({}, {})).toBe(true);
    expect(claimReadsSource({}, { source_bytes: MAX_SOURCE_BYTES, source_files: MAX_SOURCE_FILES })).toBe(true);
    expect(claimReadsSource({}, { source_bytes: MAX_SOURCE_BYTES + 1, source_files: 1 })).toBe(false);
    expect(claimReadsSource({ source_bytes: 'big' }, { source_bytes: 1, source_files: MAX_SOURCE_FILES + 1 })).toBe(false);
    expect(claimReadsSource(CLAIM_CAPABILITIES, { source_bytes: 300 * 1024 * 1024, source_files: MAX_LARGE_SOURCE_FILES })).toBe(true);
  });

  it('treats the claim refusal as a failure an updated engine fixes', () => {
    expect(engineUpdateFixes('source_build_engine_update_required')).toBe(true);
    expect(buildFailureMessage('source_build_engine_update_required', { cause: 'The publication source is 40.0 MiB.', lines: [] }))
      .toMatch(/^The build failed while downloading the frozen site source: this build engine is older than this source requires\. Cause: The publication source is 40\.0 MiB\. Update the build engine, then publish again\. \(source_build_engine_update_required\)$/);
  });
});

describe('executor download', () => {
  let directory: string;
  beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-source-')); });
  afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }); });
  const served = (bytes: Buffer) => vi.fn(async () => new Response(new ReadableStream({ start(controller) {
    for (let offset = 0; offset < bytes.length; offset += 4 * 1024 * 1024) controller.enqueue(new Uint8Array(bytes.subarray(offset, offset + 4 * 1024 * 1024)));
    controller.close();
  } }), { headers: { 'content-length': String(bytes.length) } }));

  it('streams a source over 32 MiB to disk and decodes it when it advertises the capability', async () => {
    const files = largeFiles(), bytes = encodeSource(files), fetchImpl = served(bytes);
    const job = { source_url: 'https://account.r2.cloudflarestorage.com/source', source_bytes: bytes.length, identity: { source_sha256: sha256(bytes) } };
    const decoded = await downloadSource(job, { fetchImpl, directory });
    expect(decoded['content/a.txt']).toBe(files['content/a.txt']);
    expect(await fs.readdir(directory)).toEqual([]);
    // The declared size extends the download's time limit.
    expect((fetchImpl.mock.calls[0] as any)[1].signal).toBeInstanceOf(AbortSignal);
    // An executor limited to 32 MiB refuses it before reading the body.
    await expect(downloadSource(job, { fetchImpl: served(bytes), directory, maxBytes: MAX_SOURCE_BYTES })).rejects.toThrow('build_transfer_failed');
    await expect(downloadSource({ ...job, identity: { source_sha256: 'f'.repeat(64) } }, { fetchImpl: served(bytes), directory })).rejects.toThrow('Build source integrity mismatch');
    expect(await fs.readdir(directory)).toEqual([]);
  });

  it('reads a small source as before', async () => {
    const files = { 'publication.json': '{}' }, bytes = encodeSource(files);
    expect(await downloadSource({ source_url: 'https://account.r2.cloudflarestorage.com/source', identity: { source_sha256: sha256(bytes) } }, { fetchImpl: served(bytes), directory })).toEqual(files);
  });
});

describe('queueing and claiming', () => {
  const org = 'org', runnerToken = 'r'.repeat(43), revision = 'engine-1';
  const engine = { revision, status: 'ready', provider: 'cloudflare', account_id: 'a'.repeat(32), installation_id: 'installation', owner: 'owner', worker_tag: 'worker',
    trigger_uuid: 't'.repeat(36), runner_commit: 'c'.repeat(40), token_hash: sha256(runnerToken), encrypted_token: '', setup_lease_until: 0 } as EngineConfiguration;
  const identity = { org_id: org, site_id: 'site', version_id: 'main', job_id: 'job', publication_id: 'b'.repeat(64), commit: 'c'.repeat(40), branch: 'main' };
  const claim = (body: Record<string, unknown>) => runnerRequest(new Request(`https://app.example.invalid/api/builds/runner/${org}/claim`,
    { method: 'POST', headers: { Authorization: `Bearer ${runnerToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, ...body }) }), org, 'claim');
  beforeEach(async () => {
    makeTmpFixtures(); await resetDatastore(); mocks.objects.clear(); vi.clearAllMocks();
    await getStore().setDoc(connectionPath(org, 'cloudflare'), { status: 'connected', cloudflare: { account_id: 'a'.repeat(32) } });
    await getStore().setDoc(connectionPath(org, 'github'), { status: 'connected', github: { installation_id: 'installation' } });
    await getStore().setDoc(selectionPath(org), { provider: 'cloudflare', revision: 'selection-1' });
  });

  it('refuses to queue a large source for an engine from before Core 0.3.134, before storing or dispatching it', async () => {
    let failure: any;
    try { await enqueueBuild(engine, identity, largeFiles()); } catch (error) { failure = error; }
    expect(failure).toMatchObject({ status: 409, code: 'build_engine_update_required', details: { source_files: 6, engine_source_bytes: MAX_SOURCE_BYTES, auto_update: false } });
    expect(failure.message).toMatch(/^The publication source is 33\.0 MiB in 6 files\. Build engines installed before Core 0\.3\.134 build sources up to 32\.0 MiB and 10,000 files; .* Update the build engine in Publishing → Builds .*The live site is unchanged\.$/);
    expect(mocks.objects.size).toBe(0);
    expect(mocks.dispatch).not.toHaveBeenCalled();
    await getStore().updateDoc(selectionPath(org), { auto_update: true });
    await expect(enqueueBuild(engine, identity, largeFiles())).rejects.toThrow(/Automatic engine updates are on: when no other build is running, the next publication updates the engine before it builds/);
  });

  it('queues a large source for a current engine and records its size; a claim without the capability fails it with a named code', async () => {
    const files = largeFiles();
    const queued = await enqueueBuild({ ...engine, source_bytes: MAX_LARGE_SOURCE_BYTES }, identity, files);
    const bytes = encodeSource(files);
    expect(mocks.objects.get(`builds/${org}/sources/${sha256(bytes)}.json`)?.equals(bytes)).toBe(true);
    expect(await getStore().getDoc<BuildInput>(buildInputPath(org, queued.key))).toMatchObject({ source_bytes: bytes.length, source_files: 6 });
    await getStore().setDoc(engineConfigurationPath(org), engine);
    await getStore().setDoc(paths.deploy(org, 'site', 'job'), { status: 'running', version_id: 'main', git_publication: { publication_id: identity.publication_id, commit: identity.commit, build_task_key: queued.key } });
    // An engine from before Core 0.3.134 claims without source_bytes.
    const refused = await claim({ protocol: 1, render_cache: true, render_checkpoint: true, upload_retry: true });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'build_engine_update_required' });
    const failed = await getStore().getDoc<BuildTask>(`${buildTasksPath(org)}/${queued.key}`);
    expect(failed).toMatchObject({ status: 'failed', error_code: 'source_build_engine_update_required', token_hash: null });
    expect(failed!.error_detail?.cause).toMatch(/^The publication source is 33\.0 MiB in 6 files\./);
  });

  it('hands a large source to an engine that advertises enough, with its size', async () => {
    const queued = await enqueueBuild({ ...engine, source_bytes: MAX_LARGE_SOURCE_BYTES }, identity, largeFiles());
    await getStore().setDoc(engineConfigurationPath(org), engine);
    await getStore().setDoc(paths.deploy(org, 'site', 'job'), { status: 'running', version_id: 'main', git_publication: { publication_id: identity.publication_id, commit: identity.commit, build_task_key: queued.key } });
    const input = await getStore().getDoc<BuildInput>(buildInputPath(org, queued.key));
    // Too small an advertised limit is refused like none.
    expect((await claim({ protocol: 1, source_bytes: input!.source_bytes! - 1 })).status).toBe(409);
    await new OrganizationBuildQueue().requeue(org, queued.key, revision);
    const claimed = await (await claim({ ...CLAIM_CAPABILITIES })).json();
    expect(claimed).toMatchObject({ key: queued.key, kind: 'publication', source_bytes: input!.source_bytes });
  });
});
