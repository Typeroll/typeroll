import { createHash } from 'node:crypto';

export const PROBE_BYTES = 1024 * 1024;
export const PROBE_FILE_BYTES = 256 * 1024;
export const PROBE_FILES = 16;

export function staticControlsHash(controls) {
  // The marker is checked independently on every publication. Its generated
  // header changes every build without changing routing or any file bytes.
  const headers = Buffer.from(controls._headers ?? '', 'base64').toString('utf8')
    .replace(/^(\s*X-Typeroll-Publication:[ \t]*)[a-f0-9]{64}[ \t]*$/gim, '$1<publication>');
  return createHash('sha256').update(JSON.stringify({ headers, redirects: controls._redirects ?? '' })).digest('hex');
}

/** The manifest is authoritative; unchanged content is reusable only in the same verified hosting scope. */
export function changedStaticChecks(current, previous = [], reuse = false) {
  const known = new Map(previous.map(check => [check.route, check]));
  return current.filter(check => !reuse || check.status !== 200 ||
    check.route === '/.well-known/typeroll/publication.json' ||
    known.get(check.route)?.status !== 200 || known.get(check.route)?.sha256 !== check.sha256);
}

/** A candidate check after an ordinary publication reads about this many addresses: one engine batch. */
export const SAMPLE_CHECKS = 100;
/** Read at every publication: its own marker, the home page and what search engines read first. */
const ALWAYS_CHECKED = ['/.well-known/typeroll/publication.json', '/', '/robots.txt', '/sitemap.xml'];

/**
 * The published addresses a `_redirects` rule captures. Pages answers with the
 * rule before it looks for a file, so such a rule hides the page or file at
 * that address. Only Pages' own syntax is read: a literal path, a trailing
 * `*` and `:name` for one segment.
 */
export function redirectedChecks(checks, redirects = '') {
  const literal = new Set(), patterns = [];
  for (const line of redirects.split('\n')) {
    const [from, to] = line.trim().split(/\s+/);
    if (!to || !from.startsWith('/')) continue;
    if (!/\*|\/:[A-Za-z]/.test(from)) { literal.add(from); continue; }
    patterns.push(new RegExp('^' + from.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\/:[A-Za-z]\w*/g, '/[^/]+') + '$'));
  }
  // A retired address kept on purpose for a replacement file already names its rule.
  return checks.filter(check => check.status === 200 && !check.redirect_target &&
    (literal.has(check.route) || patterns.some(pattern => pattern.test(check.route))));
}

const spread = (list, count) => list.length <= count ? list : Array.from({ length: Math.max(0, count) }, (_, index) => list[Math.floor(index * list.length / count)]);

/**
 * What the engine reads at the exact candidate when the previous publication
 * was checked on the same hosting. Pages stores every file by its content
 * hash and the engine hands it the complete list, so reading each changed
 * address again finds no more than a sample does. Always read: the addresses
 * above, every address a redirect rule captures and those the coordinator reads
 * at the public address afterwards (`probes`: an old copy in Cloudflare's cache
 * is accepted there only because the candidate answered correctly). Then every
 * other change while the total stays within SAMPLE_CHECKS, else changes spread
 * evenly over removed addresses, pages and other files.
 */
export function sampleStaticChecks(current, changed, redirects = '', probes = []) {
  const selected = new Set([...current.filter(check => ALWAYS_CHECKED.includes(check.route)), ...redirectedChecks(current, redirects), ...probes].map(check => check.route));
  const rest = changed.filter(check => !selected.has(check.route));
  const room = SAMPLE_CHECKS - selected.size;
  if (rest.length <= room) for (const check of rest) selected.add(check.route);
  else if (room > 0) {
    const removed = rest.filter(check => check.status === 404);
    const pages = rest.filter(check => check.status === 200 && !/\.[a-z0-9]+$/i.test(check.route));
    const files = rest.filter(check => check.status === 200 && /\.[a-z0-9]+$/i.test(check.route));
    const share = Math.floor(room / 5);
    const few = [...spread(removed, share), ...spread(files, share)];
    const chosen = [...few, ...spread(pages, room - few.length)];
    for (const check of chosen) selected.add(check.route);
    // A site whose changes are mostly files or removals still gets a whole sample.
    for (const check of spread(rest.filter(check => !selected.has(check.route)), room - chosen.length)) selected.add(check.route);
  }
  return current.filter(check => selected.has(check.route));
}

const nativeMediaVariant = route => /^(\/[^?#]+)\.v[1-9]\d*\.(?:w[1-9]\d*|original)\.([a-f0-9]{16})\.(?:avif|webp)$/.exec(route);
const publicDataset = route => /^\/_typeroll\/derived\/([a-f0-9]{64})\.json$/.exec(route);

/** Older bounded probes may omit the current artifact that proves retention is safe. */
export function needsArtifactRetentionEvidence(checks) {
  return checks.some(check => check.status === 404 && (nativeMediaVariant(check.route) || publicDataset(check.route)));
}

/** Pages may retain retired immutable bundles and content-addressed fonts on the public host for a week.
 * The exact candidate still checks their absence. Public checks must continue
 * to verify all current assets, removed Pages, media and unversioned files.
 * Native media variants may remain only when the same original bytes are still
 * in the frozen artifact; deleting or replacing the source retains the check.
 * A retired public dataset may remain only with a content-addressed replacement
 * in the candidate. Removing the dataset entirely still requires disappearance.
 */
export function publicStaticChecks(checks, current = checks) {
  const sources = new Map(current.filter(check => check.status === 200).map(check => [check.route, check.sha256]));
  const replacesDataset = current.some(check => check.status === 200 && typeof check.sha256 === 'string' && publicDataset(check.route)?.[1] === check.sha256);
  const immutableBundle = route =>
    /^\/_assets\/extensions\/[a-z0-9]+(?:[.-][a-z0-9]+)+\/\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\.(?:css|m?js)$/.test(route) ||
    /^\/_astro\/[a-zA-Z0-9._-]+[.-][a-zA-Z0-9_-]{8,}\.(?:css|m?js)$/.test(route) ||
    // Self-hosted theme fonts are named by their content hash. When Google Fonts
    // serves new bytes, the retired file may stay in the edge cache, unreferenced.
    /^\/_typeroll\/fonts\/[a-f0-9]{32}\.(?:woff2?|ttf|otf)$/.test(route);
  return checks.filter(check => {
    if (check.status !== 404) return true;
    if (immutableBundle(check.route)) return false;
    if (replacesDataset && publicDataset(check.route)) return false;
    const variant = nativeMediaVariant(check.route), sourceHash = variant && sources.get(variant[1]);
    return !(typeof sourceHash === 'string' && /^[a-f0-9]{64}$/.test(sourceHash) && sourceHash.startsWith(variant[2]));
  });
}

/** Coordinator probes have a fixed response-byte budget, independent of library size. */
export function selectStaticProbes(checks, changed = checks) {
  const byRoute = new Map(checks.map(check => [check.route, check]));
  const preferred = ALWAYS_CHECKED.map(route => byRoute.get(route)).filter(Boolean);
  const rest = publicStaticChecks(changed, checks).sort((a, b) => Number(b.status === 404) - Number(a.status === 404) || Number(!!b.redirect_target) - Number(!!a.redirect_target) || a.route.localeCompare(b.route));
  const selected = [], seen = new Set(); let bytes = 0;
  for (const check of [...preferred, ...rest]) {
    if (seen.has(check.route) || selected.length >= PROBE_FILES) continue;
    const size = check.status === 404 ? 0 : check.size;
    if (!Number.isSafeInteger(size) || size < 0 || size > PROBE_FILE_BYTES || bytes + size > PROBE_BYTES) continue;
    selected.push(check); seen.add(check.route); bytes += size;
  }
  return selected;
}

/** Hash chunks as they arrive. Only robots.txt needs a small buffer for Cloudflare's managed prefix. */
export async function verifyResponseBody(response, check, limit = 25 * 1024 * 1024, observe = () => {}, diagnostics = {}) {
  if (!response.body) return false;
  const hash = createHash('sha256'), robots = []; let size = 0;
  for await (const chunk of response.body) {
    diagnostics.chunk?.(chunk);
    size += chunk.length; observe(chunk.length);
    if (size > limit) return false;
    hash.update(chunk);
    if (check.route === '/robots.txt' && size <= PROBE_FILE_BYTES) robots.push(Buffer.from(chunk));
  }
  diagnostics.complete?.();
  if (hash.digest('hex') === check.sha256) return true;
  if (check.route !== '/robots.txt' || size > PROBE_FILE_BYTES) return false;
  const bytes = Buffer.concat(robots), begin = bytes.indexOf('\n# BEGIN Cloudflare Managed content\n');
  const marker = '\n# END Cloudflare Managed Content\n\n', end = bytes.indexOf(marker, begin + 1);
  return bytes[0] === 35 && begin >= 0 && end > begin &&
    createHash('sha256').update(bytes.subarray(end + marker.length)).digest('hex') === check.sha256;
}

/** Runs only in the trusted customer supervisor, against its frozen Cloudflare candidate. */
export async function verifyCandidateCheck(origin, check, { fetchImpl = fetch, signal, observe } = {}) {
  const base = new URL(origin); let url = new URL(check.route, base);
  if (base.protocol !== 'https:' || !/^[a-z0-9-]+\.[a-z0-9-]+\.pages\.dev$/.test(base.hostname) || base.port || base.username || base.password || base.pathname !== '/') throw Error('invalid_verification_origin');
  for (let redirects = 0; redirects < 4; redirects++) {
    if (url.origin !== base.origin) return false;
    const response = await fetchImpl(url, { redirect: 'manual', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000), headers: { 'Cache-Control': 'no-cache' } });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location'); await response.body?.cancel();
      if (!location) return false; url = new URL(location, url); continue;
    }
    if (check.status === 404 || response.status !== 200) { await response.body?.cancel(); return response.status === check.status; }
    return verifyResponseBody(response, check, 25 * 1024 * 1024, observe);
  }
  return false;
}

export async function verifyCandidateBatch(plan, cursor, options = {}) {
  if (!Array.isArray(plan.checks) || !Number.isSafeInteger(cursor) || cursor < 0 || cursor > plan.checks.length) throw Error('invalid_verification_cursor');
  const end = Math.min(cursor + 100, plan.checks.length);
  for (let i = cursor; i < end; i += 8) {
    const batch = plan.checks.slice(i, Math.min(i + 8, end));
    const results = await Promise.allSettled(batch.map(check => verifyCandidateCheck(plan.origin, check, options)));
    if (results.some(result => result.status !== 'fulfilled' || !result.value)) {
      // Name the public routes that failed, so the build failure says which file to look at.
      const failed = results.flatMap((result, index) => result.status === 'fulfilled' && result.value ? [] :
        [`${batch[index].route} (expected ${batch[index].status}: ${result.status === 'fulfilled' ? 'different status or content' : 'request failed'})`]);
      throw Object.assign(Error('static_verification_pending'), { output: `Static verification did not match the candidate for: ${failed.join(', ')}` });
    }
  }
  return { cursor: end, total: plan.checks.length };
}
