import { preparedMediaReuse, preparedEntryKey, materializedPreparedMedia } from '../../../../../scripts/fixtures/static-publication/media-prepared.mjs';
import { shareFallbackPlan } from '../../../../../scripts/fixtures/static-publication/share-fallback.mjs';
import { restorePublicationMedia } from '../../../../../scripts/fixtures/static-publication/content.mjs';
import { dependencyCacheConfiguration } from './dependency-cache-key.mjs';
import { packDependencies, restoreDependencies, MAX_DEPENDENCY_CACHE_BYTES } from './dependency-cache.mjs';
import { readCachedSandbox, cacheSandbox } from './sandbox-cache.mjs';
import { verifyCandidateBatch } from './static-verifier.mjs';
import fs from 'node:fs/promises';
import { lstatSync, createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import dns from 'node:dns/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describeStaticOutput, validateDirectReceipt, availablePagesAssets, mediaAvailabilityReceipt, retainPagesAssets, reusedMediaReceipt, mergeDirectReceipt, planUploadChunks, withUploadChunk, DIRECT_RECEIPT, retainUploadArtifact, recordUploadedPart, uploadRetainedArtifact,
  PREPARED_INLINE_BYTES, preparedEntryParts, joinPreparedEntryParts } from './direct-upload.mjs';
import { buildDiagnostic, redactDiagnosticLine, secretValues, transientFailureCode, fileRule, unsafeFileError, DIAGNOSTIC_CAUSE_LENGTH } from './diagnostics.mjs';
import { RUN_LIMITS, RENDER_DEADLINE_ENV, runSafeEnd, renderStepBudget, renderRate, planRender, planNextPortion } from './build-budget.mjs';
import { prepareUploader } from './uploader-install.mjs';
import { BUILD_RUNTIME, CLAIM_WAIT_MS, CLAIM_WAIT_INTERVAL_MS, MAX_LARGE_SOURCE_BYTES, MAX_ARTIFACT_BYTES, MAX_RENDER_CACHE_BYTES, MAX_SEO_REPORT_BYTES, MAX_SOURCE_INDEX_BYTES, decodeSource, decodeSourceIndex, decodeSourcePart, decodeArtifact, encodeArtifact, sha256, assertFilePath, renderReport, seoReport, outputDigest } from './contract.mjs';

// The rolling package pool removes superseded packages; retain this exact verified binary.
/**
 * Where the sandbox binary comes from, in order: upstream, then our mirror.
 *
 * Cold publication builds download this and retain the whole verified package
 * in their private dependency cache. A warm hit is hashed again before use;
 * missing entries keep this original source order. The sources remain an
 * availability dependency for cold builds, not just for releases. On 2026-09-22 snapshot.ubuntu.com returned 5xx for
 * hours and no customer site could be published.
 *
 * Upstream stays first deliberately. A mirror that is tried first becomes the
 * normal download path for cache misses including self-hosted ones, so a mistake in our
 * bucket — wrong object, changed access, misconfiguration — would land on
 * everyone's ordinary case. Reached only after upstream has already failed,
 * its blast radius is exactly the outage it exists for.
 *
 * Neither source is trusted. BWRAP_SHA is verified against whichever answered,
 * and a source serving different bytes throws rather than falling through to
 * one that agrees: an outage may be retried past, a substitution must not be.
 */
export const BWRAP_SOURCES = [
  'https://snapshot.ubuntu.com/ubuntu/20260918T000000Z/pool/main/b/bubblewrap/bubblewrap_0.9.0-1ubuntu0.1_amd64.deb',
  'https://pub-5c1272ea84a340b9b7893579653e34ab.r2.dev/ubuntu/20260918T000000Z/bubblewrap_0.9.0-1ubuntu0.1_amd64.deb',
];
/** Canonical upstream, kept exported for anything naming a single origin. */
export const BWRAP_URL = BWRAP_SOURCES[0];
export const BWRAP_SHA = '1b506492bd9c7fd0cdb4f02ac822f1d3e336b0aead5113c1239baf8db5db562a';

export function mediaCheckpointPolicy(kind, progress, startedAt, deadline, now = Date.now()) {
  const finished = progress.cursor === progress.total;
  // A publication needs time for materialization, rendering and upload after
  // preparation. A completed private preparation only returns a small receipt.
  const keepLease = (kind === 'media_preparation' && finished) || now < Math.min(startedAt + 12 * 60_000, deadline - 120_000);
  return { continueBuild: finished && keepLease, keepLease };
}

/**
 * A private procfs where the host allows one. Never the host's /proc: the
 * sandbox shares the supervisor's kernel uid, so binding the host's /proc would
 * expose the supervisor's environment, file descriptors and root to build code.
 */
export const SANDBOX_PROC = ['--proc', '/proc'];
export const SANDBOX_NO_PROC = ['--dir', '/proc', '--ro-bind-try', '/proc/cpuinfo', '/proc/cpuinfo', '--ro-bind-try', '/proc/stat', '/proc/stat'];
/** Only the character devices a build reads; never the host's /dev as a whole. */
export const SANDBOX_MINIMAL_DEV = ['--dir', '/dev', ...['null', 'zero', 'random', 'urandom'].flatMap(name => ['--dev-bind', `/dev/${name}`, `/dev/${name}`])];

/**
 * Mounts a build host may stop allowing without notice (Cloudflare refused a
 * nested /proc in Nov 2026). Each has a fallback that keeps the sandbox's
 * guarantees: no host /proc, no host /dev beyond four character devices, no
 * shared /tmp. A refusal of anything else, such as user namespaces, stops the
 * build: there is no safe way to build without it.
 * @param {string} privateTmp an empty directory only this build uses
 */
export function sandboxFeatures(privateTmp) {
  return [
    { name: 'proc', preferred: SANDBOX_PROC, fallback: SANDBOX_NO_PROC, refused: /bwrap: Can't mount proc on \/newroot\/proc/, note: 'refuses a private /proc; building without /proc' },
    { name: 'dev', preferred: ['--dev', '/dev'], fallback: SANDBOX_MINIMAL_DEV, refused: /bwrap: Can't mount (?:devpts|tmpfs|mqueue) on \/newroot\/dev/, note: 'refuses a private /dev; binding only null, zero, random and urandom' },
    { name: 'tmp', preferred: ['--tmpfs', '/tmp'], fallback: ['--bind', privateTmp, '/tmp'], refused: /bwrap: Can't mount tmpfs on \/newroot\/tmp/, note: 'refuses a tmpfs at /tmp; using an empty private directory' },
  ];
}

/**
 * Probe the preferred mounts and fall back one refused mount at a time. Each
 * mount falls back at most once, so this ends after at most one probe per mount.
 * @param {(args: string[]) => Promise<unknown>} probe
 * @param {ReturnType<typeof sandboxFeatures>} features
 */
export async function sandboxMounts(probe, features, log = message => console.log(message)) {
  const chosen = new Map(features.map(feature => [feature.name, feature.preferred]));
  for (;;) {
    const args = features.flatMap(feature => chosen.get(feature.name));
    try { await probe(args); return args; }
    catch (error) {
      const output = error?.output ?? '';
      const refused = features.find(feature => chosen.get(feature.name) === feature.preferred && feature.refused.test(output));
      if (!refused) throw error;
      chosen.set(refused.name, refused.fallback);
      log(`TYPEROLL_BUILD_LOG sandbox: this host ${refused.note}`);
    }
  }
}

/**
 * Use an AppArmor-profiled system installation only when it is the pinned binary.
 * @param {string} extracted
 * @param {{lstat: (name: string) => Promise<{uid: number, mode: number, isSymbolicLink(): boolean, isFile(): boolean, isDirectory(): boolean}>, readFile: (name: string) => Promise<Uint8Array>}} disk
 */
export async function sandboxBinary(extracted, disk = fs) {
  const installed = '/usr/bin/bwrap';
  try {
    for (const name of ['/usr', '/usr/bin', installed]) {
      const stat = await disk.lstat(name);
      if (stat.uid !== 0 || (stat.mode & 0o6022) !== 0 || stat.isSymbolicLink()) return extracted;
      if (name === installed ? !stat.isFile() : !stat.isDirectory()) return extracted;
    }
    if (sha256(await disk.readFile(installed)) !== sha256(await disk.readFile(extracted))) return extracted;
    return installed;
  } catch { return extracted; }
}
export const RENDER_ADAPTER = `import { registerHooks } from 'node:module';
import { installAssetCache } from './assets.mjs';
await installAssetCache('/work');
registerHooks({ load(url, context, next) {
  if (url !== 'file:///work/scripts/media.mjs') return next(url, context);
  return { format: 'module', shortCircuit: true, source: ${JSON.stringify("import fs from 'node:fs/promises'; import path from 'node:path'; export async function prepareMedia(publication) { const prepared=JSON.parse(await fs.readFile('/work/.typeroll-runner/prepared.json','utf8')); if(prepared.publication_id!==publication.publication_id || !Array.isArray(prepared.media) || !Array.isArray(prepared.files))throw Error('prepared_media_identity_mismatch'); for(const file of prepared.files)if(!file.reused&&!path.resolve(file.source).startsWith('/work/.publication-media/'))throw Error('prepared_media_path_mismatch'); publication.media=prepared.media; return prepared.files; }")} };
} });
await import('../scripts/build.mjs');
`;
export async function responseBytes(response, limit) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) throw Error('build_transfer_failed');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) { size += chunk.length; if (size > limit) throw Error('build_transfer_limit'); chunks.push(Buffer.from(chunk)); }
  return Buffer.concat(chunks);
}
/**
 * Supervisor file access under the build's work directory. The sandbox can
 * write anything below work between steps, including symlinks and hard links,
 * so the supervisor never follows a link there: every parent must be a real
 * directory inside work, reads open only a single-link regular file, and
 * writes replace whatever the sandbox left with a new file.
 */
const workFileError = (relative, rule) => unsafeFileError('unsafe_build_work_file', relative, rule);
async function workTarget(work, relative) {
  const real = await fs.realpath(work);
  const parts = relative.split('/');
  if (!relative || path.isAbsolute(relative) || parts.some(part => !part || part === '.' || part === '..')) throw workFileError(relative, 'the path is not a plain path inside work');
  let dir = real;
  for (const [index, part] of parts.slice(0, -1).entries()) {
    dir = path.join(dir, part);
    const stat = await fs.lstat(dir);
    if (stat.isSymbolicLink()) throw workFileError(relative, `its parent ${parts.slice(0, index + 1).join('/')} is a symbolic link`);
    if (!stat.isDirectory()) throw workFileError(relative, `its parent ${parts.slice(0, index + 1).join('/')} is not a directory`);
  }
  const parent = await fs.realpath(dir);
  if (parent !== dir || (parent !== real && !parent.startsWith(real + path.sep))) throw workFileError(relative, 'its parent resolves outside work');
  return path.join(dir, parts[parts.length - 1]);
}
/** Create `relative` and its parents as real directories under work. */
export async function workDirectory(work, relative) {
  const real = await fs.realpath(work);
  let dir = real;
  for (const part of relative.split('/')) {
    if (!part || part === '.' || part === '..') throw workFileError(relative, 'the path is not a plain path inside work');
    dir = path.join(dir, part);
    try { await fs.mkdir(dir); } catch (error) { if (error?.code !== 'EEXIST') throw error; }
    const stat = await fs.lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(dir) !== dir) throw workFileError(path.relative(real, dir), stat.isSymbolicLink() ? 'it is a symbolic link' : stat.isDirectory() ? 'it resolves outside work' : 'it is not a directory');
  }
  return dir;
}
/** A real directory under work, never a link to one elsewhere. */
export async function assertWorkDirectory(work, relative) {
  const target = await workTarget(work, relative);
  const stat = await fs.lstat(target);
  if (stat.isSymbolicLink()) throw workFileError(relative, 'it is a symbolic link');
  if (!stat.isDirectory()) throw workFileError(relative, 'it is not a directory');
  if (await fs.realpath(target) !== target) throw workFileError(relative, 'it resolves outside work');
  return target;
}
export async function writeWorkFile(work, relative, data) {
  const target = await workTarget(work, relative);
  try {
    if ((await fs.lstat(target)).isDirectory()) throw workFileError(relative, 'a directory is in its place');
    await fs.unlink(target);
  } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  const handle = await fs.open(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
  try { await handle.writeFile(data); } finally { await handle.close(); }
}
/**
 * @param {string} work @param {string} relative @param {number} [limit]
 * @param {BufferEncoding | null} [encoding] null returns the bytes
 */
export async function readWorkFile(work, relative, limit = 64 * 1024 * 1024, encoding = /** @type {BufferEncoding | null} */ ('utf8')) {
  const target = await workTarget(work, relative);
  // Non-blocking, so a FIFO left in place of the file cannot stall the supervisor.
  let handle;
  try { handle = await fs.open(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (error) {
    // O_NOFOLLOW refuses a symlink (ELOOP); a socket cannot be opened (ENXIO).
    if (error?.code === 'ELOOP' || error?.code === 'ENXIO') throw workFileError(relative, fileRule(await fs.lstat(target)) ?? 'it cannot be opened as a regular file');
    throw error;
  }
  try {
    const stat = await handle.stat();
    const rule = fileRule(stat, limit);
    if (rule) throw workFileError(relative, rule);
    return await handle.readFile(encoding ? { encoding } : {});
  } finally { await handle.close(); }
}

export async function outputFiles(root) {
  const files = Object.create(null); let size = 0;
  async function walk(dir, prefix = '') {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const name = prefix + entry.name; assertFilePath(name, { artifact: true });
      const target = path.join(dir, entry.name), stat = await fs.lstat(target);
      if (stat.isDirectory()) { await walk(target, name + '/'); continue; }
      const rule = fileRule(stat);
      if (rule) throw unsafeFileError('unsafe_build_output', name, rule);
      size += stat.size;
      if (stat.size > 25 * 1024 * 1024 || size > MAX_ARTIFACT_BYTES || Object.keys(files).length >= 20000) throw Error('build_output_limit');
      files[name] = await fs.readFile(target);
    }
  }
  await walk(root); return files;
}

const PUBLICATION_MARKER = '.well-known/typeroll/publication.json', MAX_OUTPUT_FILE_BYTES = 25 * 1024 * 1024;
/**
 * The publication marker sent with the upload receipt, read before the upload.
 * It lists every page route, so it grows with the site: about 2,000 pages
 * exceeded the 64 KiB this read used to allow, and Core 0.3.130 and older
 * engines refused it after uploading the whole site (unsafe_build_work_file).
 * It may be as large as any other output file; its bytes must be the ones the
 * output description hashed, which the coordinator checks against the receipt.
 * @param {string} work @param {{ files: Record<string, { sha256: string, size: number }> }} description
 */
export async function publicationMarker(work, description) {
  const relative = `dist/${PUBLICATION_MARKER}`;
  const expected = description.files[PUBLICATION_MARKER];
  if (!expected) throw workFileError(relative, 'the publication marker is missing from the output');
  const marker = await readWorkFile(work, relative, MAX_OUTPUT_FILE_BYTES, null);
  if (sha256(marker) !== expected.sha256) throw workFileError(relative, 'it changed after the output was checked');
  return marker;
}

/** Only the trusted supervisor can authenticate to the coordinator or upload artifacts. */
async function readSeoReport(work, publicationId) {
  const file = path.join(work, '.publication-work/seo-report.json');
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > MAX_SEO_REPORT_BYTES || !(await fs.realpath(file)).startsWith(work + path.sep)) throw Error('publication_validation_report_invalid');
  return seoReport(JSON.parse(await fs.readFile(file, 'utf8')), publicationId);
}

/**
 * Fetch the pinned build sandbox, and fail in a way that says which of two
 * opposite things happened.
 *
 * `unavailable` is somebody else's server and should be retried. `integrity_failed`
 * is the bytes at a pinned URL having changed, which must never be retried — a
 * retry is how a substitution gets accepted on the attempt where a source that
 * agrees happens to answer. For the same reason a substituted source is not
 * skipped in favour of the next one.
 *
 * The thrown codes are bare, and that is the whole point rather than a style
 * choice. `artifactFailureCode` reduces any message that is not plain
 * snake_case to `build_failed`, which is right — it keeps URLs, paths and
 * credentials out of reported state — but it meant a code carrying its source
 * URL reached the operator as `build_failed` whichever event had happened. The
 * distinction was being drawn here and discarded one function later. The detail
 * belongs on the build log, where a human reads it; the code belongs in
 * reported state, where it is matched.
 *
 * Extracted from `executeBuild` so this is reachable from a test. It was not,
 * and the sanitizer's behaviour could be pinned while its caller quietly
 * stopped satisfying it.
 */
export async function acquireSandbox(fetchImpl, sources = BWRAP_SOURCES, digest = BWRAP_SHA, log = console.error) {
  const failures = [];
  for (const source of sources) {
    try {
      const response = await fetchImpl(source, { redirect: 'error', signal: AbortSignal.timeout(30000) });
      if (!response.ok) { failures.push(`${source} (HTTP ${response.status})`); continue; }
      const bytes = await responseBytes(response, 100000);
      const actual = sha256(bytes);
      if (actual !== digest) {
        log(`TYPEROLL_SANDBOX_INTEGRITY ${source} served bytes hashing to ${actual}, pinned ${digest}. ` +
          'The bytes at a pinned URL changed. Do not retry; establish why before publishing anything.');
        throw Error('integrity_failed');
      }
      return bytes;
    } catch (error) {
      if (error.message === 'integrity_failed') throw error;
      failures.push(`${source} (${error.message})`);
    }
  }
  log(`TYPEROLL_SANDBOX_UNAVAILABLE no source served the pinned build sandbox — ${failures.join('; ')}. ` +
    'The pinned artifact is not in question; its hosts are. Retry when a host recovers.');
  throw Error('unavailable');
}

/** A corrupt cached binary is a substitution, never a reason to try an online replacement. */
export async function acquireBuildSandbox(root, fetchImpl, sources = BWRAP_SOURCES, digest = BWRAP_SHA, log = console.error) {
  const cached = await readCachedSandbox(root, digest);
  return cached ? { bytes: cached, cached: true } : { bytes: await acquireSandbox(fetchImpl, sources, digest, log), cached: false };
}

/** Drain both immutable transfers before complete, failure reporting or temporary-directory cleanup. */
export async function uploadBuildOutputs(required, optional) {
  const results = await Promise.allSettled([Promise.resolve().then(required), optional ? Promise.resolve().then(optional) : Promise.resolve(undefined)]);
  if (results[0].status === 'rejected') throw results[0].reason;
  return results[1];
}

/**
 * Why an optional build-storage read failed, safe for a log line: an HTTP
 * status, a bare code this file throws, or only the error's class. Never the
 * message of a network error, which can carry the signed storage URL.
 */
export function transferFailureReason(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (/^HTTP \d{3}$/.test(message) || /^[a-z0-9_]{1,80}$/.test(message)) return message;
  if (error?.name === 'TimeoutError') return 'timed out';
  if (error?.name === 'TypeError') {
    // What fetch throws when the connection fails; its cause code (ECONNRESET, …) is safe.
    const code = typeof error?.cause?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.cause.code) ? ` ${error.cause.code}` : '';
    return `network error${code}`;
  }
  return typeof error?.name === 'string' && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : 'unknown error';
}

/** A response a storage outage produces, worth repeating unchanged. */
const transientStorageStatus = status => status === 408 || status === 429 || status >= 500;

/**
 * PUT the finished artifact to its build storage grant. R2 occasionally answers
 * HTTP 5xx or drops the connection for a few seconds ("We encountered an
 * internal connectivity issue"); the whole build used to fail on the first such
 * answer although an identical PUT a moment later succeeds. The grant is valid
 * for 15 minutes and the object is written whole, so repeating the same PUT is
 * safe. Attempts and total time are bounded; a 4xx other than 408/429 is not
 * repeated. Each failed attempt logs its HTTP status, never the URL.
 * @param {typeof fetch} fetchImpl
 * @param {URL} url
 * @param {{ contentType: string, body: Uint8Array, timeout: number }} request
 */
export async function putArtifact(fetchImpl, url, { contentType, body, timeout }, {
  attempts = 3, delays = [2000, 5000], budget = 300_000, log = message => console.log(message),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now,
} = {}) {
  const started = now();
  let reason = '';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let retryable = true;
    try {
      const response = await fetchImpl(url, { method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(timeout), headers: { 'Content-Type': contentType }, body });
      if (response.ok) {
        if (attempt > 1) log(`TYPEROLL_ARTIFACT_UPLOAD succeeded on attempt ${attempt}/${attempts}`);
        return;
      }
      reason = `HTTP ${response.status}`;
      retryable = transientStorageStatus(response.status);
    } catch (error) { reason = transferFailureReason(error); }
    const delay = delays[Math.min(attempt - 1, delays.length - 1)] ?? 0;
    if (!retryable || attempt === attempts || now() - started + delay + timeout > budget) break;
    log(`TYPEROLL_ARTIFACT_UPLOAD attempt ${attempt}/${attempts} failed (${reason}); retrying in ${Math.round(delay / 1000)} s`);
    await sleep(delay);
  }
  const error = Error('artifact_upload_failed');
  // The cause travels with the reported code, so the job says what storage answered.
  error.output = `Error: build storage refused the artifact upload (${reason}).`;
  throw error;
}

/**
 * Run one build step in its own process group. A failed step rejects with its
 * reported code and keeps the tail of what it printed on `error.output`.
 * `user` runs the step as another uid/gid (the agent container's build user).
 * @param {string} binary @param {string[]} args
 * @param {{ cwd: string, env: Record<string, string | undefined>, timeout: number, signal: AbortSignal, user?: { uid: number, gid: number } }} options
 * @returns {Promise<void>}
 */
export function runStep(binary, args, { cwd, env, timeout, signal, user }) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true, ...(user ? { uid: user.uid, gid: user.gid } : {}) });
    // Both streams, interleaved as printed: some tools report their error on stdout.
    let diagnostic = '', output = '', timedOut = false, settled = false;
    child.stdout.on('data', chunk => { output = (output + chunk.toString('utf8')).slice(-16384); });
    child.stderr.on('data', chunk => { const text = chunk.toString('utf8'); diagnostic = (diagnostic + text).slice(-16384); output = (output + text).slice(-16384); });
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already exited. */ } };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeout);
    signal.addEventListener('abort', kill, { once: true });
    const clear = () => { clearTimeout(timer); signal.removeEventListener('abort', kill); };
    const fail = (code, detail) => { const error = Error(code); error.output = detail; return error; };
    child.once('error', error => { if (settled) return; settled = true; clear(); reject(fail('build_process_start_failed', `${path.basename(binary)} could not start: ${error.code ?? error.message}`)); });
    const judge = (code, exitSignal) => {
      if (settled) return; settled = true; clear();
      const known = diagnostic.match(/\b(ERR_SYSTEM_ERROR|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ERR_DLOPEN_FAILED|EACCES|ENOENT|ENOMEM|ENOSPC|media_transfer_interrupted)\b/);
      if (code === 0 && !signal.aborted) return resolve();
      const ended = timedOut ? `The step was stopped after its time limit (${Math.round(timeout / 1000)} s).` : signal.aborted ? 'The step was stopped because the build lost its lease.' : exitSignal ? `The step was stopped by ${exitSignal}.` : '';
      const reported = timedOut ? null : stepFailureCode(output);
      reject(fail(timedOut ? 'build_process_timeout' : reported ?? (known ? (known[1] === 'media_transfer_interrupted' ? known[1] : `build_${known[1].toLowerCase()}`) : `build_process_exit_${code ?? 'terminated'}`), ended ? `${output}\n${ended}` : output));
    };
    // Judge the step once its last output is read, or shortly after it exits
    // if something it started still holds the streams open.
    child.once('exit', (code, exitSignal) => { const grace = setTimeout(() => judge(code, exitSignal), 1000); child.once('close', () => { clearTimeout(grace); judge(code, exitSignal); }); });
  });
}

/**
 * A failed step's cause when its output names one the exit code cannot: the
 * renderer's own report of how Astro or the publication validation ended
 * (`TYPEROLL_BUILD_FAILURE {...}`, printed by frozen renderers from Core
 * 0.3.130), or V8 running out of heap. Before these, a render stopped at
 * Astro's time limit, killed by the kernel or out of memory was reported alike
 * as `build_process_exit_1`. Null when the output names none of them.
 * @param {string} output
 */
export function stepFailureCode(output) {
  const text = String(output ?? '');
  const marker = [...text.matchAll(/TYPEROLL_BUILD_FAILURE (\{[^\n]*\})/g)].at(-1)?.[1];
  if (marker) {
    try {
      const failure = JSON.parse(marker);
      const step = failure?.step === 'validation' ? 'validation' : 'render';
      if (['timeout', 'out_of_memory', 'killed'].includes(failure?.outcome)) return `build_${step}_${failure.outcome}`;
    } catch { /* A cut-off line names nothing. */ }
  }
  return /JavaScript heap out of memory|Reached heap limit/.test(text) ? 'build_out_of_memory' : null;
}

/** How many pages a frozen publication renders, from its publication.json (inline or per-record files). */
export function publicationPageCount(publicationJson) {
  try {
    const publication = JSON.parse(publicationJson);
    const pages = publication?.content_files?.pages ?? publication?.pages;
    return Array.isArray(pages) ? pages.length : 0;
  } catch { return 0; }
}

/**
 * The previous build's measured rendering rate the coordinator sends with a claim, or null:
 * with the routes it measured, or marked `after_timeout` when it is the coordinator's floor after a render ran out of time.
 */
export const claimedRenderRate = value => value && typeof value === 'object' && Number.isSafeInteger(value.ms_per_page) && value.ms_per_page > 0 && value.ms_per_page <= 60_000
  ? { ms_per_page: value.ms_per_page, mode: value.mode === 'partial' ? 'partial' : 'full',
    ...(Number.isSafeInteger(value.routes) && value.routes > 0 ? { routes: value.routes } : {}), ...(value.after_timeout === true ? { after_timeout: true } : {}) } : null;

/** The log line for a render that is not expected to fit even a fresh run. The estimate alone never fails a build. */
export function renderBudgetWarning(plan, limit) {
  const minutes = ms => ms === null ? 'unlimited' : `${Math.round(ms / 6000) / 10} min`;
  return `TYPEROLL_BUILD_BUDGET warning: rendering ${plan.pages} pages is estimated at ${minutes(plan.estimate_ms)} (${plan.ms_per_page} ms a page, ${plan.rate_source}); ` +
    `this run has ${minutes(plan.available_ms)} left for rendering and a fresh ${limit.provider} run would have ${minutes(plan.fresh_run_ms)}. ` +
    'Rendering anyway: the step reports a render timeout if the estimate holds. A local build agent has no provider time limit.';
}

/**
 * Every media entry of a frozen publication in grant order, with its manifest, and whether
 * the current manifest's share images stay on the media host. Worked out once per
 * publication by a caller that reads it for every batch (shareFallbackPlan hashes every entry).
 */
export function publicationMediaScope(publication) {
  const manifests = [...(publication.retained_media_manifests ?? []), ...(publication.media_manifest ? [publication.media_manifest] : [])];
  return { entries: manifests.flatMap(manifest => manifest.entries.map(entry => ({ manifest, entry }))), remoteShareOnly: Boolean(shareFallbackPlan(publication)) };
}

/** Validate only receipt references from an offline frozen-media prepass. */
export function cachedMediaWindows(plan, publication, preparedEntries, reusableFiles, sourceHash) {
  const { entries, remoteShareOnly } = publicationMediaScope(publication);
  if (plan?.format !== 1 || plan.publication_id !== publication.publication_id || plan.source_sha256 !== sourceHash ||
      plan.total !== entries.length || !Array.isArray(plan.windows) || plan.windows.length !== Math.ceil(entries.length / 100)) throw Error('media_reuse_plan_scope');
  const result = new Map();
  for (const [index, window] of plan.windows.entries()) {
    const cursor = index * 100, group = entries.slice(cursor, cursor + 100);
    if (window.cursor !== cursor || window.keys !== null && (!Array.isArray(window.keys) || window.keys.length !== group.length)) throw Error('media_reuse_plan_window');
    if (window.keys === null) continue;
    const batch = { cursor: cursor + group.length, total: entries.length, files: [], media: [], prepared_entries: {}, metadata_reused: group.length };
    for (const [offset, key] of window.keys.entries()) {
      const { manifest, entry } = group[offset];
      const expected = preparedMediaReuse(publication, manifest, entry, reusableFiles, preparedEntries, manifest === publication.media_manifest && remoteShareOnly);
      if (key !== expected.key || !expected.reusable) throw Error('media_reuse_plan_identity');
      const prior = expected.prior;
      if (!/^[a-f0-9]{64}$/.test(key) || !prior || prior.media?.length !== 1 || !Array.isArray(prior.files) ||
          ['id', 'sha256', 'cdn_url', 'source_key', 'public_key', 'public_path', 'mime_type', 'size_bytes'].some(name => prior.media[0][name] !== entry[name])) throw Error('media_reuse_plan_provenance');
      for (const file of prior.files) {
        if (file.local_only || typeof file.path !== 'string' || !file.path.startsWith('/') ||
            !/^[a-f0-9]{64}$/.test(file.sha256 ?? '') || !Number.isSafeInteger(file.size) || file.size < 0 ||
            reusableFiles[file.path.slice(1)]?.sha256 !== file.sha256 || reusableFiles[file.path.slice(1)]?.size !== file.size) throw Error('media_reuse_plan_files');
        assertFilePath(file.path.slice(1), { artifact: true });
        batch.files.push({ path: file.path, sha256: file.sha256, size: file.size, reused: true });
      }
      const currentMedia = materializedPreparedMedia(manifest, entry, prior);
      if (manifest === publication.media_manifest) batch.media.push(currentMedia);
      batch.prepared_entries[key] = { ...prior, media: [currentMedia] };
    }
    result.set(cursor, batch);
  }
  return result;
}

/**
 * Probe only metadata-proven current media files; older snapshots keep the original path.
 * `preparedEntries`: the previous receipt's metadata read from its parts (readPreparedParts), when it keeps them so.
 */
export async function availablePreparedMediaAssets(previous, publication, frozenMediaSource, requestGrant, fetchImpl = fetch, preparedEntries = undefined) {
  validateDirectReceipt(previous);
  let candidates = previous;
  if (typeof frozenMediaSource === 'string' && frozenMediaSource.includes('export function preparedMediaWindows(')) {
    const { entries, remoteShareOnly } = publicationMediaScope(publication);
    const references = entries.map(({ manifest, entry }) => ({ id: entry.id,
      key: preparedEntryKey(publication, manifest, entry, manifest === publication.media_manifest && remoteShareOnly) }));
    candidates = mediaAvailabilityReceipt(previous, references, preparedEntries) ?? previous;
  }
  if (!Object.keys(candidates.files).length) return {};
  return availablePagesAssets(candidates, await requestGrant(), fetchImpl);
}

/**
 * Narrow read-only grants only after independently proving every omitted entry reusable.
 * `scope`: publicationMediaScope(publication), when the caller asks for every batch of one publication.
 */
export function materializationAccessIndices(job, publication, preparedEntries, reusableFiles, cursor, maximum, frozenMediaSource, scope = undefined) {
  if (job.media_access_subset !== true || typeof frozenMediaSource !== 'string' || !frozenMediaSource.includes('export function preparedMediaWindows(') ||
      !preparedEntries || !Object.keys(preparedEntries).length) return undefined;
  try {
    const { entries, remoteShareOnly } = scope ?? publicationMediaScope(publication);
    if (entries.length !== job.media_total || !Number.isSafeInteger(cursor) || cursor < 0 || !Number.isSafeInteger(maximum) || maximum < 1 ||
        maximum > 100 || cursor + maximum > entries.length) return undefined;
    const indices = [];
    for (let index = cursor; index < cursor + maximum; index++) {
      const { manifest, entry } = entries[index];
      const { reusable, prior } = preparedMediaReuse(publication, manifest, entry, reusableFiles, preparedEntries, manifest === publication.media_manifest && remoteShareOnly);
      if (prior && (!Array.isArray(prior.media) || prior.media.length !== 1 || !prior.media[0] || !Array.isArray(prior.files))) return undefined;
      if (reusable) for (const file of prior.files) assertFilePath(file.path.slice(1), { artifact: true });
      if (!reusable ||
          ['id', 'sha256', 'cdn_url', 'source_key', 'public_key', 'public_path', 'mime_type', 'size_bytes'].some(name => prior.media[0][name] !== entry[name]) ||
          prior.files.some(file => !/^[a-f0-9]{64}$/.test(file.sha256 ?? '') || !Number.isSafeInteger(file.size) || file.size < 0 || !file.path.startsWith('/'))) indices.push(index);
    }
    // Empty windows belong to the separately validated skip path. Unknown or
    // wholly cold windows retain the original full grant and cursor protocol.
    return indices.length && indices.length < maximum ? indices : undefined;
  } catch { return undefined; }
}

/** Preserve fixed grant windows even when a materialization batch exhausts its time budget. */
export async function materializeMediaBatches(total, cachedWindows, materialize) {
  const prepared = { files: [], media: [], prepared_entries: {}, metadata_reused: 0 };
  let cursor = 0;
  while (cursor < total) {
    const maximum = Math.min(cachedWindows.size ? 100 - cursor % 100 : 100, total - cursor);
    const result = cachedWindows.get(cursor) ?? await materialize(cursor, maximum);
    if (!Number.isSafeInteger(result.cursor) || result.cursor <= cursor || result.cursor > cursor + maximum || result.total !== total ||
        !Array.isArray(result.files) || !Array.isArray(result.media) ||
        result.metadata_reused !== undefined && (!Number.isSafeInteger(result.metadata_reused) || result.metadata_reused < 0 || result.metadata_reused > result.cursor - cursor)) throw Error('media_materialization_scope_mismatch');
    prepared.files.push(...result.files); prepared.media.push(...result.media);
    Object.assign(prepared.prepared_entries, result.prepared_entries ?? {});
    prepared.metadata_reused += result.metadata_reused ?? 0; cursor = result.cursor;
  }
  return prepared;
}

/** Retry only the read-only Pages upload-grant request, never state-changing callbacks. */
export async function requestBuildCoordinator({ root, revision, action, token, body, fetchImpl = fetch,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)), log = message => console.log(message) }) {
  const encoded = JSON.stringify({ revision, ...body });
  for (let attempt = 0; ; attempt++) {
    const response = await fetchImpl(`${root}/${action}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: encoded });
    if (response.ok) return response.json();
    await response.body?.cancel().catch(() => {});
    if (action !== 'direct-upload' || attempt !== 0 || ![502, 503, 504].includes(response.status)) throw Error(`coordinator_${response.status}`);
    try { log('TYPEROLL_BUILD_RETRY direct_upload_grant attempt=1 next=2'); } catch { /* Logging never changes recovery. */ }
    await wait(250);
  }
}

/**
 * Claim the organization's next step. A runner can be up before the step it was
 * started for is queued: the coordinator starts it early (prewarmBuildRunner)
 * so its start overlaps preparing the publication. While that step is being
 * prepared the coordinator answers `pending`, and the runner asks again, for at
 * most CLAIM_WAIT_MS in total. Coordinators that do not know `claim_wait`
 * answer null, and the runner exits idle as before. Refused claims (HTTP 429)
 * lease nothing and are asked again within the same bounded window.
 */
export async function claimNextBuild(claim, { waitMs = CLAIM_WAIT_MS, now = Date.now, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), log = message => console.log(message) } = {}) {
  const started = now();
  for (let polls = 0; ; polls++) {
    let next, delay = CLAIM_WAIT_INTERVAL_MS;
    try { next = await claim(); }
    catch (error) {
      if (error?.message !== 'coordinator_429') throw error;
      next = { pending: true }; delay = 2 * CLAIM_WAIT_INTERVAL_MS;
    }
    if (!next?.pending) {
      if (polls) log(`TYPEROLL_BUILD_WAIT ${next ? 'claimed' : 'nothing to claim'} after ${now() - started} ms`);
      return next ?? null;
    }
    const suggested = Number(next.retry_after_ms);
    if (next.retry_after_ms !== undefined && Number.isSafeInteger(suggested) && suggested >= 1000 && suggested <= 10_000) delay = suggested;
    if (now() - started + delay > waitMs) { log(`TYPEROLL_BUILD_WAIT nothing to claim after ${now() - started} ms (limit ${waitMs} ms)`); return null; }
    if (!polls) log(`TYPEROLL_BUILD_WAIT the coordinator is preparing a step; asking again for up to ${waitMs} ms`);
    await wait(delay);
  }
}

/**
 * What this executor can do, sent with every claim. Local build agents send the same body (see packages/build-agent).
 * source_bytes: the largest build source it reads (downloadSource); with it, up to MAX_LARGE_SOURCE_FILES files.
 * prepared_parts: it keeps prepared media metadata above PREPARED_INLINE_BYTES as parts in build storage
 * (storePreparedParts) and reads a previous receipt's parts back (readPreparedParts).
 * source_parts: it reads a build source in content-addressed parts (downloadSourceParts), and media a
 * source keeps in pages outside publication.json (sourcePublication, publicationLoader).
 */
export const CLAIM_CAPABILITIES = Object.freeze({ protocol: 1, media_batch_access: true, media_access_subset: true, static_verification: true, render_cache: true, asset_cache: true, dependency_cache: true, dependency_cache_format: 3, diagnostics: true, render_checkpoint: true, upload_retry: true, source_bytes: MAX_LARGE_SOURCE_BYTES, prepared_parts: true, source_parts: true });

/**
 * Render a publication in portions. After each one the render cache, with every
 * route rendered so far, is saved as the publication's checkpoint, never as the
 * site's baseline. While time is left (`planNext`, from the rate this run just
 * measured) the same run goes on with the next portion from its local cache;
 * otherwise the step is handed to a fresh run that starts from the checkpoint.
 * A checkpoint that could not be saved costs nothing while this run goes on.
 * Returns null when every route is rendered, else the last portion and the
 * coordinator's answer to the handover.
 * @param {any} plan the plan of the first portion
 * @param {{ remaining?: number | null, render: (portion: number | null) => Promise<void>, readResult: () => Promise<any>, readCache: () => Promise<Buffer | null>,
 *   upload: (bytes: Buffer, sha256: string) => Promise<void>, checkpoint: (body: Record<string, unknown>) => Promise<any>, planNext?: ((result: any, elapsedMs: number) => any) | null,
 *   setStage?: (stage: string) => void, log?: (line: string) => void, now?: () => number }} io `planNext` is null for a coordinator that cannot save while a run continues
 */
export async function renderPortions(plan, { remaining = null, render, readResult, readCache, upload, checkpoint, planNext = null, setStage = () => {}, log = line => console.log(line), now = Date.now }) {
  let left = remaining;
  for (;;) {
    const started = now();
    await render(plan.portion);
    const result = await readResult();
    if (!(Number.isSafeInteger(result?.deferred) && result.deferred > 0)) return null;
    const elapsed = now() - started;
    setStage('artifact');
    const bytes = await readCache(), digest = bytes ? sha256(bytes) : null;
    const portion = { cache_sha256: digest, rendered: result.rendered, remaining: result.deferred, routes: result.routes };
    // A portion that left as many routes as before, or whose cache cannot be kept, never continues here.
    const next = planNext && bytes && (left === null || result.deferred < left) ? planNext(result, elapsed) : null;
    let uploaded = false;
    if (next) {
      let saved = true;
      try {
        await upload(bytes, digest); uploaded = true;
        saved = (await checkpoint({ mode: 'saved', ...portion, plan: next }))?.saved === true;
      } catch (error) { log(`TYPEROLL_RENDER_CACHE portion not saved (${transferFailureReason(error)}); this run continues from its own copy`); }
      if (saved) {
        log('TYPEROLL_BUILD_BUDGET ' + JSON.stringify({ continues: true, ...next }));
        plan = next; left = result.deferred; setStage('rendering');
        continue;
      }
    }
    if (bytes && !uploaded) await upload(bytes, digest);
    return { ...portion, answer: await checkpoint({ mode: 'portion', ...portion, plan }) };
  }
}

/**
 * Keep prepared media metadata too large to travel inline in a receipt as content-addressed
 * parts under this attempt (direct-upload.mjs preparedEntryParts), each written through
 * its own coordinator grant (`prepared-part`). Only for a coordinator that answered the
 * claim with `prepared_parts_supported`. Returns the part references, or undefined when the
 * metadata fits inline or cannot be kept: then the next build prepares those images again,
 * as every build did before, and the log says why.
 * @param {Record<string, unknown>} preparedEntries
 * @param {{ request: (action: string, body: Record<string, unknown>) => Promise<any>, put: (url: string, bytes: Buffer) => Promise<void>, log?: (line: string) => void, bytes?: number }} io
 */
export async function storePreparedParts(preparedEntries, { request, put, log = line => console.log(line), bytes = Buffer.byteLength(JSON.stringify(preparedEntries)) }) {
  if (bytes <= PREPARED_INLINE_BYTES) return undefined;
  try {
    const { refs, parts } = preparedEntryParts(preparedEntries);
    for (const [index, ref] of refs.entries()) {
      const grant = await request('prepared-part', { sha256: ref.sha256 });
      await put(grant.url, parts[index]);
    }
    log(`TYPEROLL_PREPARED_METADATA kept as ${refs.length} parts (${Object.keys(preparedEntries).length} entries, ${bytes} bytes)`);
    return refs;
  } catch (error) {
    log(`TYPEROLL_PREPARED_METADATA not kept (${transferFailureReason(error)}: ${Object.keys(preparedEntries).length} entries, ${bytes} bytes); the next build prepares those images again`);
    return undefined;
  }
}

/**
 * The prepared media metadata a previous receipt keeps as parts (`prepared_parts`), read
 * through the read grants the claim lists with its asset cache. Every part is checked
 * against its reference (joinPreparedEntryParts); a missing grant fails the whole read.
 * @param {Array<{ sha256: string, bytes: number, entries: number }>} refs
 * @param {unknown} grants `asset_cache.prepared_parts`: `{ sha256, url }` for each part
 * @param {(url: string, limit: number) => Promise<Uint8Array>} get
 */
export async function readPreparedParts(refs, grants, get) {
  if (!Array.isArray(grants)) throw Error('prepared_parts_unavailable');
  const urls = new Map(grants.filter(grant => /^[a-f0-9]{64}$/.test(grant?.sha256 ?? '') && typeof grant.url === 'string').map(grant => [grant.sha256, grant.url]));
  return joinPreparedEntryParts(refs, async ref => {
    if (!urls.has(ref.sha256)) throw Error('prepared_parts_unavailable');
    return get(urls.get(ref.sha256), ref.bytes);
  });
}

/**
 * Download and decode the frozen build source. The download streams to a file in
 * `directory` that is read back once, so a source near MAX_LARGE_SOURCE_BYTES is
 * held once as bytes instead of as chunks plus their copy, and decodeSource reads
 * it one file at a time. The claim names the size (Core 0.3.134 and later): the
 * time limit allows at least 1 MiB/s on top of the minute every source had before.
 * @param {{ source_url: string, source_bytes?: number, identity: { source_sha256: string } }} job
 * @param {{ fetchImpl?: (url: URL, init: RequestInit) => Promise<Response>, storageUrl?: (value: string) => URL, directory: string, maxBytes?: number }} options
 * @returns {Promise<Record<string, string>>}
 */
export async function downloadSource(job, { fetchImpl = fetch, storageUrl = value => new URL(value), directory, maxBytes = CLAIM_CAPABILITIES.source_bytes } = {}) {
  if (job.source_format === 'parts') return downloadSourceParts(job, { fetchImpl, storageUrl, directory });
  const declared = Number.isSafeInteger(job.source_bytes) && job.source_bytes > 0 ? Math.min(job.source_bytes, maxBytes) : 0;
  const response = await fetchImpl(storageUrl(job.source_url), { redirect: 'error', signal: AbortSignal.timeout(60000 + Math.ceil(declared / (1024 * 1024)) * 1000) });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) throw Error('build_transfer_failed');
  const file = path.join(directory, 'source.json');
  try {
    let size = 0;
    await pipeline(async function* () {
      for await (const chunk of response.body) { size += chunk.length; if (size > maxBytes) throw Error('build_transfer_limit'); yield chunk; }
    }, createWriteStream(file, { flags: 'wx', mode: 0o600 }));
    return decodeSource(await fs.readFile(file), job.identity.source_sha256, { maxBytes });
  } finally { await fs.rm(file, { force: true }); }
}

/**
 * Download a parts source (contract.mjs, claim capability `source_parts`): the
 * index first, verified against `source_sha256` and checked whole, then every
 * part it lists, `concurrency` at a time, each streamed to its own file in
 * `directory` and hashed while it arrives. A part of the wrong size or digest,
 * or one the claim grants no URL for, fails the download before anything is
 * built. The files are then read back one part at a time, in index order.
 * @param {{ source_url: string, source_parts?: Array<{ sha256: string, url: string }>, identity: { source_sha256: string } }} job
 * @param {{ fetchImpl?: (url: URL, init: RequestInit) => Promise<Response>, storageUrl?: (value: string) => URL, directory: string, concurrency?: number }} options
 * @returns {Promise<Record<string, string>>}
 */
export async function downloadSourceParts(job, { fetchImpl = fetch, storageUrl = value => new URL(value), directory, concurrency = 8 } = {}) {
  const index = decodeSourceIndex(await responseBytes(await fetchImpl(storageUrl(job.source_url), { redirect: 'error', signal: AbortSignal.timeout(60000) }), MAX_SOURCE_INDEX_BYTES), job.identity.source_sha256);
  const urls = new Map((Array.isArray(job.source_parts) ? job.source_parts : []).filter(grant => /^[a-f0-9]{64}$/.test(grant?.sha256 ?? '') && typeof grant.url === 'string').map(grant => [grant.sha256, grant.url]));
  const folder = await fs.mkdtemp(path.join(directory, 'source-parts-'));
  try {
    const unique = [...new Map(index.parts.map(part => [part.sha256, part])).values()];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, unique.length) }, async () => {
      while (next < unique.length) {
        const part = unique[next++];
        if (!urls.has(part.sha256)) throw Error('build_source_part_unavailable');
        const response = await fetchImpl(storageUrl(urls.get(part.sha256)), { redirect: 'error', signal: AbortSignal.timeout(60000 + Math.ceil(part.bytes / (1024 * 1024)) * 1000) });
        if (!response.ok || !response.body || Number(response.headers.get('content-length')) > part.bytes) { await response.body?.cancel().catch(() => {}); throw Error('build_transfer_failed'); }
        const hash = createHash('sha256');
        let size = 0;
        await pipeline(async function* () {
          for await (const chunk of response.body) { size += chunk.length; if (size > part.bytes) throw Error('build_transfer_limit'); hash.update(chunk); yield chunk; }
        }, createWriteStream(path.join(folder, part.sha256), { flags: 'wx', mode: 0o600 }));
        if (size !== part.bytes || hash.digest('hex') !== part.sha256) throw Error('Build source part integrity mismatch');
      }
    }));
    const files = {};
    for (const part of index.parts) {
      for (const [name, text] of decodeSourcePart(await fs.readFile(path.join(folder, part.sha256)), part)) {
        // As JSON.parse: an own property, also for a name such as __proto__.
        Object.defineProperty(files, name, { value: text, enumerable: true, writable: true, configurable: true });
      }
    }
    return files;
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
}

/**
 * The frozen publication.json of a source, with media a parts source keeps in
 * pages outside it read back (content.mjs restorePublicationMedia): the same
 * value as the single publication.json of the same publication.
 * @param {Record<string, string>} files
 */
export async function sourcePublication(files) {
  const publication = JSON.parse(files['publication.json']);
  if (publication?.content_files?.media === undefined) return publication;
  return restorePublicationMedia(publication, async name => { if (typeof files[name] !== 'string') throw Error('Unverified publication media page'); return files[name]; },
    JSON.parse(files['publication-manifest.json']));
}

/**
 * The statement the media scripts in the sandbox start with: `publication` as
 * sourcePublication gives it. Sources without split media keep the statement
 * every engine ran before; split media is read with the frozen renderer's own
 * content.mjs, which wrote it.
 * @param {boolean} split
 * @param {string} [bytes] a name for the raw publication.json bytes, when the script hashes them
 */
export function publicationLoader(split, bytes = undefined) {
  const read = bytes ? `const ${bytes}=await fs.readFile('/work/publication.json'); ` : '';
  const text = bytes ?? "await fs.readFile('/work/publication.json','utf8')";
  if (!split) return `${read}const publication=JSON.parse(${text});`;
  return `${read}const { restorePublicationMedia } = await import('../scripts/content.mjs'); const publication=await restorePublicationMedia(JSON.parse(${text}),name=>fs.readFile('/work/'+name,'utf8'),JSON.parse(await fs.readFile('/work/publication-manifest.json','utf8')));`;
}

/**
 * Local build agents run this executor in their own Linux container
 * (packages/build-agent) and set this variable there. Cloud engines never do,
 * so nothing below that depends on it changes how they build.
 */
export const AGENT_CONTAINER_ENV = 'TYPEROLL_BUILD_AGENT_CONTAINER';
/** A file the agent image creates as root; the variable alone never turns on agent behaviour. */
export const AGENT_IMAGE_MARKER = '/opt/typeroll-runner/.agent-image';
/** Mode bits a trusted root-owned file or directory never has: setuid, setgid, group or other write. */
export const UNTRUSTED_MODE_BITS = 0o6022;

/** Whether the agent image's root-owned marker (and its directory) is present and not writable by anyone else. */
export function agentImageMarker(stat = lstatSync) {
  try {
    const directory = stat(path.dirname(AGENT_IMAGE_MARKER)), marker = stat(AGENT_IMAGE_MARKER);
    return directory.isDirectory() && !directory.isSymbolicLink() && directory.uid === 0 && (directory.mode & UNTRUSTED_MODE_BITS) === 0
      && marker.isFile() && !marker.isSymbolicLink() && marker.uid === 0 && (marker.mode & UNTRUSTED_MODE_BITS) === 0;
  } catch { return false; }
}
let markerPresent;
const imageMarker = () => markerPresent ??= agentImageMarker();
/** The agent container: the agent's variable and the image's root-owned marker. Cloud engines have neither. */
export const inAgentContainer = (env = process.env, marker = imageMarker) => env[AGENT_CONTAINER_ENV] === '1' && marker();

/** One machine-readable progress line for the agent's window; cloud engines print nothing. */
export function agentStage(stage, progress, env = process.env, log = message => console.log(message), marker = imageMarker) {
  if (!inAgentContainer(env, marker)) return;
  const fraction = Number.isFinite(progress) ? Math.round(Math.max(0, Math.min(1, progress)) * 1000) / 1000 : undefined;
  log('TYPEROLL_STAGE ' + JSON.stringify(fraction === undefined ? { stage } : { stage, progress: fraction }));
}

/** The unprivileged user the static uploader runs as in the agent container (`node` in the image). */
export const CONTAINER_BUILD_USER = Object.freeze({ uid: 1000, gid: 1000 });
/** The agent image installs the runtime for the host; it emulates nothing, so arm64 hosts run arm64. */
export const agentRuntimeArch = (arch = process.arch, env = process.env, marker = imageMarker) => arch === 'x64' || (inAgentContainer(env, marker) && arch === 'arm64');

/**
 * In the agent container, bubblewrap also stops build code from creating
 * nested user namespaces where the engine allows it. It does so by writing
 * /proc/sys/user/max_user_namespaces, which engines keep read-only unless
 * /proc is unmasked, so a refusal only drops this option.
 */
export const AGENT_USERNS_FEATURE = Object.freeze({ name: 'userns', preferred: ['--disable-userns'], fallback: [],
  refused: /bwrap: (?:cannot open \/proc\/sys\/user\/max_user_namespaces|Unknown option --disable-userns)/, note: 'keeps /proc/sys read-only; build code may create nested user namespaces' });

/** The sandbox options a build probes: the shared ones, and --disable-userns in the agent container. */
export const agentSandboxFeatures = (privateTmp, env = process.env, marker = imageMarker) => inAgentContainer(env, marker) ? [...sandboxFeatures(privateTmp), AGENT_USERNS_FEATURE] : sandboxFeatures(privateTmp);

/** How the static uploader runs: as the build user with a home of its own in the agent container; as the supervisor elsewhere. */
export const uploaderRunAs = (temp, env = process.env, marker = imageMarker) => inAgentContainer(env, marker)
  ? { user: CONTAINER_BUILD_USER, home: path.join(temp, 'uploader') } : { user: undefined, home: temp };

/**
 * Destinations build code in an agent container never reaches: private, shared,
 * link-local, loopback, protocol-assignment, benchmark, multicast and reserved
 * ranges, and IPv6 ranges that carry an IPv4 address (mapped, compatible,
 * NAT64, Teredo and 6to4), which a router could translate to a private one.
 */
export const AGENT_BLOCKED_IPV4 = Object.freeze(['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/4', '240.0.0.0/4']);
export const AGENT_BLOCKED_IPV6 = Object.freeze(['::/96', '::ffff:0:0/96', '64:ff9b::/96', '64:ff9b:1::/48', '2001::/32', '2002::/16', 'fc00::/7', 'fe80::/10', 'fec0::/10', 'ff00::/8']);
/** Names container engines give the computer running them; their addresses are blocked too, whatever range they are in. */
export const AGENT_HOST_NAMES = Object.freeze(['host.docker.internal', 'gateway.docker.internal', 'host.containers.internal', 'host.lima.internal']);
/** Comma-separated addresses of the computer the step container runs on, set by the agent. */
export const AGENT_HOST_ADDRESSES_ENV = 'TYPEROLL_BUILD_AGENT_HOST_ADDRESSES';
export const AGENT_NFT = '/usr/sbin/nft';

/** IPv4 default gateways from /proc/net/route (little-endian hex). */
export function defaultGateways(routeTable) {
  const gateways = [];
  for (const line of String(routeTable ?? '').split('\n').slice(1)) {
    const [, destination, gateway] = line.trim().split(/\s+/);
    if (destination !== '00000000' || !/^[0-9A-Fa-f]{8}$/.test(gateway ?? '') || gateway === '00000000') continue;
    const bytes = gateway.match(/../g).map(pair => parseInt(pair, 16)).reverse();
    gateways.push(bytes.join('.'));
  }
  return [...new Set(gateways)];
}

/** The resolvers /etc/resolv.conf names. */
export const resolvConfNameservers = text => [...new Set(String(text ?? '').split('\n').map(line => /^\s*nameserver\s+(\S+)\s*$/.exec(line)?.[1]).filter(address => address && isIP(address)))];

/**
 * The nftables rules the agent container's root supervisor installs in the
 * step container's network namespace before any build code runs. Build code
 * in bubblewrap shares that namespace in its network steps (dependencies,
 * media, extension assets) but holds no capability over it, so it cannot
 * change them. Loopback and DNS to the configured resolvers stay open; private
 * ranges, the gateway and the engine's host addresses are rejected; the
 * public internet is allowed. Every address is checked, so nothing from a
 * file or a resolver can change the rule text.
 */
export function agentNetworkRules({ gateways = [], hosts = [], nameservers = [], coordinator = [], coordinatorPort = 443 } = {}) {
  const family = address => isIP(address) === 4 ? 'ip' : isIP(address) === 6 ? 'ip6' : null;
  const lines = ['table inet typeroll_agent {}', 'delete table inet typeroll_agent', 'table inet typeroll_agent {', '  chain output {', '    type filter hook output priority 0; policy accept;', '    oifname "lo" accept'];
  for (const address of new Set(nameservers)) if (family(address)) for (const protocol of ['udp', 'tcp']) lines.push(`    ${family(address)} daddr ${address} ${protocol} dport 53 accept`);
  // A portal on the computer that builds (self-hosted): only its own port, on an address blocked below.
  const ownHosts = new Set(hosts), port = Number.isInteger(coordinatorPort) && coordinatorPort > 0 && coordinatorPort < 65536 ? coordinatorPort : null;
  for (const address of new Set(coordinator)) if (port && family(address) && ownHosts.has(address)) lines.push(`    ${family(address)} daddr ${address} tcp dport ${port} accept`);
  for (const range of AGENT_BLOCKED_IPV4) lines.push(`    ip daddr ${range} reject`);
  for (const range of AGENT_BLOCKED_IPV6) lines.push(`    ip6 daddr ${range} reject`);
  for (const address of new Set([...gateways, ...hosts])) if (family(address)) lines.push(`    ${family(address)} daddr ${address} reject`);
  lines.push('  }', '}');
  return lines.join('\n') + '\n';
}

const settle = (promise, ms) => Promise.race([promise, new Promise(resolve => setTimeout(resolve, ms).unref?.())]);

/** Install agentNetworkRules in this container, or refuse to build. */
export async function installAgentNetworkRules(run, file, { readFile = fs.readFile, writeFile = fs.writeFile, lookup = dns.lookup, env = process.env } = {}) {
  const gateways = defaultGateways(await readFile('/proc/net/route', 'utf8').catch(() => ''));
  const nameservers = resolvConfNameservers(await readFile('/etc/resolv.conf', 'utf8').catch(() => ''));
  const hosts = [];
  for (const name of AGENT_HOST_NAMES) {
    const found = await settle(lookup(name, { all: true }).catch(() => []), 3000);
    for (const entry of Array.isArray(found) ? found : []) if (isIP(entry?.address ?? '')) hosts.push(entry.address);
  }
  // The addresses of the computer itself, which the agent passes: a Linux host is reachable on its public one.
  for (const address of String(env[AGENT_HOST_ADDRESSES_ENV] ?? '').split(',')) if (isIP(address)) hosts.push(address);
  let coordinator = [], coordinatorPort;
  try {
    const origin = new URL(env.TYPEROLL_ORIGIN);
    coordinatorPort = Number(origin.port || 443);
    const found = await settle(lookup(origin.hostname, { all: true }).catch(() => []), 3000);
    coordinator = (Array.isArray(found) ? found : []).map(entry => entry?.address).filter(address => isIP(address ?? ''));
  } catch { /* No origin: nothing extra to allow. */ }
  const rules = agentNetworkRules({ gateways, hosts, nameservers, coordinator, coordinatorPort });
  await writeFile(file, rules, { mode: 0o600, flag: 'wx' });
  // nft applies the file as one transaction: on success every rule is in place, on failure none is.
  try { await run(AGENT_NFT, ['-f', file]); }
  catch (error) { const refused = Error('build_agent_network_rules_failed'); refused.output = error?.output; throw refused; }
  return { gateways, hosts: [...new Set(hosts)], nameservers };
}

/** Processes of the container's build user (real, effective or saved uid), other than zombies. */
export async function buildUserProcesses(uid = 1000, disk = fs) {
  const found = [];
  for (const entry of await disk.readdir('/proc').catch(() => [])) {
    if (!/^\d+$/.test(entry)) continue;
    const status = await disk.readFile(`/proc/${entry}/status`, 'utf8').catch(() => '');
    const uids = /^Uid:\s+(\d+)\s+(\d+)\s+(\d+)/m.exec(status)?.slice(1).map(Number) ?? [];
    if (uids.includes(uid) && !/^State:\s+Z/m.test(status)) found.push(Number(entry));
  }
  return found;
}

/**
 * End every process of the build user after the uploader, so nothing it
 * started keeps running while the supervisor reads or moves the output. A process of that user sends SIGKILL to every process it may
 * signal (all of the build user's); this repeats until none is left.
 */
export async function stopBuildUserProcesses({ list = () => buildUserProcesses(CONTAINER_BUILD_USER.uid), run = runStep, attempts = 10 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (!(await list()).length) return;
    try {
      await run('/runtime/bin/node', ['-e', "try { process.kill(-1, 'SIGKILL'); } catch {}"],
        { cwd: '/', env: { PATH: '/runtime/bin:/usr/bin:/bin' }, timeout: 10000, signal: new AbortController().signal, user: CONTAINER_BUILD_USER });
    } catch { /* Checked again above. */ }
  }
  if ((await list()).length) throw Error('build_agent_step_processes_remain');
}

/**
 * Before the uploader reads a chunk in the agent container: every entry is a
 * real directory or a regular file with one link (no symlink, device, socket
 * or hard link that could point outside the output), and readable by the
 * build user the uploader runs as. Nothing else runs meanwhile (the sandbox
 * steps have ended), so what was checked is what the uploader reads.
 */
export async function prepareAgentUploadChunk(directory, disk = fs) {
  const walk = async (dir, stat) => {
    await disk.chmod(dir, (stat.mode & 0o777) | 0o555);
    for (const entry of await disk.readdir(dir)) {
      const target = path.join(dir, entry), child = await disk.lstat(target);
      if (child.isDirectory()) await walk(target, child);
      else if (!child.isFile() || child.nlink !== 1) throw Error('build_agent_upload_link_refused');
      else await disk.chmod(target, (child.mode & 0o777) | 0o444);
    }
  };
  const root = await disk.lstat(directory);
  if (!root.isDirectory()) throw Error('build_agent_upload_link_refused');
  await walk(directory, root);
}

/** Before moving output into a chunk: each name's directories and the file itself are not links. */
export async function assertAgentUploadNames(root, names, disk = fs) {
  for (const name of names) {
    const parts = name.split('/');
    for (let index = 1; index <= parts.length; index++) {
      const stat = await disk.lstat(path.join(root, ...parts.slice(0, index)));
      if (index < parts.length ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) throw Error('build_agent_upload_link_refused');
    }
  }
}

/** The uploader's manifest, written by the build user: a regular file, never a link to something the supervisor can read. */
export async function readAgentUploaderManifest(file, disk = fs, limit = 64 * 1024 * 1024) {
  const stat = await disk.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw Error('build_agent_upload_manifest_invalid');
  return disk.readFile(file, 'utf8');
}

/**
 * In the agent image, bubblewrap is the image's own Debian package, installed
 * when the agent built the image (an arm64 host has no pinned download).
 * Used only when it is root-owned and not writable by anyone else.
 */
export async function agentSandboxBinary(disk = fs) {
  for (const name of ['/usr', '/usr/bin', '/usr/bin/bwrap']) {
    const stat = await disk.lstat(name);
    if (stat.uid !== 0 || (stat.mode & UNTRUSTED_MODE_BITS) !== 0 || stat.isSymbolicLink() || (name === '/usr/bin/bwrap' ? !stat.isFile() : !stat.isDirectory())) throw Error('sandbox_binary_untrusted');
  }
  return '/usr/bin/bwrap';
}

/** The claimed job a local build agent passes on stdin, and the coordinator it came from. */
export async function agentClaimedJob(input, env = process.env, limit = 8 * 1024 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of input) { size += chunk.length; if (size > limit) throw Error('agent_job_too_large'); chunks.push(Buffer.from(chunk)); }
  let job;
  try { job = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Error('agent_job_invalid'); }
  if (!job || typeof job !== 'object' || typeof job.token !== 'string' || typeof job.key !== 'string' || !job.identity || typeof job.identity !== 'object') throw Error('agent_job_invalid');
  return { config: { origin: env.TYPEROLL_ORIGIN ?? '', org_id: env.TYPEROLL_ORG_ID ?? '', revision: env.TYPEROLL_REVISION ?? '' }, job };
}

/**
 * @param {{ claimWait?: boolean, uploader?: { ready(): Promise<void> }, runLimit?: import('./build-budget.mjs').RunLimit }} [options]
 *   claimWait: ask the coordinator to hold a runner that is up before its step.
 *   uploader: an uploader install still running (see prepareUploader); absent
 *   means it was installed before the executor started.
 *   runLimit: the provider run's time limit (RUN_LIMITS). Without it, a local
 *   build agent has none and every other runner has Workers Builds' limit.
 */
export async function executeBuild(config, runnerToken, fetchImpl = fetch, claimedJob, options = {}) {
  if (process.platform !== 'linux' || !agentRuntimeArch() || process.versions.node !== BUILD_RUNTIME) throw Error('unsupported_build_runtime');
  const origin = new URL(config.origin);
  if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password || !/^[a-zA-Z0-9_-]{1,128}$/.test(config.org_id)) throw Error('invalid_build_coordinator');
  const root = `${origin.origin}/api/builds/runner/${config.org_id}`;
  const request = (action, token, body) => requestBuildCoordinator({ root, revision: config.revision, action, token, body, fetchImpl });
  const claimBody = CLAIM_CAPABILITIES;
  const job = claimedJob ?? (options.claimWait
    ? await claimNextBuild(() => request('claim', runnerToken, { ...claimBody, claim_wait: true }))
    : await request('claim', runnerToken, claimBody));
  if (!job) { console.log('TYPEROLL_BUILD_RESULT ' + JSON.stringify({ status: 'idle' })); return; }
  // Exact credential values this attempt holds; removed from anything it reports.
  const secrets = secretValues([runnerToken, job.token, job.media_access]);
  if (job.identity.org_id !== config.org_id) throw Error('build_scope_mismatch');
  const startedAt = Date.now();
  // The provider's time limit counts from before this process started (build-budget.mjs).
  const runLimit = options.runLimit ?? (inAgentContainer() ? RUN_LIMITS.agent : RUN_LIMITS.cloudflare);
  const runEnd = runSafeEnd(runLimit, Math.round(performance.timeOrigin));
  let mediaPreparationMs = 0;
  const abort = new AbortController(); let stage = 'source', heartbeatBusy = false;
  const phaseTimes = {}; let phaseStarted = startedAt;
  const setStage = next => {
    const now = Date.now(), elapsed = now - phaseStarted;
    phaseTimes[stage] = (phaseTimes[stage] ?? 0) + elapsed;
    console.log('TYPEROLL_BUILD_PHASE ' + JSON.stringify({ phase: stage, duration_ms: elapsed }));
    stage = next; phaseStarted = now;
    agentStage(next);
  };
  agentStage(stage);
  const attempt = { key: job.key, lease_id: job.lease_id };
  const heartbeat = setInterval(async () => {
    if (heartbeatBusy) return;
    heartbeatBusy = true;
    try { await request('heartbeat', job.token, attempt); } catch { abort.abort(); }
    finally { heartbeatBusy = false; }
  }, 20000);
  const temp = await fs.mkdtemp(path.join(tmpdir(), 'typeroll-build-')), work = path.join(temp, 'work');
  async function command(binary, args, timeout = 720000, environment = {}, cwd = work, user = undefined) {
    if (abort.signal.aborted) throw Error('build_lease_lost');
    return runStep(binary, args, { cwd, env: { PATH: process.env.PATH, HOME: temp, ...environment }, timeout: Math.min(timeout, Math.max(1, job.deadline - Date.now())), signal: abort.signal, user });
  }
  const storageUrl = value => {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== `${job.storage_account_id}.r2.cloudflarestorage.com` || url.username || url.password || url.port) throw Error('invalid_build_storage');
    return url;
  };
  // The official Pages uploader, set up once per run. It runs outside the untrusted source
  // sandbox with an asset-only JWT, never the organization's Cloudflare API credential.
  let uploaderSetup;
  const pagesUploader = () => uploaderSetup ??= (async () => {
    // In the agent container the uploader runs as the build user, never as the root supervisor: it cannot read the
    // supervisor's memory, environment or files. Its home is a sticky directory like /tmp; it reads each chunk as other.
    const { user: uploaderUser, home: uploaderHome } = uploaderRunAs(temp);
    if (uploaderUser) { await fs.mkdir(uploaderHome); await fs.chmod(uploaderHome, 0o1777); await fs.chmod(temp, 0o711); }
    const manifestPath = path.join(uploaderHome, 'pages-manifest.json');
    const logPath = path.join(uploaderHome, 'wrangler.log'); await fs.symlink('/dev/null', logPath);
    if (options.uploader) { const resume = stage; stage = 'uploader'; await options.uploader.ready(); stage = resume; }
    /** Upload one directory and return its Pages manifest. */
    const upload = async (directory, jwt) => {
      if (uploaderUser) await prepareAgentUploadChunk(directory);
      await fs.rm(manifestPath, { force: true });
      // Wrangler also requires its generic token variable at the authentication gate.
      try {
        await command(process.execPath, [fileURLToPath(new URL('./node_modules/wrangler/bin/wrangler.js', import.meta.url)),
          'pages', 'project', 'upload', directory, '--output-manifest-path', manifestPath], 300000,
          { CF_PAGES_UPLOAD_JWT: jwt, CLOUDFLARE_API_TOKEN: jwt, CI: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: logPath, ...(uploaderUser ? { HOME: uploaderHome } : {}) },
          uploaderHome, uploaderUser);
      } finally { if (uploaderUser) await stopBuildUserProcesses(); }
      return JSON.parse(uploaderUser ? await readAgentUploaderManifest(manifestPath) : await fs.readFile(manifestPath, 'utf8'));
    };
    return { uploaderUser, upload };
  })();
  // Retained upload artifacts (direct-upload.mjs): private storage grants for this attempt.
  const storagePut = (url, body) => putArtifact(fetchImpl, storageUrl(url), { contentType: 'application/octet-stream', body, timeout: 120000 });
  const storageGet = async (url, limit) => responseBytes(await fetchImpl(storageUrl(url), { redirect: 'error', signal: AbortSignal.timeout(120000) }), limit);
  let dependencyHash;
  let previousAssets, reusableFiles = {}, preparedEntries = {}, preparedMediaFiles = [], materializePublication, renderPublication;
  const dependencyReport = { cache: 'ineligible', bytes: 0 };
  const mediaReport = { metadata_reused: 0, reused_files: 0, reused_bytes: 0, materialization_ms: 0, rendering_ms: 0 };
  try {
    await fs.mkdir(work);
    if (job.kind === 'publication' && job.direct_upload && job.upload_retry) {
      // The upload stopped after the coordinator recorded this publication's validated output:
      // upload the same artifact again, without source, dependencies, media or rendering.
      setStage('artifact');
      const attemptRequest = (action, body) => request(action, job.token, { ...attempt, ...body });
      const nextGrant = async () => { const grant = await request('direct-upload', job.token, attempt); secretValues(grant, secrets); return grant; };
      const { upload } = await pagesUploader();
      const read = async (object, index, limit) => storageGet((await attemptRequest('upload-artifact', { object, index, read: true })).url, limit);
      const retried = await uploadRetainedArtifact({ retry: job.upload_retry, identity: job.identity, get: read, grant: nextGrant, uploadPart: upload,
        request: attemptRequest, put: storagePut, temp, fetchImpl });
      const grant = await nextGrant();
      const reused = { format: 1, files: retried.index.reused.files, manifest: retried.index.reused.manifest, controls: {}, target: grant.target };
      const receipt = mergeDirectReceipt({ files: retried.index.files, controls: retried.index.controls }, retried.manifest, reused, grant.target);
      if (retried.index.prepared_entries) receipt.prepared_entries = retried.index.prepared_entries;
      // Parts the attempt that kept this artifact stored; the coordinator records where they are.
      else if (retried.index.prepared_parts) receipt.prepared_parts = retried.index.prepared_parts;
      if (!await retainPagesAssets(reused, grant, fetchImpl)) console.log('TYPEROLL_MEDIA_CACHE availability index refresh failed; future builds may download files again');
      const artifact = encodeArtifact(job.identity, { [DIRECT_RECEIPT]: Buffer.from(JSON.stringify(receipt)), [PUBLICATION_MARKER]: retried.marker });
      const artifactGrant = await request('upload', job.token, { ...attempt, artifact_format: 2 });
      if (artifactGrant.content_type !== 'application/octet-stream') throw Error('artifact_format_unsupported');
      await putArtifact(fetchImpl, storageUrl(artifactGrant.artifact_url), { contentType: artifactGrant.content_type, body: artifact, timeout: 120000 });
      setStage('artifact');
      const performance = { format: 1, source: 'runner', total_ms: Date.now() - startedAt, phases: phaseTimes, media: mediaReport, dependencies: dependencyReport };
      await request('complete', job.token, { ...attempt, sha256: sha256(artifact), seo_report: retried.index.validation, render_report: retried.index.render_report, build_report: performance });
      console.log('TYPEROLL_BUILD_RESULT ' + JSON.stringify({ status: 'completed', upload_retry: true, job: job.identity.job_id, branch: job.identity.branch,
        parts: retried.index.parts.length, skipped_parts: retried.skipped, uploaded_parts: retried.uploaded }));
      return;
    }
    const files = await downloadSource(job, { fetchImpl, storageUrl, directory: temp });
    if (job.kind === 'static_verification') {
      stage = 'verification'; agentStage(stage);
      const plan = JSON.parse(files['verification.json']);
      if (plan.publication_id !== job.identity.publication_id || plan.checks.length !== job.media_total) throw Error('verification_scope_mismatch');
      let cursor = job.media_cursor, downloaded = 0;
      while (cursor < job.media_total) {
        const progress = await verifyCandidateBatch(plan, cursor, { fetchImpl, signal: abort.signal, observe: bytes => { downloaded += bytes; } });
        cursor = progress.cursor;
        agentStage('verification', cursor / Math.max(1, job.media_total));
        const finished = cursor === job.media_total, keepLease = finished || Date.now() < Math.min(startedAt + 12 * 60_000, job.deadline - 120000);
        await request('verification-checkpoint', job.token, { ...attempt, cursor, continue_build: finished, keep_lease: keepLease });
        if (!keepLease) { console.log('TYPEROLL_BUILD_RESULT ' + JSON.stringify({ status: 'verification_continuation', job: job.identity.job_id, completed: cursor, total: job.media_total, downloaded_bytes: downloaded })); return; }
      }
      const artifact = encodeArtifact(job.identity, {
        '.well-known/typeroll/publication.json': Buffer.from(JSON.stringify({ id: job.identity.publication_id })),
        'verification.json': Buffer.from(JSON.stringify({ publication_id: job.identity.publication_id, source_sha256: job.identity.source_sha256, completed: job.media_total })),
      });
      const upload = await request('upload', job.token, { ...attempt, artifact_format: 2 });
      await putArtifact(fetchImpl, storageUrl(upload.artifact_url), { contentType: upload.content_type, body: artifact, timeout: 60000 });
      await request('complete', job.token, { ...attempt, sha256: sha256(artifact), verification_report: { duration_ms: Date.now() - startedAt, checked: cursor, execution: claimedJob ? 'warm' : 'cold' } });
      console.log('TYPEROLL_BUILD_RESULT ' + JSON.stringify({ status: 'verified', job: job.identity.job_id, completed: cursor, total: job.media_total, downloaded_bytes: downloaded, peak_rss_kib: process.resourceUsage().maxRSS }));
      return;
    }
    for (const [name, content] of Object.entries(files)) {
      if (name.startsWith('.typeroll-runner/') || name.startsWith('.publication-cache.json') || name.startsWith('.publication-fonts/')) throw Error('reserved_build_source');
      const target = path.join(work, name); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, content, { flag: 'wx' });
    }
    let cacheTransfer = 'not_supplied', cacheTransferReason = job.render_cache_state ?? 'pointer_missing';
    if (job.kind === 'publication' && job.render_cache) {
      try {
        const response = await fetchImpl(storageUrl(job.render_cache.url), { redirect: 'error', signal: AbortSignal.timeout(30000) });
        if (!response.ok) { cacheTransferReason = response.status === 404 ? 'object_missing' : 'http_error'; throw Error(`HTTP ${response.status}`); }
        const cached = await responseBytes(response, MAX_RENDER_CACHE_BYTES);
        if (sha256(cached) !== job.render_cache.sha256) throw Error('render_cache_integrity');
        await fs.writeFile(path.join(work, '.publication-cache.json'), cached, { flag: 'wx' });
        cacheTransfer = 'downloaded'; cacheTransferReason = undefined;
      } catch (error) {
        // Optional: every page is rendered instead. The reason tells a storage outage from an expired cache.
        cacheTransfer = error?.message === 'render_cache_integrity' ? 'integrity_failed' : 'download_failed';
        cacheTransferReason = cacheTransfer === 'integrity_failed' ? 'integrity_failed' : cacheTransferReason === 'available' ? 'storage_unavailable' : cacheTransferReason;
        console.log(`TYPEROLL_RENDER_CACHE unavailable (${transferFailureReason(error)}); rendering every page without a baseline`);
      }
    }
    if (job.kind === 'publication' && job.direct_upload && job.asset_cache) {
      try {
        if (!['org_id', 'site_id', 'version_id'].every(key => job.asset_cache.identity?.[key] === job.identity[key])) throw Error('asset_cache_scope');
        const response = await fetchImpl(storageUrl(job.asset_cache.url), { redirect: 'error', signal: AbortSignal.timeout(30000) });
        if (!response.ok) throw Error(`HTTP ${response.status}`);
        const bytes = await responseBytes(response, 8 * 1024 * 1024);
        const cached = decodeArtifact(bytes, job.asset_cache.identity, job.asset_cache.sha256);
        previousAssets = validateDirectReceipt(JSON.parse(cached[DIRECT_RECEIPT].toString('utf8')));
        // Large prepared metadata travels in parts (storePreparedParts). Without them every image is prepared again, as before.
        let previousEntries;
        if (previousAssets.prepared_parts) {
          try { previousEntries = await readPreparedParts(previousAssets.prepared_parts, job.asset_cache.prepared_parts, storageGet); }
          catch (error) { console.log(`TYPEROLL_MEDIA_CACHE prepared metadata unavailable (${transferFailureReason(error)}); preparing those images again`); }
        }
        reusableFiles = await availablePreparedMediaAssets(previousAssets, await sourcePublication(files), files['scripts/media.mjs'],
          () => request('direct-upload', job.token, attempt), fetchImpl, previousEntries);
        preparedEntries = previousEntries ?? previousAssets.prepared_entries ?? {};
      } catch (error) {
        previousAssets = undefined; reusableFiles = {};
        console.log(`TYPEROLL_MEDIA_CACHE unavailable (${transferFailureReason(error)}); downloading every required media file instead of reusing the previous publication's`);
      }
    }
    const dependency = dependencyCacheConfiguration(files, BUILD_RUNTIME, job);
    // An agent's container is another OS and possibly another architecture than the cloud engine, whose dependency
    // cache scopes name neither: it neither restores nor stores them, and installs the locked dependencies itself.
    const dependencyScope = job.kind === 'qualification' || inAgentContainer() ? null : dependency.scope, workspaces = dependency.workspaces;
    const dependencyRequest = dependency.format === 3 && dependencyScope ? { dependency_cache_format: 3, dependency_cache_scope: dependencyScope } : {};
    let restoredDependencies = false;
    if (job.kind !== 'qualification') {
      setStage('dependencies');
      dependencyReport.cache = dependencyScope ? 'miss' : 'ineligible';
      if (dependencyScope) dependencyReport.format = dependency.format;
      if (dependencyScope && job.dependency_cache?.scope === dependencyScope) {
        try {
          const response = await fetchImpl(storageUrl(job.dependency_cache.url), { redirect: 'error', signal: AbortSignal.timeout(30000) });
          if (!response.ok) throw Error('dependency_cache_unavailable');
          const cached = await responseBytes(response, MAX_DEPENDENCY_CACHE_BYTES);
          await restoreDependencies(work, cached, dependencyScope, job.dependency_cache.sha256, workspaces, dependency.options);
          restoredDependencies = true; dependencyReport.cache = 'hit'; dependencyReport.bytes = cached.length;
          console.log('TYPEROLL_DEPENDENCIES restored verified locked dependencies');
        } catch { console.log('TYPEROLL_DEPENDENCIES cache unavailable; installing the locked dependencies'); }
      }
    }
    setStage('sandbox');
    let sandbox, deb, binary;
    if (inAgentContainer()) { sandbox = { cached: true }; binary = await agentSandboxBinary(); console.log('TYPEROLL_SANDBOX_CACHE image'); }
    else {
      sandbox = await acquireBuildSandbox(work, fetchImpl); deb = sandbox.bytes;
      console.log(`TYPEROLL_SANDBOX_CACHE ${sandbox.cached ? 'hit' : 'miss'} bytes=${deb.length}`);
      await fs.writeFile(path.join(temp, 'sandbox.deb'), deb);
      await command('dpkg-deb', ['-x', path.join(temp, 'sandbox.deb'), path.join(temp, 'sandbox')], 30000);
      binary = await sandboxBinary(path.join(temp, 'sandbox/usr/bin/bwrap'));
    }
    await fs.writeFile(path.join(temp, 'passwd'), 'builder:x:1000:1000:Build user:/tmp:/bin/false\n');
    await fs.writeFile(path.join(temp, 'group'), 'builder:x:1000:\n');
    const runtime = path.dirname(path.dirname(await fs.realpath(process.execPath)));
    const head = ['--unshare-all', '--unshare-user', '--die-with-parent', '--new-session', '--uid', '1000', '--gid', '1000', '--cap-drop', 'ALL',
      '--ro-bind', path.join(temp, 'passwd'), '/etc/passwd', '--ro-bind', path.join(temp, 'group'), '/etc/group', '--ro-bind', '/etc/resolv.conf', '/etc/resolv.conf', '--ro-bind', '/etc/hosts', '/etc/hosts', '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', inAgentContainer() ? '--ro-bind-try' : '--ro-bind', '/lib64', '/lib64', '--symlink', 'usr/bin', '/bin',
      '--ro-bind', runtime, '/runtime'];
    const privateTmp = path.join(temp, 'sandbox-tmp');
    await fs.mkdir(privateTmp, { mode: 0o700 });
    const tail = ['--bind', work, '/work', '--chdir', '/work',
      '--remount-ro', '/', '--clearenv', '--setenv', 'PATH', '/runtime/bin:/usr/bin:/bin', '--setenv', 'HOME', '/tmp',
      '--setenv', 'ASTRO_TELEMETRY_DISABLED', '1', '--setenv', 'NODE_OPTIONS', '--max-old-space-size=768'];
    const mounts = await sandboxMounts(args => command(binary, [...head, ...args, ...tail, '/runtime/bin/node', '-e', ''], 30000), agentSandboxFeatures(privateTmp));
    if (inAgentContainer()) console.log(`TYPEROLL_SANDBOX ${JSON.stringify({ mode: 'bubblewrap' })}`);
    // Bubblewrap in the agent container: no network step may reach private addresses, the gateway or the host.
    if (inAgentContainer()) {
      const installed = await installAgentNetworkRules((binary, args) => command(binary, args, 30000, {}, temp), path.join(temp, 'network-rules.nft'));
      console.log(`TYPEROLL_BUILD_LOG network: private ranges, ${installed.gateways.length} gateway(s) and ${installed.hosts.length} host address(es) blocked for build steps`);
    }
    const base = [...head, ...mounts, ...tail];
    const run = (args, network = false, env = {}, timeout = undefined) => command(binary, [...base, ...(network ? ['--share-net'] : []),
      ...Object.entries(env).flatMap(([key, value]) => ['--setenv', key, value]), '/runtime/bin/node', ...args], timeout);
    if (job.kind === 'qualification') {
      stage = 'uploader';
      await options.uploader?.ready();
      await command(process.execPath, [fileURLToPath(new URL('./node_modules/wrangler/bin/wrangler.js', import.meta.url)), '--version'], 30000,
        { CI: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: path.join(temp, 'qualification.log') }, temp);
      // The source and expected artifact are generated by the coordinator, not submitted by a browser.
      await run(['qualification.mjs']);
    } else {
      setStage('dependencies');
      if (!restoredDependencies) await run(['/runtime/lib/node_modules/npm/bin/npm-cli.js', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], true);
      if (dependencyScope && (!restoredDependencies || !sandbox.cached)) {
        try {
          // Capture before running any source script. Later build mutations
          // never enter a shared dependency cache.
          await cacheSandbox(work, deb, BWRAP_SHA);
          const cached = await packDependencies(work, dependencyScope, workspaces, dependency.options);
          const grant = await request('dependency-cache-upload', job.token, { ...attempt, ...dependencyRequest });
          await putArtifact(fetchImpl, storageUrl(grant.url), { contentType: 'application/octet-stream', body: cached, timeout: 60000 });
          dependencyHash = sha256(cached);
        } catch { console.log('TYPEROLL_DEPENDENCIES could not retain optional locked dependency cache'); }
      }
      await fs.mkdir(path.join(work, '.typeroll-runner'));
      // Media a parts source keeps outside publication.json (content/media/) is read back by every media script.
      const splitMedia = files['publication.json'].includes('"content_files"') && JSON.parse(files['publication.json']).content_files?.media !== undefined;
      await writeWorkFile(work, '.typeroll-runner/prepare.mjs',
        "import fs from 'node:fs/promises'; import { prepareMedia } from '../scripts/media.mjs'; " + publicationLoader(splitMedia) + " const files=await prepareMedia(publication,'/work'); await fs.writeFile('/work/.typeroll-runner/prepared.json',JSON.stringify({publication_id:publication.publication_id,media:publication.media,files}));\n");
      setStage('media');
      const mediaLoopStarted = Date.now();
      let mediaCursor = job.media_cursor ?? 0;
      while (job.media_total > mediaCursor) {
        await writeWorkFile(work, '.typeroll-runner/media-batch.mjs',
          "import fs from 'node:fs/promises'; import { prepareMediaBatch } from '../scripts/media.mjs'; " + publicationLoader(splitMedia) + " const progress=await prepareMediaBatch(publication,'/work'," + JSON.stringify(mediaCursor) + ", { cacheOnly: " + JSON.stringify(job.kind === 'media_preparation') + " }); await fs.writeFile('/work/.typeroll-runner/media-progress.json',JSON.stringify(progress));\n");
        const access = job.media_access_batched ? await request('media-access', job.token, { ...attempt, cursor: mediaCursor }) : job.media_access;
        secretValues(access, secrets);
        await run(['.typeroll-runner/media-batch.mjs'], true, access ? { TYPEROLL_BUILD_MEDIA_ACCESS: JSON.stringify(access) } : {});
        const progress = JSON.parse(await readWorkFile(work, '.typeroll-runner/media-progress.json'));
        if (progress.total !== job.media_total) throw Error('media_preparation_scope_mismatch');
        // Leave two minutes for shutdown and coordinator retries. Every batch
        // is durable even when the provider kills this process between batches.
        const { continueBuild, keepLease } = mediaCheckpointPolicy(job.kind, progress, startedAt, job.deadline);
        await request('media-checkpoint', job.token, { ...attempt, cursor: progress.cursor, continue_build: continueBuild, keep_lease: keepLease });
        mediaCursor = progress.cursor;
        agentStage('media', progress.cursor / Math.max(1, progress.total));
        if (!keepLease) {
          console.log('TYPEROLL_BUILD_RESULT ' + JSON.stringify({ status: 'preparing_media', completed: progress.cursor, total: progress.total, job: job.identity.job_id, branch: job.identity.branch }));
          return;
        }
      }
      // A fresh run would not repeat this; the render plan leaves it out of a fresh run's overhead.
      mediaPreparationMs = Date.now() - mediaLoopStarted;
      if (job.kind === 'media_preparation') {
        await workDirectory(work, 'dist/.well-known/typeroll');
        await writeWorkFile(work, 'dist/.well-known/typeroll/publication.json', JSON.stringify({ id: job.identity.publication_id }));
        await writeWorkFile(work, 'dist/preparation.json', JSON.stringify({ publication_id: job.identity.publication_id, completed: job.media_total }));
      } else {
      materializePublication = async reusable => {
        const materializationStarted = Date.now(); mediaReport.metadata_reused = 0;
        await writeWorkFile(work, '.typeroll-runner/reusable-media.json', JSON.stringify(reusable));
        await writeWorkFile(work, '.typeroll-runner/prepared-entries.json', JSON.stringify(preparedEntries));
        // Only this trusted media stage receives exact publication-scoped object grants.
        if (job.media_access_batched && job.media_total) {
          let cachedWindows = new Map(), grantRequests = 0, sandboxStarts = 0, prepass = 0;
          // Read once for every batch: the supervisor never changes it, and a large Site's is tens of megabytes.
          const publication = await sourcePublication(files);
          let scope;
          try { scope = publicationMediaScope(publication); } catch { /* materializationAccessIndices then checks each batch itself. */ }
          // Capability is frozen with the publication, never imported into the supervisor.
          // No credential or network access enters this optional metadata-only sandbox.
          if (Object.keys(preparedEntries).length && files['scripts/media.mjs']?.includes('export function preparedMediaWindows(')) {
            try {
              await writeWorkFile(work, '.typeroll-runner/media-reuse.mjs',
                "import fs from 'node:fs/promises'; import { createHash } from 'node:crypto'; import { preparedMediaWindows } from '../scripts/media.mjs'; " + publicationLoader(splitMedia, 'bytes') + " const result=preparedMediaWindows(publication,{reusableFiles:JSON.parse(await fs.readFile('/work/.typeroll-runner/reusable-media.json','utf8')),preparedEntries:JSON.parse(await fs.readFile('/work/.typeroll-runner/prepared-entries.json','utf8'))}); result.source_sha256=createHash('sha256').update(bytes).digest('hex'); await fs.writeFile('/work/.typeroll-runner/media-reuse.json',JSON.stringify(result));");
              prepass = 1; sandboxStarts++;
              await run(['.typeroll-runner/media-reuse.mjs'], false);
              const plan = JSON.parse(await readWorkFile(work, '.typeroll-runner/media-reuse.json', 4 * 1024 * 1024));
              cachedWindows = cachedMediaWindows(plan, publication, preparedEntries, reusable, sha256(files['publication.json']));
            } catch { console.log('TYPEROLL_MEDIA_CACHE metadata prepass unavailable; materializing ordinary batches'); }
          }
          const prepared = await materializeMediaBatches(job.media_total, cachedWindows, async (cursor, maximum) => {
            const indices = materializationAccessIndices(job, publication, preparedEntries, reusable, cursor, maximum, files['scripts/media.mjs'], scope);
            const access = await request('media-access', job.token, { ...attempt, cursor, ...(indices ? { entry_indices: indices } : {}) }); grantRequests++;
            secretValues(access, secrets);
            await writeWorkFile(work, '.typeroll-runner/materialize.mjs',
              "import fs from 'node:fs/promises'; import { prepareMediaBatch } from '../scripts/media.mjs'; " + publicationLoader(splitMedia) + " const result=await prepareMediaBatch(publication,'/work'," + cursor + ",{materialize:true,captureMetadata:true,maxEntries:" + maximum + ",reusableFiles:JSON.parse(await fs.readFile('/work/.typeroll-runner/reusable-media.json','utf8')),preparedEntries:JSON.parse(await fs.readFile('/work/.typeroll-runner/prepared-entries.json','utf8'))}); await fs.writeFile('/work/.typeroll-runner/materialized.json',JSON.stringify(result));");
            sandboxStarts++;
            await run(['.typeroll-runner/materialize.mjs'], true, { TYPEROLL_BUILD_MEDIA_ACCESS: JSON.stringify(access) });
            return JSON.parse(await readWorkFile(work, '.typeroll-runner/materialized.json'));
          });
          mediaReport.metadata_reused = prepared.metadata_reused;
          prepared.publication_id = job.identity.publication_id;
          mediaReport.batching ??= { prepasses: 0, grant_requests: 0, sandbox_starts: 0, skipped_windows: 0 };
          for (const [key, count] of Object.entries({ prepasses: prepass, grant_requests: grantRequests, sandbox_starts: sandboxStarts, skipped_windows: cachedWindows.size })) mediaReport.batching[key] += count;
          console.log('TYPEROLL_MEDIA_BATCHING ' + JSON.stringify({ prepass, grant_requests: grantRequests, sandbox_starts: sandboxStarts,
            skipped_windows: cachedWindows.size, metadata_reused: mediaReport.metadata_reused }));
          const byId = new Map(prepared.media.map(media => [media.id, media]));
          if (publication.media_manifest.entries.some(entry => !byId.has(entry.id))) throw Error('media_materialization_incomplete');
          prepared.media = publication.media.map(media => byId.get(media.id) ?? media);
          preparedMediaFiles = prepared.files;
          preparedEntries = prepared.prepared_entries;
          // Validate source-provided reuse descriptors against the trusted receipt.
          reusedMediaReceipt(preparedMediaFiles, previousAssets);
          await writeWorkFile(work, '.typeroll-runner/prepared.json', JSON.stringify(prepared));
        } else await run(['.typeroll-runner/prepare.mjs'], true, job.media_access ? { TYPEROLL_BUILD_MEDIA_ACCESS: JSON.stringify(job.media_access) } : {});
        mediaReport.materialization_ms += Date.now() - materializationStarted;
      };
      await materializePublication(reusableFiles);
      setStage('extension_assets');
      await writeWorkFile(work, '.typeroll-runner/assets.mjs', await fs.readFile(new URL('./assets.mjs', import.meta.url)));
      await run(['--input-type=module', '-e', "import { prepareAssets } from './.typeroll-runner/assets.mjs'; await prepareAssets('/work');"], true);
      setStage('rendering');
      await writeWorkFile(work, '.typeroll-runner/render.mjs', RENDER_ADAPTER);
      // Plan rendering against this run's time budget (build-budget.mjs). Portions need
      // a coordinator that keeps render checkpoints and a frozen renderer that renders them.
      const checkpoints = job.kind === 'publication' && job.render_checkpoint_supported === true;
      const progress = checkpoints && Number.isSafeInteger(job.render_progress?.remaining) ? job.render_progress : null;
      const pages = publicationPageCount(files['publication.json']);
      const plan = planRender({ pages, remaining: progress?.remaining ?? null, rate: renderRate(claimedRenderRate(job.render_rate), { pages }),
        now: Date.now(), deadline: job.deadline, runEnd, limit: runLimit, batched: Boolean(progress),
        portions: checkpoints && job.render_batching !== false && Boolean(files['scripts/build.mjs']?.includes('TYPEROLL_RENDER_PORTION')),
        freshOverheadMs: Math.max(0, Date.now() - startedAt - mediaPreparationMs) });
      console.log('TYPEROLL_BUILD_BUDGET ' + JSON.stringify({ provider: runLimit.provider, run_limit_ms: runLimit.run_limit_ms, ...plan }));
      if (plan.decision === 'over_budget') console.log(renderBudgetWarning(plan, runLimit));
      // Optional: the job's progress shows the plan. Rendering never waits on it.
      if (checkpoints && plan.decision !== 'checkpoint') await request('render-checkpoint', job.token, { ...attempt, mode: 'plan', plan })
        .catch(error => console.log(`TYPEROLL_BUILD_BUDGET plan not recorded (${transferFailureReason(error)})`));
      if (plan.decision === 'checkpoint' && checkpoints) {
        // Too little time is left in this run: a fresh run renders from the start (media is complete).
        try {
          const answer = await request('render-checkpoint', job.token, { ...attempt, mode: 'restart', plan });
          if (answer?.checkpointed === true) {
            console.log('TYPEROLL_BUILD_RESULT ' + JSON.stringify({ status: 'render_continuation', mode: 'restart', job: job.identity.job_id, branch: job.identity.branch, pages: plan.pages }));
            return;
          }
        } catch (error) { console.log(`TYPEROLL_BUILD_BUDGET no fresh run (${transferFailureReason(error)}); rendering in this run`); }
      }
      const portion = plan.decision === 'batch' ? plan.portion : null;
      renderPublication = async (limit = null) => {
        const renderingStarted = Date.now();
        const budget = renderStepBudget({ now: renderingStarted, deadline: job.deadline, runEnd });
        await run(['.typeroll-runner/render.mjs'], false, { TYPEROLL_BUILD_MEDIA_PREPARED: '/work/.typeroll-runner/prepared.json',
          ...(budget.render_deadline ? { [RENDER_DEADLINE_ENV]: String(budget.render_deadline) } : {}),
          ...(limit ? { TYPEROLL_RENDER_PORTION: String(limit) } : {}) }, budget.timeout_ms ?? undefined);
        mediaReport.rendering_ms += Date.now() - renderingStarted;
      };
      if (!portion) await renderPublication(null);
      else {
        // A coordinator from Core 0.3.146 keeps a checkpoint while the run goes on, one object per checkpoint.
        const saves = job.render_save_supported === true;
        const handover = await renderPortions(plan, {
          remaining: progress?.remaining ?? null, render: renderPublication, setStage,
          readResult: async () => { try { return JSON.parse(await readWorkFile(work, '.publication-work/render-portion.json', 64 * 1024)); } catch { return null; /* Rendered completely. */ } },
          readCache: async () => { try { return /** @type {Buffer} */ (await readWorkFile(work, '.publication-cache.json', MAX_RENDER_CACHE_BYTES, null)); }
            catch { console.log('TYPEROLL_RENDER_CACHE no checkpoint could be written; the next run renders the rest in one go'); return null; } },
          upload: async (bytes, digest) => {
            const grant = await request('render-cache-upload', job.token, { ...attempt, ...(saves ? { checkpoint_sha256: digest } : {}) });
            await putArtifact(fetchImpl, storageUrl(grant.url), { contentType: 'application/json', body: bytes, timeout: 60000 });
          },
          checkpoint: async body => {
            const answer = await request('render-checkpoint', job.token, { ...attempt, ...body, ...(saves ? { by_digest: true } : {}) });
            // Progress extends the step's working time, as a handover does.
            if (body.mode === 'saved' && Number.isSafeInteger(answer?.deadline)) job.deadline = Math.max(job.deadline, answer.deadline);
            return answer;
          },
          planNext: saves ? (result, elapsedMs) => planNextPortion({ pages, remaining: result.deferred, rendered: result.rendered, elapsedMs, now: Date.now(),
            deadline: job.deadline, runEnd, limit: runLimit, freshOverheadMs: plan.fresh_overhead_ms }) : null,
        });
        if (handover) {
          console.log('TYPEROLL_BUILD_RESULT ' + JSON.stringify({ status: 'render_continuation', mode: 'portion', job: job.identity.job_id, branch: job.identity.branch,
            rendered: handover.rendered, remaining: handover.remaining, routes: handover.routes, batching: handover.answer?.batching !== false }));
          return;
        }
      }
    }
    }
    setStage('artifact');
    let artifactFiles, validation;
    if (job.kind === 'publication' && job.direct_upload) {
      let grant = await request('direct-upload', job.token, attempt);
      secretValues(grant, secrets);
      let reused = reusedMediaReceipt(preparedMediaFiles, previousAssets);
      if (Object.keys(reused.files).length) {
        const available = await availablePagesAssets(reused, grant, fetchImpl);
        if (Object.keys(available).length !== Object.keys(reused.files).length) {
          // Assets may expire while rendering. Rebuild a complete local output;
          // ordinary Wrangler upload then repairs missing files atomically.
          setStage('media'); await materializePublication({});
          setStage('rendering'); await renderPublication(null);
          setStage('artifact'); reused = reusedMediaReceipt(preparedMediaFiles, previousAssets);
          grant = await request('direct-upload', job.token, attempt);
          secretValues(grant, secrets);
        }
      }
      // Checked after the last sandbox step: a dist replaced with a link is refused before it is walked.
      const dist = await assertWorkDirectory(work, 'dist');
      const description = await describeStaticOutput(dist);
      validation = await readSeoReport(work, job.identity.publication_id);
      if (!validation.passed || validation.artifact_tree_sha256 !== outputDigest({ ...description.files, ...reused.files })) throw Error('publication_validation_failed');
      // Everything the supervisor reads from the output is checked before the first byte is uploaded.
      const marker = await publicationMarker(work, description);
      console.log(`TYPEROLL_BUILD_LOG output check passed: ${Object.keys(description.files).length} files, ` +
        `${Object.values(description.files).reduce((total, file) => total + file.size, 0)} bytes, no links or special files; publication marker ${marker.length} bytes`);
      if (typeof grant.jwt !== 'string' || grant.jwt.length > 16384) throw Error('invalid_pages_upload_grant');
      const { uploaderUser, upload } = await pagesUploader();
      // A large output is uploaded in bounded runs, each with a fresh grant and
      // its own time limit, then deployed once. Pages stores assets by content
      // hash, so a repeated run skips everything an earlier one already sent.
      // With a coordinator that keeps upload artifacts, the validated output is
      // kept first, one part per run, so an upload failure is retried without building.
      let chunks = planUploadChunks(description.files), retained = false;
      const manifest = {}, attemptRequest = (action, body) => request(action, job.token, { ...attempt, ...body });
      // Prepared metadata above the inline bound was left out of the receipt; a coordinator that keeps parts takes it in parts.
      const preparedBytes = Buffer.byteLength(JSON.stringify(preparedEntries));
      const preparedParts = job.prepared_parts_supported === true
        ? await storePreparedParts(preparedEntries, { request: attemptRequest, put: storagePut, bytes: preparedBytes }) : undefined;
      if (job.upload_retry_supported === true) {
        let renderSummary;
        try { renderSummary = renderReport(JSON.parse(await readWorkFile(work, '.publication-work/render-report.json', 4096))); } catch { /* Older frozen renderers have no report. */ }
        ({ chunks, retained } = await retainUploadArtifact({ dist, identity: job.identity, description, reused, preparedEntries, preparedParts, validation, marker,
          renderReport: renderSummary, request: attemptRequest, put: storagePut }));
      }
      for (const [index, names] of chunks.entries()) {
        if (index) { grant = await request('direct-upload', job.token, attempt); secretValues(grant, secrets); }
        if (typeof grant.jwt !== 'string' || grant.jwt.length > 16384) throw Error('invalid_pages_upload_grant');
        if (chunks.length > 1) console.log(`TYPEROLL_UPLOAD_CHUNK ${index + 1}/${chunks.length} files=${names.length} bytes=${names.reduce((total, name) => total + description.files[name].size, 0)}`);
        if (uploaderUser) await assertAgentUploadNames(dist, names);
        const uploaded = await withUploadChunk(dist, path.join(temp, `upload-${index}`), names, directory => upload(directory, grant.jwt));
        Object.assign(manifest, uploaded);
        if (retained) await recordUploadedPart({ index, manifest: Object.fromEntries(names.map(name => ['/' + name, uploaded['/' + name]])), request: attemptRequest, put: storagePut });
      }
      const receipt = mergeDirectReceipt(description, manifest, reused, grant.target);
      if (preparedParts) receipt.prepared_parts = preparedParts;
      else if (preparedBytes <= PREPARED_INLINE_BYTES) receipt.prepared_entries = preparedEntries;
      if (!await retainPagesAssets(reused, grant, fetchImpl)) console.log('TYPEROLL_MEDIA_CACHE availability index refresh failed; future builds may download files again');
      mediaReport.reused_files = Object.keys(reused.files).length;
      mediaReport.reused_bytes = Object.values(reused.files).reduce((total, file) => total + file.size, 0);
      artifactFiles = { [DIRECT_RECEIPT]: Buffer.from(JSON.stringify(receipt)), [PUBLICATION_MARKER]: marker };
    } else {
      artifactFiles = await outputFiles(await assertWorkDirectory(work, 'dist'));
      if (job.kind === 'publication') {
        validation = await readSeoReport(work, job.identity.publication_id);
        const tree = Object.fromEntries(Object.entries(artifactFiles).map(([name, bytes]) => [name, { sha256: sha256(bytes), size: bytes.length }]));
        if (!validation.passed || validation.artifact_tree_sha256 !== outputDigest(tree)) throw Error('publication_validation_failed');
      }
    }
    const artifact = encodeArtifact(job.identity, artifactFiles);
    let cacheHash, report, cacheUpload;
    if (job.kind === 'publication') {
      try {
        const reportPath = path.join(work, '.publication-work/render-report.json');
        const stat = await fs.lstat(reportPath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4096 || !(await fs.realpath(reportPath)).startsWith(work + path.sep)) throw Error('render_report_invalid');
        report = renderReport(JSON.parse(await fs.readFile(reportPath, 'utf8')));
      } catch { /* Older frozen renderers have no report. */ }
      if (report?.cache) { report.cache.transfer = cacheTransfer; if (cacheTransferReason) report.cache.transfer_reason = cacheTransferReason; report.cache.storage = 'not_saved'; }
      if (job.render_cache_supported && report) {
        try {
          const cachePath = path.join(work, '.publication-cache.json');
          const stat = await fs.lstat(cachePath);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > MAX_RENDER_CACHE_BYTES) throw Error('render_cache_invalid');
          // Snapshot after the final render/repair. The independent transfers
          // cannot read source output while a sandbox is still changing it.
          const cached = await fs.readFile(cachePath), hash = sha256(cached);
          cacheUpload = async () => {
            const grant = await request('render-cache-upload', job.token, attempt);
            const response = await fetchImpl(storageUrl(grant.url), { method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { 'Content-Type': 'application/json' }, body: cached });
            if (!response.ok) throw Error('render_cache_upload_failed');
            return hash;
          };
        } catch {
          if (report.cache) report.cache.storage = report.cache.save === 'write_failed' ? 'not_saved' : 'upload_failed';
          console.log('TYPEROLL_RENDER_CACHE could not save optional baseline');
        }
      }
    }
    const cachedOutput = await uploadBuildOutputs(async () => {
      const upload = await request('upload', job.token, { ...attempt, artifact_format: 2 });
      if (upload.content_type !== 'application/octet-stream') throw Error('artifact_format_unsupported');
      await putArtifact(fetchImpl, storageUrl(upload.artifact_url), { contentType: upload.content_type, body: artifact, timeout: 120000 });
    }, cacheUpload);
    if (cacheUpload) {
      if (cachedOutput.status === 'fulfilled') { cacheHash = cachedOutput.value; if (report.cache) report.cache.storage = 'uploaded'; }
      else {
        if (report.cache) report.cache.storage = report.cache.save === 'write_failed' ? 'not_saved' : 'upload_failed';
        console.log('TYPEROLL_RENDER_CACHE could not save optional baseline');
      }
    }
    // Close the measurement without changing artifact-transfer recovery context.
    setStage('artifact');
    const performance = { format: 1, source: 'runner', total_ms: Date.now() - startedAt, phases: phaseTimes, media: mediaReport, dependencies: dependencyReport };
    const completed = await request('complete', job.token, { ...attempt, keep_warm: job.kind === 'publication' && Date.now() - startedAt < 10 * 60000, ...(dependencyHash ? dependencyRequest : {}), dependency_cache_sha256: dependencyHash, sha256: sha256(artifact), render_cache_sha256: cacheHash, render_report: report, seo_report: validation, build_report: performance });
    console.log('TYPEROLL_BUILD_RESULT ' + JSON.stringify({ status: 'completed', job: job.identity.job_id, branch: job.identity.branch, render_report: report, media_report: mediaReport, build_report: performance }));
    if (completed.warm_verification === true) {
      // The completed lease no longer owns build actions. Its narrow warm token
      // can obtain only this publication's verification; no other org work.
      clearInterval(heartbeat);
      const until = Math.min(Date.now() + 175000, job.deadline - 120000);
      while (Date.now() < until) {
        let next;
        try { next = await request('warm-claim', job.token, attempt); }
        catch { break; } // The durable queue retains the same verification task.
        if (!next) break;
        if (!next.pending) { await executeBuild(config, runnerToken, fetchImpl, next, options); break; }
        // Each answer renews the 15 s warm reservation; a second is well inside it.
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
  } catch (error) {
    let validation;
    if (job.kind === 'publication') { try { validation = await readSeoReport(work, job.identity.publication_id); } catch { /* A renderer may fail before validation. */ } }
    const reportedCode = validation && !validation.passed ? 'publication_validation_failed' : artifactFailureCode(error.message);
    const diagnostic = failureDiagnostic(error, reportedCode, secrets);
    const code = transientFailureCode(stage, reportedCode, diagnostic);
    // The provider's build log is the one record a reader can always open.
    for (const line of diagnostic?.lines ?? []) console.error(`TYPEROLL_BUILD_LOG ${line}`);
    if (diagnostic?.cause) console.error(`TYPEROLL_BUILD_CAUSE ${diagnostic.cause}`);
    try { await reportBuildFailure(request, job.token, attempt, { code, stage, validation, diagnostic }); } catch { /* A cancelled or superseded attempt cannot change publication state. */ }
    throw Error(`${stage}_${code}`);
  } finally { clearInterval(heartbeat); abort.abort(); await fs.rm(temp, { recursive: true, force: true }); }
}

/** An explicit HTTP 413 has not committed failure state. Report it once without
 * the rejected diagnostics; never restart the build or retry arbitrary errors.
 * @param {{ code: string, stage: string, validation?: any, diagnostic?: { cause: string | null, lines: string[] } }} report */
export async function reportBuildFailure(request, token, attempt, report) {
  const { code, stage, validation, diagnostic } = report;
  try {
    await request('fail', token, { ...attempt, code, stage, ...(validation ? { seo_report: validation } : {}), ...(diagnostic ? { diagnostic } : {}) });
  } catch (error) {
    if ((!validation && !diagnostic) || error.message !== 'coordinator_413') throw error;
    await request('fail', token, { ...attempt, code: validation ? 'publication_report_too_large' : code, stage, ...(diagnostic?.cause ? { diagnostic: { cause: diagnostic.cause, lines: [] } } : {}) });
  }
}

/**
 * What the failed step printed, or the thrown message when the supervisor
 * itself failed. A bare code says nothing the reported code does not already
 * say, so it yields no diagnostic.
 */
export function failureDiagnostic(error, code, secrets = []) {
  // A refused file names itself and the rule (unsafeFileError): that line is the cause.
  if (typeof error?.detail === 'string' && error.detail.trim()) {
    const line = redactDiagnosticLine(error.detail.trim(), secrets);
    return { cause: line.slice(0, DIAGNOSTIC_CAUSE_LENGTH), lines: [line] };
  }
  const output = typeof error?.output === 'string' && error.output.trim() ? error.output
    : error?.message && error.message !== code && !/^[a-z0-9_]{1,120}$/.test(error.message) ? `${error.name ?? 'Error'}: ${error.message}` : '';
  if (!output) return undefined;
  const diagnostic = buildDiagnostic(output, secrets);
  return diagnostic.cause || diagnostic.lines.length ? diagnostic : undefined;
}

/** Return only fixed diagnostics or existing safe codes, never file paths or credentials. */
export function artifactFailureCode(message) {
  if (['Static output exceeds the size limit', 'Static artifact exceeds the size limit', 'build_output_limit'].includes(message)) return 'static_output_size_limit';
  if (message === 'Invalid build file path') return 'invalid_static_path';
  if (message === 'Invalid static output file') return 'invalid_static_file';
  return /^[a-z0-9_]{1,80}$/.test(message) ? message : 'build_failed';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let uploader;
  try { if (process.argv.includes('--claimed-job-stdin')) {
      // A local build agent claimed this step with its own credential; every later request uses job.token.
      if (!inAgentContainer()) throw Error('build_agent_container_required');
      const { config, job } = await agentClaimedJob(process.stdin);
      uploader = prepareUploader(fileURLToPath(new URL('./', import.meta.url)), runStep);
      await executeBuild(config, undefined, fetch, job, { uploader });
    } else if (!process.env.TYPEROLL_RUNNER_TOKEN) console.log('Typeroll setup pending. Return to Publishing and select Finish build setup.');
    else {
      // Started before the claim so it overlaps claiming, downloading and rendering.
      uploader = prepareUploader(fileURLToPath(new URL('./', import.meta.url)), runStep);
      await executeBuild(JSON.parse(await fs.readFile(new URL('./engine.json', import.meta.url), 'utf8')), process.env.TYPEROLL_RUNNER_TOKEN, fetch, undefined, { claimWait: true, uploader });
    } }
  catch (error) { console.error('TYPEROLL_BUILD_FAILED ' + (/^[a-z0-9_]{1,120}$/.test(error.message) ? error.message : 'build_failed')); process.exitCode = 1; }
  finally { uploader?.cancel(); }
}
