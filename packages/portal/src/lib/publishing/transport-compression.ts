// Compressed HTML on a Site's website host.
//
// Publications send `Cache-Control: ... no-transform` so that Cloudflare's
// zone features that rewrite response bodies (Web Analytics auto-injection,
// Email Obfuscation, Automatic HTTPS Rewrites, Rocket Loader, JS detections,
// challenges and others) cannot change the verified bytes. Cloudflare also
// stops transport compression for such responses, so HTML is sent
// uncompressed.
//
// A Configuration Rule (zone phase `http_config_settings`) with
// `response_body_buffering: "none"` stops every response-body change while
// gzip/Brotli still work. Typeroll keeps one such rule per Organization and
// Site, identified by its `ref`, for the exact website host, and only when that
// rule is read back exactly does the publication freeze `transport_compression`
// and drop `no-transform` for that host's text responses. Anything else keeps
// `no-transform`.
//
// `<project>.pages.dev` and its version addresses need no such rule. They are
// in Cloudflare's own zone, so the features above, which a customer turns on
// in a zone, do not apply there, and Cloudflare compresses text on them by
// default. The one Pages feature that adds a script to the HTML is Web
// Analytics of the Pages project. While a project has it, or cannot be read,
// `no-transform` stays (pagesDevCompression).
//
// Typeroll never modifies, reorders or deletes another rule. A rule with the
// Core 0.3.79 Site-only ref is Typeroll's only while its expression is this
// Site's exact host set; it is then moved to the current ref in one write.
// Every Cloudflare problem is a non-blocking result: a publication never fails
// or waits because of it. Losing the publication lease is not such a problem.

import { logSkipped } from '../runtime/error-log';
import { createHash } from 'node:crypto';
import { getStore } from '../datastore';
import { isValidHostname } from '../domain-pair';
import { ConnectionError } from './connections';
import { ProviderError } from './providers.mjs';

/** `rule` names the rule a DELETE removes, for the journal and its scope check; it is never sent. */
type Provider = (route: string, options?: { method?: string; body?: unknown; missing?: boolean; rule?: unknown }) => Promise<any>;

export const TRANSPORT_PHASE = 'http_config_settings';
export const TRANSPORT_RULE_DESCRIPTION = 'Typeroll: stream static HTML of this site without body rewriting';
export const TRANSPORT_RULE_PREFIX = 'typeroll_compression_';
const ACTION_PARAMETERS = JSON.stringify({ response_body_buffering: 'none' });

export type TransportCompressionState = 'enabled' | 'permission_required' | 'unavailable' | 'not_applicable' | 'degraded';
export type TransportCompressionCode =
  /**
   * `enabled`: the rule was read back exactly. For a live website host its address records were also read as proxied
   * (`proxied: true`). In a domain preparation the rule is ensured ahead of the switch for a host that is not live
   * yet: its record is not read and the report has no `proxied`.
   */
  | 'rule_verified'
  /**
   * `enabled`: the rule was read back exactly, but the live website host's record is DNS only, and Cloudflare applies
   * zone rules to proxied traffic only, so the rule does not act on the host now (`proxied: false`, `next_step`).
   */
  | 'host_not_proxied'
  /** `enabled`: the rule was read back exactly; whether the live website host is proxied could not be read (`proxied: null`). */
  | 'proxy_unverified'
  /** `enabled`: the website host is the Pages project's own pages.dev address, which needs no rule. */
  | 'pages_dev'
  /** `unavailable`, on a pages.dev website host: the project adds the Web Analytics script, or could not be read. */
  | 'pages_web_analytics' | 'pages_project_unreadable'
  | 'version_address' | 'fallback_host' | 'domain_not_active' | 'external_dns' | 'zone_unavailable' | 'dry_run'
  | 'permission_required'
  | 'invalid_hosts' | 'duplicate_rule' | 'conflicting_rule' | 'read_back_mismatch' | 'provider_error'
  /** `degraded`: the verified rule no longer read back exactly right before the deployment went live. */
  | 'rule_changed'
  /** `not_applicable`: a domain switch verified the rule when it made the host live; the publication itself keeps no-transform. */
  | 'next_publication';

/** What a publication freezes; part of its identity. Never contains a timestamp. */
export interface FrozenTransportCompression { hosts: string[]; zone_id: string; rule_ref: string }

/** Read back from Cloudflare after the rule was ensured. */
export interface TransportCompressionProof {
  zone_id: string; ruleset_id: string; rule_id: string; ref: string; expression: string; hosts: string[]; verified_at: string;
}

/** Recorded on the publication job for UI, API and MCP. */
export interface TransportCompressionReport {
  state: TransportCompressionState;
  code: TransportCompressionCode;
  message: string;
  hosts?: string[];
  zone_id?: string;
  rule_ref?: string;
  next_step?: string | null;
  /** `approve_update`: one approval on the connection's Cloudflare card adds the permission. */
  action?: 'approve_update' | null;
  /**
   * Whether Cloudflare proxies the live website host, read from its address records once the rule was verified: the
   * rule acts on proxied traffic only. True with rule_verified, false with host_not_proxied, null with
   * proxy_unverified. Absent in every other report, in a domain preparation's (its host is not live yet, so its record is not read)
   * and in reports recorded before Core 0.3.174.
   */
  proxied?: boolean | null;
  /** With host_not_proxied: the host's address records as Cloudflare reports them. */
  records?: Array<{ type: string; content: string; proxied: boolean }>;
  /** With code provider_error: what Cloudflare answered (HTTP status, numeric error codes, operation), when it answered. */
  provider_error?: TransportProviderFailure;
  checked_at: string;
  /** Whether text on the Pages project's own pages.dev and version addresses is sent compressed, or why it is not. */
  pages_dev?: PagesDevCompression;
  /** What the home page answered once, right after the publication went live (observeTransportCompression). */
  observed?: TransportCompressionObservation;
  /** The heaviest other page of the publication, read in the same single check (at most one entry). */
  observed_pages?: TransportCompressionObservation[];
  /** One of the publication's own stylesheets or scripts, read in the same single check (at most one entry). */
  observed_assets?: TransportCompressionObservation[];
}

export type PagesDevCompression = 'compressed' | 'web_analytics' | 'project_unreadable';

export interface TransportCompressionObservation {
  checked_at: string;
  url: string;
  /**
   * The response's Content-Encoding (br, gzip, zstd …) as the check saw it, or null. Null alone does not mean the
   * address is sent uncompressed: Cloudflare answers a request from a Worker, where the check runs, without
   * compression, so only no_transform tells.
   */
  content_encoding: string | null;
  /**
   * Whether the response's Cache-Control carried no-transform, which stops Cloudflare from compressing it for
   * visitors. Absent in observations recorded before Core 0.3.134.
   */
  no_transform?: boolean;
  /** False when the address could not be read; content_encoding is then null and says nothing. */
  answered: boolean;
  /** Its size in the build output in bytes, when the build recorded it (pages and assets only). */
  size?: number;
  /** The answer's body in bytes, uncompressed and with gzip, measured in the same read (from Core 0.3.156). */
  body_bytes?: number;
  gzip_bytes?: number;
}

/**
 * About how many bytes a visitor downloads for an observed address: all of it while it carries no-transform, else its
 * gzip size, since the check's Worker never receives a compressed answer itself. Null when it was not measured.
 */
export function transferredBytes(entry: Pick<TransportCompressionObservation, 'answered' | 'no_transform' | 'body_bytes' | 'gzip_bytes'> | undefined): number | null {
  if (!entry?.answered) return null;
  return (entry.no_transform ? entry.body_bytes : entry.gzip_bytes) ?? null;
}

/** Counts a body and its gzip size while it streams, without holding it; null when it cannot be read to the end. */
async function measureBody(body: ReadableStream<Uint8Array> | null): Promise<{ body_bytes: number; gzip_bytes: number } | null> {
  if (!body) return null;
  let body_bytes = 0, gzip_bytes = 0;
  try {
    const counted = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) { body_bytes += chunk.byteLength; controller.enqueue(chunk); } }));
    const reader = counted.pipeThrough(new CompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
    for (;;) { const { value, done } = await reader.read(); if (done) return { body_bytes, gzip_bytes }; gzip_bytes += value.byteLength; }
  } catch { return null; }
}

/** What the observation reads besides the home page: paths of the publication's own website host. */
export interface CompressionTargets { page: { path: string; size?: number } | null; asset: { path: string; size?: number } | null }

type BuiltFile = { route: string; status: number; size?: number; redirect_target?: string };

/**
 * Picks what one observation reads besides the home page, from the build output's file list (the publication's
 * static checks: route, status, size). The page is the largest HTML page other than the home page; the asset is the
 * largest own stylesheet, else the largest own script. Without sizes the first in address order is taken, so the
 * choice is the same for the same build. Redirect copies, removed routes and `/.well-known/` files are skipped.
 */
export function compressionTargets(files: BuiltFile[]): CompressionTargets {
  const served = files.filter(file => file.status === 200 && !file.redirect_target && file.route.startsWith('/') && !file.route.startsWith('/.well-known/'));
  const heaviest = (list: BuiltFile[]) => list.length ? [...list].sort((a, b) => (b.size ?? -1) - (a.size ?? -1) || a.route.localeCompare(b.route))[0]! : null;
  const target = (file: BuiltFile | null) => file ? { path: file.route, ...(typeof file.size === 'number' ? { size: file.size } : {}) } : null;
  const extension = (route: string) => /\.([a-z0-9]+)$/i.exec(route.slice(route.lastIndexOf('/') + 1))?.[1]?.toLowerCase() ?? '';
  // An HTML file is served at its route without the extension (`about/index.html` at /about/, `about.html` at /about).
  const pages = served.filter(file => file.route !== '/' && extension(file.route) === '');
  const sheets = served.filter(file => extension(file.route) === 'css');
  const scripts = served.filter(file => ['js', 'mjs'].includes(extension(file.route)));
  return { page: target(heaviest(pages)), asset: target(heaviest(sheets) ?? heaviest(scripts)) };
}

/** What Cloudflare answered to a failed rule read or write: HTTP status, its numeric error codes and the operation. */
export interface TransportProviderFailure { status: number; codes: number[]; operation: string | null }

export type TransportRuleResult = { proof: TransportCompressionProof; reason: null } |
  { proof: null; reason: Exclude<TransportCompressionCode, 'rule_verified' | 'host_not_proxied' | 'proxy_unverified' | 'version_address' | 'fallback_host' | 'domain_not_active' | 'external_dns' | 'zone_unavailable' | 'dry_run' | 'rule_changed' | 'next_publication' | 'pages_dev' | 'pages_web_analytics' | 'pages_project_unreadable'> | 'rule_in_use'; provider?: TransportProviderFailure };

/**
 * The deterministic `ref` of a Site's rule. Site ids are unique only within an Organization, and one Cloudflare zone
 * can hold the hosts of several Organizations, so the ref covers both.
 */
export function transportRuleRef(orgId: string, siteId: string): string {
  return `${TRANSPORT_RULE_PREFIX}${createHash('sha256').update(`${orgId}\0${siteId}`).digest('hex').slice(0, 16)}`;
}

/** The Site-only ref Core 0.3.79 wrote. Another Organization's Site with the same id has the same one. */
export function legacyTransportRuleRef(siteId: string): string {
  return `${TRANSPORT_RULE_PREFIX}${createHash('sha256').update(siteId).digest('hex').slice(0, 16)}`;
}

/**
 * Errors a transport compression step must not turn into a report: the publication lost its lease (thrown by the
 * caller's `beforeWrite`), or a write left the Site's own rule. The publication handles them like any other step.
 */
const fatalErrors = new WeakSet<object>();
function isFatal(error: unknown): boolean {
  return (typeof error === 'object' && error !== null && fatalErrors.has(error)) ||
    (error instanceof ConnectionError && (error.code === 'publication_lease_lost' || error.code === 'transport_rule_write_mismatch'));
}

/** Sorted, unique, lowercase plain hostnames, or null when any is not one or is a pages.dev address. */
export function transportCompressionHosts(hosts: unknown): string[] | null {
  if (!Array.isArray(hosts) || !hosts.length) return null;
  const valid = hosts.every(host => typeof host === 'string' && host === host.toLowerCase() && isValidHostname(host) &&
    host !== 'pages.dev' && !host.endsWith('.pages.dev'));
  return valid ? [...new Set(hosts as string[])].sort() : null;
}

export function transportRuleExpression(hosts: string[]): string {
  return `(http.host in {${hosts.map(host => `"${host}"`).join(' ')}})`;
}

function ruleBody(ref: string, expression: string) {
  return { ref, description: TRANSPORT_RULE_DESCRIPTION, expression, action: 'set_config', action_parameters: { response_body_buffering: 'none' }, enabled: true };
}

const exact = (rule: any, ref: string, expression: string) => rule?.ref === ref && rule.expression === expression && rule.action === 'set_config' &&
  JSON.stringify(rule.action_parameters) === ACTION_PARAMETERS && rule.enabled === true && rule.description === TRANSPORT_RULE_DESCRIPTION;

/**
 * Another enabled rule in the phase that sets response body buffering to anything but `none`. Configuration Rules
 * apply in order, so such a rule before or after Typeroll's could change the result for the host; Typeroll refuses
 * instead of reasoning about it. A rule that also sets `none` agrees with Typeroll's and is left alone.
 */
const conflicting = (rules: any[], ref: string, except: ReadonlySet<unknown> = new Set()) => rules.some(rule => rule?.ref !== ref && rule?.enabled !== false &&
  !except.has(rule?.id) &&
  rule?.action_parameters && typeof rule.action_parameters === 'object' && Object.hasOwn(rule.action_parameters, 'response_body_buffering') &&
  rule.action_parameters.response_body_buffering !== 'none');

const denied = (error: unknown) => error instanceof ProviderError && (error.status === 401 || error.status === 403);

/** Cloudflare's own answer to a failed call, without its body (which can reflect the request). */
export function transportProviderFailure(error: unknown): TransportProviderFailure | undefined {
  if (!(error instanceof ProviderError)) return undefined;
  return { status: error.status, codes: error.codes.slice(0, 5), operation: error.operation };
}

/** "HTTP 400, Cloudflare error 20021" for a message; empty without a provider answer. */
export function describeProviderFailure(failure: TransportProviderFailure | undefined): string {
  if (!failure) return '';
  const codes = failure.codes.length ? `, Cloudflare error ${failure.codes.join(', ')}` : '';
  return `HTTP ${failure.status}${codes}${failure.operation ? ` (${failure.operation})` : ''}`;
}

/**
 * Create or update only the Site's own Configuration Rule for `hosts`, then read it back. Returns the proof, or a
 * reason code and no proof. Never touches another rule. Throws only a lost lease and a write outside the Site's rule.
 *
 * `previousHosts` is the host set the Site's last publication froze. A rule with the Site-only ref of Core 0.3.79
 * whose expression is exactly `hosts` or `previousHosts` is the Site's own: the rule under the current ref is written
 * first, then that one is deleted. Cloudflare refuses a PATCH that changes a rule's ref, so it is never moved in
 * place. Any other rule with the Site-only ref belongs to someone else.
 */
export async function ensureTransportCompressionRule(client: Provider, input: { zoneId: string; orgId: string; siteId: string; hosts: string[]; previousHosts?: string[] | null;
  /** Never move the Site's rule away from the hosts it covers now (`rule_in_use`): a domain preparation only adds one. */
  keepOtherHosts?: boolean }): Promise<TransportRuleResult> {
  const hosts = transportCompressionHosts(input.hosts);
  if (!hosts || !/^[a-zA-Z0-9]{1,64}$/.test(input.zoneId)) return { proof: null, reason: 'invalid_hosts' };
  const ref = transportRuleRef(input.orgId, input.siteId), expression = transportRuleExpression(hosts);
  const legacyRef = legacyTransportRuleRef(input.siteId), previous = transportCompressionHosts(input.previousHosts);
  const ownedExpressions = new Set([expression, ...(previous ? [transportRuleExpression(previous)] : [])]);
  const entrypoint = `/zones/${input.zoneId}/rulesets/phases/${TRANSPORT_PHASE}/entrypoint`;
  try {
    const current = await client(entrypoint, { missing: true });
    const rules: any[] = Array.isArray(current?.rules) ? current.rules : [];
    const owned = rules.filter(rule => rule?.ref === ref);
    if (owned.length > 1) return { proof: null, reason: 'duplicate_rule' };
    // The Site's own rules under its Core 0.3.79 ref, also when an earlier move wrote the current one but did not
    // get to delete them.
    const legacy = rules.filter(rule => rule?.ref === legacyRef && typeof rule.id === 'string' && typeof rule.expression === 'string' && ownedExpressions.has(rule.expression));
    const legacyIds = new Set(legacy.map(rule => rule.id));
    if (conflicting(rules, ref, legacyIds)) return { proof: null, reason: 'conflicting_rule' };
    if (input.keepOtherHosts && owned.length && !exact(owned[0], ref, expression)) return { proof: null, reason: 'rule_in_use' };
    const body = ruleBody(ref, expression);
    if (!current) {
      // Creating a ruleset fails if the phase entrypoint already exists, so a rule created meanwhile is never replaced.
      await client(`/zones/${input.zoneId}/rulesets`, { method: 'POST', body: { name: 'Typeroll configuration', kind: 'zone', phase: TRANSPORT_PHASE, rules: [body] } });
    } else if (!owned.length) {
      await client(`/zones/${input.zoneId}/rulesets/${current.id}/rules`, { method: 'POST', body });
    } else if (!exact(owned[0], ref, expression)) {
      await client(`/zones/${input.zoneId}/rulesets/${current.id}/rules/${owned[0].id}`, { method: 'PATCH', body });
    }
    // Only after the current rule exists, so the host is never without one. The legacy rule sets the same
    // buffering, so a delete that fails leaves the result unchanged and the next publication deletes it.
    for (const rule of legacy) await client(`/zones/${input.zoneId}/rulesets/${current.id}/rules/${rule.id}`, { method: 'DELETE', rule });
    const after = await client(entrypoint, { missing: true });
    const confirmed: any[] = Array.isArray(after?.rules) ? after.rules : [];
    const mine = confirmed.filter(rule => rule?.ref === ref);
    if (mine.length > 1) return { proof: null, reason: 'duplicate_rule' };
    if (conflicting(confirmed, ref)) return { proof: null, reason: 'conflicting_rule' };
    if (!after?.id || mine.length !== 1 || !mine[0].id || !exact(mine[0], ref, expression)) return { proof: null, reason: 'read_back_mismatch' };
    return { proof: { zone_id: input.zoneId, ruleset_id: String(after.id), rule_id: String(mine[0].id), ref, expression, hosts, verified_at: new Date().toISOString() }, reason: null };
  } catch (error) {
    if (isFatal(error)) throw error;
    if (denied(error)) return { proof: null, reason: 'permission_required' };
    const provider = transportProviderFailure(error);
    return { proof: null, reason: 'provider_error', ...(provider ? { provider } : {}) };
  }
}

/**
 * Only writes of the Site's own rule in this zone pass, each journaled under the job before it is submitted, after
 * the caller confirmed it still owns the publication.
 */
export function journaledTransportProvider(provider: Provider, input: { jobPath: string; zoneId: string; orgId: string; siteId: string; publicationHost: string; previousHosts?: string[] | null; beforeWrite?: () => Promise<void> }): Provider {
  const base = `/zones/${input.zoneId}/rulesets`, ref = transportRuleRef(input.orgId, input.siteId), legacyRef = legacyTransportRuleRef(input.siteId);
  const previous = transportCompressionHosts(input.previousHosts);
  const ownedExpressions = new Set([transportRuleExpression([input.publicationHost]), ...(previous ? [transportRuleExpression(previous)] : [])]);
  const ruleRoute = new RegExp(`^${base}/[a-zA-Z0-9_-]+/rules/([a-zA-Z0-9_-]+)$`);
  return async (route, options) => {
    if (!options?.method) return provider(route, options);
    const body = options.method === 'DELETE' ? options.rule as any : options.body as any, rule = body?.rules?.length === 1 ? body.rules[0] : body;
    // A delete names the rule it removes: only the Site's Core 0.3.79 rule for its own hosts, by its id.
    const deletes = options.method === 'DELETE' && options.body === undefined && rule?.ref === legacyRef && typeof rule.expression === 'string' && ownedExpressions.has(rule.expression) &&
      ruleRoute.exec(route)?.[1] === rule.id;
    const allowed = deletes || (((options.method === 'POST' && (route === base || new RegExp(`^${base}/[a-zA-Z0-9_-]+/rules$`).test(route))) ||
      (options.method === 'PATCH' && ruleRoute.test(route))) && rule?.ref === ref);
    if (!allowed) throw new ConnectionError('The configuration rule write is outside this publication.', 409, 'transport_rule_write_mismatch');
    try { await input.beforeWrite?.(); }
    catch (error) { if (typeof error === 'object' && error !== null) fatalErrors.add(error); throw error; }
    const operation = { method: options.method, route, rule };
    const key = `${input.jobPath}/transport_compression_writes/${createHash('sha256').update(JSON.stringify(operation)).digest('hex').slice(0, 16)}`;
    const intent = { hostname: input.publicationHost, zone_id: input.zoneId, ...operation, state: 'prepared' };
    const store = getStore();
    await store.createDocIfMissing(key, intent);
    const result = await provider(route, deletes ? { method: 'DELETE' } : options);
    await store.updateDoc(key, { ...intent, state: 'submitted' });
    return result;
  };
}

export interface TransportCompressionContext {
  orgId: string; siteId: string; groupId: string;
  versionId: string;
  /** The website host this publication serves. */
  host: string;
  /** The Site's generated fallback address. */
  fallbackHost: string;
  /** The website host serving traffic now, before this publication. */
  activeHost: string | null;
  /** A domain preparation or a pending domain switch: the host is not live yet. With automatic DNS the rule is ensured ahead of the switch. */
  preparingDomain: boolean;
  /** The hosts the Site's previous publication froze in `transport_compression`, if any. */
  previousHosts?: string[] | null;
  dnsMode: 'automatic' | 'external';
  dryRun: boolean;
  /** What pagesDevCompression found; absent in a dry run. */
  pagesDev?: PagesDevCompression;
  jobPath: string;
  beforeWrite?: () => Promise<void>;
}

const now = () => new Date().toISOString();

/**
 * Whether text on a Pages project's own addresses may be sent without `no-transform`. A project that does not exist
 * yet is created by this publication, without Web Analytics. Reads the project once; never throws.
 */
export async function pagesDevCompression(connect: () => Promise<Provider>, accountId: string, project: string): Promise<PagesDevCompression> {
  try {
    const found = await (await connect())(`/accounts/${accountId}/pages/projects/${project}`, { missing: true });
    return found?.build_config?.web_analytics_tag || found?.build_config?.web_analytics_token ? 'web_analytics' : 'compressed';
  } catch (error) { logSkipped('transport-compression/pagesDevCompression/project', error); return 'project_unreadable'; }
}

/** The line in a publication's `warnings` when only a missing permission keeps its HTML uncompressed; null otherwise. */
export function compressionPermissionWarning(report: TransportCompressionReport): string | null {
  if (report.state !== 'permission_required') return null;
  return `HTML on ${report.hosts?.join(', ') ?? 'the website host'} is sent uncompressed, often four to five times larger, because the Cloudflare connection lacks the Config Settings permission.${report.next_step ? ` ${report.next_step}` : ''} The next publication then sends it compressed.`;
}

/**
 * Decide whether this publication may send compressed HTML on its website host, and ensure the rule when it may.
 * `frozen` is set only with a verified rule. Never throws.
 */
export async function prepareTransportCompression(ctx: TransportCompressionContext): Promise<{ frozen: FrozenTransportCompression | null; report: TransportCompressionReport }> {
  const report = (state: TransportCompressionState, code: TransportCompressionCode, message: string, extra: Partial<TransportCompressionReport> = {}) =>
    ({ frozen: null, report: { state, code, message, checked_at: now(), ...extra } });
  const keeps = 'HTML keeps no-transform and is sent uncompressed.';
  // The website host, or a Version's address, is one of the Pages project's own addresses.
  if (ctx.host.endsWith('.pages.dev')) {
    if (ctx.dryRun) return report('not_applicable', 'dry_run', 'A dry run does not read the Pages project.');
    if (ctx.pagesDev === 'compressed') return report('enabled', 'pages_dev', `${ctx.host} is in Cloudflare's own zone, where no zone feature changes HTML, so it is sent compressed.`, { hosts: [ctx.host] });
    if (ctx.pagesDev === 'web_analytics') return report('unavailable', 'pages_web_analytics', `Web Analytics is turned on for the Cloudflare Pages project, which adds a script to its HTML. ${keeps}`,
      { hosts: [ctx.host], next_step: 'Turn off Web Analytics for the project in Cloudflare → Workers & Pages → the project → Metrics, then publish again.' });
    return report('unavailable', 'pages_project_unreadable', `Typeroll could not read the Cloudflare Pages project to see whether Web Analytics changes its HTML. ${keeps}`, { hosts: [ctx.host], next_step: 'Publish again; the next publication checks it again.' });
  }
  if (ctx.versionId !== 'main') return report('not_applicable', 'version_address', `A Version address is not the live website host. ${keeps}`);
  if (!transportCompressionHosts([ctx.host])) return report('not_applicable', 'fallback_host', `${ctx.host} is not a host in a zone Typeroll manages. ${keeps}`);
  // The Site's temporary address (its label under the Hosting Group's site address base) is live while the Site has
  // no website host of its own, and its zone is the Organization's, so it gets the same rule as a custom host.
  const live = ctx.host === ctx.fallbackHost ? ctx.activeHost === null || ctx.activeHost === ctx.host : ctx.activeHost === ctx.host;
  // A domain preparation verifies the rule for its future website host before the build when Typeroll manages its DNS,
  // so the switched publication drops no-transform exactly as for an active host. The rule names only that host
  // (`http.host in {"<host>"}`) and acts only on traffic Cloudflare proxies; a host that is not proxied yet, or not at all
  // after a rolled-back switch restored its DNS-only records, is unaffected, so a rollback never needs it removed.
  // External DNS, a host Cloudflare proxies elsewhere now, or a rule that still serves the live host waits for the
  // switch: the switch then ensures the rule when it makes the host live (switchedHostCompression).
  const ahead = ctx.preparingDomain && ctx.dnsMode === 'automatic' && ctx.host !== ctx.fallbackHost;
  if ((ctx.preparingDomain && !ahead) || (!ctx.preparingDomain && !live)) return report('not_applicable', 'domain_not_active', `${ctx.host} is not the active website host yet. ${keeps}`);
  if (ctx.dnsMode === 'external') return report('not_applicable', 'external_dns', `DNS of ${ctx.host} is managed outside Typeroll, so Typeroll can neither see nor stop Cloudflare or proxy features there that change HTML. ${keeps}`);
  if (ctx.dryRun) return report('not_applicable', 'dry_run', 'A dry run changes no Cloudflare rule.');
  const hosts = [ctx.host];
  try {
    const { approvedOnCard, cloudflareCapabilityAccess, cloudflarePermissionReport } = await import('./cloudflare-capabilities');
    const nextStep = async (groupId: string): Promise<Pick<TransportCompressionReport, 'next_step' | 'action'>> => {
      try {
        const permissions = await cloudflarePermissionReport(ctx.orgId, groupId);
        const capability = permissions.capabilities.find(item => item.capability === 'transport_compression');
        return { next_step: capability?.next_step ?? null, action: capability && approvedOnCard(permissions, capability) ? 'approve_update' : null };
      } catch (error) { logSkipped('transport-compression/nextStep/find', error); return { next_step: null, action: null }; }
    };
    // No connection that could hold the zone has the permission: decide without calling Cloudflare.
    const groups = [...new Set(['default', ctx.groupId])];
    const access = await Promise.all(groups.map(id => cloudflareCapabilityAccess(ctx.orgId, id, 'transport_compression')));
    if (access.every(value => value === 'missing')) {
      return report('permission_required', 'permission_required', `The connected Cloudflare authorization lacks Config Settings (config-settings.read, config-settings.write). ${keeps}`,
        { hosts, rule_ref: transportRuleRef(ctx.orgId, ctx.siteId), ...await nextStep(ctx.groupId) });
    }
    const { hostingDns } = await import('./hosting-dns');
    const { findZone } = await import('./domain-provider');
    let dns: Awaited<ReturnType<typeof hostingDns>>;
    try { dns = await hostingDns(ctx.orgId, ctx.groupId, ctx.host); }
    catch (error) {
      if (error instanceof ConnectionError && error.code === 'domain_zone_required') return report('not_applicable', 'zone_unavailable', `${ctx.host} is not in an active Cloudflare zone that Typeroll can manage. ${keeps}`, { hosts });
      if (denied(error)) return report('permission_required', 'permission_required', `The connected Cloudflare authorization cannot read the zone of ${ctx.host}. ${keeps}`, { hosts });
      throw error;
    }
    const zone = await findZone(dns.provider, dns.accountId, ctx.host);
    if (!zone || zone.status !== 'active') return report('not_applicable', 'zone_unavailable', `${ctx.host} is not in an active Cloudflare zone that Typeroll can manage. ${keeps}`, { hosts });
    const ref = transportRuleRef(ctx.orgId, ctx.siteId);
    const permissionMessage = `The connected Cloudflare authorization for ${zone.name} lacks Config Settings (config-settings.read, config-settings.write). ${keeps}`;
    if (await cloudflareCapabilityAccess(ctx.orgId, dns.groupId, 'transport_compression') === 'missing') {
      return report('permission_required', 'permission_required', permissionMessage, { hosts, zone_id: zone.id, rule_ref: ref, ...await nextStep(dns.groupId) });
    }
    if (ahead) {
      // Only while no other origin is proxied on the host: the rule must not change a site Cloudflare serves there now.
      const records = await dns.provider(`/zones/${zone.id}/dns_records?name=${encodeURIComponent(ctx.host)}&per_page=100`);
      const proxiedElsewhere = !Array.isArray(records) || records.some((record: any) => ['A', 'AAAA', 'CNAME'].includes(record?.type) && record.proxied === true &&
        !(record.type === 'CNAME' && /\.pages\.dev\.?$/i.test(String(record.content))));
      if (proxiedElsewhere) return report('not_applicable', 'domain_not_active', `${ctx.host} is not the active website host yet and Cloudflare proxies it to another origin now, so Typeroll's Configuration Rule waits for the switch. ${keeps}`, { hosts, zone_id: zone.id });
    }
    const previousHosts = ahead ? null : ctx.previousHosts;
    const writer = journaledTransportProvider(dns.provider, { jobPath: ctx.jobPath, zoneId: zone.id, orgId: ctx.orgId, siteId: ctx.siteId, publicationHost: ctx.host, previousHosts, beforeWrite: ctx.beforeWrite });
    const result = await ensureTransportCompressionRule(writer, { zoneId: zone.id, orgId: ctx.orgId, siteId: ctx.siteId, hosts, previousHosts, keepOtherHosts: ahead });
    if (result.reason === 'rule_in_use') {
      return report('not_applicable', 'domain_not_active', `${ctx.host} is not the active website host yet and Typeroll's Configuration Rule ${ref} in ${zone.name} still serves the live host, so it moves when the switch makes ${ctx.host} live. ${keeps}`, { hosts, zone_id: zone.id, rule_ref: ref });
    }
    if (result.proof) {
      const frozen = { hosts: result.proof.hosts, zone_id: zone.id, rule_ref: ref };
      const verified = { state: 'enabled' as const, hosts: result.proof.hosts, zone_id: zone.id, rule_ref: ref, checked_at: result.proof.verified_at };
      const stops = `Typeroll's Configuration Rule ${ref} in ${zone.name} stops Cloudflare from changing HTML on ${result.proof.hosts.join(', ')}`;
      // A domain preparation's host is not live yet, so its record is not read: the report has no `proxied`. The first
      // publication after the switch reads it.
      if (ahead) return { frozen, report: { ...verified, code: 'rule_verified', message: `${stops}, so it is sent compressed.` } };
      // The rule acts on proxied traffic only, so it is verified for a live host only with a proxied record. A DNS-only
      // or unreadable record changes what is reported, never what is published: no zone feature changes HTML on a host
      // Cloudflare does not proxy, and the rule is in place for when it is proxied, so no-transform is dropped either way.
      const { describeAddressRecords, websiteRecordProxyStep, websiteRecordState } = await import('./domain-provider');
      const proxy = await websiteRecordState(dns.provider, zone, ctx.host).catch(error => { logSkipped('transport-compression/prepareTransportCompression/websiteRecordState', error); return null; });
      if (proxy?.proxied === true) return { frozen, report: { ...verified, code: 'rule_verified', proxied: true, message: `${stops}, so it is sent compressed.` } };
      if (proxy?.dnsOnly) {
        return { frozen, report: { ...verified, code: 'host_not_proxied', proxied: false, records: proxy.records, next_step: websiteRecordProxyStep(ctx.host, zone.name),
          message: `Typeroll's Configuration Rule ${ref} is in place in ${zone.name}, but it does not act on ${ctx.host} now: the website record is DNS only (${describeAddressRecords(proxy.records)}), and Cloudflare applies zone rules to proxied traffic only. Zone features that change HTML do not act on a DNS-only host either, so this publication drops no-transform; the check after publishing records whether its pages came compressed.` } };
      }
      return { frozen, report: { ...verified, code: 'proxy_unverified', proxied: null,
        message: `${stops} once Cloudflare proxies it, and this publication drops no-transform. Typeroll could not confirm that the website record of ${ctx.host} is proxied (${proxy ? 'the zone has no address record for that name' : 'its DNS records could not be read'}); the rule acts on proxied traffic only.` } };
    }
    if (result.reason === 'permission_required') return report('permission_required', 'permission_required', permissionMessage, { hosts, zone_id: zone.id, rule_ref: ref, ...await nextStep(dns.groupId) });
    const messages: Record<string, string> = {
      duplicate_rule: `${zone.name} has more than one Configuration Rule ${ref}. Delete the extra copy in Cloudflare → Rules → Configuration Rules.`,
      conflicting_rule: `Another Configuration Rule in ${zone.name} sets response body buffering. Typeroll does not override it.`,
      read_back_mismatch: `Cloudflare did not return Typeroll's Configuration Rule ${ref} exactly as written.`,
      invalid_hosts: `${ctx.host} cannot be used in a Configuration Rule.`,
      provider_error: result.provider
        ? `Cloudflare refused Typeroll's change to its Configuration Rule ${ref} in ${zone.name} (${describeProviderFailure(result.provider)}).`
        : `Cloudflare did not answer while Typeroll checked its Configuration Rule in ${zone.name}.`,
    };
    if (result.reason === 'provider_error') {
      console.warn(JSON.stringify({ event: 'transport_compression_rule_failed', org_id: ctx.orgId, site_id: ctx.siteId, zone_id: zone.id, rule_ref: ref,
        ...(result.provider ? { status: result.provider.status, codes: result.provider.codes, operation: result.provider.operation } : {}) }));
    }
    return report('unavailable', result.reason, `${messages[result.reason] ?? messages.provider_error} ${keeps}`,
      { hosts, zone_id: zone.id, rule_ref: ref, ...(result.provider ? { provider_error: result.provider } : {}) });
  } catch (error) {
    if (isFatal(error)) throw error;
    const provider = transportProviderFailure(error);
    console.warn(JSON.stringify({ event: 'transport_compression_unavailable', org_id: ctx.orgId, site_id: ctx.siteId, code: error instanceof ConnectionError ? error.code : 'provider_error',
      ...(provider ? { status: provider.status, codes: provider.codes, operation: provider.operation } : {}) }));
    return report('unavailable', 'provider_error', `Typeroll could not check its Configuration Rule for ${ctx.host}${provider ? ` (${describeProviderFailure(provider)})` : ''}. ${keeps}`,
      { hosts, ...(provider ? { provider_error: provider } : {}) });
  }
}

/**
 * The report of a domain switch once it made its website host live, from prepareTransportCompression run for that
 * host. The switch republished a snapshot frozen while the host was not live, so its `_headers` keep no-transform
 * (`frozenHosts` does not list the host): a verified rule then takes effect with the next publication, and the report
 * says so instead of `enabled`. Every other result, a permission problem included, is recorded as it is.
 */
export function switchedHostCompression(report: TransportCompressionReport, frozenHosts: unknown, host: string): TransportCompressionReport {
  if (report.state !== 'enabled' || transportCompressionHosts(frozenHosts)?.includes(host)) return report;
  return { ...report, state: 'not_applicable', code: 'next_publication',
    message: `Typeroll's Configuration Rule ${report.rule_ref} now lets Cloudflare compress HTML on ${(report.hosts ?? [host]).join(', ')}. This publication was built before ${host} went live, so it keeps no-transform and its HTML is sent uncompressed until the site is published again; that publication sends it compressed.` };
}

/**
 * Read the rule a publication verified once more, right before its deployment replaces the live site. A rule that no
 * longer reads back exactly returns a `degraded` report to record on the job; the publication continues either way,
 * because its headers were frozen with the earlier proof. Returns null when the rule still matches, the report was not
 * `enabled`, or Cloudflare could not answer. Throws only a lost lease.
 */
export async function recheckTransportCompression(input: { orgId: string; groupId: string; report: TransportCompressionReport | null | undefined }): Promise<TransportCompressionReport | null> {
  const report = input.report;
  if (report?.state !== 'enabled') return null;
  const hosts = transportCompressionHosts(report.hosts), zoneId = report.zone_id, ref = report.rule_ref;
  if (!hosts || !zoneId || !/^[a-zA-Z0-9]{1,64}$/.test(zoneId) || !ref) return null;
  const expression = transportRuleExpression(hosts);
  let rules: any[];
  try {
    const { hostingDns } = await import('./hosting-dns');
    const dns = await hostingDns(input.orgId, input.groupId, hosts[0]!);
    const current = await dns.provider(`/zones/${zoneId}/rulesets/phases/${TRANSPORT_PHASE}/entrypoint`, { missing: true });
    rules = Array.isArray(current?.rules) ? current.rules : [];
  } catch (error) {
    if (isFatal(error)) throw error;
    console.warn(JSON.stringify({ event: 'transport_compression_recheck_unavailable', org_id: input.orgId, zone_id: zoneId, code: error instanceof ConnectionError ? error.code : 'provider_error' }));
    return null;
  }
  const mine = rules.filter(rule => rule?.ref === ref);
  if (mine.length === 1 && exact(mine[0], ref, expression) && !conflicting(rules, ref)) return null;
  // What the earlier report said about the host's record belongs to that code, not to this one.
  const { proxied: _proxied, records: _records, next_step: _nextStep, ...kept } = report;
  return { ...kept, state: 'degraded', code: 'rule_changed', checked_at: now(),
    message: `Typeroll's Configuration Rule ${ref} changed in Cloudflare after this publication verified it, so Cloudflare may change HTML on ${hosts.join(', ')}. ` +
      'This publication was not stopped. The next publication checks the rule again and keeps no-transform unless it is verified.' };
}

/**
 * Read the home page once, as a browser would ask for it, and record whether it came compressed. Runs once per
 * publication, after the deployment is live; it never fails or delays the publication. A publication without a
 * verified rule is expected to be uncompressed: the observation confirms what its report says.
 */
export async function observeTransportCompression(host: string, options: { fetchImpl?: typeof fetch; validate?: (url: URL) => Promise<unknown>; path?: string; size?: number } = {}): Promise<TransportCompressionObservation> {
  const url = `https://${host}${options.path ?? '/'}`;
  const size = typeof options.size === 'number' ? { size: options.size } : {};
  const { publicationResponse } = await import('../deploy/public-response');
  const { createSafeFetch } = await import('../net/safe-fetch');
  try {
    const handle = await publicationResponse(new URL(url), {
      method: 'GET', headers: { 'Accept-Encoding': 'br, gzip', 'Cache-Control': 'no-cache', 'User-Agent': 'Typeroll-Publication-Check/1.0' },
      signal: AbortSignal.timeout(10_000),
    }, { fetchImpl: options.fetchImpl ?? createSafeFetch({ label: 'Compression check', maxRedirects: 0, timeoutMs: 10_000, maxBytes: 8 * 1024 * 1024 }),
      ...(options.validate ? { validate: options.validate } : {}) } as Parameters<typeof publicationResponse>[2]);
    try {
      const encoding = handle.response.headers.get('content-encoding')?.trim().toLowerCase() || null;
      const noTransform = /(?:^|,)\s*no-transform\s*(?:,|$)/i.test(handle.response.headers.get('cache-control') ?? '');
      const answered = handle.response.status === 200;
      return { checked_at: now(), url, content_encoding: encoding && encoding !== 'identity' ? encoding.slice(0, 32) : null, no_transform: noTransform,
        answered, ...size, ...(answered ? await measureBody(handle.response.body) : null) };
    } finally { await handle.close(); }
  } catch { return { checked_at: now(), url, content_encoding: null, answered: false, ...size }; }
}

/**
 * The targets of a publication's build output, read from its static checks in the organization's build storage.
 * Null (home page only) when the publication has no such list or it cannot be read; never throws but a lost lease.
 */
export async function publicationCompressionTargets(orgId: string, staticChecksKey: string | null | undefined): Promise<CompressionTargets | null> {
  if (!staticChecksKey) return null;
  try {
    const { buildStorage } = await import('../builds/storage');
    const files = await buildStorage(orgId, async storage => JSON.parse((await storage.read(staticChecksKey, 32 * 1024 * 1024)).toString('utf8')) as unknown);
    return Array.isArray(files) ? compressionTargets(files.filter((file): file is BuiltFile => typeof file?.route === 'string' && typeof file?.status === 'number')) : null;
  } catch (error) {
    if (isFatal(error)) throw error;
    return null;
  }
}

/**
 * The one observation of a publication: the home page and, when the build output has them, its heaviest other page
 * and one own stylesheet or script. Each address is read once, as observeTransportCompression reads the home page.
 */
export async function observePublicationCompression(host: string, targets: CompressionTargets | null, options: { fetchImpl?: typeof fetch; validate?: (url: URL) => Promise<unknown> } = {}) {
  const read = (target: { path: string; size?: number } | null | undefined) => target ? observeTransportCompression(host, { ...options, path: target.path, size: target.size }) : null;
  const [observed, page, asset] = await Promise.all([observeTransportCompression(host, options), read(targets?.page), read(targets?.asset)]);
  return { observed, ...(page ? { observed_pages: [page] } : {}), ...(asset ? { observed_assets: [asset] } : {}) };
}

/**
 * Every answered observation of a report that Cloudflare is kept from compressing for visitors, home page first:
 * it came with no-transform and without Content-Encoding. An observation without no_transform (recorded before
 * Core 0.3.134, when the check judged by Content-Encoding alone, which a Worker never sees) proves nothing.
 */
export function uncompressedObservations(report: Pick<TransportCompressionReport, 'observed' | 'observed_pages' | 'observed_assets'>): Array<{ kind: 'home' | 'page' | 'stylesheet' | 'script' | 'file'; url: string }> {
  const kind = (url: string, asset: boolean) => !asset ? 'page' as const : /\.css(?:$|\?)/i.test(url) ? 'stylesheet' as const : /\.m?js(?:$|\?)/i.test(url) ? 'script' as const : 'file' as const;
  const plain = (entry: TransportCompressionObservation | undefined) => entry?.answered === true && !entry.content_encoding && entry.no_transform === true;
  return [
    ...(plain(report.observed) ? [{ kind: 'home' as const, url: report.observed!.url }] : []),
    ...(report.observed_pages ?? []).filter(plain).map(entry => ({ kind: kind(entry.url, false), url: entry.url })),
    ...(report.observed_assets ?? []).filter(plain).map(entry => ({ kind: kind(entry.url, true), url: entry.url })),
  ];
}

/** "the home page", "the page /about/", "the stylesheet /_astro/site.css" … joined into one phrase. */
export function describeObservations(list: Array<{ kind: string; url: string }>): string {
  const names = list.map(entry => entry.kind === 'home' ? 'the home page' : `the ${entry.kind} ${(() => { try { return new URL(entry.url).pathname; } catch { return entry.url; } })()}`);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? '';
}

/**
 * The publication's report with the observation added, and a clear message when a verified rule did not compress
 * the home page, the other page or the asset. `observed` may be the home page alone (older callers) or the result
 * of observePublicationCompression.
 */
export function withCompressionObservation(report: TransportCompressionReport,
  observation: TransportCompressionObservation | Pick<TransportCompressionReport, 'observed' | 'observed_pages' | 'observed_assets'>): TransportCompressionReport {
  const added = 'url' in observation ? { observed: observation as TransportCompressionObservation } : observation;
  const next = { ...report, ...added };
  const plain = report.state === 'enabled' ? uncompressedObservations(next) : [];
  if (!plain.length) return next;
  const which = describeObservations(plain);
  return { ...next, message: `${report.message} ${which[0]!.toUpperCase()}${which.slice(1)} still came with no-transform when ${plain.length > 1 ? 'they were' : 'it was'} read after publishing, so Cloudflare does not compress ${plain.length > 1 ? 'them' : 'it'}. ` +
    'Check Cloudflare → Speed → Optimization → Content Optimization (compression) and any Compression Rule for this host.' };
}
