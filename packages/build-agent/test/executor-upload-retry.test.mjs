// Retained upload artifacts (packages/portal/src/lib/builds/direct-upload.mjs): an engine that claimed with
// `upload_retry` keeps the validated output before its upload, and a retry uploads the same artifact again
// without building. Offline: storage, the coordinator, Pages and the uploader are in-memory fakes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { describeStaticOutput, mergeDirectReceipt, recordUploadedPart, retainUploadArtifact, uploadRetainedArtifact, validateUploadArtifactIndex } from '../../portal/src/lib/builds/direct-upload.mjs';
import { BUILD_RUNTIME, outputDigest } from '../../portal/src/lib/builds/contract.mjs';

const executor = fileURLToPath(new URL('../../portal/src/lib/builds/executor.mjs', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const publicationId = 'b'.repeat(64);
const identity = { protocol: 1, org_id: 'org_1', site_id: 'site_1', version_id: 'main', job_id: 'job_1', publication_id: publicationId,
  source_sha256: 'c'.repeat(64), commit: 'd'.repeat(40), branch: 'main', node_version: BUILD_RUNTIME };
const pagesHash = bytes => sha(bytes).slice(0, 32);

/** A built site in a temporary dist, described and approved like the executor's artifact stage. */
async function builtSite() {
  const root = await fs.mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'upload-retry-'));
  const dist = path.join(root, 'dist');
  const files = {
    'index.html': '<h1>Home</h1>', 'about/index.html': '<h1>About</h1>', 'news/index.html': '<h1>News</h1>'.repeat(40),
    'assets/site.css': 'body{margin:0}'.repeat(30), '_headers': '/*\n  X-Frame-Options: DENY\n',
    '.well-known/typeroll/publication.json': JSON.stringify({ id: publicationId, routes: ['/', '/about/', '/news/'] }),
  };
  for (const [name, text] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(dist, name)), { recursive: true }); await fs.writeFile(path.join(dist, name), text); }
  const description = await describeStaticOutput(dist);
  const reused = { files: { 'media/photo.webp': { sha256: 'e'.repeat(64), size: 1234 } }, manifest: { '/media/photo.webp': 'f'.repeat(32) } };
  const validation = { version: 1, publication_id: publicationId, source_sha256: 'a'.repeat(64), configuration_sha256: '9'.repeat(64),
    artifact_tree_sha256: outputDigest({ ...description.files, ...reused.files }), checked_pages: 3, passed: true, error_count: 0, warning_count: 0, errors: [], warnings: [] };
  const marker = await fs.readFile(path.join(dist, '.well-known/typeroll/publication.json'));
  return { root, dist, description, reused, validation, marker };
}

/** The coordinator's grants and checkpoints, and the private storage behind them. */
function coordinator() {
  const objects = new Map(), checkpoints = [];
  const request = async (action, body) => {
    if (action === 'upload-artifact') return { url: `https://storage.invalid/${body.object}-${body.index ?? 'index'}` };
    if (action === 'upload-checkpoint') {
      checkpoints.push(body);
      if (body.mode === 'artifact') {
        // The coordinator checks the stored index before it records the artifact.
        const bytes = objects.get('https://storage.invalid/index-index');
        assert.equal(sha(bytes), body.index_sha256);
        validateUploadArtifactIndex(JSON.parse(bytes.toString('utf8')), identity, { source_sha256: 'a'.repeat(64), configuration_sha256: '9'.repeat(64) });
        return { ok: true, retained: true };
      }
      return { ok: true };
    }
    throw Error(`unexpected ${action}`);
  };
  const put = async (url, bytes) => { objects.set(url, Buffer.from(bytes)); };
  const get = async (object, index) => {
    const bytes = objects.get(`https://storage.invalid/${object}-${index ?? 'index'}`);
    if (!bytes) throw Error('build_transfer_failed');
    return bytes;
  };
  return { objects, checkpoints, request, put, get };
}

/** The official uploader: reads the directory it is given and returns the Pages manifest. */
function uploader({ fail = false } = {}) {
  const runs = [];
  const uploadPart = async (directory, jwt) => {
    assert.equal(jwt, 'jwt');
    const manifest = {};
    async function walk(dir, prefix = '') {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) await walk(path.join(dir, entry.name), prefix + entry.name + '/');
        else manifest['/' + prefix + entry.name] = pagesHash(await fs.readFile(path.join(dir, entry.name)));
      }
    }
    await walk(directory);
    runs.push(Object.keys(manifest).sort());
    if (fail) throw Object.assign(Error('build_process_exit_1'), { output: 'upload stopped' });
    return manifest;
  };
  return { runs, uploadPart };
}

const grant = async () => ({ jwt: 'jwt', target: { account: 'a'.repeat(32), project: 'site-project' } });
/** Pages check-missing: answers which of the asked hashes it does not have. */
const pages = (stored, calls = []) => async (url, init) => {
  assert.equal(url, 'https://api.cloudflare.com/client/v4/pages/assets/check-missing');
  const { hashes } = JSON.parse(init.body); calls.push(hashes);
  return new Response(JSON.stringify({ success: true, result: hashes.filter(hash => !stored.has(hash)) }), { status: 200 });
};
const quiet = () => {};

test('an engine without upload_retry keeps today\'s path: no artifact is kept and nothing is retried', async () => {
  const source = await fs.readFile(executor, 'utf8');
  const body = source.slice(source.indexOf('export async function executeBuild('));
  // Keeping the artifact needs the coordinator's answer to a claim that declared the capability.
  assert.match(body, /if \(job\.upload_retry_supported === true\) \{[\s\S]*?retainUploadArtifact\(/);
  assert.ok(body.indexOf('if (job.kind === \'publication\' && job.direct_upload && job.upload_retry)') < body.indexOf('await fetchImpl(storageUrl(job.source_url)'),
    'a retry starts before any source is downloaded: nothing is built');
  assert.equal((body.match(/uploadRetainedArtifact\(/g) ?? []).length, 1, 'only a claim with upload_retry uploads a kept artifact');
  // Without the coordinator's answer the upload runs are the existing chunks.
  assert.match(body, /let chunks = planUploadChunks\(description\.files\), retained = false;/);
});

test('a kept artifact is uploaded again after an upload failure, without building, and completes with the approved receipt', async () => {
  const site = await builtSite();
  try {
    const store = coordinator();
    const kept = await retainUploadArtifact({ dist: site.dist, identity, description: site.description, reused: site.reused, validation: site.validation, marker: site.marker,
      request: store.request, put: store.put, log: quiet, partBytes: 600 });
    assert.equal(kept.retained, true);
    assert.ok(kept.chunks.length >= 2, 'small parts: several upload runs');
    assert.deepEqual(kept.chunks.flat().sort(), Object.keys(site.description.files).filter(name => name !== '_headers').sort(), 'control files travel in the receipt');
    const index = JSON.parse(store.objects.get('https://storage.invalid/index-index').toString('utf8'));
    assert.equal(index.tree_sha256, site.validation.artifact_tree_sha256);

    // The first upload run stops: the coordinator queues the step to upload the kept artifact again.
    const failing = uploader({ fail: true });
    await assert.rejects(failing.uploadPart(site.dist, 'jwt'), /build_process_exit_1/);
    await fs.rm(site.root, { recursive: true, force: true }); // A fresh run: nothing of the build is left on disk.

    const temp = await fs.mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'upload-retry-run-'));
    const upload = uploader();
    const retry = { index_sha256: sha(store.objects.get('https://storage.invalid/index-index')), tree_sha256: site.validation.artifact_tree_sha256, parts: index.parts.map(part => part.sha256), uploaded: {} };
    const result = await uploadRetainedArtifact({ retry, identity, get: store.get, grant, uploadPart: upload.uploadPart, request: store.request, put: store.put, temp, fetchImpl: pages(new Set()), log: quiet });
    assert.equal(result.uploaded, index.parts.length);
    assert.equal(result.skipped, 0);
    assert.deepEqual(upload.runs.flat().sort(), kept.chunks.flat().map(name => '/' + name).sort());
    assert.deepEqual(result.marker, site.marker);
    // Each finished run is recorded so a later retry can skip it.
    assert.deepEqual(store.checkpoints.filter(item => item.mode === 'part').map(item => item.index), index.parts.map((_, i) => i));
    // The receipt the coordinator receives describes exactly the approved tree.
    const receipt = mergeDirectReceipt({ files: result.index.files, controls: result.index.controls }, result.manifest,
      { format: 1, files: result.index.reused.files, manifest: result.index.reused.manifest, controls: {} }, result.target);
    assert.equal(outputDigest(receipt.files), site.validation.artifact_tree_sha256);
    assert.deepEqual(await fs.readdir(temp), [], 'the run leaves no part on disk');
    await fs.rm(temp, { recursive: true, force: true });
  } finally { await fs.rm(site.root, { recursive: true, force: true }); }
});

test('a resumed upload skips runs whose files already arrived and sends only the rest', async () => {
  const site = await builtSite();
  try {
    const store = coordinator();
    const kept = await retainUploadArtifact({ dist: site.dist, identity, description: site.description, reused: site.reused, validation: site.validation, marker: site.marker,
      request: store.request, put: store.put, log: quiet, partBytes: 600 });
    const index = JSON.parse(store.objects.get('https://storage.invalid/index-index').toString('utf8'));
    // The first run finished before the upload stopped: its manifest was kept.
    const first = Object.fromEntries(await Promise.all(kept.chunks[0].map(async name => ['/' + name, pagesHash(await fs.readFile(path.join(site.dist, name)))])));
    assert.equal(await recordUploadedPart({ index: 0, manifest: first, request: store.request, put: store.put, log: quiet }), true);
    const recorded = store.checkpoints.find(item => item.mode === 'part');
    const stored = new Set(Object.values(first)), asked = [];
    const temp = await fs.mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'upload-retry-run-'));
    const reads = [];
    const get = async (object, i, limit) => { reads.push(`${object}-${i}`); return store.get(object, i, limit); };
    const upload = uploader();
    const result = await uploadRetainedArtifact({ retry: { index_sha256: sha(store.objects.get('https://storage.invalid/index-index')), tree_sha256: index.tree_sha256,
      parts: index.parts.map(part => part.sha256), uploaded: { 0: recorded.manifest_sha256 } }, identity, get, grant, uploadPart: upload.uploadPart,
      request: store.request, put: store.put, temp, fetchImpl: pages(stored, asked), log: quiet });
    assert.equal(result.skipped, 1);
    assert.equal(result.uploaded, index.parts.length - 1);
    assert.ok(!reads.includes('part-0'), 'a part already at the hosting target is not downloaded');
    assert.deepEqual(asked, [Object.values(first)], 'Pages is asked only for that run\'s hashes');
    assert.deepEqual(upload.runs.flat().sort(), kept.chunks.slice(1).flat().map(name => '/' + name).sort());
    for (const name of kept.chunks.flat()) assert.match(result.manifest['/' + name], /^[a-f0-9]{32}$/);

    // When Pages no longer has those files, the part is uploaded again.
    const again = uploader();
    const second = await uploadRetainedArtifact({ retry: { index_sha256: sha(store.objects.get('https://storage.invalid/index-index')), tree_sha256: index.tree_sha256,
      parts: index.parts.map(part => part.sha256), uploaded: { 0: recorded.manifest_sha256 } }, identity, get: store.get, grant, uploadPart: again.uploadPart,
      request: store.request, put: store.put, temp, fetchImpl: pages(new Set()), log: quiet });
    assert.equal(second.skipped, 0);
    assert.equal(again.runs.length, index.parts.length);
    await fs.rm(temp, { recursive: true, force: true });
  } finally { await fs.rm(site.root, { recursive: true, force: true }); }
});

test('a kept artifact that does not match what the validation approved is refused before any byte is uploaded', async () => {
  const site = await builtSite();
  try {
    const store = coordinator();
    await retainUploadArtifact({ dist: site.dist, identity, description: site.description, reused: site.reused, validation: site.validation, marker: site.marker,
      request: store.request, put: store.put, log: quiet, partBytes: 600 });
    const indexBytes = store.objects.get('https://storage.invalid/index-index'), index = JSON.parse(indexBytes.toString('utf8'));
    const retry = { index_sha256: sha(indexBytes), tree_sha256: index.tree_sha256, parts: index.parts.map(part => part.sha256), uploaded: {} };
    const temp = await fs.mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'upload-retry-run-'));
    const attempt = async (overrides, get = store.get) => {
      const upload = uploader();
      await assert.rejects(uploadRetainedArtifact({ retry: { ...retry, ...overrides }, identity, get, grant, uploadPart: upload.uploadPart, request: store.request, put: store.put, temp,
        fetchImpl: pages(new Set()), log: quiet }), /upload_artifact_(mismatch|identity_mismatch|unvalidated)/);
      return upload.runs.length;
    };
    // Another tree than the coordinator recorded from the validation.
    assert.equal(await attempt({ tree_sha256: '0'.repeat(64) }), 0);
    // A changed index.
    assert.equal(await attempt({ index_sha256: '0'.repeat(64) }), 0);
    // A part whose bytes changed in storage: refused before its upload run.
    const tampered = Buffer.from(store.objects.get('https://storage.invalid/part-0')); tampered[tampered.length - 1] ^= 1;
    assert.equal(await attempt({}, async (object, i, limit) => object === 'part' && i === 0 ? tampered : store.get(object, i, limit)), 0);
    // An index rewritten with another file but the same tree digest claim cannot pass: the digest is recomputed.
    const forged = { ...index, files: { ...index.files, 'index.html': { sha256: '1'.repeat(64), size: 13 } } };
    const forgedBytes = Buffer.from(JSON.stringify(forged));
    assert.equal(await attempt({ index_sha256: sha(forgedBytes) }, async (object, i, limit) => object === 'index' ? forgedBytes : store.get(object, i, limit)), 0);
    // Another publication's identity.
    assert.throws(() => validateUploadArtifactIndex(index, { ...identity, publication_id: 'f'.repeat(64) }), /upload_artifact_identity_mismatch/);
    // Validation that did not pass, or belongs to other frozen source.
    assert.throws(() => validateUploadArtifactIndex({ ...index, validation: { ...index.validation, passed: false, error_count: 1, errors: [{ code: 'x', url: '/', source: { file: 'a', line: 1 }, message: 'm', remediation: 'r' }] } }, identity), /upload_artifact_unvalidated/);
    assert.throws(() => validateUploadArtifactIndex(index, identity, { source_sha256: '0'.repeat(64) }), /upload_artifact_unvalidated/);
    await fs.rm(temp, { recursive: true, force: true });
  } finally { await fs.rm(site.root, { recursive: true, force: true }); }
});

test('the artifact is not kept when the output changed after it was checked, and the build uploads as before', async () => {
  const site = await builtSite();
  try {
    const store = coordinator(), lines = [];
    await fs.writeFile(path.join(site.dist, 'index.html'), '<h1>Changed</h1>');
    const kept = await retainUploadArtifact({ dist: site.dist, identity, description: site.description, reused: site.reused, validation: site.validation, marker: site.marker,
      request: store.request, put: store.put, log: line => lines.push(line), partBytes: 600 });
    assert.equal(kept.retained, false);
    assert.ok(kept.chunks.length >= 1);
    assert.equal(store.checkpoints.length, 0, 'nothing is recorded');
    assert.match(lines.join('\n'), /TYPEROLL_UPLOAD_ARTIFACT not retained \(upload_artifact_changed\)/);
  } finally { await fs.rm(site.root, { recursive: true, force: true }); }
});
