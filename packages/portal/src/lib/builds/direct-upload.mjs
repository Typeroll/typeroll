import { MAX_PAGES_REDIRECT_BYTES, checkPagesRedirects } from '../../../../shared/src/pages-redirect-limits.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { MAX_ARTIFACT_BYTES, assertFilePath, decodeArtifact, encodeArtifact, outputDigest, seoReport, sha256 } from './contract.mjs';
import { fileRule, unsafeFileError } from './diagnostics.mjs';

/**
 * One Wrangler upload run sends at most this much. Cloudflare Pages limits a
 * deployment to 20,000 files of at most 25 MiB each, not its total size, so a
 * larger output is uploaded in several runs and deployed once.
 */
export const UPLOAD_CHUNK_BYTES = 256 * 1024 * 1024;
export const UPLOAD_CHUNK_FILES = 4000;
export const DIRECT_RECEIPT = '.typeroll-direct-upload.json';
const OUTPUT_LIMITS = { files: 20000, file_bytes: 25 * 1024 * 1024 };

/** Running totals of a static output, with memory bounded by the file limit. */
export function outputMeasure(limits = OUTPUT_LIMITS) {
  const largest = [], folders = new Map(); let files = 0, bytes = 0, oversized = 0;
  return {
    add(name, size) {
      files++; bytes += size; if (size > limits.file_bytes) oversized++;
      const folder = name.includes('/') ? name.slice(0, name.indexOf('/')) : '(root)';
      if (folders.has(folder) || folders.size < 1000) folders.set(folder, (folders.get(folder) ?? 0) + size);
      if (largest.length < 10 || size > largest[largest.length - 1].size) {
        largest.push({ name: name.slice(0, 200), size }); largest.sort((x, y) => y.size - x.size); largest.length = Math.min(largest.length, 10);
      }
    },
    /** Which limit the output exceeds, its totals and largest files; null when it fits. */
    exceeded() {
      const limit = oversized ? 'file_bytes' : files > limits.files ? 'files' : limits.bytes !== undefined && bytes > limits.bytes ? 'bytes' : null;
      return limit && { limit, max: limits[limit], files, bytes, largest: [...largest],
        folders: Object.fromEntries([...folders].sort((x, y) => y[1] - x[1]).slice(0, 5)) };
    },
  };
}

/** The supervisor reads bounded metadata. Site bytes remain in the customer's build environment. */
export async function describeStaticOutput(root, limits = OUTPUT_LIMITS) {
  const files = Object.create(null), controls = Object.create(null), entries = [], measure = outputMeasure(limits);
  async function walk(dir, prefix = '') {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const name = prefix + entry.name; assertFilePath(name, { artifact: true });
      if (name === DIRECT_RECEIPT) throw Error('reserved_build_output');
      const target = path.join(dir, entry.name), stat = await fs.lstat(target);
      if (stat.isDirectory()) { await walk(target, name + '/'); continue; }
      const rule = fileRule(stat);
      if (rule) throw unsafeFileError('unsafe_build_output', name, rule);
      measure.add(name, stat.size);
      if (entries.length <= limits.files) entries.push({ name, target, size: stat.size });
    }
  }
  await walk(root);
  // Measure the whole output before hashing, so a refusal names what to reduce.
  const exceeded = measure.exceeded();
  if (exceeded) { console.log('TYPEROLL_OUTPUT_LIMIT ' + JSON.stringify(exceeded)); throw Error('build_output_limit'); }
  for (const { name, target, size } of entries) {
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(target)) digest.update(chunk);
    files[name] = { sha256: digest.digest('hex'), size };
    if (['_headers', '_redirects'].includes(name)) {
      if (size > (name === '_redirects' ? MAX_PAGES_REDIRECT_BYTES : 128 * 1024)) throw Error('static_control_file_limit');
      const bytes = await fs.readFile(target);
      if (name === '_redirects') checkPagesRedirects(bytes.toString('utf8'));
      controls[name] = bytes.toString('base64');
    }
  }
  return { files, controls };
}
/** Accept only a small, complete receipt for static files and the official uploader's content hashes. */
export function validateDirectReceipt(value) {
  if (value?.format !== 1 || !value.files || !value.manifest || !value.controls ||
      Object.keys(value.files).length < 1 || Object.keys(value.files).length > 20000) throw Error('invalid_direct_receipt');
  if (value.target && (!/^[a-f0-9]{32}$/.test(value.target.account ?? '') || !/^[a-z0-9-]{1,58}$/.test(value.target.project ?? ''))) throw Error('invalid_direct_target');
  for (const [name, file] of Object.entries(value.files)) {
    assertFilePath(name, { artifact: true });
    if (name === DIRECT_RECEIPT || !/^[a-f0-9]{64}$/.test(file.sha256 ?? '') || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > 25 * 1024 * 1024) throw Error('invalid_direct_receipt');
    if (!['_headers', '_redirects'].includes(name) && !/^[a-f0-9]{32}$/.test(value.manifest['/' + name] ?? '')) throw Error('incomplete_direct_manifest');
  }
  for (const [route, hash] of Object.entries(value.manifest)) {
    if (!route.startsWith('/') || !value.files[route.slice(1)] || ['/_headers', '/_redirects'].includes(route) || !/^[a-f0-9]{32}$/.test(hash)) throw Error('invalid_direct_manifest');
  }
  for (const [name, encoded] of Object.entries(value.controls)) {
    if (!['_headers', '_redirects'].includes(name) || typeof encoded !== 'string' || encoded.length > Math.ceil((name === '_redirects' ? MAX_PAGES_REDIRECT_BYTES : 128 * 1024) / 3) * 4) throw Error('invalid_direct_controls');
    const bytes = Buffer.from(encoded, 'base64');
    if (name === '_redirects') checkPagesRedirects(bytes.toString('utf8'));
    if (bytes.toString('base64') !== encoded || bytes.length !== value.files[name]?.size || createHash('sha256').update(bytes).digest('hex') !== value.files[name]?.sha256) throw Error('invalid_direct_controls');
  }
  for (const name of ['_headers', '_redirects']) if (value.files[name] && !(name in value.controls)) throw Error('missing_direct_controls');
  if (value.prepared_entries !== undefined) {
    if (!value.prepared_entries || typeof value.prepared_entries !== 'object' || Array.isArray(value.prepared_entries) ||
        Object.keys(value.prepared_entries).length > 20000 || value.prepared_parts !== undefined) throw Error('invalid_prepared_metadata');
    for (const [key, entry] of Object.entries(value.prepared_entries)) checkPreparedEntry(key, entry);
    // Older engines read the previous receipt with an 8 MiB limit: larger metadata travels in parts.
    if (Buffer.byteLength(JSON.stringify(value.prepared_entries)) > PREPARED_INLINE_BYTES) throw Error('prepared_metadata_inline_limit');
  }
  if (value.prepared_parts !== undefined) validatePreparedParts(value.prepared_parts);
  return value;
}

/**
 * Prepared media metadata (`prepared_entries`) lets the next build reuse
 * media it prepared before. Inline in a receipt or upload artifact index it
 * is bounded by PREPARED_INLINE_BYTES, which every engine understands. Larger
 * metadata is kept as content-addressed parts (`prepared_parts`: digest,
 * size and entry count of each), up to MAX_PREPARED_PARTS parts of
 * PREPARED_PART_BYTES. Older engines ignore `prepared_parts` and prepare
 * every image again, which is what they did with metadata above the inline
 * bound. Beyond the part bound the metadata is refused with
 * `prepared_metadata_limit`; it is never cut short.
 */
export const PREPARED_INLINE_BYTES = 4 * 1024 * 1024;
export const PREPARED_PART_BYTES = 4 * 1024 * 1024;
export const MAX_PREPARED_PARTS = 32;
export const MAX_PREPARED_ENTRIES = 200000;
const PREPARED_PART_FORMAT = 1;

function checkPreparedEntry(key, entry) {
  if (!/^[a-f0-9]{64}$/.test(key) || !entry || !Array.isArray(entry.media) || entry.media.length !== 1 || typeof entry.media[0]?.id !== 'string' ||
      !Array.isArray(entry.files) || entry.files.length > 20000) throw Error('invalid_prepared_metadata');
  for (const file of entry.files) {
    if (!file || typeof file.path !== 'string' || !file.path.startsWith('/') || !/^[a-f0-9]{64}$/.test(file.sha256 ?? '') ||
        !Number.isSafeInteger(file.size) || file.size < 0 || file.size > 25 * 1024 * 1024 ||
        file.local_only !== undefined && typeof file.local_only !== 'boolean') throw Error('invalid_prepared_metadata');
    assertFilePath(file.path.slice(1), { artifact: true });
  }
}

/** References to prepared metadata parts: bounded, distinct and complete. */
export function validatePreparedParts(value) {
  if (!Array.isArray(value) || !value.length) throw Error('invalid_prepared_metadata');
  if (value.length > MAX_PREPARED_PARTS) throw Error('prepared_metadata_limit');
  const seen = new Set(); let entries = 0;
  for (const part of value) {
    if (!part || Object.keys(part).length !== 3 || !/^[a-f0-9]{64}$/.test(part.sha256 ?? '') || seen.has(part.sha256) ||
        !Number.isSafeInteger(part.bytes) || part.bytes < 1 || !Number.isSafeInteger(part.entries) || part.entries < 1) throw Error('invalid_prepared_metadata');
    if (part.bytes > PREPARED_PART_BYTES) throw Error('prepared_metadata_limit');
    seen.add(part.sha256); entries += part.entries;
  }
  if (entries > MAX_PREPARED_ENTRIES) throw Error('prepared_metadata_limit');
  return value;
}

/**
 * Split prepared metadata into content-addressed parts of at most `partBytes`
 * each, in key order, so equal metadata always gives equal parts. Every
 * entry is checked first. Throws `prepared_metadata_limit` when an entry or
 * the whole does not fit the bound; nothing is left out.
 * @param {Record<string, unknown>} entries
 * @returns {{ refs: Array<{ sha256: string, bytes: number, entries: number }>, parts: Buffer[] }}
 */
export function preparedEntryParts(entries, { partBytes = PREPARED_PART_BYTES, maxParts = MAX_PREPARED_PARTS } = {}) {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw Error('invalid_prepared_metadata');
  const keys = Object.keys(entries).sort();
  if (keys.length > MAX_PREPARED_ENTRIES) throw Error('prepared_metadata_limit');
  const refs = [], parts = [], head = `{"format":${PREPARED_PART_FORMAT},"entries":{`, tail = '}}';
  let pending = [], size = 0;
  const flush = () => {
    if (!pending.length) return;
    if (parts.length >= Math.min(maxParts, MAX_PREPARED_PARTS)) throw Error('prepared_metadata_limit');
    const bytes = Buffer.from(head + pending.join(',') + tail);
    refs.push({ sha256: sha256(bytes), bytes: bytes.length, entries: pending.length }); parts.push(bytes);
    pending = []; size = 0;
  };
  for (const key of keys) {
    checkPreparedEntry(key, entries[key]);
    const text = `${JSON.stringify(key)}:${JSON.stringify(entries[key])}`, length = Buffer.byteLength(text);
    if (head.length + length + tail.length > Math.min(partBytes, PREPARED_PART_BYTES)) throw Error('prepared_metadata_limit');
    if (pending.length && head.length + size + 1 + length + tail.length > Math.min(partBytes, PREPARED_PART_BYTES)) flush();
    size += (pending.length ? 1 : 0) + length; pending.push(text);
  }
  flush();
  return { refs, parts };
}

/**
 * Read prepared metadata parts back, one at a time: each must have exactly the
 * referenced size, digest and entry count, and no key may appear twice.
 * `read(ref, index)` returns one part's bytes (read with `ref.bytes` as its limit).
 * @param {Array<{ sha256: string, bytes: number, entries: number }>} refs
 * @param {(ref: { sha256: string, bytes: number, entries: number }, index: number) => Promise<Uint8Array>} read
 */
export async function joinPreparedEntryParts(refs, read) {
  validatePreparedParts(refs);
  const entries = Object.create(null);
  for (const [index, ref] of refs.entries()) {
    const bytes = Buffer.from(await read(ref, index));
    if (bytes.length !== ref.bytes || sha256(bytes) !== ref.sha256) throw Error('invalid_prepared_metadata');
    let part;
    try { part = JSON.parse(bytes.toString('utf8')); } catch { throw Error('invalid_prepared_metadata'); }
    if (part?.format !== PREPARED_PART_FORMAT || !part.entries || typeof part.entries !== 'object' || Array.isArray(part.entries) ||
        Object.keys(part.entries).length !== ref.entries) throw Error('invalid_prepared_metadata');
    for (const [key, entry] of Object.entries(part.entries)) {
      if (Object.hasOwn(entries, key)) throw Error('invalid_prepared_metadata');
      checkPreparedEntry(key, entry); entries[key] = entry;
    }
  }
  return entries;
}

/**
 * How prepared metadata travels with a receipt or upload artifact index:
 * inline when it fits PREPARED_INLINE_BYTES, otherwise as the references of
 * parts the engine stored (`preparedParts`). Large metadata without stored
 * parts is not cut short or silently left out: the result names it in
 * `omitted` (code `prepared_metadata_inline_limit`) so the caller logs it.
 * @param {{ preparedEntries?: unknown, preparedParts?: unknown }} input
 */
export function preparedMetadataFields({ preparedEntries, preparedParts } = {}) {
  if (preparedParts !== undefined && preparedParts !== null) return { fields: { prepared_parts: validatePreparedParts(preparedParts) }, omitted: null };
  if (!preparedEntries || typeof preparedEntries !== 'object' || !Object.keys(preparedEntries).length) return { fields: {}, omitted: null };
  const bytes = Buffer.byteLength(JSON.stringify(preparedEntries));
  if (bytes <= PREPARED_INLINE_BYTES) return { fields: { prepared_entries: preparedEntries }, omitted: null };
  return { fields: {}, omitted: { code: 'prepared_metadata_inline_limit', entries: Object.keys(preparedEntries).length, bytes } };
}

/**
 * Complete current metadata can prove which prior files are media candidates.
 * Null preserves the legacy full-receipt probe when that proof is unavailable.
 * An empty receipt is an internal no-byte-reuse decision, never an artifact.
 */
export function mediaAvailabilityReceipt(previous, references, preparedEntries = previous?.prepared_entries) {
  try {
    validateDirectReceipt(previous);
    if (!Array.isArray(references) || references.length > 20000) return null;
    const files = new Map(), visited = new Set();
    for (const reference of references) {
      if (!/^[a-f0-9]{64}$/.test(reference?.key ?? '') || typeof reference.id !== 'string' || !reference.id || reference.id.length > 200) return null;
      const entry = preparedEntries && Object.hasOwn(preparedEntries, reference.key) ? preparedEntries[reference.key] : undefined;
      if (!entry || entry.media[0].id !== reference.id || !Array.isArray(entry.files)) return null;
      if (visited.has(reference.key)) continue;
      visited.add(reference.key);
      for (const file of entry.files) {
        if (file.local_only === true) continue;
        const other = files.get(file.path);
        if (other && (other.sha256 !== file.sha256 || other.size !== file.size)) return null;
        files.set(file.path, { ...file, reused: true });
      }
    }
    return reusedMediaReceipt([...files.values()], previous);
  } catch { return null; }
}

/** Ask the same asset availability endpoint used by the pinned official uploader.
 * Failure is a cache miss, never permission to omit bytes from an upload. */
export async function availablePagesAssets(receipt, grant, fetchImpl = fetch) {
  try {
    validateDirectReceipt(receipt);
    if (!receipt.target || receipt.target.account !== grant.target?.account || receipt.target.project !== grant.target?.project) return {};
    if (typeof grant.jwt !== 'string' || !grant.jwt || grant.jwt.length > 16384) return {};
    const hashes = [...new Set(Object.values(receipt.manifest))], missing = new Set();
    for (let offset = 0; offset < hashes.length; offset += 5000) {
      const batch = hashes.slice(offset, offset + 5000);
      const response = await fetchImpl('https://api.cloudflare.com/client/v4/pages/assets/check-missing', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { Authorization: `Bearer ${grant.jwt}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ hashes: batch }),
      });
      if (!response.ok) { await response.body?.cancel(); return {}; }
      const result = await response.json();
      if (result.success !== true || !Array.isArray(result.result) || result.result.some(hash => !batch.includes(hash))) return {};
      for (const hash of result.result) missing.add(hash);
    }
    return Object.fromEntries(Object.entries(receipt.files).filter(([name]) => receipt.manifest['/' + name] && !missing.has(receipt.manifest['/' + name])));
  } catch { return {}; }
}

/** Only current media descriptors may reuse a prior output. Never carry old routes forward. */
export function reusedMediaReceipt(preparedFiles, previous) {
  const files = Object.create(null), manifest = Object.create(null);
  for (const file of preparedFiles) {
    if (!file.reused) continue;
    if (typeof file.path !== 'string' || !file.path.startsWith('/')) throw Error('invalid_reused_media');
    const name = file.path.slice(1); assertFilePath(name, { artifact: true });
    const prior = previous?.files[name], hash = previous?.manifest[file.path];
    if (!prior || prior.sha256 !== file.sha256 || prior.size !== file.size || !/^[a-f0-9]{32}$/.test(hash ?? '') || ['_headers', '_redirects'].includes(name)) throw Error('invalid_reused_media');
    files[name] = prior; manifest[file.path] = hash;
  }
  return { files, manifest, controls: {}, format: 1, target: previous?.target };
}

export function mergeDirectReceipt(description, manifest, reused, target) {
  for (const name of Object.keys(reused.files)) if (Object.hasOwn(description.files, name)) throw Error('media_output_collision');
  const names = new Set([...Object.keys(description.files), ...Object.keys(reused.files)]);
  for (const name of names) {
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) if (names.has(parts.slice(0, i).join('/'))) throw Error('media_output_collision');
  }
  return validateDirectReceipt({ format: 1, target, files: { ...description.files, ...reused.files },
    controls: description.controls, manifest: { ...manifest, ...reused.manifest } });
}

/** Refresh availability metadata, as Wrangler does for both uploaded and skipped files. */
export async function retainPagesAssets(receipt, grant, fetchImpl = fetch) {
  const hashes = [...new Set(Object.values(receipt.manifest))];
  for (let offset = 0; offset < hashes.length; offset += 5000) {
    let saved = false;
    for (let attempt = 0; attempt < 2 && !saved; attempt++) {
      try {
        const response = await fetchImpl('https://api.cloudflare.com/client/v4/pages/assets/upsert-hashes', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
          headers: { Authorization: `Bearer ${grant.jwt}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ hashes: hashes.slice(offset, offset + 5000) }),
        });
        if (response.ok) saved = (await response.json()).success === true;
        else await response.body?.cancel();
      } catch { /* This optional index improves the next upload, not current content. */ }
    }
    if (!saved) return false;
  }
  return true;
}

/** Split uploadable files into runs bounded by bytes and file count, in a stable order. Control files travel in the receipt. */
export function planUploadChunks(files, { maxBytes = UPLOAD_CHUNK_BYTES, maxFiles = UPLOAD_CHUNK_FILES } = {}) {
  const chunks = []; let current = [], bytes = 0;
  for (const name of Object.keys(files).filter(name => !['_headers', '_redirects'].includes(name)).sort()) {
    const size = files[name].size;
    if (current.length && (bytes + size > maxBytes || current.length >= maxFiles)) { chunks.push(current); current = []; bytes = 0; }
    current.push(name); bytes += size;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/**
 * Move one chunk's files into an empty directory for the uploader, then always
 * move them back. Renames stay on one filesystem, so nothing is copied.
 */
export async function withUploadChunk(root, directory, names, upload) {
  const moved = [];
  try {
    await fs.mkdir(directory);
    for (const name of names) {
      assertFilePath(name, { artifact: true });
      const target = path.join(directory, name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.rename(path.join(root, name), target); moved.push(name);
    }
    return await upload(directory);
  } finally {
    for (const name of moved) await fs.rename(path.join(directory, name), path.join(root, name));
    await fs.rm(directory, { recursive: true, force: true });
  }
}

/*
 * Retained upload artifact: retry an upload without building again.
 *
 * Before its first byte goes to the hosting target, an engine that claimed
 * with `upload_retry` keeps the validated output in the Organization's private
 * build storage, under the attempt's own task prefix (the same storage and
 * seven-day lifecycle as render checkpoints and artifacts): one part per
 * upload run, then an index that binds the parts to the publication. The
 * coordinator records the artifact only after it checked the index against the
 * frozen build (identity, source and configuration digests, and the tree digest
 * the post-build validation approved). After each upload run the engine keeps
 * that run's Pages manifest, so a retry skips runs whose files the hosting
 * target still has. A retry downloads the parts, checks every byte against the
 * index and uploads them again: same Git commit, same frozen content, no
 * rendering. Anything that does not match is refused, never uploaded.
 */
export const UPLOAD_ARTIFACT_FORMAT = 1;
/** One part per upload run; below the private storage object limit with its framing. */
export const UPLOAD_PART_BYTES = 120 * 1024 * 1024;
export const MAX_UPLOAD_PARTS = 64;
export const MAX_UPLOAD_INDEX_BYTES = 16 * 1024 * 1024;
export const MAX_UPLOAD_MANIFEST_BYTES = 4 * 1024 * 1024;
const UPLOAD_MARKER = '.well-known/typeroll/publication.json';
const IDENTITY_KEYS = ['protocol', 'org_id', 'site_id', 'version_id', 'job_id', 'publication_id', 'source_sha256', 'commit', 'branch', 'node_version'];
const HEX64 = /^[a-f0-9]{64}$/, HEX32 = /^[a-f0-9]{32}$/;
const mismatch = () => Error('upload_artifact_mismatch');

function checkFileRecord(name, file) {
  assertFilePath(name, { artifact: true });
  if (name === DIRECT_RECEIPT || !file || !HEX64.test(file.sha256 ?? '') || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > OUTPUT_LIMITS.file_bytes) throw mismatch();
}

/**
 * Check a retained upload artifact's index against the frozen build. Both the
 * coordinator (before it records the artifact) and the engine (before it
 * uploads it again) call this. `expected` narrows it to the digests the
 * coordinator holds: the frozen source and configuration digests and the tree
 * digest it recorded. Throws `upload_artifact_*`; returns the index.
 * @param {any} value @param {Record<string, unknown>} identity
 * @param {{ source_sha256?: string, configuration_sha256?: string, tree_sha256?: string }} [expected]
 */
export function validateUploadArtifactIndex(value, identity, expected = {}) {
  if (!value || value.format !== UPLOAD_ARTIFACT_FORMAT || !value.identity || IDENTITY_KEYS.some(key => value.identity[key] !== identity[key])) throw Error('upload_artifact_identity_mismatch');
  let validation;
  try { validation = seoReport(value.validation, String(identity.publication_id)); } catch { throw Error('upload_artifact_unvalidated'); }
  if (!validation.passed || validation.artifact_tree_sha256 !== value.tree_sha256 ||
      (expected.source_sha256 !== undefined && validation.source_sha256 !== expected.source_sha256) ||
      (expected.configuration_sha256 !== undefined && validation.configuration_sha256 !== expected.configuration_sha256)) throw Error('upload_artifact_unvalidated');
  if (expected.tree_sha256 !== undefined && value.tree_sha256 !== expected.tree_sha256) throw mismatch();
  const files = value.files, controls = value.controls, reused = value.reused;
  if (!files || typeof files !== 'object' || Array.isArray(files) || !controls || typeof controls !== 'object' || !reused?.files || !reused.manifest) throw mismatch();
  const names = Object.keys(files);
  if (!names.length || names.length + Object.keys(reused.files).length > OUTPUT_LIMITS.files || !files[UPLOAD_MARKER]) throw mismatch();
  for (const name of names) checkFileRecord(name, files[name]);
  for (const name of Object.keys(controls)) {
    const encoded = controls[name];
    if (!['_headers', '_redirects'].includes(name) || typeof encoded !== 'string' || !files[name]) throw mismatch();
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded || bytes.length !== files[name].size || sha256(bytes) !== files[name].sha256) throw mismatch();
  }
  for (const name of ['_headers', '_redirects']) if (files[name] && !(name in controls)) throw mismatch();
  for (const [name, file] of Object.entries(reused.files)) {
    checkFileRecord(name, file);
    if (Object.hasOwn(files, name) || ['_headers', '_redirects'].includes(name) || !HEX32.test(reused.manifest['/' + name] ?? '')) throw mismatch();
  }
  if (Object.keys(reused.manifest).length !== Object.keys(reused.files).length) throw mismatch();
  // The bytes the validation approved: the described output plus reused media.
  if (outputDigest({ ...files, ...reused.files }) !== value.tree_sha256) throw mismatch();
  const marker = typeof value.marker === 'string' ? Buffer.from(value.marker, 'base64') : null;
  if (!marker || marker.toString('base64') !== value.marker || sha256(marker) !== files[UPLOAD_MARKER].sha256) throw mismatch();
  let id;
  try { id = JSON.parse(marker.toString('utf8'))?.id; } catch { throw mismatch(); }
  if (id !== identity.publication_id) throw mismatch();
  if (!Array.isArray(value.parts) || !value.parts.length || value.parts.length > MAX_UPLOAD_PARTS) throw mismatch();
  const covered = new Set();
  for (const part of value.parts) {
    if (!part || !HEX64.test(part.sha256 ?? '') || !Number.isSafeInteger(part.bytes) || part.bytes < 1 || part.bytes > MAX_ARTIFACT_BYTES ||
        !Array.isArray(part.names) || !part.names.length) throw mismatch();
    for (const name of part.names) {
      if (typeof name !== 'string' || !Object.hasOwn(files, name) || ['_headers', '_redirects'].includes(name) || covered.has(name)) throw mismatch();
      covered.add(name);
    }
  }
  // Every uploadable file is in exactly one part; control files travel in the receipt.
  if (covered.size !== names.filter(name => !['_headers', '_redirects'].includes(name)).length) throw mismatch();
  if (value.prepared_entries !== undefined && (!value.prepared_entries || typeof value.prepared_entries !== 'object' || Array.isArray(value.prepared_entries))) throw mismatch();
  if (value.prepared_parts !== undefined) {
    if (value.prepared_entries !== undefined) throw mismatch();
    try { validatePreparedParts(value.prepared_parts); } catch { throw mismatch(); }
  }
  const omitted = value.prepared_omitted;
  if (omitted !== undefined && (!omitted || omitted.code !== 'prepared_metadata_inline_limit' || !Number.isSafeInteger(omitted.entries) ||
      !Number.isSafeInteger(omitted.bytes) || Object.keys(omitted).length !== 3)) throw mismatch();
  return value;
}

/**
 * The index of a retained upload artifact, checked as the coordinator will
 * check it. Prepared metadata is kept inline or as part references
 * (preparedMetadataFields); metadata that fits neither is recorded as
 * `prepared_omitted` with its named code, size and entry count, never dropped unnoticed.
 */
export function uploadArtifactIndex({ identity, description, reused, preparedEntries, preparedParts, validation, marker, parts, renderReport }) {
  const { fields, omitted } = preparedMetadataFields({ preparedEntries, preparedParts });
  return validateUploadArtifactIndex({ format: UPLOAD_ARTIFACT_FORMAT, identity, tree_sha256: validation?.artifact_tree_sha256, validation,
    files: description.files, controls: description.controls, reused: { files: reused.files, manifest: reused.manifest },
    marker: Buffer.from(marker).toString('base64'), parts, ...fields, ...(omitted ? { prepared_omitted: omitted } : {}),
    ...(renderReport ? { render_report: renderReport } : {}) }, identity);
}

const retainReason = error => typeof error?.message === 'string' && /^[a-z0-9_ ]{1,80}$/.test(error.message) ? error.message : 'unavailable';

/**
 * Keep the validated output before the upload starts (engines that claimed
 * with `upload_retry`). Returns the upload runs, one per part, and whether
 * the coordinator recorded the artifact. Optional: a storage failure only
 * means that an upload failure needs a new build, as before.
 * @param {{ dist: string, identity: any, description: { files: Record<string, { sha256: string, size: number }>, controls: Record<string, string> },
 *   reused: { files: Record<string, { sha256: string, size: number }>, manifest: Record<string, string> }, preparedEntries?: unknown,
 *   preparedParts?: Array<{ sha256: string, bytes: number, entries: number }>, validation: any,
 *   marker: Uint8Array, renderReport?: unknown, request: (action: string, body: Record<string, unknown>) => Promise<any>,
 *   put: (url: string, bytes: Buffer) => Promise<void>, log?: (line: string) => void }} input
 */
export async function retainUploadArtifact({ dist, identity, description, reused, preparedEntries, preparedParts, validation, marker, renderReport, request, put, log = line => console.log(line), partBytes = UPLOAD_PART_BYTES }) {
  const chunks = planUploadChunks(description.files, { maxBytes: Math.min(partBytes, UPLOAD_PART_BYTES) });
  if (chunks.length > MAX_UPLOAD_PARTS) { log(`TYPEROLL_UPLOAD_ARTIFACT not retained (${chunks.length} parts); an upload failure needs a new build`); return { chunks, retained: false }; }
  try {
    const parts = [];
    for (const [index, names] of chunks.entries()) {
      const files = Object.create(null);
      for (const name of names) {
        assertFilePath(name, { artifact: true });
        const stat = await fs.lstat(path.join(dist, name));
        if (!stat.isFile() || stat.nlink !== 1) throw Error('upload_artifact_changed');
        files[name] = await fs.readFile(path.join(dist, name));
        // Exactly the bytes the output check described and the validation approved.
        if (files[name].length !== description.files[name].size || sha256(files[name]) !== description.files[name].sha256) throw Error('upload_artifact_changed');
      }
      const bytes = encodeArtifact(identity, files);
      const grant = await request('upload-artifact', { object: 'part', index });
      await put(grant.url, bytes);
      parts.push({ names, sha256: sha256(bytes), bytes: bytes.length });
    }
    const value = uploadArtifactIndex({ identity, description, reused, preparedEntries, preparedParts, validation, marker, parts, renderReport });
    if (value.prepared_omitted) log(`TYPEROLL_PREPARED_METADATA not kept with the upload artifact (${value.prepared_omitted.code}: ${value.prepared_omitted.entries} entries, ${value.prepared_omitted.bytes} bytes); a retried upload's next build prepares those images again`);
    const index = Buffer.from(JSON.stringify(value));
    if (index.length > MAX_UPLOAD_INDEX_BYTES) throw Error('upload_artifact_index_limit');
    const grant = await request('upload-artifact', { object: 'index' });
    await put(grant.url, index);
    const answer = await request('upload-checkpoint', { mode: 'artifact', index_sha256: sha256(index), parts: parts.length });
    if (answer?.retained !== true) throw Error('upload_artifact_refused');
    log(`TYPEROLL_UPLOAD_ARTIFACT retained ${parts.length} part(s), ${Object.keys(description.files).length} files; an upload failure is retried without building`);
    return { chunks, retained: true };
  } catch (error) {
    log(`TYPEROLL_UPLOAD_ARTIFACT not retained (${retainReason(error)}); an upload failure needs a new build`);
    return { chunks, retained: false };
  }
}

/** Keep one finished upload run's Pages manifest, so a retry can skip it. Optional. */
export async function recordUploadedPart({ index, manifest, request, put, log = line => console.log(line) }) {
  try {
    const bytes = Buffer.from(JSON.stringify(manifest));
    if (bytes.length > MAX_UPLOAD_MANIFEST_BYTES) return false;
    const grant = await request('upload-artifact', { object: 'manifest', index });
    await put(grant.url, bytes);
    await request('upload-checkpoint', { mode: 'part', index, manifest_sha256: sha256(bytes) });
    return true;
  } catch (error) { log(`TYPEROLL_UPLOAD_ARTIFACT upload progress not recorded (${retainReason(error)})`); return false; }
}

/** A recorded run's manifest, only when it names exactly that part's files. */
function partManifest(bytes, expectedSha, names) {
  if (sha256(bytes) !== expectedSha) throw mismatch();
  const manifest = JSON.parse(bytes.toString('utf8'));
  const keys = Object.keys(manifest ?? {});
  if (keys.length !== names.length || names.some(name => !HEX32.test(manifest['/' + name] ?? ''))) throw mismatch();
  return manifest;
}

/**
 * Upload a retained artifact again, without building (a claim with
 * `upload_retry`). Every part is checked against the index, and the index
 * against the tree digest the coordinator recorded, before any byte is sent.
 * A part whose earlier upload run finished and whose files the hosting target
 * still has (Pages `check-missing`) is not downloaded or sent again; any other
 * part goes through the official uploader, which itself skips files Pages
 * already stores by content hash.
 * `get` reads one retained object through a fresh read grant: the index, a part or a finished run's manifest.
 * @param {{ retry: { index_sha256: string, tree_sha256: string, parts: string[], uploaded?: Record<string, string> },
 *   identity: any, get: (object: 'index' | 'part' | 'manifest', index: number | null, limit: number) => Promise<Buffer>, grant: () => Promise<{ jwt: string, target: { account: string, project: string } }>,
 *   uploadPart: (directory: string, jwt: string) => Promise<Record<string, string>>, request: (action: string, body: Record<string, unknown>) => Promise<any>,
 *   put: (url: string, bytes: Buffer) => Promise<void>, temp: string, fetchImpl?: typeof fetch, log?: (line: string) => void }} input
 */
export async function uploadRetainedArtifact({ retry, identity, get, grant, uploadPart, request, put, temp, fetchImpl = fetch, log = line => console.log(line) }) {
  if (!retry || !HEX64.test(retry.index_sha256 ?? '') || !HEX64.test(retry.tree_sha256 ?? '') || !Array.isArray(retry.parts)) throw mismatch();
  const indexBytes = await get('index', null, MAX_UPLOAD_INDEX_BYTES);
  if (sha256(indexBytes) !== retry.index_sha256) throw mismatch();
  let parsed;
  try { parsed = JSON.parse(indexBytes.toString('utf8')); } catch { throw mismatch(); }
  const index = validateUploadArtifactIndex(parsed, identity, { tree_sha256: retry.tree_sha256 });
  if (retry.parts.length !== index.parts.length || retry.parts.some((sha, i) => sha !== index.parts[i].sha256)) throw mismatch();
  const manifest = Object.create(null); let skipped = 0, sent = 0, target = null;
  for (const [i, part] of index.parts.entries()) {
    const recorded = retry.uploaded?.[String(i)];
    if (typeof recorded === 'string' && HEX64.test(recorded)) {
      try {
        const known = partManifest(await get('manifest', i, MAX_UPLOAD_MANIFEST_BYTES), recorded, part.names);
        const current = await grant();
        const files = Object.fromEntries(part.names.map(name => [name, index.files[name]]));
        const present = await availablePagesAssets({ format: 1, target: current.target, files, manifest: known, controls: {} }, current, fetchImpl);
        if (Object.keys(present).length === part.names.length) {
          Object.assign(manifest, known); skipped++; target = current.target;
          log(`TYPEROLL_UPLOAD_RESUME part ${i + 1}/${index.parts.length} already at the hosting target (${part.names.length} files)`);
          continue;
        }
      } catch { /* Upload this part again; the uploader skips what Pages already has. */ }
    }
    const bytes = await get('part', i, MAX_ARTIFACT_BYTES);
    if (bytes.length !== part.bytes || sha256(bytes) !== part.sha256) throw mismatch();
    const decoded = decodeArtifact(bytes, identity, part.sha256, { marker: false });
    const names = Object.keys(decoded);
    if (names.length !== part.names.length || part.names.some(name => !decoded[name] || decoded[name].length !== index.files[name].size || sha256(decoded[name]) !== index.files[name].sha256)) throw mismatch();
    const directory = path.join(temp, `retained-${i}`);
    try {
      await fs.mkdir(directory);
      for (const name of part.names) {
        const destination = path.join(directory, name);
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.writeFile(destination, decoded[name], { flag: 'wx' });
      }
      const current = await grant();
      if (typeof current.jwt !== 'string' || !current.jwt || current.jwt.length > 16384) throw Error('invalid_pages_upload_grant');
      log(`TYPEROLL_UPLOAD_CHUNK ${i + 1}/${index.parts.length} files=${part.names.length} bytes=${part.names.reduce((total, name) => total + index.files[name].size, 0)} (retained artifact)`);
      const uploaded = await uploadPart(directory, current.jwt);
      if (part.names.some(name => !HEX32.test(uploaded?.['/' + name] ?? ''))) throw Error('upload_manifest_incomplete');
      for (const name of part.names) manifest['/' + name] = uploaded['/' + name];
      target = current.target; sent++;
      await recordUploadedPart({ index: i, manifest: Object.fromEntries(part.names.map(name => ['/' + name, uploaded['/' + name]])), request, put, log });
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  }
  log(`TYPEROLL_UPLOAD_RESUME ${JSON.stringify({ parts: index.parts.length, skipped, uploaded: sent })}`);
  return { index, manifest, target, skipped, uploaded: sent, marker: Buffer.from(index.marker, 'base64') };
}
