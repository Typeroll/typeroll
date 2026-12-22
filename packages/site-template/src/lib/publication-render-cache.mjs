import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { rendererSourceDigest } from './publication-render-identity.mjs';

import { SEO_VALIDATOR_VERSION } from './publication-validation.mjs';
export const RENDER_CACHE_FORMAT = 11;
export const MAX_RENDER_CACHE_BYTES = 32 * 1024 * 1024;
export const MAX_RENDER_CACHE_DECODED_BYTES = 128 * 1024 * 1024;
export const RENDER_CACHE_INPUT_FILE = 'render-cache-input.gz';
export const digest = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');

// Custom blocks are declarative templates, aliases and containers, not
// server-side plug-ins. They use the same tracked queries and context as core
// blocks. Merely installing a block type must not depend on every Page.
/** Build IDs/times identify an attempt, never the renderer's content dependencies. */
export function createRenderPlan(publication, manifest, runtime = process.version, year = new Date().getUTCFullYear()) {
  const pages = publication.pages ?? [];
  // The renderer receives exactly these fixture records. Operational snapshots,
  // source hashes and retained media-transfer manifests are not HTML inputs.
  // Prepared media metadata is tracked per URL when the renderer reads it.
  const globals = Object.fromEntries(['site_url', 'version_id', 'robots_blocked', 'site', 'settings',
    'partials', 'menus', 'blockTypes', 'pageTemplates', 'contentTypes', 'forms', 'apps', 'extensions']
    .map(key => [key, publication[key]]));
  const renderer = rendererSourceDigest(manifest.files);
  const inputs = { renderer, globals: digest(globals), environment: digest({ runtime, platform: process.platform, arch: process.arch, locale: Intl.DateTimeFormat().resolvedOptions(), year }) };
  const globalKey = digest({ format: RENDER_CACHE_FORMAT, validator: SEO_VALIDATOR_VERSION, runtime, renderer, globals,
    platform: process.platform, arch: process.arch, locale: Intl.DateTimeFormat().resolvedOptions(), year });
  const keys = Object.fromEntries(pages.map(page => [page.id, {
    key: digest({ globalKey, page }), dependency: 'recorded',
  }]));
  const origins = [new URL(publication.site_url).origin];
  if (publication.media_manifest?.media_host) {
    const mediaOrigin = `https://${publication.media_manifest.media_host}`;
    if (!origins.includes(mediaOrigin)) origins.push(mediaOrigin);
  }
  // Site field values and live snippets are tracked per route (site_fields and
  // snippet receipts), so they are not globals; a rebase still needs them unchanged.
  // The live base URL travels in `site`, a global.
  const proof = { globals, pages, media: publication.media ?? [], derived: publication.derived ?? {}, siteFields: publication.siteFields ?? null, snippets: publication.snippets ?? null,
    ...(publication.logo_animations ? { logo_animations: publication.logo_animations } : {}) };
  // The proof covers ALL render inputs, not just the current Page. Rebase is
  // allowed only for an origin substitution with no content or policy change.
  const normalized = normalizeOrigins(proof, origins);
  // Derived data has a content-addressed URL embedded in HTML; a changed
  // payload needs fresh rendering even when its only changed values are URLs.
  normalized.derived = publication.derived ?? {};
  if (normalized.globals.site?.domain === new URL(publication.site_url).hostname) normalized.globals.site.domain = 'typeroll-website.invalid';
  const domainKey = digest({ normalized, renderer, runtime, format: RENDER_CACHE_FORMAT, validator: SEO_VALIDATOR_VERSION,
    platform: process.platform, arch: process.arch, locale: Intl.DateTimeFormat().resolvedOptions(), year });
  return { format: RENDER_CACHE_FORMAT, globalKey, keys, origins, domainKey, inputs };
}

export function routeFingerprint(plan, pathname, props) {
  // Facets carry their own Page and scope in props and record listing queries.
  // Never inherit the key of an unrelated real Page with the same generated ID.
  const entry = plan.keys[props.page?.id];
  return digest({ pathname, props, key: props.facet ? plan.globalKey : entry?.key ?? plan.globalKey });
}

export function validCacheEntry(entry, fingerprint) {
  if (!entry || entry.fingerprint !== fingerprint) return false;
  const html = entry.html;
  return typeof html === 'string'
    && Array.isArray(entry.dependencies) && entry.dependencyHash === digest(entry.dependencies)
    && Buffer.byteLength(html) <= MAX_ENTRY_HTML && digest(html) === entry.sha256;
}

/** Restore an unchanged route only from this build's exact verified cache snapshot. */
export function hydrateRouteReceipt(receipt, cache, snapshotSha256) {
  if (!Object.hasOwn(receipt, 'cache_reference')) return receipt;
  const reference = receipt.cache_reference;
  const previous = cache?.routes?.[receipt.pathname];
  if (receipt.reused !== true || receipt.reason !== 'unchanged' || !reference ||
      !/^[a-f0-9]{64}$/.test(snapshotSha256 ?? '') || reference.snapshot_sha256 !== snapshotSha256 ||
      reference.html_sha256 !== previous?.sha256 || reference.dependency_hash !== previous?.dependencyHash ||
      !validCacheEntry(previous, reference.fingerprint)) throw Error('Cached route reference does not match the verified snapshot');
  // Never merge output fields from a reference. Its bytes and dependency
  // metadata come only from the same parent-held cache the renderer received.
  return { ...previous, pathname: receipt.pathname, reused: true, reason: 'unchanged' };
}

/**
 * Most of a page's HTML is the same on every page of its kind: styles, header,
 * footer, menus. The cache holds each such part once, and a route lists its
 * parts. Whole pages do not fit: 2,000 news pages are 500 MB, and what did not
 * fit was rendered again at every publication.
 */
const PART_START = /(?=<(?:section|header|footer|main|nav|style|script|article|aside|\/head|\/style|\/script|\/section|\/main)\b)/;
const MAX_ENTRY_HTML = 4 * 1024 * 1024;

/** Puts a route's HTML together when it is read, and only then: all pages at once would fill the memory. */
function restoreHtml(entry, parts) {
  const indexes = entry.html;
  if (!Array.isArray(indexes)) return entry;
  return Object.defineProperty(entry, 'html', { enumerable: true, configurable: true, get() {
    let length = 0;
    for (const index of indexes) {
      const part = Number.isSafeInteger(index) ? parts[index] : undefined;
      // An unreadable entry is no entry: the route's hash does not match, and it renders again.
      if (typeof part !== 'string' || (length += part.length) > MAX_ENTRY_HTML) return '';
    }
    return indexes.map(index => parts[index]).join('');
  } });
}

/** Legacy JSON and bounded gzip use the same route/integrity contract. */
export function inspectRenderCache(bytes, { maxDecodedBytes = MAX_RENDER_CACHE_DECODED_BYTES } = {}) {
  maxDecodedBytes = Math.min(maxDecodedBytes, MAX_RENDER_CACHE_DECODED_BYTES);
  if (bytes.length > MAX_RENDER_CACHE_BYTES) return { cache: null, read: 'too_large' };
  try {
    const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
    const decoded = gzip ? gunzipSync(bytes, { maxOutputLength: maxDecodedBytes }) : bytes;
    if (decoded.length > maxDecodedBytes) return { cache: null, read: 'too_large' };
    const cache = JSON.parse(decoded.toString());
    if (cache.format !== RENDER_CACHE_FORMAT) return { cache: null, read: 'format_mismatch' };
    if (!cache.routes || Array.isArray(cache.routes) || typeof cache.routes !== 'object' || Object.keys(cache.routes).length > 20000)
      return { cache: null, read: 'invalid' };
    const { parts = [], ...restored } = cache;
    if (!Array.isArray(parts)) return { cache: null, read: 'invalid' };
    for (const entry of Object.values(restored.routes)) if (entry && typeof entry === 'object') restoreHtml(entry, parts);
    return { cache: restored, read: 'hit', encoding: gzip ? 'gzip' : 'json', stored_bytes: bytes.length, decoded_bytes: decoded.length };
  } catch (error) { return { cache: null, read: error?.code === 'ERR_BUFFER_TOO_LARGE' ? 'too_large' : 'invalid' }; }
}
export function readRenderCache(bytes) { return inspectRenderCache(bytes).cache; }

/**
 * Serialize each route once, while the parent consumes its render receipt,
 * and each part of its HTML once for all routes (PART_START).
 * Keep serialized values, never a memoized claim about mutable route objects.
 * The resulting bounded JSON/gzip retains the existing cache format.
 */
export function createRenderCacheEncoder(cache, { maxBytes = MAX_RENDER_CACHE_BYTES, maxDecodedBytes = MAX_RENDER_CACHE_DECODED_BYTES } = {}) {
  maxBytes = Math.min(maxBytes, MAX_RENDER_CACHE_BYTES);
  maxDecodedBytes = Math.min(maxDecodedBytes, MAX_RENDER_CACHE_DECODED_BYTES);
  const { routes: _routes, parts: _parts, ...metadata } = cache;
  const encodedMetadata = JSON.stringify(metadata);
  const prefix = Buffer.from(encodedMetadata.slice(0, -1) + (encodedMetadata === '{}' ? '' : ',') + '"routes":{');
  const between = Buffer.from('},"parts":['), suffix = Buffer.from(']}'), comma = Buffer.from(','), entries = [], paths = new Set();
  // Parts in the order routes first use them, so the first routes need exactly the first parts.
  const parts = [], partIndexes = new Map();
  let decodedBytes = prefix.length + between.length + suffix.length, omitted = 0;
  return {
    addRoute(pathname, entry) {
      if (paths.has(pathname)) throw Error('Duplicate render cache route');
      paths.add(pathname);
      const added = [], indexes = [], known = new Map();
      for (const part of typeof entry.html === 'string' ? entry.html.split(PART_START) : []) {
        const key = digest(part);
        let index = partIndexes.get(key) ?? known.get(key);
        if (index === undefined) {
          index = parts.length + added.length;
          known.set(key, index);
          // Bytes of its own: a slice of the page would keep the whole page in memory.
          added.push(Buffer.from(JSON.stringify(part)));
        }
        indexes.push(index);
      }
      const encoded = Buffer.from(JSON.stringify(pathname) + ':' + JSON.stringify(typeof entry.html === 'string' ? { ...entry, html: indexes } : entry));
      const bytes = encoded.length + 1 + added.reduce((total, part) => total + part.length + 1, 0);
      if (decodedBytes + bytes > maxDecodedBytes) { omitted++; return false; }
      for (const [key, index] of known) partIndexes.set(key, index);
      parts.push(...added);
      entries.push({ encoded, parts: parts.length }); decodedBytes += bytes;
      return true;
    },
    encode() {
      let retained = entries.length;
      for (;;) {
        // Avoid joining the complete HTML cache into another UTF-16 string.
        const pieces = [prefix];
        for (let i = 0; i < retained; i++) { if (i) pieces.push(comma); pieces.push(entries[i].encoded); }
        pieces.push(between);
        for (let i = 0; i < (entries[retained - 1]?.parts ?? 0); i++) { if (i) pieces.push(comma); pieces.push(parts[i]); }
        pieces.push(suffix);
        const decoded = Buffer.concat(pieces);
        const bytes = decoded.length <= maxDecodedBytes ? gzipSync(decoded) : null;
        if (bytes && bytes.length <= maxBytes)
          return { bytes, decoded_bytes: decoded.length, retained_routes: retained, omitted_routes: omitted + entries.length - retained };
        if (!retained) return null;
        retained = Math.floor(retained / 2);
      }
    },
  };
}

/** Keep useful routes even when an unusually large site exceeds the budget. */
export function encodeRenderCache(cache, options) {
  const encoder = createRenderCacheEncoder(cache, options);
  for (const [pathname, entry] of Object.entries(cache.routes)) encoder.addRoute(pathname, entry);
  return encoder.encode();
}

export function cacheInvalidations(cache, plan) {
  if (!cache) return [];
  if (!cache.inputs) return ['legacy_identity'];
  return Object.entries({ renderer: 'renderer_changed', globals: 'global_inputs_changed', environment: 'runtime_changed' })
    .filter(([key]) => cache.inputs[key] !== plan.inputs[key]).map(([, reason]) => reason);
}

const originEscape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function replaceRenderOrigins(value, from, to) {
  const pairs = from.map((origin, index) => [origin, to[index]]).sort((a, b) => b[0].length - a[0].length);
  const targets = new Map(pairs);
  const pattern = new RegExp(`(?:${pairs.map(([origin]) => originEscape(origin)).join('|')})(?=[/?#\\s"'<>),\\]\\\\]|$)`, 'g');
  const visit = item => typeof item === 'string' ? item.replace(pattern, origin => targets.get(origin))
    : Array.isArray(item) ? item.map(visit) : item && typeof item === 'object' ? Object.fromEntries(Object.entries(item).map(([key, val]) => [key, visit(val)])) : item;
  return visit(value);
}
export function normalizeOrigins(value, origins) { return replaceRenderOrigins(value, origins, origins.map((_, index) => `https://typeroll-origin-${index}.invalid`)); }
export function domainRouteFingerprint(plan, pathname, props) { return digest({ pathname, props: normalizeOrigins(props, plan.origins), key: plan.domainKey }); }
export function canRebaseCache(previous, plan) { return previous?.domainKey === plan.domainKey && Array.isArray(previous.origins) && previous.origins.length === plan.origins.length && previous.origins.some((origin, index) => origin !== plan.origins[index]); }
