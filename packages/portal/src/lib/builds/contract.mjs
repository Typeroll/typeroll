import { createHash } from 'node:crypto';
import { renderCacheReport } from './render-cache-report.mjs';

export const BUILD_PROTOCOL = 1;
export const BUILD_RUNTIME = '22.23.5';
/** The runtime of engines installed before their configuration recorded one (Core 0.3.33 and earlier). */
export const LEGACY_BUILD_RUNTIME = '22.23.1';
/**
 * The build source every engine decodes: engines installed before Core 0.3.134
 * enforce these limits themselves (their decodeSource re-encodes the files).
 */
export const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
export const MAX_SOURCE_FILES = 10000;
/**
 * A current engine advertises `source_bytes` (CLAIM_CAPABILITIES) and decodes a
 * source up to that size and up to MAX_LARGE_SOURCE_FILES files. Core enqueues a
 * source over the limits above only for an engine that advertises enough; this is
 * the hard cap for every engine.
 */
export const MAX_LARGE_SOURCE_BYTES = 512 * 1024 * 1024;
export const MAX_LARGE_SOURCE_FILES = 200000;
/** Whether every engine, also one installed before Core 0.3.134, decodes a source of this size. */
export const legacySource = (bytes, fileCount) => bytes <= MAX_SOURCE_BYTES && fileCount <= MAX_SOURCE_FILES;
export const MAX_ARTIFACT_BYTES = 128 * 1024 * 1024;
export const MAX_RENDER_CACHE_BYTES = 32 * 1024 * 1024;
/**
 * How long a runner keeps asking for work while the coordinator says a step is
 * being prepared (a runner started ahead of its publication; see
 * prewarmBuildRunner), and how often it asks. 24 claims a minute stay below the
 * coordinator's per-organization claim limit of 30.
 */
export const CLAIM_WAIT_MS = 75_000;
export const CLAIM_WAIT_INTERVAL_MS = 2_500;
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const identity = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value);
const ARTIFACT_MAGIC = Buffer.from('TYPEROLL-ARTIFACT-2\n');

export const SEO_VALIDATOR_VERSION = 1;
export const MAX_SEO_REPORT_CHARACTERS = 250000;
// At most three UTF-8 bytes per UTF-16 code unit, plus the small attempt envelope.
export const MAX_SEO_REPORT_BYTES = 3 * MAX_SEO_REPORT_CHARACTERS;
export const MAX_RUNNER_RESULT_BYTES = MAX_SEO_REPORT_BYTES + 8192;
export const outputDigest = files => sha256(JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)).map(([name, f]) => [name, f.sha256, f.size])));
/** Reports are bounded public diagnostics, bound to this attempt and its bytes. */
export function seoReport(value, publicationId) {
  if (!value || value.version !== SEO_VALIDATOR_VERSION || value.publication_id !== publicationId ||
      !['source_sha256', 'configuration_sha256', 'artifact_tree_sha256'].every(k => hash(value[k])) ||
      typeof value.passed !== 'boolean' || !['checked_pages', 'error_count', 'warning_count'].every(k => Number.isSafeInteger(value[k]) && value[k] >= 0) ||
      value.passed !== (value.error_count === 0) || !Array.isArray(value.errors) || !Array.isArray(value.warnings) ||
      value.errors.length > Math.min(100, value.error_count) || value.warnings.length > Math.min(100, value.warning_count) || value.error_count > 0 && value.errors.length === 0 || JSON.stringify(value).length > MAX_SEO_REPORT_CHARACTERS) throw Error('publication_validation_report_invalid');
  const issue = item => {
    if (!item || !/^[a-z_]{1,80}$/.test(item.code) || !item.source || typeof item.source !== 'object') throw Error('publication_validation_report_invalid');
    const bounded = (v, max = 2048) => { if (typeof v !== 'string' || v.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v)) throw Error('publication_validation_report_invalid'); return v; };
    const source = { file: bounded(item.source.file), line: item.source.line };
    if (!Number.isSafeInteger(source.line) || source.line < 1) throw Error('publication_validation_report_invalid');
    for (const k of ['element', 'block_id', 'page_id', 'field']) if (item.source[k] !== undefined) source[k] = bounded(item.source[k]);
    return { code: item.code, url: bounded(item.url), source, message: bounded(item.message, 4096), remediation: bounded(item.remediation, 4096) };
  };
  return { version: value.version, publication_id: publicationId, source_sha256: value.source_sha256, configuration_sha256: value.configuration_sha256,
    artifact_tree_sha256: value.artifact_tree_sha256, checked_pages: value.checked_pages, passed: value.passed,
    error_count: value.error_count, warning_count: value.warning_count, errors: value.errors.map(issue), warnings: value.warnings.map(issue) };
}

/** Accept only bounded numeric diagnostics; engines cannot reflect URLs or credentials. */
export function buildReport(value) {
  if (!value || value.format !== 1 || !['runner', 'provider_log'].includes(value.source)) return undefined;
  const integer = (n, max = 24 * 60 * 60_000) => Number.isSafeInteger(n) && n >= 0 && n <= max;
  const phases = Object.fromEntries(['source', 'sandbox', 'dependencies', 'media', 'extension_assets', 'rendering', 'artifact']
    .filter(key => integer(value.phases?.[key])).map(key => [key, value.phases[key]]));
  const media = value.media;
  const validMedia = media && integer(media.reused_files, 20000) && integer(media.reused_bytes, 1024 ** 4) && integer(media.materialization_ms) && integer(media.rendering_ms);
  const batchingKeys = ['prepasses', 'grant_requests', 'sandbox_starts', 'skipped_windows'];
  const batching = media?.batching;
  const validBatching = batching && batchingKeys.every(key => integer(batching[key], 100000));
  if (!Object.keys(phases).length && !validMedia) return undefined;
  return { format: 1, source: value.source, phases, ...(integer(value.total_ms) ? { total_ms: value.total_ms } : {}),
    ...(validMedia ? { media: { ...Object.fromEntries(['reused_files', 'reused_bytes', 'materialization_ms', 'rendering_ms'].map(key => [key, media[key]])), ...(integer(media.metadata_reused, 20000) ? { metadata_reused: media.metadata_reused } : {}), ...(validBatching ? { batching: Object.fromEntries(batchingKeys.map(key => [key, batching[key]])) } : {}) } } : {}),
    ...(['hit', 'miss', 'ineligible'].includes(value.dependencies?.cache) && integer(value.dependencies?.bytes, 128 * 1024 * 1024) ? { dependencies: { cache: value.dependencies.cache, bytes: value.dependencies.bytes,
      ...([2, 3].includes(value.dependencies.format) ? { format: value.dependencies.format } : {}) } } : {}) };
}

export function renderReport(value) {
  if (!value || value.format !== 1 || !['full', 'partial'].includes(value.mode)
    || !['rendered', 'reused', 'total', 'removed'].every(key => Number.isSafeInteger(value[key]) && value[key] >= 0 && value[key] <= 20000)
    || value.rendered + value.reused !== value.total || (value.mode === 'partial') !== (value.reused > 0)
    || !['forced_full', 'no_valid_cache', 'unchanged_routes_reused', 'dependencies_changed'].includes(value.reason)) return undefined;
  const cache = renderCacheReport(value.cache);
  return { ...Object.fromEntries(['format', 'mode', 'rendered', 'reused', 'total', 'removed', 'reason'].map(key => [key, value[key]])), ...(cache ? { cache } : {}) };
}

export function assertFilePath(name, { artifact = false } = {}) {
  if (typeof name !== 'string' || name.length > 1024 || /[\\\x00-\x1f\x7f?#%:]/.test(name) ||
      name.split('/').some(part => !part || part === '.' || part === '..' || ['.git', 'node_modules'].includes(part))) throw Error('Invalid build file path');
  if (artifact && name.split('/').some(part => (['_worker.js', '_worker.js.map', 'functions', '.npmrc'].includes(part) || part === '.env' || part.startsWith('.env.')))) throw Error('Dynamic or private files are not static output');
}

export function assertBuildIdentity(value) {
  if (!value || value.protocol !== BUILD_PROTOCOL || !['org_id', 'site_id', 'version_id', 'job_id'].every(key => identity(value[key])) ||
      !hash(value.publication_id) || !hash(value.source_sha256) || !/^[a-f0-9]{40}$/.test(value.commit ?? '') ||
      !/^main$|^version-[a-z0-9][a-z0-9-]{0,127}$/.test(value.branch ?? '') || value.node_version !== BUILD_RUNTIME) throw Error('Unsupported frozen build identity');
  return value;
}

function assertSourceFiles(files, maxFiles) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw Error('Invalid build source');
  const entries = Object.entries(files);
  if (!entries.length) throw Error('Invalid build source');
  if (entries.length > maxFiles) throw Object.assign(Error('Build source has too many files'), { code: 'build_source_too_large', files: entries.length, file_limit: maxFiles });
  for (const [name, text] of entries) { assertFilePath(name); if (typeof text !== 'string') throw Error('Build source must contain text files'); }
  return entries;
}

const SOURCE_HEAD = `{"protocol":${BUILD_PROTOCOL},"files":{`;
/**
 * The bytes of JSON.stringify({ protocol, files }), byte for byte, so a source's
 * source_sha256 does not change, but written into one Buffer piece by piece: a
 * source near MAX_LARGE_SOURCE_BYTES does not fit one JavaScript string. The
 * first pass only measures, so a source over the limit allocates nothing.
 */
export function encodeSource(files, { maxBytes = MAX_LARGE_SOURCE_BYTES, maxFiles = MAX_LARGE_SOURCE_FILES } = {}) {
  const entries = assertSourceFiles(files, maxFiles);
  const piece = (index, [name, text]) => `${index ? ',' : ''}${JSON.stringify(name)}:${JSON.stringify(text)}`;
  let size = Buffer.byteLength(SOURCE_HEAD) + 2;
  for (const [index, entry] of entries.entries()) size += Buffer.byteLength(piece(index, entry));
  if (size > maxBytes) throw Object.assign(Error('Build source exceeds the size limit'), { code: 'build_source_too_large', bytes: size, limit: maxBytes, files: entries.length });
  const bytes = Buffer.allocUnsafe(size);
  let offset = bytes.write(SOURCE_HEAD, 0);
  for (const [index, entry] of entries.entries()) offset += bytes.write(piece(index, entry), offset);
  offset += bytes.write('}}', offset);
  if (offset !== size) throw Error('Invalid build source');
  return bytes;
}

/** The end of the JSON string that starts at `start`: the next quote not escaped by an odd run of backslashes. */
function stringEnd(bytes, start) {
  if (bytes[start] !== 0x22) throw Error('Invalid build source');
  for (let quote = bytes.indexOf(0x22, start + 1); quote !== -1; quote = bytes.indexOf(0x22, quote + 1)) {
    let slashes = 0;
    while (bytes[quote - 1 - slashes] === 0x5c) slashes++;
    if (slashes % 2 === 0) return quote + 1;
  }
  throw Error('Invalid build source');
}
const jsonString = (bytes, start, end) => {
  const value = JSON.parse(bytes.toString('utf8', start, end));
  if (typeof value !== 'string') throw Error('Invalid build source');
  return value;
};
/**
 * Read the exact form encodeSource writes, one file at a time, without the whole
 * source as one string. Each string is parsed by JSON.parse, so escapes and
 * control characters are checked as before. Duplicate names are refused.
 */
function decodeLargeSource(bytes, maxFiles) {
  const head = Buffer.from(SOURCE_HEAD);
  if (!bytes.subarray(0, head.length).equals(head)) throw Error('Unsupported build source protocol');
  const files = {};
  let offset = head.length, count = 0;
  if (bytes[offset] === 0x7d) throw Error('Invalid build source');
  for (;;) {
    const nameEnd = stringEnd(bytes, offset);
    const name = jsonString(bytes, offset, nameEnd);
    if (bytes[nameEnd] !== 0x3a) throw Error('Invalid build source');
    const textEnd = stringEnd(bytes, nameEnd + 1);
    if (Object.hasOwn(files, name) || ++count > maxFiles) throw Error('Invalid build source');
    // As JSON.parse: an own property, also for a name such as __proto__.
    Object.defineProperty(files, name, { value: jsonString(bytes, nameEnd + 1, textEnd), enumerable: true, writable: true, configurable: true });
    offset = textEnd;
    if (bytes[offset] === 0x2c) { offset++; continue; }
    if (bytes[offset] === 0x7d && bytes[offset + 1] === 0x7d && offset + 2 === bytes.length) break;
    throw Error('Invalid build source');
  }
  assertSourceFiles(files, maxFiles);
  return files;
}

/**
 * `maxBytes` is what this engine advertises as `source_bytes`; the default is the
 * limit of engines from before Core 0.3.134. A source within that limit is read
 * as those engines read it; a larger one must have the exact form encodeSource writes.
 */
export function decodeSource(bytes, expectedHash, { maxBytes = MAX_SOURCE_BYTES } = {}) {
  const limit = Math.min(maxBytes, MAX_LARGE_SOURCE_BYTES);
  if (bytes.length > limit || !hash(expectedHash) || sha256(bytes) !== expectedHash) throw Error('Build source integrity mismatch');
  const maxFiles = limit > MAX_SOURCE_BYTES ? MAX_LARGE_SOURCE_FILES : MAX_SOURCE_FILES;
  if (bytes.length > MAX_SOURCE_BYTES) return decodeLargeSource(bytes, maxFiles);
  const value = JSON.parse(bytes.toString('utf8'));
  if (value.protocol !== BUILD_PROTOCOL) throw Error('Unsupported build source protocol');
  encodeSource(value.files, { maxBytes: limit, maxFiles });
  return value.files;
}

/**
 * A build source in content-addressed parts (claim capability `source_parts`,
 * Core 0.3.134): the coordinator writes each group of files as its own object
 * and a small index that lists, for every part, its SHA-256, size and file
 * names. The SHA-256 of the index bytes is the source's `source_sha256`. Parts
 * an earlier publication wrote are reused, so neither side holds the whole
 * source as one value. Engines without the capability get the single-file
 * source (encodeSource) instead.
 */
export const SOURCE_PARTS_FORMAT = 'typeroll-source-parts';
/** One part: a group of files, or one larger file alone. */
export const MAX_SOURCE_PART_BYTES = 96 * 1024 * 1024;
export const MAX_SOURCE_PARTS = 20000;
export const MAX_SOURCE_INDEX_BYTES = 32 * 1024 * 1024;

/** The bytes of one part: its files in order, as [name, text] pairs. */
export function encodeSourcePart(entries) {
  if (!Array.isArray(entries) || !entries.length) throw Error('Invalid build source part');
  for (const [name, text] of entries) { assertFilePath(name); if (typeof text !== 'string') throw Error('Build source must contain text files'); }
  const bytes = Buffer.from(JSON.stringify({ protocol: BUILD_PROTOCOL, files: entries }));
  if (bytes.length > MAX_SOURCE_PART_BYTES) throw Object.assign(Error('Build source part exceeds the size limit'), { code: 'build_source_too_large', bytes: bytes.length, limit: MAX_SOURCE_PART_BYTES, files: entries.length, file: entries[0][0] });
  return bytes;
}

/** The files of a part, checked against its index record: exact size, SHA-256 and file names in order. */
export function decodeSourcePart(bytes, part) {
  if (bytes.length !== part.bytes || sha256(bytes) !== part.sha256) throw Error('Build source part integrity mismatch');
  const value = JSON.parse(bytes.toString('utf8'));
  if (value?.protocol !== BUILD_PROTOCOL || !Array.isArray(value.files) || value.files.length !== part.files.length) throw Error('Invalid build source part');
  for (const [index, entry] of value.files.entries()) {
    if (!Array.isArray(entry) || entry.length !== 2 || entry[0] !== part.files[index] || typeof entry[1] !== 'string') throw Error('Invalid build source part');
  }
  return value.files;
}

/** The index of a parts source. `parts`: { sha256, bytes, files } in source order. */
export function encodeSourceIndex(parts) {
  const files = parts.reduce((sum, part) => sum + part.files.length, 0), bytes = parts.reduce((sum, part) => sum + part.bytes, 0);
  return Buffer.from(JSON.stringify({ format: SOURCE_PARTS_FORMAT, protocol: BUILD_PROTOCOL, files, bytes,
    parts: parts.map(part => ({ sha256: part.sha256, bytes: part.bytes, files: part.files })) }));
}

/**
 * The index of a parts source, verified against `source_sha256` and checked
 * completely before any part is read: every part's digest and size, every file
 * path, no name twice, and the totals within MAX_LARGE_SOURCE_BYTES and
 * MAX_LARGE_SOURCE_FILES.
 */
export function decodeSourceIndex(bytes, expectedHash) {
  if (bytes.length > MAX_SOURCE_INDEX_BYTES || !hash(expectedHash) || sha256(bytes) !== expectedHash) throw Error('Build source integrity mismatch');
  const value = JSON.parse(bytes.toString('utf8'));
  if (value?.format !== SOURCE_PARTS_FORMAT || value.protocol !== BUILD_PROTOCOL || !Array.isArray(value.parts) || !value.parts.length || value.parts.length > MAX_SOURCE_PARTS) throw Error('Invalid build source index');
  const names = new Set();
  let total = 0;
  for (const part of value.parts) {
    if (!hash(part?.sha256) || !Number.isSafeInteger(part.bytes) || part.bytes < 1 || part.bytes > MAX_SOURCE_PART_BYTES || !Array.isArray(part.files) || !part.files.length) throw Error('Invalid build source index');
    for (const name of part.files) { assertFilePath(name); if (names.has(name)) throw Error('Invalid build source index'); names.add(name); }
    total += part.bytes;
  }
  if (names.size !== value.files || total !== value.bytes || names.size > MAX_LARGE_SOURCE_FILES || total > MAX_LARGE_SOURCE_BYTES) throw Error('Invalid build source index');
  return value;
}

export function encodeArtifact(identity, files) {
  assertBuildIdentity(identity);
  const entries = Object.entries(files).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length || entries.length > 20000) throw Error('Invalid static output file count');
  let total = 0;
  const output = entries.map(([name, bytes]) => {
    assertFilePath(name, { artifact: true });
    if (!(bytes instanceof Uint8Array) || bytes.length > 25 * 1024 * 1024) throw Error('Invalid static output file');
    total += bytes.length;
    if (total > MAX_ARTIFACT_BYTES) throw Error('Static output exceeds the size limit');
    return { name, sha256: sha256(bytes), size_bytes: bytes.length };
  });
  // Binary framing avoids base64 expanding a valid static site beyond its budget.
  // Both transport size and decoded file bytes retain the existing 128 MiB cap.
  const manifest = Buffer.from(JSON.stringify({ protocol: 2, identity, files: output }));
  const size = ARTIFACT_MAGIC.length + 4 + manifest.length + total;
  if (size > MAX_ARTIFACT_BYTES) throw Error('Static artifact exceeds the size limit');
  const length = Buffer.alloc(4); length.writeUInt32BE(manifest.length);
  return Buffer.concat([ARTIFACT_MAGIC, length, manifest, ...entries.map(([, bytes]) => bytes)], size);
}

/**
 * Validate bytes independently before deployment; a matching marker alone is insufficient.
 * `marker: false` reads one part of a retained upload artifact, which holds the marker only
 * when that part carries it; the artifact's index binds every part to the publication.
 */
export function decodeArtifact(bytes, expectedIdentity, expectedHash, { marker: requireMarker = true } = {}) {
  assertBuildIdentity(expectedIdentity);
  if (bytes.length > MAX_ARTIFACT_BYTES || !hash(expectedHash) || sha256(bytes) !== expectedHash) throw Error('Static artifact integrity mismatch');
  const binary = bytes.subarray(0, ARTIFACT_MAGIC.length).equals(ARTIFACT_MAGIC);
  let offset = 0, value;
  if (binary) {
    if (bytes.length < ARTIFACT_MAGIC.length + 4) throw Error('Static artifact integrity mismatch');
    const length = bytes.readUInt32BE(ARTIFACT_MAGIC.length);
    offset = ARTIFACT_MAGIC.length + 4 + length;
    if (!length || offset > bytes.length) throw Error('Static artifact integrity mismatch');
    value = JSON.parse(bytes.subarray(ARTIFACT_MAGIC.length + 4, offset).toString('utf8'));
  } else value = JSON.parse(bytes.toString('utf8')); // Previously issued JSON artifacts remain readable.
  if (value.protocol !== (binary ? 2 : BUILD_PROTOCOL) || Object.keys(expectedIdentity).some(key => value.identity?.[key] !== expectedIdentity[key]) ||
      !Array.isArray(value.files) || !value.files.length || value.files.length > 20000) throw Error('Static artifact identity mismatch');
  const files = Object.create(null);
  let total = 0;
  for (const entry of value.files) {
    assertFilePath(entry.name, { artifact: true });
    if (Object.hasOwn(files, entry.name)) throw Error('Duplicate or invalid static output');
    let data;
    if (binary) {
      if (!Number.isSafeInteger(entry.size_bytes) || entry.size_bytes < 0 || entry.size_bytes > 25 * 1024 * 1024 || offset + entry.size_bytes > bytes.length) throw Error('Static output integrity mismatch');
      data = bytes.subarray(offset, offset + entry.size_bytes); offset += entry.size_bytes;
    } else {
      if (typeof entry.data !== 'string') throw Error('Duplicate or invalid static output');
      data = Buffer.from(entry.data, 'base64');
      if (data.toString('base64') !== entry.data) throw Error('Static output integrity mismatch');
    }
    total += data.length;
    if (total > MAX_ARTIFACT_BYTES || data.length > 25 * 1024 * 1024 || sha256(data) !== entry.sha256) throw Error('Static output integrity mismatch');
    files[entry.name] = data;
  }
  if (binary && offset !== bytes.length) throw Error('Static artifact integrity mismatch');
  if (!requireMarker && !files['.well-known/typeroll/publication.json']) return files;
  const marker = JSON.parse(files['.well-known/typeroll/publication.json']?.toString('utf8') ?? 'null');
  if (marker?.id !== expectedIdentity.publication_id) throw Error('Static publication marker mismatch');
  return files;
}
