// Build sources in parts (Core 0.3.134, claim capability `source_parts`): a large frozen publication is
// written as content-addressed parts and a small index, never held whole; engines without the capability,
// and every source within the limits all engines read, keep the single encoded file byte for byte.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath } from '../../lib/publishing/connections';
import { encodeSource, sha256, decodeSourcePart, decodeSourceIndex, encodeSourcePart, encodeSourceIndex, legacySource, MAX_SOURCE_BYTES, MAX_LARGE_SOURCE_BYTES } from '../../lib/builds/contract.mjs';
import { CLAIM_CAPABILITIES, downloadSource, sourcePublication, publicationLoader } from '../../lib/builds/executor.mjs';
import { writeSourceParts } from '../../lib/builds/source-parts';
import { claimReadsSource, assertEngineReadsSource } from '../../lib/builds/source-size';
import { OrganizationBuildQueue, buildTasksPath, type BuildTask } from '../../lib/builds/queue';
import { buildInputPath, engineConfigurationPath, selectionPath, type BuildInput, type EngineConfiguration } from '../../lib/builds/state';
import { readPublicationContent } from '../../../../../scripts/fixtures/static-publication/content.mjs';

const mocks = vi.hoisted(() => ({ objects: new Map<string, Buffer>(), dispatch: vi.fn(async () => 'dispatch-1'),
  grant: vi.fn(async (key: string) => `https://storage.invalid/${key}`) }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (_org: string, work: any) => work({ account: 'a'.repeat(32),
  put: async (key: string, bytes: Buffer) => { mocks.objects.set(key, bytes); }, grant: mocks.grant,
  refresh: async (key: string, bytes: Buffer) => {
    if (mocks.objects.get(key)?.length === bytes.length) return 'reused';
    mocks.objects.set(key, bytes); return 'written';
  },
  read: async (key: string) => { const bytes = mocks.objects.get(key); if (!bytes) throw Error('missing'); return bytes; } }) }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => async () => ({ status: 'queued' }) }));
vi.mock('../../lib/builds/cloudflare', async original => ({ ...await original<typeof import('../../lib/builds/cloudflare')>(), dispatchCloudflareBuild: mocks.dispatch }));
vi.mock('../../lib/publishing/r2-build-credentials', () => ({ customerBuildMediaAccess: vi.fn() }));
vi.mock('../../lib/rate-limit', () => ({ rateLimit: () => ({ allowed: true, remaining: 1, resetAt: 0 }) }));
const { enqueueBuild, frozenPublicationSource } = await import('../../lib/builds/jobs');
const { runnerRequest } = await import('../../lib/builds/runner-http');
const { publicationSourceTree, measurePublicationSource, writePublicationSourceParts } = await import('../../lib/publishing/source-tree');

const repository = fileURLToPath(new URL('../../../../../', import.meta.url));
const fixture = (name: string) => fs.readFile(path.join(repository, 'scripts/fixtures/static-publication', name), 'utf8');
const hex = (value: string) => createHash('sha256').update(value).digest('hex');
let commit: string;

/** A frozen publication: `count` media entries listed in `media` and in the manifest, keys deliberately unsorted. */
function frozenPublication(count: number, padding = 0, pages = 30) {
  const media = Array.from({ length: count }, (_, i) => ({ public_path: `/media/${i}.jpg`, id: `m${i}`, mime_type: 'image/jpeg', sha256: hex(`m${i}`), size_bytes: 1000 + i,
    source_key: `originals/${i}.jpg`, public_key: `public/${i}.jpg`, cdn_url: `https://cdn.example.invalid/${i}.jpg`, alt: `Picture ${i} ${'x'.repeat(padding)}` }));
  return { publication_id: 'b'.repeat(64), core_commit: commit, version_id: 'main', title: 'Site', settings: { zeta: 1, alpha: { b: 2, a: 1 } },
    contentTypes: [{ name: 'article', id: 'article', fields: [{ type: 'text', name: 'body' }] }],
    pages: Array.from({ length: pages }, (_, i) => ({ title: `Page ${i}`, id: `page-${i}`, html_content: `<p>${i}</p>` })),
    media, media_manifest: { site_prefix: 'sites/site', account_id: 'a'.repeat(32), media_recipe: 'v3', entries: media.map(entry => ({ ...entry })) } };
}

beforeEach(async () => {
  const { dir } = makeTmpFixtures();
  await resetDatastore();
  mocks.objects.clear(); vi.clearAllMocks();
  commit = randomBytes(20).toString('hex');
  const location = path.join(dir, 'publication-template.json');
  // The current renderer's files a build source is made from, with this release's content.mjs and media scripts.
  await fs.writeFile(location, JSON.stringify({ format: 'typeroll-publication-template', version: '1', files: {
    'package-lock.json': '{"lockfileVersion":3}', 'scripts/build.mjs': 'console.log("renderer")', 'scripts/content.mjs': await fixture('content.mjs'),
    'scripts/media.mjs': await fixture('media.mjs'), 'packages/site-template/src/lib/publication-validation.mjs': 'export const SEO_VALIDATOR_VERSION = 1;' } }));
  vi.stubEnv('TYPEROLL_SOURCE_SHA', commit);
  vi.stubEnv('TYPEROLL_PUBLICATION_TEMPLATE', location);
});
afterEach(() => vi.unstubAllEnvs());

/** The files of a parts source, read back from build storage through its index. */
function storedParts(org: string, sourceHash: string) {
  const index = decodeSourceIndex(mocks.objects.get(`builds/${org}/sources/${sourceHash}.parts.json`)!, sourceHash);
  const files: Record<string, string> = {};
  for (const part of index.parts) for (const [name, text] of decodeSourcePart(mocks.objects.get(`builds/${org}/sources/parts/${part.sha256}.json`)!, part)) files[name] = text;
  return { index, files };
}

describe('parts contract', () => {
  it('round-trips files in order and refuses a part that does not match its index record', () => {
    const entries: Array<[string, string]> = [['b.txt', 'two'], ['a.txt', 'one “quoted” \u2028'], ['__proto__/x.md', '']];
    const bytes = encodeSourcePart(entries), part = { sha256: sha256(bytes), bytes: bytes.length, files: entries.map(([name]) => name) };
    expect(decodeSourcePart(bytes, part)).toEqual(entries);
    const tampered = Buffer.from(bytes); tampered[tampered.length - 5] ^= 1;
    expect(() => decodeSourcePart(tampered, part)).toThrow('Build source part integrity mismatch');
    expect(() => decodeSourcePart(bytes, { ...part, bytes: bytes.length + 1 })).toThrow('Build source part integrity mismatch');
    expect(() => decodeSourcePart(bytes, { ...part, files: ['a.txt', 'b.txt', '__proto__/x.md'] })).toThrow('Invalid build source part');
    const index = encodeSourceIndex([part]);
    expect(decodeSourceIndex(index, sha256(index)).parts).toEqual([part]);
    expect(() => decodeSourceIndex(index, 'f'.repeat(64))).toThrow('Build source integrity mismatch');
    const duplicate = encodeSourceIndex([part, part]);
    expect(() => decodeSourceIndex(duplicate, sha256(duplicate))).toThrow('Invalid build source index');
    expect(() => encodeSourcePart([['../escape', 'x']])).toThrow();
  });

  it('groups by name boundaries, so an edited file leaves the other parts as they were', async () => {
    const files = Array.from({ length: 400 }, (_, i): [string, string] => [`content/pages/page-${i}.json`, `${i}`.repeat(9000)]);
    const stored = new Map<string, Buffer>();
    const put = async (digest: string, bytes: Buffer) => { if (stored.has(digest)) return 'reused' as const; expect(sha256(bytes)).toBe(digest); stored.set(digest, bytes); return 'written' as const; };
    const first = await writeSourceParts(files, put);
    expect(first.parts).toBeGreaterThan(3);
    expect(first).toMatchObject({ files: 400, written: first.parts, reused: 0 });
    const read = (sourceHash: string, index: Buffer) => decodeSourceIndex(index, sourceHash).parts.flatMap(part => decodeSourcePart(stored.get(part.sha256)!, part));
    expect(read(first.sha256, first.index)).toEqual(files);
    // The same source again stores nothing and has the same identity.
    expect(await writeSourceParts(files, put)).toMatchObject({ sha256: first.sha256, written: 0, reused: first.parts });
    // One edited page and one added page change one or two parts.
    const edited = files.map(([name, text], i): [string, string] => [name, i === 200 ? `${text}!` : text]);
    edited.splice(100, 0, ['content/pages/page-100a.json', 'new']);
    const second = await writeSourceParts(edited, put);
    expect(second.written).toBeLessThanOrEqual(2);
    expect(second.reused).toBeGreaterThanOrEqual(second.parts - 2);
    expect(read(second.sha256, second.index)).toEqual(edited);
    await expect(writeSourceParts([['a', 'x'], ['a', 'y']], put)).rejects.toThrow('Duplicate build source file: a');
  });
});

describe('frozen publication source', () => {
  it('measures exactly the single encoded source', async () => {
    for (const publication of [frozenPublication(0), frozenPublication(7, 10), { ...frozenPublication(3), derived: { list: [{ b: 1, a: 2 }] } }]) {
      const tree = await publicationSourceTree(publication);
      const measured = await measurePublicationSource(publication);
      expect(measured).toMatchObject({ bytes: encodeSource(tree).length, files: Object.keys(tree).length });
    }
  });

  it('writes split media that read back to the single publication.json value, key order included', async () => {
    const publication = frozenPublication(1203, 0);
    const parts = new Map<string, Buffer>();
    const written = await writePublicationSourceParts(publication, async (digest, bytes) => { parts.set(digest, bytes); return 'written'; });
    expect(written.split).toBe(true);
    const files = Object.fromEntries(decodeSourceIndex(written.index, written.sha256).parts.flatMap(part => decodeSourcePart(parts.get(part.sha256)!, part)));
    const tree = await publicationSourceTree(publication);
    expect(Object.keys(files).filter(name => name.startsWith('content/media/'))).toEqual(['content/media/0000.json', 'content/media/0001.json', 'content/media/0002.json']);
    expect(Object.keys(files).some(name => name.startsWith('content/media-manifest/'))).toBe(false);
    // Every other file is the single source's, and publication.json leaves out only the media.
    for (const [name, text] of Object.entries(tree)) if (!['publication.json', 'publication-manifest.json'].includes(name)) expect(files[name]).toBe(text);
    const restored = await sourcePublication(files);
    expect(JSON.stringify(restored)).toBe(JSON.stringify(JSON.parse(tree['publication.json'])));
    const manifest = JSON.parse(files['publication-manifest.json']);
    expect(Object.keys(manifest.files)).toEqual(Object.keys(files).filter(name => name !== 'publication-manifest.json').sort());
    expect(JSON.stringify(await readPublicationContent(JSON.parse(files['publication.json']), async (name: string) => files[name], manifest)))
      .toBe(JSON.stringify(await readPublicationContent(JSON.parse(tree['publication.json']), async (name: string) => tree[name], JSON.parse(tree['publication-manifest.json']))));
  });

  it('keeps media inside publication.json for a frozen renderer that does not read split media', async () => {
    const { dir } = makeTmpFixtures();
    const location = path.join(dir, 'older-template.json');
    const older = (await fixture('content.mjs')).replace('export async function restorePublicationMedia(', 'async function restorePublicationMediaUnused(');
    await fs.writeFile(location, JSON.stringify({ format: 'typeroll-publication-template', version: '1', files: { 'package-lock.json': '{}', 'scripts/build.mjs': 'old', 'scripts/content.mjs': older } }));
    commit = randomBytes(20).toString('hex');
    vi.stubEnv('TYPEROLL_SOURCE_SHA', commit); vi.stubEnv('TYPEROLL_PUBLICATION_TEMPLATE', location);
    const publication = frozenPublication(20);
    const parts = new Map<string, Buffer>();
    const written = await writePublicationSourceParts(publication, async (digest, bytes) => { parts.set(digest, bytes); return 'written'; });
    expect(written.split).toBe(false);
    const files = Object.fromEntries(decodeSourceIndex(written.index, written.sha256).parts.flatMap(part => decodeSourcePart(parts.get(part.sha256)!, part)));
    // The parts hold exactly the single source's files.
    expect(files).toEqual(await publicationSourceTree(publication));
  });

  it('gives the sandbox media scripts the statement they ran before unless media is split', () => {
    expect(publicationLoader(false)).toBe("const publication=JSON.parse(await fs.readFile('/work/publication.json','utf8'));");
    expect(publicationLoader(false, 'bytes')).toBe("const bytes=await fs.readFile('/work/publication.json'); const publication=JSON.parse(bytes);");
    expect(publicationLoader(true)).toContain("await import('../scripts/content.mjs')");
  });
});

describe('queueing, claiming and downloading', () => {
  const org = 'org', runnerToken = 'r'.repeat(43), revision = 'engine-1';
  const engine = { revision, status: 'ready', provider: 'cloudflare', account_id: 'a'.repeat(32), installation_id: 'installation', owner: 'owner', worker_tag: 'worker',
    trigger_uuid: 't'.repeat(36), runner_commit: 'c'.repeat(40), token_hash: sha256(runnerToken), encrypted_token: '', setup_lease_until: 0 } as EngineConfiguration;
  const current = { ...engine, source_bytes: MAX_LARGE_SOURCE_BYTES, source_parts: true } as EngineConfiguration;
  const identity = { org_id: org, site_id: 'site', version_id: 'main', job_id: 'job', publication_id: 'b'.repeat(64), commit: 'c'.repeat(40), branch: 'main' };
  const claim = (body: Record<string, unknown>) => runnerRequest(new Request(`https://app.example.invalid/api/builds/runner/${org}/claim`,
    { method: 'POST', headers: { Authorization: `Bearer ${runnerToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, ...body }) }), org, 'claim');
  const sourceKeys = () => [...mocks.objects.keys()].filter(key => key.includes('/sources/'));
  /** The media index of a step, without the source hash it names. */
  const mediaIndex = (input: BuildInput) => { const { source_sha256: _hash, ...index } = JSON.parse(mocks.objects.get(`builds/${org}/sources/${input.media_source_sha256}.media.json`)!.toString()); return index; };
  /** The fields of a step's input that come from the publication rather than from the form of its source. */
  const publicationInput = (input: BuildInput) => Object.fromEntries(['kind', 'provider', 'storage_account_id', 'validation_configuration_sha256', 'dependency_cache_scope', 'dependency_cache_install_scope',
    'media_scope', 'media_batched', 'media_key_format'].map(field => [field, (input as any)[field]]));
  /** 4,000 manifest entries (a paged media index) and a single-file source of about 42 MiB. */
  const large = () => frozenPublication(4000, 4900);
  beforeEach(async () => {
    await getStore().setDoc(connectionPath(org, 'cloudflare'), { status: 'connected', cloudflare: { account_id: 'a'.repeat(32) } });
    await getStore().setDoc(connectionPath(org, 'github'), { status: 'connected', github: { installation_id: 'installation' } });
    await getStore().setDoc(selectionPath(org), { provider: 'cloudflare', revision: 'selection-1' });
  });

  it('gives every engine the single file of today for a source within the old limits', async () => {
    const publication = frozenPublication(12, 20);
    const bytes = encodeSource(await publicationSourceTree(publication));
    expect(legacySource(bytes.length, 50)).toBe(true);
    for (const config of [engine, current]) {
      mocks.objects.clear();
      const queued = await enqueueBuild(config, identity, frozenPublicationSource(publication));
      expect(mocks.objects.get(`builds/${org}/sources/${sha256(bytes)}.json`)?.equals(bytes)).toBe(true);
      const input = await getStore().getDoc<BuildInput>(buildInputPath(org, queued.key));
      expect(input).toMatchObject({ source_key: `builds/${org}/sources/${sha256(bytes)}.json`, source_bytes: bytes.length });
      expect(input!.source_format).toBeUndefined();
      expect(sourceKeys().some(key => key.includes('/parts/'))).toBe(false);
    }
  });

  it('refuses a large source for an engine that reads neither large sources nor parts, before storing anything', async () => {
    await expect(enqueueBuild(engine, identity, frozenPublicationSource(large()))).rejects.toMatchObject({ status: 409, code: 'build_engine_update_required',
      details: { engine_source_bytes: MAX_SOURCE_BYTES } });
    expect(mocks.objects.size).toBe(0);
    expect(mocks.dispatch).not.toHaveBeenCalled();
    // A single file over what an engine with `source_bytes` reads only fits as parts: the same refusal, before anything is built.
    expect(() => assertEngineReadsSource({ source_bytes: MAX_LARGE_SOURCE_BYTES }, MAX_LARGE_SOURCE_BYTES + 1, 100, false)).toThrow(expect.objectContaining({ code: 'build_engine_update_required' }));
  }, 60_000);

  it('gives a large source to an engine without parts as the identical single file, and as parts to one with them', async () => {
    const publication = large();
    const tree = await publicationSourceTree(publication), bytes = encodeSource(tree);
    expect(bytes.length).toBeGreaterThan(MAX_SOURCE_BYTES);
    const single = await enqueueBuild({ ...engine, source_bytes: MAX_LARGE_SOURCE_BYTES }, identity, frozenPublicationSource(publication));
    expect(mocks.objects.get(`builds/${org}/sources/${sha256(bytes)}.json`)?.equals(bytes)).toBe(true);
    const singleInput = (await getStore().getDoc<BuildInput>(buildInputPath(org, single.key)))!;
    expect(singleInput).toMatchObject({ source_bytes: bytes.length, source_files: Object.keys(tree).length });
    const singleMedia = mediaIndex(singleInput);

    mocks.objects.clear();
    const parts = await enqueueBuild(current, { ...identity, job_id: 'job-2' }, frozenPublicationSource(publication));
    const input = (await getStore().getDoc<BuildInput>(buildInputPath(org, parts.key)))!;
    expect(sourceKeys().some(key => key.endsWith(`${sha256(bytes)}.json`))).toBe(false);
    const { index, files } = storedParts(org, parts.task.identity.source_sha256);
    expect(input).toMatchObject({ source_format: 'parts', source_key: `builds/${org}/sources/${parts.task.identity.source_sha256}.parts.json`, source_bytes: index.bytes, source_files: index.files });
    // Media leave publication.json once, not twice: the parts are well under the single file.
    expect(index.bytes).toBeLessThan(bytes.length * 0.6);
    expect(JSON.stringify(await sourcePublication(files))).toBe(JSON.stringify(JSON.parse(tree['publication.json'])));
    // Everything a step reads besides its source is the same for both forms.
    expect(publicationInput(input)).toEqual(publicationInput(singleInput));
    expect(input).toMatchObject({ media_scope: { total: 4000 }, validation_configuration_sha256: expect.any(String) });
    expect(mediaIndex(input)).toEqual(singleMedia);

    // A claim from an engine without `source_parts` fails the step with a named code before it downloads anything.
    await new OrganizationBuildQueue().cancel(org, single.key);
    await getStore().setDoc(engineConfigurationPath(org), engine);
    await getStore().setDoc(paths.deploy(org, 'site', 'job-2'), { status: 'running', version_id: 'main', git_publication: { publication_id: identity.publication_id, commit: identity.commit, build_task_key: parts.key } });
    const { source_parts: _parts, ...older } = CLAIM_CAPABILITIES;
    expect(claimReadsSource(older, input)).toBe(false);
    expect(claimReadsSource(CLAIM_CAPABILITIES, input)).toBe(true);
    const refused = await claim({ ...older });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'build_engine_update_required' });
    expect(await getStore().getDoc<BuildTask>(`${buildTasksPath(org)}/${parts.key}`)).toMatchObject({ status: 'failed', error_code: 'source_build_engine_update_required' });
  }, 120_000);

  it('grants a current engine its parts, which it downloads, verifies and rebuilds', async () => {
    const publication = large();
    const queued = await enqueueBuild(current, identity, frozenPublicationSource(publication));
    await getStore().setDoc(engineConfigurationPath(org), current);
    await getStore().setDoc(paths.deploy(org, 'site', 'job'), { status: 'running', version_id: 'main', git_publication: { publication_id: identity.publication_id, commit: identity.commit, build_task_key: queued.key } });
    const claimed = await (await claim({ ...CLAIM_CAPABILITIES })).json();
    const { index, files } = storedParts(org, queued.task.identity.source_sha256);
    expect(claimed).toMatchObject({ key: queued.key, source_format: 'parts', source_url: `https://storage.invalid/builds/${org}/sources/${queued.task.identity.source_sha256}.parts.json` });
    expect(claimed.source_parts).toEqual(index.parts.map(part => ({ sha256: part.sha256, url: `https://storage.invalid/builds/${org}/sources/parts/${part.sha256}.json` })));

    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-parts-'));
    try {
      const objects = new Map(mocks.objects);
      const fetchImpl = vi.fn(async (url: URL) => {
        const bytes = objects.get(url.pathname.slice(1));
        return bytes ? new Response(new Uint8Array(bytes), { headers: { 'content-length': String(bytes.length) } }) : new Response(null, { status: 404 });
      });
      const downloaded = await downloadSource(claimed, { fetchImpl, directory });
      expect(Object.keys(downloaded)).toEqual(Object.keys(files));
      expect(downloaded).toEqual(files);
      expect(fetchImpl).toHaveBeenCalledTimes(1 + new Set(index.parts.map(part => part.sha256)).size);
      expect(await fs.readdir(directory)).toEqual([]);
      // A changed part is refused, and so is a part the claim grants no URL for.
      const [first] = index.parts;
      const changed = Buffer.from(objects.get(`builds/${org}/sources/parts/${first.sha256}.json`)!); changed[20] ^= 1;
      objects.set(`builds/${org}/sources/parts/${first.sha256}.json`, changed);
      await expect(downloadSource(claimed, { fetchImpl, directory })).rejects.toThrow('Build source part integrity mismatch');
      await expect(downloadSource({ ...claimed, source_parts: claimed.source_parts.slice(1) }, { fetchImpl, directory })).rejects.toThrow('build_source_part_unavailable');
      await expect(downloadSource({ ...claimed, identity: { ...claimed.identity, source_sha256: 'f'.repeat(64) } }, { fetchImpl, directory })).rejects.toThrow('Build source integrity mismatch');
      expect(await fs.readdir(directory)).toEqual([]);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  }, 120_000);

  it('reuses the parts of an earlier publication and writes only what changed', async () => {
    const publication = large();
    const logs: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation(value => { logs.push(String(value)); });
    try {
      await enqueueBuild(current, identity, frozenPublicationSource(publication));
      publication.pages[3].title = 'Edited';
      await enqueueBuild(current, { ...identity, job_id: 'job-2', publication_id: 'd'.repeat(64) }, frozenPublicationSource(publication));
    } finally { log.mockRestore(); }
    const reports = logs.filter(line => line.includes('"build_source_parts"')).map(line => JSON.parse(line));
    expect(reports).toHaveLength(2);
    expect(reports[0]).toMatchObject({ reused: 0, split_media: true });
    expect(reports[0].written).toBe(reports[0].parts);
    expect(reports[1].written).toBeLessThanOrEqual(3);
    expect(reports[1].reused).toBeGreaterThanOrEqual(reports[1].parts - 3);
  }, 120_000);
});
