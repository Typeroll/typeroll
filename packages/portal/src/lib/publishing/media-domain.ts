import { logSkipped } from '../runtime/error-log';
import { getStore } from '../datastore';
import { mediaDeliveryReceiptPath, mediaFreshCheckPath, mediaRemovalGenerationPath, reusableMediaChecks, type MediaDeliveryReceipt, type MediaRemovalGeneration, type VerifiedMediaCheck } from './media-delivery-receipt';
import { createHash } from 'node:crypto';
import { getConnection, ConnectionError } from './connections';
import { cloudflareClient } from './cloudflare-oauth';
import { ensurePublicMediaCors } from './public-media-cors';
import { findPublishingZone } from './domain-provider';
import { getOrganizationDomains } from './domain-config';
import { parsePublicHttpsUrl } from '../extensions/public-http';
import { OutboundAddressCache, safeFetch, type OutboundPolicy } from '../net/safe-fetch';
import { shareCopyTarget } from '../../../../../scripts/fixtures/static-publication/media-recipe.mjs';

const MAX_MEDIA_CHECK_BYTES = 25 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 8192;
/**
 * Requests in flight at once, across originals, share receipts and share
 * copies. A Worker opens at most six outbound connections and queues the rest,
 * while each request's deadline already runs: more requests than slots would
 * turn waiting in that queue into a false "unreachable". Every deadline starts
 * only once its request holds a slot.
 */
const MEDIA_FETCH_CONCURRENCY = 6;
/** Share receipts examined per group; each read still waits for one of the MEDIA_FETCH_CONCURRENCY slots. */
const SHARE_RECEIPT_GROUP = 16;
/**
 * Files a resumable check downloads in one invocation before it saves its
 * progress and lets a new run continue. A Worker invocation may make a limited
 * number of subrequests (10,000 on paid plans); a site with thousands of
 * originals, aliases and share copies must never approach it. Share receipt
 * reads are small and not counted: there is at most one per share copy.
 */
export const MEDIA_CHECK_FETCH_BUDGET = 1000;

export interface PublicMediaManifest {
  delivery?: string; account_id: string; public_bucket: string; media_host: string; website_host: string; dns_mode?: 'automatic' | 'external';
  site_prefix: string; share_background?: string;
  entries: Array<{ cdn_url: string; sha256: string; aliases: Array<{ url: string; key?: string }>; public_key?: string; mime_type?: string; share_source?: boolean }>;
}

/**
 * What still stops a media host from serving a publication's files. Two are
 * not failures of the host: `checking` means the check saved its progress
 * after its per-run budget and continues in a new run, and `request_limit`
 * means the run reached the platform's subrequest limit before it finished.
 */
export type MediaDeliveryIssue = 'domain_pending' | 'domain_inactive' | 'certificate_pending' | 'dns_missing' | 'not_served' | 'wrong_bytes' | 'unreachable' | 'checking' | 'request_limit';
export interface MediaDeliveryPending { host: string; issue: MediaDeliveryIssue; message: string; url?: string; http_status?: number;
  /** The thrown request error, shortened: its name and message. */
  error?: string;
  /** Public files handled of all, when the check stopped to continue in a new run. */
  progress?: { done: number; total: number } }
export type MediaDeliveryResult =
  | { ready: true; scope: string; checked: number; reused?: number; receipt?: MediaDeliveryReceipt; duration_ms?: number }
  | { ready: false; scope: string; checked: number; pending: MediaDeliveryPending };

/** Hosts Typeroll attaches to the public bucket for this manifest. */
function provisionedHosts(manifest: PublicMediaManifest, organizationHost: string | null | undefined) {
  return [...new Set([organizationHost, manifest.delivery === 'static' || manifest.media_host === manifest.website_host ? null : manifest.media_host]
    .filter((host): host is string => Boolean(host)))].sort();
}

/** Public URLs whose bytes prove delivery: every entry and retained alias outside the website deployment. */
function byteChecks(manifest: PublicMediaManifest) {
  return manifest.entries.flatMap(entry => [entry.cdn_url, ...entry.aliases.map(alias => alias.url)]
    .filter(url => new URL(url).hostname !== manifest.website_host && !(manifest.delivery === 'static' && new URL(url).hostname === manifest.media_host))
    .map(url => ({ url, hash: entry.sha256 })));
}

/**
 * Identity of a completed preparation: the hosts, namespace and files it
 * proved. A publication records it only after every check passed, so a
 * resumed or retried job cannot treat another manifest, or an earlier
 * unchecked flag, as proof that its media host serves its files.
 */
export function mediaDeliveryScope(manifest: PublicMediaManifest, organizationHost?: string | null) {
  return createHash('sha256').update(JSON.stringify({ account: manifest.account_id, bucket: manifest.public_bucket, site_prefix: manifest.site_prefix,
    hosts: provisionedHosts(manifest, organizationHost), checks: byteChecks(manifest).map(check => [check.url, check.hash]).sort(),
    share: manifest.entries.map(entry => shareCopyTarget(manifest, entry)?.url).filter(Boolean).sort() })).digest('hex');
}

function failureCode(error: unknown): string {
  for (let current: any = error, depth = 0; current && depth < 5; current = current.cause, depth++) {
    // Workers refuse every further fetch of an invocation once it reached its limit.
    if (/too many subrequests/i.test(String(current.message ?? ''))) return 'subrequests';
    if (current.code === 'dns_failed' || ['ENOTFOUND', 'EAI_AGAIN', 'ENODATA'].includes(current.code)) return 'dns';
    if (/CERT|TLS|SSL|EPROTO/i.test(String(current.code ?? '')) || /certificate|handshake|ssl|tls/i.test(String(current.message ?? ''))) return 'tls';
  }
  return 'other';
}

/** A thrown request error in one short line for logs and messages: name, code and message, with its causes. */
function errorSummary(error: unknown): string | undefined {
  const parts: string[] = [];
  for (let current: any = error, depth = 0; current != null && depth < 3; current = current.cause, depth++) {
    if (typeof current !== 'object') { parts.push(String(current)); break; }
    parts.push(`${current.name ?? 'Error'}${current.code ? ` [${current.code}]` : ''}: ${current.message ?? ''}`);
  }
  const summary = parts.join(' <- ').replace(/\s+/g, ' ').trim();
  return summary ? summary.slice(0, 200) : undefined;
}

function pendingFor(manifest: PublicMediaManifest, url: string, result: { status?: number; error?: unknown; mismatch?: boolean }): MediaDeliveryPending {
  const host = new URL(url).hostname;
  const site = host === manifest.media_host && manifest.site_prefix ? ` The URL Rewrite Rule for ${host} must prepend /${manifest.site_prefix}, the site's namespace in ${manifest.public_bucket}.` : '';
  if (result.mismatch) return { host, url, issue: 'wrong_bytes', message: `${host} answers ${url} with different bytes than this publication stored.${site}` };
  if (result.status === 404) return { host, url, issue: 'not_served', http_status: 404, message: `${host} answers ${url} with HTTP 404: the file is missing at that address.${site} If the rule is correct, the upload did not finish; publish again.` };
  if (result.status) return { host, url, issue: 'unreachable', http_status: result.status, message: `${host} answers ${url} with HTTP ${result.status}.` };
  const code = failureCode(result.error), error = errorSummary(result.error);
  const detail = error ? { error } : {};
  if (code === 'subrequests') return { host, url, issue: 'request_limit', ...detail, message: `This run reached the platform's request limit before ${host} answered ${url}. What was verified is saved; the check continues in a new run.` };
  if (code === 'dns') return { host, url, issue: 'dns_missing', ...detail, message: `${host} has no public DNS answer yet. Its R2 custom domain must exist in Cloudflare → R2 → ${manifest.public_bucket} → Settings → Custom Domains, which also creates its DNS record.` };
  if (code === 'tls') return { host, url, issue: 'certificate_pending', ...detail, message: `${host} does not present a valid HTTPS certificate yet. Cloudflare issues it after the R2 custom domain is active; this usually takes a few minutes.` };
  return { host, url, issue: 'unreachable', ...detail, message: `${host} did not answer ${url}${error ? ` (${error})` : ''}.` };
}

/** One check's request policy: its hosts are resolved and validated once, not before every file. */
const mediaFetchPolicy = (addressCache: OutboundAddressCache): OutboundPolicy => ({ label: 'Media URL', timeoutMs: 10_000, addressCache });

async function fetchBytes(url: string, maxBytes: number, policy: OutboundPolicy): Promise<{ bytes?: Uint8Array; status?: number; error?: unknown }> {
  try {
    // The guarded fetch resolves, validates and connects in one step and caps the streamed body.
    const response = await safeFetch(parsePublicHttpsUrl(url), { redirect: 'error', headers: { 'Cache-Control': 'no-cache' } },
      { ...policy, maxBytes });
    if (!response.ok) { await response.body?.cancel(); return { status: response.status }; }
    if (Number(response.headers.get('content-length')) > maxBytes) { await response.body?.cancel(); return { status: 413 }; }
    return { bytes: new Uint8Array(await response.arrayBuffer()) };
  } catch (error) { return { error }; }
}

/** Hash streams so concurrent checks never buffer several 25 MiB originals. */
async function fetchDigest(url: string, policy: OutboundPolicy): Promise<{ digest?: string; status?: number; error?: unknown }> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await safeFetch(parsePublicHttpsUrl(url), { redirect: 'error', headers: { 'Cache-Control': 'no-cache' } },
      { ...policy, maxBytes: MAX_MEDIA_CHECK_BYTES });
    if (!response.ok) { await response.body?.cancel(); return { status: response.status }; }
    reader = response.body?.getReader();
    if (!reader) return { error: new Error('Media response has no body.') };
    const digest = createHash('sha256'); let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return { digest: digest.digest('hex') };
      size += value.length;
      if (size > MAX_MEDIA_CHECK_BYTES) return { status: 413 };
      digest.update(value);
    }
  } catch (error) { return { error }; }
  finally { await reader?.cancel().catch(() => {}); }
}

/** At most `max` calls run at once; a finished call hands its slot to the next waiting one. */
function concurrencyLimit(max: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (active < max) active++;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try { return await work(); }
    finally { const next = waiting.shift(); if (next) next(); else active--; }
  };
}

/**
 * Drain the current bounded group, and report the first failure in manifest
 * order. `afterGroup` runs between groups with the number of values handled;
 * when it returns true, the remaining groups are left for a later run.
 */
async function checkMediaBatches<T>(values: T[], check: (value: T) => Promise<number | MediaDeliveryPending>, size = MEDIA_FETCH_CONCURRENCY, afterGroup?: (handled: number) => Promise<boolean>) {
  let checked = 0;
  for (let offset = 0; offset < values.length; offset += size) {
    const group = values.slice(offset, offset + size);
    const results = await Promise.all(group.map(check));
    for (const result of results) {
      if (typeof result !== 'number') return { checked, pending: result };
      checked += result;
    }
    if (await afterGroup?.(group.length)) return { checked, paused: true };
  }
  return { checked };
}

/** Where a running media check stands: `done` of `total` public files handled, and the checks verified or reused so far. */
export interface MediaCheckProgress { done: number; total: number; checks: VerifiedMediaCheck[] }
/** Files handled between two progress reports; also how much a crashed check repeats at most. */
export const MEDIA_CHECK_PROGRESS_EVERY = 250;

/**
 * Read-only proof that every public media host serves this manifest's exact
 * bytes: entries, retained aliases and stored share copies. The first failure
 * is returned with what remains to be done. `progress` is called every
 * MEDIA_CHECK_PROGRESS_EVERY files, and with what was verified before a failure.
 *
 * With a `budget`, the check stops after the group in which it downloaded that
 * many files, reports its progress and returns the pending issue `checking`:
 * a caller that saves the progress (as a receipt for `context`) runs it again
 * with that receipt as `previous` and continues where it stopped.
 */
export async function verifyPublicMediaDelivery(manifest: PublicMediaManifest, organizationHost?: string | null, options: { previous?: MediaDeliveryReceipt | null; context?: string; now?: number;
  progress?: (progress: MediaCheckProgress) => Promise<void>; budget?: number } = {}): Promise<MediaDeliveryResult> {
  const scope = mediaDeliveryScope(manifest, organizationHost);
  const started = Date.now(), now = options.now ?? Date.now();
  const previous = reusableMediaChecks(options.previous, options.context ?? '', now), checks: VerifiedMediaCheck[] = [];
  const observedHosts = new Set<string>(); let reused = 0, downloaded = 0;
  const fetchSlot = concurrencyLimit(MEDIA_FETCH_CONCURRENCY);
  // Each host is resolved once for this check, not once per file.
  const policy = mediaFetchPolicy(new OutboundAddressCache());
  const download = (url: string) => { downloaded++; return fetchSlot(() => fetchDigest(url, policy)); };
  const originalChecks = byteChecks(manifest);
  // A share copy exists when the build stored it; its public receipt names the bytes pages may reference.
  const targets = manifest.entries.map(entry => shareCopyTarget(manifest, entry)).filter(target => target !== null);
  const total = originalChecks.length + targets.length;
  let done = 0, reported = 0;
  const report = async () => { reported = done; await options.progress?.({ done, total, checks }); };
  const afterGroup = async (handled: number) => {
    done += handled;
    if (options.budget !== undefined && downloaded >= options.budget && done < total) return true;
    if (done - reported >= MEDIA_CHECK_PROGRESS_EVERY && done < total) await report();
    return false;
  };
  const stopped = async (pending: MediaDeliveryPending, checked: number): Promise<MediaDeliveryResult> => {
    // What was verified before the failure is still true; a retry need not download it again.
    if (checks.length) await report();
    return { ready: false, scope, checked, pending: pending.issue === 'request_limit' ? { ...pending, progress: { done, total } } : pending };
  };
  const paused = async (checked: number): Promise<MediaDeliveryResult> => {
    await report();
    const next = done < originalChecks.length ? originalChecks[done]!.url : targets[done - originalChecks.length]!.url;
    return { ready: false, scope, checked, pending: { host: new URL(next).hostname, issue: 'checking', progress: { done, total },
      message: `Checked ${done} of ${total} media files; the check continues in a new run.` } };
  };
  await options.progress?.({ done, total, checks });
  const originals = await checkMediaBatches(originalChecks, async check => {
    const prior = previous.get(`${check.url}\0${check.hash}`), host = new URL(check.url).origin;
    // One current byte check per origin also catches a broken host or rewrite.
    // Other unchanged files retain their original timestamp, never a sliding TTL.
    const probe = !observedHosts.has(host); observedHosts.add(host);
    if (prior && !probe) { checks.push(prior); reused++; return 0; }
    const result = await download(check.url);
    if (result.digest !== check.hash) return pendingFor(manifest, check.url, { ...result, mismatch: Boolean(result.digest) });
    checks.push({ url: check.url, sha256: check.hash, verified_at: now });
    return 1;
  }, MEDIA_FETCH_CONCURRENCY, afterGroup);
  if (originals.pending) return stopped(originals.pending, originals.checked);
  if (originals.paused) return paused(originals.checked);
  // Receipts are small reads with their own byte cap and a changed copy is a
  // full stream; both share the same in-flight bound as the originals above.
  const shares = await checkMediaBatches(targets, async target => {
    const receipt = await fetchSlot(() => fetchBytes(target.receipt_url, MAX_RECEIPT_BYTES, policy));
    if (receipt.status === 404) return 0;
    if (!receipt.bytes) return pendingFor(manifest, target.receipt_url, receipt);
    let expected: string | undefined;
    try { expected = JSON.parse(Buffer.from(receipt.bytes).toString()).sha256; } catch { expected = undefined; }
    // The small source-bound share receipt is checked every time; an unchanged
    // hash may reuse the prior byte check, while a changed copy is downloaded.
    const prior = expected ? previous.get(`${target.url}\0${expected}`) : null;
    if (prior) { checks.push(prior); reused++; return 0; }
    const copy = await download(target.url);
    if (!copy.digest || !expected || copy.digest !== expected) return pendingFor(manifest, target.url, { ...copy, mismatch: Boolean(copy.digest) });
    checks.push({ url: target.url, sha256: copy.digest, verified_at: now }); return 1;
  }, SHARE_RECEIPT_GROUP, afterGroup);
  const checked = originals.checked + shares.checked;
  if (shares.pending) return stopped(shares.pending, checked);
  if (shares.paused) return paused(checked);
  return { ready: true, scope, checked, ...(options.context ? { reused, receipt: { format: 1, context: options.context, checks } as MediaDeliveryReceipt } : {}), duration_ms: Date.now() - started };
}

/**
 * A receipt to save while a check runs: what this run verified or reused so
 * far, and the earlier receipt's still valid checks of files this manifest
 * still publishes, which the run has not reached yet. Every entry is a real
 * byte check in this context with its original time, so a retry after a
 * crash may reuse it exactly like a finished receipt.
 */
function partialReceipt(manifest: PublicMediaManifest, context: string, previous: MediaDeliveryReceipt | null, checks: VerifiedMediaCheck[], now: number): MediaDeliveryReceipt {
  const published = new Set([...byteChecks(manifest).map(check => check.url), ...manifest.entries.map(entry => shareCopyTarget(manifest, entry)?.url).filter(Boolean)]);
  const merged = new Map<string, VerifiedMediaCheck>();
  for (const [key, check] of reusableMediaChecks(previous, context, now)) if (published.has(check.url)) merged.set(key, check);
  for (const check of checks) merged.set(`${check.url}\0${check.sha256}`, check);
  return { format: 1, context, checks: [...merged.values()] };
}

/**
 * Attach every public media host to the public R2 bucket, add the site's
 * namespace rule, and prove delivery. R2 remains static; one native path
 * rewrite maps a site host to its stable namespace. Each step reads before it
 * writes, so retrying after a partial failure finishes the remaining steps.
 */
export async function preparePublicMediaDelivery(orgId: string, manifest: PublicMediaManifest, options: ResumableCheckOptions = {}): Promise<MediaDeliveryResult> {
  const connection = await getConnection(orgId, 'cloudflare');
  if (connection.cloudflare?.account_id !== manifest.account_id || connection.cloudflare.public_bucket !== manifest.public_bucket) throw new ConnectionError('The media storage connection changed.', 409);
  const provider = await cloudflareClient(orgId, fetch, connection.revision);
  const organization = await getOrganizationDomains(orgId);
  const organizationHost = organization.media_host;
  const scope = mediaDeliveryScope(manifest, organizationHost);
  const root = `/accounts/${manifest.account_id}/r2/buckets/${manifest.public_bucket}/domains/custom`;
  // Pages read media with fetch() too (a scroll film's whole-file download); never blocks delivery.
  try { await ensurePublicMediaCors(provider, manifest.account_id, manifest.public_bucket); }
  catch (error) { console.warn(JSON.stringify({ event: 'public_media_cors_not_updated', org_id: orgId, bucket: manifest.public_bucket, error: error instanceof Error ? error.message.slice(0, 200) : 'unknown error' })); }
  for (const host of provisionedHosts(manifest, organizationHost)) {
    let current = await provider(`${root}/${host}`, { missing: true });
    const mode = host === organizationHost ? organization.dns_mode : manifest.dns_mode ?? organization.dns_mode;
    // External agents need no zone-read or ruleset grant in Typeroll. Actual public bytes below prove their setup.
    if (mode === 'external') {
      if (!current || current.enabled !== true) throw new ConnectionError(`Connect ${host} to the public R2 bucket ${manifest.public_bucket} in Cloudflare → R2 object storage → ${manifest.public_bucket} → Settings → Custom Domains. ${host !== organizationHost && manifest.site_prefix ? `For this site media host, add a URL Rewrite Rule that prepends /${manifest.site_prefix}. ` : ''}The domain must be added to the same Cloudflare account as the bucket. Keeping DNS at another provider requires Cloudflare Business/Enterprise partial setup. Then retry verification.`, 409, 'media_domain_setup_required');
    } else {
      const zone = await findPublishingZone(provider, manifest.account_id, host).catch(error => {
        if (error instanceof ConnectionError && error.code === 'domain_zone_required') throw new ConnectionError(`Add the domain for ${host} to the Cloudflare account connected to this organization. R2 custom domains require a zone in the same account. Move DNS to Cloudflare or, to retain another DNS provider, configure Cloudflare Business/Enterprise partial setup.`, 409, 'media_domain_zone_required');
        throw error;
      });
      if (!current) {
        const records = await provider(`/zones/${zone.id}/dns_records?name=${encodeURIComponent(host)}&per_page=100`);
        if (records.some((record: { type: string }) => ['A', 'AAAA', 'CNAME', 'NS'].includes(record.type))) throw new ConnectionError('The media hostname already serves another destination. Prepare an explicit domain cutover before replacing it.', 409, 'media_domain_cutover_required');
        await provider(root, { method: 'POST', body: { domain: host, enabled: true, zoneId: zone.id, minTLS: '1.2' } });
        current = await provider(`${root}/${host}`);
      }
      if (current.enabled !== true || current.zoneId !== zone.id) throw new ConnectionError('Enable the selected R2 custom media domain in the connected account.', 409, 'media_domain_setup_required');
      if (host !== organizationHost) {
        const rulesRoot = `/zones/${zone.id}/rulesets`;
        const entrypoint = `${rulesRoot}/phases/http_request_transform/entrypoint`;
        let ruleset = await provider(entrypoint, { missing: true });
        const ref = `typeroll_media_${createHash('sha256').update(host).digest('hex').slice(0, 16)}`;
        const rule = { ref, action: 'rewrite', enabled: true, description: 'Typeroll site media path', expression: `http.host eq "${host}"`,
          action_parameters: { uri: { path: { expression: `concat("/${manifest.site_prefix}", http.request.uri.path)` } } } };
        const existing = ruleset?.rules?.find((candidate: { ref: string }) => candidate.ref === ref);
        if (existing && (existing.expression !== rule.expression || JSON.stringify(existing.action_parameters) !== JSON.stringify(rule.action_parameters) || existing.enabled === false)) throw new ConnectionError(`The media path rule for ${host} differs from the site's namespace /${manifest.site_prefix}. Review it in Cloudflare → Rules → Transform Rules before publishing.`, 409, 'media_path_rule_conflict');
        if (!existing) {
          if (!ruleset) {
            ruleset = await provider(rulesRoot, { method: 'POST', body: { name: 'Typeroll media paths', kind: 'zone', phase: 'http_request_transform', rules: [rule] } });
          } else await provider(`${rulesRoot}/${ruleset.id}/rules`, { method: 'POST', body: rule });
        }
      }
    }
    // Cloudflare reports ownership and certificate state; a domain is not served before both are active.
    const ownership = current?.status?.ownership, ssl = current?.status?.ssl;
    if (ownership && ownership !== 'active') return { ready: false, scope, checked: 0, pending: { host, issue: ['pending', 'initializing', 'unknown'].includes(ownership) ? 'domain_pending' : 'domain_inactive',
      message: `Cloudflare reports the R2 custom domain ${host} as ${ownership}, not active. ${['pending', 'initializing', 'unknown'].includes(ownership) ? 'It usually activates within a few minutes.' : `Check it in Cloudflare → R2 → ${manifest.public_bucket} → Settings → Custom Domains.`}` } };
    if (ssl && ssl !== 'active') return { ready: false, scope, checked: 0, pending: { host, issue: 'certificate_pending',
      message: `The HTTPS certificate for ${host} is ${ssl}, not active. Cloudflare issues it after the R2 custom domain is active; this usually takes a few minutes.` } };
  }
  return checkWithReceipt(orgId, manifest, organization, options);
}

type OrganizationDomains = Awaited<ReturnType<typeof getOrganizationDomains>>;
interface ResumableCheckOptions {
  /** Reuse the Site's earlier publications' byte checks (the live receipt) in the same storage and domain context. */
  reuseVerified?: boolean; domainRevision?: string;
  /**
   * Identity of a check that must prove every file itself, such as the
   * publication a domain preparation verifies. With `reuseVerified` off, the
   * check keeps its own progress under this identity and resumes only from it.
   */
  preparation?: string;
  /** Called when the byte check starts and every MEDIA_CHECK_PROGRESS_EVERY files; an error stops the check. */
  onProgress?: (progress: { done: number; total: number }) => Promise<void>;
}

/**
 * Byte-check a manifest and keep what was verified as it goes, so the next run
 * resumes. A check that reuses earlier publications' proofs reads and writes
 * the Site's live receipt. A fresh check (a domain preparation, a recovery)
 * never reads that receipt: it keeps its own progress at a separate path and
 * in a context that names its preparation, and removes it once it finished.
 * Both contexts name the storage, hosts, domain revision and the Site's last
 * media removal; each run downloads at most MEDIA_CHECK_FETCH_BUDGET files.
 */
async function checkWithReceipt(orgId: string, manifest: PublicMediaManifest, organization: OrganizationDomains, options: ResumableCheckOptions): Promise<MediaDeliveryResult> {
  const organizationHost = organization.media_host;
  const fresh = !options.reuseVerified;
  // Without an identity a fresh check has nowhere to resume from: it checks everything in one run.
  if (fresh && !options.preparation) return verifyPublicMediaDelivery(manifest, organizationHost, { progress: async ({ done, total }) => { await options.onProgress?.({ done, total }); } });
  const receiptPath = fresh ? mediaFreshCheckPath(orgId, manifest.site_prefix, options.preparation!) : mediaDeliveryReceiptPath(orgId, manifest.site_prefix);
  let previous: MediaDeliveryReceipt | null = null, removal: MediaRemovalGeneration | null = null;
  try {
    [previous, removal] = await Promise.all([getStore().getDoc<MediaDeliveryReceipt>(receiptPath),
      getStore().getDoc<MediaRemovalGeneration>(mediaRemovalGenerationPath(orgId, manifest.site_prefix))]);
  } catch (error) { logSkipped('media-domain/preparePublicMediaDelivery/all', error); previous = null; /* Availability never grants reuse. */ }
  // OAuth grant rotation changes revision, not the verified storage/routing identity.
  // Current provider authorization, domain checks and origin byte probes still run.
  // A removal of the Site's published media starts a new context; a Site that
  // never removed any keeps the context its receipts already carry.
  const context = createHash('sha256').update(JSON.stringify({ format: 2, account: manifest.account_id, bucket: manifest.public_bucket,
    prefix: manifest.site_prefix, media_host: manifest.media_host, website_host: manifest.website_host, delivery: manifest.delivery,
    domain_revision: options.domainRevision, organization, hosts: provisionedHosts(manifest, organizationHost),
    ...(typeof removal?.generation === 'string' ? { media_removal: removal.generation } : {}),
    ...(fresh ? { fresh_check: options.preparation } : {}) })).digest('hex');
  const now = Date.now();
  // Saved as the check goes, so a retry after a crashed attempt, or the next run after a budget stop, resumes it.
  const progress = async ({ done, total, checks }: MediaCheckProgress) => {
    if (checks.length) {
      try { await getStore().setDoc(receiptPath, partialReceipt(manifest, context, previous, checks, now)); } catch (error) { logSkipped('media-domain/progress/setDoc', error); /* A retry then checks these files again. */ }
    }
    await options.onProgress?.({ done, total });
  };
  const result = await verifyPublicMediaDelivery(manifest, organizationHost, { previous, context, now, progress, budget: MEDIA_CHECK_FETCH_BUDGET });
  if (result.ready && result.receipt) {
    // A finished fresh check is recorded on its publication; its own progress is no longer needed.
    try { await (fresh ? getStore().deleteDoc(receiptPath) : getStore().setDoc(receiptPath, result.receipt)); }
    catch (error) { logSkipped('media-domain/preparePublicMediaDelivery/setDoc', error); /* Only the next publication loses the optimization. */ }
  }
  return result;
}

/**
 * Prove, without provisioning anything, that the media hosts serve this
 * manifest's files: a fresh check of every file for one preparation, which
 * resumes its own progress across runs like preparePublicMediaDelivery.
 */
export async function checkPublicMediaDelivery(orgId: string, manifest: PublicMediaManifest, options: { preparation: string; domainRevision?: string;
  onProgress?: (progress: { done: number; total: number }) => Promise<void> }): Promise<MediaDeliveryResult> {
  return checkWithReceipt(orgId, manifest, await getOrganizationDomains(orgId), { ...options, reuseVerified: false });
}

/** Attach media hosts and report only whether they serve their files. */
export async function preparePublicMediaDomains(orgId: string, manifest: PublicMediaManifest) {
  return (await preparePublicMediaDelivery(orgId, manifest)).ready;
}
