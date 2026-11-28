import { pagesBulkRedirects } from '@typeroll/shared';
import { createHash, randomUUID } from 'node:crypto';
import { verifyResponseBody } from './static-verifier.mjs';
import { assertPublicDestination, parsePublicHttpsUrl } from '../extensions/public-http';
import { publicationResponse } from '../deploy/public-response';
import { assertFilePath, sha256 } from './contract.mjs';
import { bodySampler, diagnosticHeaders, diagnosticPath, sampleMismatch, type BodySample, type ProbeRedirect } from './probe-diagnostics';
/**
 * Why a static probe failed. Transport reasons say the bytes were never fully
 * read; only status_mismatch and content_mismatch are evidence about the
 * deployment itself. request_failed is the legacy, unclassified value.
 */
export type StaticFailureReason = 'status_mismatch' | 'content_mismatch' | 'timeout' | 'connection_failed' | 'probe_byte_budget'
  | 'redirect_offsite' | 'redirect_without_location' | 'redirect_limit' | 'request_failed';
export interface StaticObservation {
  route: string; expected_status: number; actual_status: number | null;
  reason: StaticFailureReason; cf_ray: string | null;
  /** Non-secret transport code, such as UND_ERR_SOCKET or ECONNRESET; never an error message. */
  error_code?: string;
  /** Attempts made for this route; transport failures are retried. */
  attempts?: number;
  final_path?: string; redirect_chain?: ProbeRedirect[];
  response_headers?: Record<string, string | number>; body_sample?: BodySample;
}
/**
 * A removed file whose name carries its own content hash, still served by an
 * edge cache. Cloudflare Pages keeps such responses in a cache keyed by the
 * public URL that zone purges cannot reach, for the file's immutable lifetime.
 * Accepted only when the bytes match the name and a cache-key variant of the
 * same URL proves the deployment no longer contains the file.
 */
export interface RetainedImmutable { route: string; cf_ray: string | null; sha256: string; response_headers: Record<string, string | number> }
/** The exact Pages candidate is absent, but the public URL still has cached bytes. Never a verified public 404. */
export interface RetainedRemoval {
  route: string; cf_ray: string | null; expected_status: 404; actual_status: 200; uncached_status: 404;
  response_headers: Record<string, string | number>;
}
/** Hex tokens (16–64) in a content-addressed file name under /_assets/ or /media/. */
export function contentAddresses(route: string): string[] {
  if (!/^\/(?:_assets|media)\/[^?#]+$/.test(route)) return [];
  const name = route.slice(route.lastIndexOf('/') + 1);
  return name.match(/(?<![a-f0-9])[a-f0-9]{16,64}(?![a-f0-9])/g) ?? [];
}
const RETAINED_MAX_BYTES = 16 * 1024 * 1024;
/** Thrown by a coordinator byte counter when probes exceed their response budget. */
export class ProbeByteBudgetError extends Error {
  constructor() { super('coordinator_probe_byte_limit'); this.name = 'ProbeByteBudgetError'; }
}
export interface StaticCheck { route: string; status: 200 | 404; sha256?: string; size?: number; redirect_target?: string }
export function staticChecks(files: Record<string, Buffer>, previous: StaticCheck[] = []): StaticCheck[] {
  return staticManifestChecks(Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, { sha256: sha256(bytes) }])), files._redirects?.toString('utf8') ?? '', previous);
}
export function staticManifestChecks(files: Record<string, { sha256: string; size?: number }>, redirectsText = '', previous: StaticCheck[] = []): StaticCheck[] {
  const checks: StaticCheck[] = [];
  for (const [name, bytes] of Object.entries(files)) {
    assertFilePath(name, { artifact: true });
    // Not-found pages, including a language section's <home_path>404.html, answer missing routes.
    if (['_headers', '_redirects', '404.html'].includes(name) || name.endsWith('/404.html')) continue;
    const route = '/' + (name.endsWith('.html') ? name.replace(/index\.html$/, '').replace(/\.html$/, '') : name);
    checks.push({ route, status: 200, sha256: bytes.sha256, ...(bytes.size === undefined ? {} : { size: bytes.size }) });
  }
  const rules = redirectsText.split('\n').map(line => line.trim().split(/\s+/));
  const redirects = [...rules.map(rule => rule[0]), ...pagesBulkRedirects(redirectsText).map(rule => rule.from_path)];
  // A retained media URL must resolve to the exact replacement bytes, not just
  // disappear from the deletion checks because a redirect was declared.
  const assets = new Map(checks.map(check => [check.route, check]));
  for (const [from, to, status] of rules) {
    if (!['301', '302'].includes(status) || !from.startsWith('/') || from.startsWith('//') || /[*:?#]/.test(from)) continue;
    const target = assets.get(to);
    if (!target || !files[to.slice(1)] || to.endsWith('.html') || assets.has(from)) continue;
    checks.push({ ...target, route: from, redirect_target: to });
    assets.set(from, target);
  }
  const current = new Set(checks.map(check => check.route.replace(/\/$/, '')));
  // A path-prefix rule (`/media/* https://media.example.com/...`) moves a whole
  // retired directory, such as website-hosted images now served from the
  // organization media host; its routes are redirected, not deleted.
  const movedPrefixes = rules.filter(([from, to, status]) => ['301', '302'].includes(status) && /^\/[^*:?#]+\/\*$/.test(from ?? '') && Boolean(to))
    .map(([from]) => from!.slice(0, -1));
  for (const check of previous) if (check.status === 200 && !current.has(check.route.replace(/\/$/, '')) && !redirects.includes(check.route)
    && !movedPrefixes.some(prefix => check.route.startsWith(prefix))) checks.push({ route: check.route, status: 404 });
  return checks.sort((a, b) => a.route.localeCompare(b.route));
}

const TRANSPORT_REASONS = new Set<StaticFailureReason>(['timeout', 'connection_failed']);
const TRANSPORT_ATTEMPTS = 3;

function transportFailure(error: unknown): { reason: StaticFailureReason; error_code?: string } {
  if (error instanceof ProbeByteBudgetError) return { reason: 'probe_byte_budget' };
  const value = error as { name?: unknown; code?: unknown; cause?: { name?: unknown; code?: unknown } } | null;
  const names = [value?.name, value?.cause?.name].filter(name => typeof name === 'string') as string[];
  const codes = [value?.code, value?.cause?.code].filter(code => typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code)) as string[];
  const code = codes[0];
  if (names.some(name => name === 'TimeoutError' || name === 'AbortError') || codes.some(entry => /TIMEOUT|timed_out|timeout/i.test(entry))) {
    return { reason: 'timeout', error_code: code ?? 'TimeoutError' };
  }
  // Only recognised network failures are transport problems worth retrying;
  // anything else, such as a URL the checks refuse, stays unclassified.
  if (codes.some(entry => /^(UND_ERR_|E[A-Z]+$)/.test(entry) || ['dns_failed', 'connection_failed'].includes(entry))) {
    return { reason: 'connection_failed', error_code: code };
  }
  return { reason: 'request_failed' };
}

/**
 * Compare actual response bytes; fresh headers cannot conceal old or deleted
 * pages. Timeouts and dropped connections are retried, because they say
 * nothing about the deployment, and their bytes are returned to the budget.
 */
export async function verifyStaticResponse(origin: string, check: StaticCheck,
  options: { fetchImpl?: typeof fetch; validate?: typeof assertPublicDestination; observe?: (result: StaticObservation) => void; maxBytes?: number; observeBytes?: (bytes: number) => void; retryDelayMs?: number; onRetained?: (retained: RetainedImmutable) => void;
    pagesRetention?: boolean; onRetainedRemoval?: (retained: RetainedRemoval) => void } = {}): Promise<boolean> {
  let last: StaticObservation | null = null;
  for (let attempt = 1; attempt <= TRANSPORT_ATTEMPTS; attempt++) {
    let counted = 0;
    const observeBytes = options.observeBytes ? (bytes: number) => { counted += bytes; options.observeBytes!(bytes); } : undefined;
    const outcome = await probeStaticResponse(origin, check, { ...options, observeBytes });
    if (outcome === true) return true;
    last = { ...outcome, attempts: attempt };
    if (!TRANSPORT_REASONS.has(outcome.reason) || attempt === TRANSPORT_ATTEMPTS) break;
    if (counted && options.observeBytes) options.observeBytes(-counted);
    await new Promise(resolve => setTimeout(resolve, (options.retryDelayMs ?? 500) * attempt));
  }
  if (last) options.observe?.(last);
  return false;
}

async function probeStaticResponse(origin: string, check: StaticCheck,
  options: { fetchImpl?: typeof fetch; validate?: typeof assertPublicDestination; maxBytes?: number; observeBytes?: (bytes: number) => void; observe?: unknown; onRetained?: (retained: RetainedImmutable) => void;
    pagesRetention?: boolean; onRetainedRemoval?: (retained: RetainedRemoval) => void }): Promise<true | StaticObservation> {
  let actualStatus: number | null = null, ray: string | null = null;
  let route = '/', finalPath = '/', headers: Record<string, string | number> = {};
  let sample: ReturnType<typeof bodySampler> | undefined;
  const redirects: ProbeRedirect[] = [];
  const diagnose = !!options.observe;
  const failed = (reason: StaticFailureReason, extra: { error_code?: string } = {}): StaticObservation => ({ route, expected_status: check.status, actual_status: actualStatus, reason, cf_ray: ray,
    ...extra, final_path: finalPath, redirect_chain: redirects, response_headers: headers, ...(sample ? { body_sample: sample.result() } : {}) });
  // A body longer than the file it should be is wrong content; stop at that
  // file's own size so a shared byte budget never blames an innocent probe.
  // Cloudflare may prepend managed content to robots.txt, which is checked separately.
  const limit = check.route !== '/robots.txt' && Number.isSafeInteger(check.size) && check.size! >= 0
    ? Math.min(options.maxBytes ?? Number.MAX_SAFE_INTEGER, check.size!) : options.maxBytes;
  try {
    const base = parsePublicHttpsUrl(origin); let url = new URL(check.route, base);
    route = diagnosticPath(url); finalPath = route;
    for (let count = 0; count < 4; count++) {
      if (url.origin !== base.origin) return failed('redirect_offsite');
      finalPath = diagnosticPath(url);
      actualStatus = null; ray = null; headers = {}; sample = undefined;
      const handle = await publicationResponse(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10000), headers: { 'Cache-Control': 'no-cache' } }, options);
      try {
        const response = handle.response;
        actualStatus = response.status;
        headers = diagnosticHeaders(response.headers);
        const header = response.headers.get('cf-ray');
        ray = header && /^[a-f0-9]{16}-[A-Z]{3}$/.test(header) ? header : null;
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location'); await response.body?.cancel(); if (!location) return failed('redirect_without_location');
          // Browsers never send a fragment, so the next request has none either.
          const next = new URL(location, url); next.hash = '';
          const sameOrigin = next.origin === base.origin;
          redirects.push({ status: response.status, from_path: finalPath, to_path: sameOrigin ? diagnosticPath(next) : null, same_origin: sameOrigin });
          if (!sameOrigin) return failed('redirect_offsite');
          url = next; continue;
        }
        if (check.status === 404 && response.status === 404) { await response.body?.cancel(); return true; }
        const addresses = check.status === 404 && response.status === 200 && url.search === '' ? contentAddresses(finalPath) : [];
        if (addresses.length) {
          if (diagnose) sample = bodySampler(options.maxBytes);
          const digest = await hashBody(response, Math.min(options.maxBytes ?? RETAINED_MAX_BYTES, RETAINED_MAX_BYTES), options.observeBytes, sample);
          if (digest && addresses.some(address => digest.startsWith(address)) && await variantStatus(url, options) === 404) {
            options.onRetained?.({ route, cf_ray: ray, sha256: digest, response_headers: headers });
            return true;
          }
          return failed('status_mismatch');
        }
        // Pages documents per-data-center retention of removed assets for up to
        // a week. Only the public pass of an already verified static candidate
        // opts in. Current files, candidate checks, redirects and unknown cache
        // responses remain strict; retained removals become explicit warnings.
        const cached = ['HIT', 'REVALIDATED', 'STALE', 'UPDATING'].includes(String(headers.cf_cache_status)) || Number(headers.age) > 0;
        if (options.pagesRetention && options.onRetainedRemoval && check.status === 404 && response.status === 200 &&
            cached && redirects.length === 0 && !url.search && !url.hash) {
          await response.body?.cancel();
          if (await variantStatus(url, options) === 404) {
            options.onRetainedRemoval({ route, cf_ray: ray, expected_status: 404, actual_status: 200, uncached_status: 404, response_headers: headers });
            return true;
          }
          return failed('status_mismatch');
        }
        if (check.status === 404 || response.status !== 200) {
          if (diagnose) { sample = bodySampler(options.maxBytes); await sampleMismatch(response, sample, options.observeBytes); }
          else await response.body?.cancel();
          return failed('status_mismatch');
        }
        if (!response.body) return failed('connection_failed');
        if (diagnose) sample = bodySampler(options.maxBytes);
        if (await verifyResponseBody(response, check, limit, options.observeBytes, sample)) return true;
        return failed('content_mismatch');
      } finally { await handle.close(); }
    }
  } catch (error) { return failed(transportFailure(error).reason, { error_code: transportFailure(error).error_code }); }
  return failed('redirect_limit');
}

/** Full-body SHA-256 within a byte cap; null when the body is larger or unreadable. */
async function hashBody(response: Response, cap: number, observeBytes?: (bytes: number) => void, sample?: ReturnType<typeof bodySampler>): Promise<string | null> {
  if (!response.body) return null;
  const hash = createHash('sha256'), reader = response.body.getReader();
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) { sample?.complete(); return hash.digest('hex'); }
      bytes += value.byteLength; observeBytes?.(value.byteLength);
      if (bytes > cap) return null;
      hash.update(value); sample?.chunk(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
}

/** Status of the same URL under a fresh cache key, which reaches the deployment itself. */
export async function variantStatus(url: URL, options: { fetchImpl?: typeof fetch; validate?: typeof assertPublicDestination }): Promise<number | null> {
  const variant = new URL(url); variant.searchParams.set('typeroll-cache-check', randomUUID());
  const handle = await publicationResponse(variant, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10000), headers: { 'Cache-Control': 'no-cache' } }, options);
  try { await handle.response.body?.cancel(); return handle.response.status; } finally { await handle.close(); }
}
