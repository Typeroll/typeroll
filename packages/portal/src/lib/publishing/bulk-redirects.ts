import { fallBack } from '../runtime/error-log';
import { publicationAddressLabel, SITE_PREVIEW_TARGET } from './site-preview';
// Exact redirect overflow stays static. Two account-wide lists stage immutable
// contents, then one owned rule switches them. Build engines never receive
// credentials for either operation.
import { randomUUID } from 'node:crypto';
import { pagesBulkRedirects, pagesRedirectsFile, paths, type PagesPathRedirect } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError, connectionPath } from './connections';
import { cloudflarePermissionReport } from './cloudflare-capabilities';
import { digest, ProviderError, type ProviderClient } from './providers.mjs';
import { findPublishingZone } from './domain-provider';
import { getOrganizationDomains, siteDomainConfigPath, siteDomainHosts, type DomainConfiguration } from './domain-config';
import { generatedCloudflareNames } from './cloudflare-account-claims';
import { mapPublicationParts } from './parallel';
import { retainedServingHolds } from '../site-transfer/forwarding';
import { createSafeFetch } from '../net/safe-fetch';

const PHASE = 'http_request_redirect';
type Slot = 'a' | 'b';
interface Item { comment: string; redirect: { source_url: string; target_url: string; status_code: number; include_subdomains: false; subpath_matching: false; preserve_path_suffix: false; preserve_query_string: false } }
/** `format: 2` stages own items by Site and Version and drops the listed stale
 * `owner host` pairs. A pending operation without it was written by an older
 * coordinator and is reconstructed with that coordinator's per-host ownership.
 */
interface Pending { job: string; publication: string; base: Slot | null; slot: Slot; hash: string; operation?: string; prepared?: boolean; format?: 2; prune?: string[] }
/**
 * The list and rule that serve the account's overflow, as the last settled
 * publication (or prune) read them back. Staging a rewrite clears it, so a
 * redirect receipt verified against an earlier list is never reused after one.
 */
export interface ActiveListState { id: string; list_id: string; list: string; modified_on: string | null; hash: string; rule_id: string | null; rule_version: string | null; recorded_at: number }
interface State { lease: string | null; until: number; pending?: Pending | null; owners?: Record<string, string>; active_state?: ActiveListState | null }
export interface BulkRedirectContext { org: string; account: string; site: string; version: string; host: string; publication: string; job: string }
/** A rollback journal entry names the host it was served on; older journals omit it. */
export type JournalRedirect = PagesPathRedirect & { host?: string };
const statePath = (org: string, account: string) => `organizations/${org}/publishing/bulk_redirects_${account}`;
const identity = (ctx: BulkRedirectContext) => `typeroll_redirects_${digest(ctx.org).slice(0, 16)}`;
const description = (ctx: BulkRedirectContext) => `Typeroll static redirect overflow: ${ctx.org}`;
// Items belong to a Site's Version, not to the host they were published on: a
// publication replaces all of its owner's items, so a host the Version moved
// away from keeps no stale sources. The label on an item still covers its host
// too, because that is the only label an older coordinator recognizes: after a
// Core rollback it must find its items, not stop on duplicate sources. An
// item's own source host recomputes the label, so ownership spans hosts here.
const ownerKey = (org: string, site: string, version: string) => `typeroll:${digest(JSON.stringify([org, site, version])).slice(0, 32)}`;
const legacyOwnerKey = (org: string, site: string, version: string, host: string) => `typeroll:${digest(JSON.stringify([org, site, version, host])).slice(0, 32)}`;
const owner = (ctx: BulkRedirectContext) => ownerKey(ctx.org, ctx.site, ctx.version);
const commentOwner = (item: Item) => item.comment.slice(0, item.comment.lastIndexOf(':'));
const sourceHost = (item: Item) => item.redirect.source_url.split('/')[0]!.toLowerCase();
const owned = (ctx: BulkRedirectContext, item: Item) => {
  const key = commentOwner(item);
  return key === owner(ctx) || key === legacyOwnerKey(ctx.org, ctx.site, ctx.version, sourceHost(item));
};
/** The ownership an older coordinator used when it staged a pending operation. */
const legacyOwned = (ctx: BulkRedirectContext, item: Item) => commentOwner(item) === legacyOwnerKey(ctx.org, ctx.site, ctx.version, ctx.host);
const pruneKey = (item: Item) => `${commentOwner(item)} ${sourceHost(item)}`;
const publicationSuffix = (publication: string) => `:${digest(publication).slice(0, 16)}`;
const hashItems = (items: Item[]) => digest(JSON.stringify([...items].sort((a, b) => a.redirect.source_url.localeCompare(b.redirect.source_url))));
const sameMappings = (left: Item[], right: Item[]) => {
  const mappings = (items: Item[]) => JSON.stringify(items.map(item => item.redirect).sort((a, b) => a.source_url.localeCompare(b.source_url)));
  return mappings(left) === mappings(right);
};

/** Cloudflare decodes unreserved source bytes and Unicode in API responses.
 * Keep reserved delimiters encoded: /encoded%2Fpath is not /encoded/path.
 */
function canonicalSourcePath(path: string): string {
  return path.replace(/%([a-f0-9]{2})/gi, (_encoded, hex: string) => {
    const character = String.fromCharCode(parseInt(hex, 16));
    return /^[a-z0-9._~-]$/i.test(character) ? character : '%' + hex.toUpperCase();
  });
}

export interface BulkPlanReference { chunks: number; digest: string; count: number }
export async function saveBulkPlan(job: string, rules: PagesPathRedirect[]): Promise<BulkPlanReference> {
  const text = JSON.stringify(rules), chunks = Math.ceil(text.length / 120000);
  for (let index = 0; index < chunks; index++) await getStore().setDoc(`${job}/bulk_redirect_plan/${index}`, { data: text.slice(index * 120000, (index + 1) * 120000) });
  return { chunks, digest: digest(text), count: rules.length };
}
export async function readBulkPlan(job: string, reference?: BulkPlanReference): Promise<PagesPathRedirect[]> {
  if (!reference) return [];
  if (!Number.isInteger(reference.chunks) || reference.chunks < 1 || reference.chunks > 200) throw new Error('Invalid frozen Bulk Redirect plan');
  // The trusted reference already identifies these exact bytes. Keep writing
  // the existing chunk format so an older coordinator can resume this job.
  if (reference.chunks === 1 && reference.count === 0 && reference.digest === digest('[]')) return [];
  const parts = await mapPublicationParts(Array.from({ length: reference.chunks }, (_, index) => index), async index => {
    const part = await getStore().getDoc<{ data: string }>(`${job}/bulk_redirect_plan/${index}`);
    if (typeof part?.data !== 'string') throw new Error('Missing frozen Bulk Redirect plan');
    return part.data;
  });
  const text = parts.join('');
  if (digest(text) !== reference.digest) throw new Error('Frozen Bulk Redirect plan integrity mismatch');
  const rules = JSON.parse(text);
  if (!Array.isArray(rules) || rules.length !== reference.count) throw new Error('Invalid frozen Bulk Redirect count');
  return rules;
}

/**
 * A rule with its own `host` (a forwarded media address on a media host, see
 * lib/media/forwarding.ts) is staged on that host; every other rule on the
 * publication's website host. Ownership stays the Site's Version either way.
 */
export function bulkRedirectItems(ctx: BulkRedirectContext, rules: JournalRedirect[]): Item[] {
  if (!rules.length) return [];
  if (rules.some(rule => rule.host && rule.host !== ctx.host)) {
    const hosts = [...new Set(rules.map(rule => rule.host ?? ctx.host))];
    return hosts.flatMap(host => bulkRedirectItems({ ...ctx, host }, rules.filter(rule => (rule.host ?? ctx.host) === host)
      .map(({ from_path, to_path, status_code }) => ({ from_path, to_path, status_code }))));
  }
  if (!/^[a-z0-9.-]+$/.test(ctx.host) || ctx.host.endsWith('.pages.dev')) throw new ConnectionError('Bulk Redirects require a proxied website hostname in the connected hosting account.', 409, 'bulk_redirect_hostname_required');
  for (const rule of rules) {
    try {
      if (decodeURIComponent(new URL(rule.from_path, `https://${ctx.host}`).pathname) !== decodeURIComponent(rule.from_path)) throw new Error('normalized path differs');
    } catch { throw new ConnectionError('An overflow source contains an invalid encoding or dot segment. Correct that source without broadening its redirect coverage.', 409, 'bulk_redirect_source_invalid'); }
  }
  return rules.map(rule => ({ comment: `${legacyOwnerKey(ctx.org, ctx.site, ctx.version, ctx.host)}${publicationSuffix(ctx.publication)}`, redirect: {
    source_url: ctx.host + canonicalSourcePath(new URL(rule.from_path, `https://${ctx.host}`).pathname),
    target_url: new URL(rule.to_path, `https://${ctx.host}`).href, status_code: rule.status_code,
    include_subdomains: false, subpath_matching: false, preserve_path_suffix: false, preserve_query_string: false,
  } }));
}

/** A rollback restores each source on the host it was journaled from. */
function journalItems(ctx: BulkRedirectContext, rules: JournalRedirect[]): Item[] {
  const hosts = [...new Set(rules.map(rule => rule.host ?? ctx.host))];
  return hosts.flatMap(host => bulkRedirectItems({ ...ctx, host }, rules.filter(rule => (rule.host ?? ctx.host) === host)
    .map(({ from_path, to_path, status_code }) => ({ from_path, to_path, status_code }))));
}

/**
 * Whether an item of another owner is still backed by the Organization: its
 * Site exists and is not being deleted, its Version exists, and that Site still
 * holds the source host in its domain settings or as its generated address.
 * Archived Sites keep their items: archiving is reversible and their generated
 * address keeps serving the last publication. A Site transferred to another
 * Organization keeps its items while the source deployment still serves it:
 * its forwarding hold's serving snapshot stands in for the deleted Site, until
 * the transfer releases it. Returns null when ownership cannot be read, or
 * omits the publishing owner itself, so nothing is pruned on missing data.
 */
async function retainedOwnership(org: string, publishing?: string): Promise<((item: Item) => boolean) | null> {
  try {
    const store = getStore();
    type Owner = { site: string; version: string; held: Set<string>; generated: string };
    const owners = new Map<string, Owner>();
    // The organization's shared media host serves every Site: forwarded media addresses there belong to their Site.
    const organizationMediaHost = (await getOrganizationDomains(org)).media_host;
    const addSite = (site: string, versions: string[], domains: DomainConfiguration | null, label: string, extra?: string) => {
      const held = new Set<string>(organizationMediaHost ? [organizationMediaHost] : []);
      if (domains) {
        const hosts = siteDomainHosts(domains);
        for (const host of hosts.exclusive) held.add(host);
        for (const entry of hosts.media) held.add(entry.host);
      }
      if (extra) held.add(extra);
      for (const version of new Set(['main', SITE_PREVIEW_TARGET, ...versions])) {
        const hostLabel = version === SITE_PREVIEW_TARGET ? publicationAddressLabel(label, version) :
          `${version === 'main' ? '' : `v-${digest(version).slice(0, 8)}-`}${label}`;
        owners.set(ownerKey(org, site, version), { site, version, held, generated: hostLabel + '.' });
      }
    };
    const live = new Set<string>();
    for (const site of await store.listDocs<{ lifecycle?: { deletion?: unknown }; publishing_migration?: { website_host?: string } }>(paths.sites(org))) {
      live.add(site.id);
      if (site.lifecycle?.deletion) continue;
      const [versions, domains] = await Promise.all([
        store.listDocs(paths.versions(org, site.id)),
        store.getDoc<DomainConfiguration>(siteDomainConfigPath(org, site.id)),
      ]);
      addSite(site.id, versions.map(item => item.id), domains, generatedCloudflareNames(org, site.id).site_label!, site.publishing_migration?.website_host);
    }
    // A transferred Site's source deployment serves its hosts until the target takes over: what the Site
    // contributed before its document was deleted, from the snapshot its forwarding hold keeps.
    for (const hold of await retainedServingHolds(org)) {
      if (live.has(hold.site_id)) continue;
      const serving = hold.serving!;
      addSite(hold.site_id, serving.version_ids ?? [], serving.domain_config as unknown as DomainConfiguration | null,
        serving.site_label ?? generatedCloudflareNames(org, hold.site_id).site_label!);
    }
    if (publishing && !owners.has(publishing)) throw new Error('The publishing Site or Version is missing from the ownership read');
    const legacy = new Map<string, Map<string, Owner>>();
    const legacyFor = (host: string) => {
      let index = legacy.get(host);
      if (!index) {
        index = new Map([...owners.values()].map(entry => [legacyOwnerKey(org, entry.site, entry.version, host), entry]));
        legacy.set(host, index);
      }
      return index;
    };
    return (item: Item) => {
      const host = sourceHost(item), key = commentOwner(item);
      const entry = owners.get(key) ?? legacyFor(host).get(key);
      return Boolean(entry && (entry.held.has(host) || host.startsWith(entry.generated)));
    };
  } catch (error) {
    console.warn(JSON.stringify({ event: 'bulk_redirect_ownership_unreadable', org_id: org, message: error instanceof Error ? error.message : String(error) }));
    return null;
  }
}

/** These fresh reads have no dependency; drain both before releasing the account lease or writing. */
async function readBulkConfiguration(provider: ProviderClient, root: string) {
  const results = await Promise.allSettled([
    provider(`${root}/rules/lists`),
    provider(`${root}/rulesets/phases/${PHASE}/entrypoint`, { missing: true }),
  ]);
  const [lists, entry] = results.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
  return { lists, entry };
}

/** An address record of the website host as Cloudflare reports it; enough to say why Bulk Redirects do or do not act on it. */
export interface WebsiteRecordSummary { type: string; content: string; proxied: boolean }
/**
 * What a preflight found about the record Bulk Redirects act on. `proxied`: the record is proxied now.
 * `proxied_at_cutover`: the host does not carry traffic yet (a domain preparation); Bulk Redirects take
 * effect only once the switched record is proxied, which automatic DNS does and external DNS must do.
 */
export interface BulkRedirectRecordState {
  host: string; zone: string; status: 'proxied' | 'proxied_at_cutover';
  records: WebsiteRecordSummary[];
}

/** The address records of a host in its active hosting-account zone (throws domain_zone_required otherwise). */
export async function websiteRecords(provider: ProviderClient, account: string, host: string) {
  const zone = await findPublishingZone(provider, account, host);
  const records = await provider(`/zones/${zone.id}/dns_records?name=${encodeURIComponent(host)}&per_page=100`);
  const address: WebsiteRecordSummary[] = (Array.isArray(records) ? records : [])
    .filter((record: any) => record.name === host && ['A', 'AAAA', 'CNAME'].includes(record.type))
    .map((record: any) => ({ type: String(record.type), content: String(record.content ?? ''), proxied: record.proxied === true }));
  return { zone: String(zone.name ?? zone.id), records: address, anyProxied: Array.isArray(records) && records.some((record: any) => record.name === host && record.proxied === true) };
}

const describeRecords = (records: WebsiteRecordSummary[]) => records.length
  ? records.map(record => `${record.type} ${record.content} (${record.proxied ? 'proxied' : 'DNS only'})`).join(', ') : 'no address record';

/**
 * No provider mutation: fail before a costly build when consent, the zone or DNS is missing.
 * `cutover`: the host is the future website host of a domain preparation and serves no traffic for this
 * site yet. Its current record usually still points DNS only at the old website, which must keep serving
 * until the owner approves the switch, so it is not required to be proxied now: the zone must be in the
 * hosting account, and the result says the record has to be proxied at cutover (see bulkRedirectCutoverIssue).
 * Every other host, and `.pages.dev` always, keeps the strict requirement.
 */
export async function preflightBulkRedirects(org: string, group: string, account: string, host: string, provider: ProviderClient, options: { cutover?: boolean } = {}): Promise<BulkRedirectRecordState> {
  const report = await cloudflarePermissionReport(org, group);
  const capability = report.capabilities.find(item => item.capability === 'bulk_redirects')!;
  if (!['available', 'unknown'].includes(capability.status)) throw new ConnectionError(capability.next_step || 'Approve Bulk Redirect access in Publishing.', 409, 'bulk_redirect_permissions_required', { permission_update: report.permission_update, missing_scopes: capability.missing_scopes, next_step: capability.next_step || 'Approve Bulk Redirect access in Publishing.', retry_after_fix: true });
  if (host.endsWith('.pages.dev')) throw new ConnectionError('Choose a proxied website address in the hosting account to publish redirect overflow.', 409, 'bulk_redirect_hostname_required', { host, reason: 'pages_dev_host', next_step: 'Publish redirect overflow on a custom website host in a zone of the hosting account.', retry_after_fix: true });
  const { zone, records, anyProxied } = await websiteRecords(provider, account, host);
  if (!anyProxied && !options.cutover) throw new ConnectionError(`Bulk Redirects act only on traffic proxied through Cloudflare, and ${host} is not proxied in the hosting account (found ${describeRecords(records)}). Proxy the website record of ${host} in zone ${zone}, then publish again.`, 409, 'bulk_redirect_hostname_required', {
    host, zone, records, reason: records.length ? 'record_not_proxied' : 'record_missing', cutover: false,
    next_step: `Turn on the Cloudflare proxy (orange cloud) for the address record of ${host}, or point it at the Pages project as a proxied record, then publish again.`, retry_after_fix: true });
  await readBulkConfiguration(provider, `/accounts/${account}`);
  return { host, zone, records, status: anyProxied ? 'proxied' : 'proxied_at_cutover' };
}

/**
 * After a domain switch whose preflight deferred the proxy requirement: the website record must now be
 * proxied, every address record of it, or the staged Bulk Redirects silently do nothing. Null when it is.
 */
export async function bulkRedirectCutoverIssue(provider: ProviderClient, account: string, host: string, count: number, dnsMode: 'automatic' | 'external') {
  const { zone, records } = await websiteRecords(provider, account, host);
  if (records.length && records.every(record => record.proxied)) return null;
  const message = `${count} static redirects of ${host} are Cloudflare Bulk Redirects, which act only on proxied traffic, but ${host} in zone ${zone} has ${describeRecords(records)}. They do nothing until the website record is proxied.`;
  const next_step = dnsMode === 'external'
    ? `Turn on the Cloudflare proxy (orange cloud) for the website record of ${host} with your DNS access. Typeroll verifies again automatically and marks the host live once the redirects answer.`
    : `The approved switch should have created a proxied record. Check the website record of ${host} in Cloudflare DNS, proxy it, and Typeroll verifies again automatically.`;
  return { code: 'bulk_redirect_record_not_proxied' as const, host, zone, records, count, dns_mode: dnsMode, message, next_step, retry_after_fix: true };
}

/**
 * The exact-path rules of a frozen publication that exceed Pages limits and become Bulk Redirects. The runner
 * computes it from the frozen redirects (authored plus the generated media path, media forward and removed
 * page redirects); the domain guide applies it to the snapshot a domain preparation republishes.
 */
export function publicationRedirectOverflow(frozen: { redirects?: PagesPathRedirect[] | null; settings?: any; site?: any }): PagesPathRedirect[] {
  return pagesBulkRedirects(pagesRedirectsFile(frozen.redirects ?? [], frozen.settings ?? {}, frozen.site ?? {}, { bulkOverflow: true }));
}

/** Bind a receipt's overflow to the frozen rules, never to arbitrary build output. */
export function publicationBulkRedirects(text: string, frozen: any): PagesPathRedirect[] {
  const rules = pagesBulkRedirects(text);
  if (!rules.length) return rules;
  if (frozen.bulk_redirects_enabled !== true) throw new Error('Unexpected redirect overflow');
  const allowed = pagesRedirectsFile(frozen.redirects ?? [], frozen.settings, frozen.site, { bulkOverflow: true });
  const expanded = new Map<string, string>();
  for (const line of allowed.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [from, to, status] = line.split(/\s+/); expanded.set(from, `${to} ${status}`);
  }
  for (const rule of pagesBulkRedirects(allowed)) expanded.set(rule.from_path, `${rule.to_path} ${rule.status_code}`);
  for (const rule of rules) if (expanded.get(rule.from_path) !== `${rule.to_path} ${rule.status_code}`) throw new Error('Redirect overflow differs from the frozen publication');
  return rules;
}

async function listItems(provider: ProviderClient, root: string, list: any): Promise<Item[]> {
  if (!list) return [];
  const items: Item[] = [], cursors = new Set<string>(); let cursor = '';
  do {
    const page = await provider(`${root}/rules/lists/${list.id}/items?per_page=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { envelope: true });
    if (!Array.isArray(page?.result)) throw new Error('Invalid Bulk Redirect list response');
    for (const item of page.result) {
      const r = item.redirect;
      if (typeof item.comment !== 'string' || !/^typeroll:[a-f0-9]{32}:[a-f0-9]{16}$/.test(item.comment) || !r ||
        typeof r.source_url !== 'string' || typeof r.target_url !== 'string' || ![301, 302].includes(r.status_code) ||
        r.include_subdomains === true || r.subpath_matching === true || r.preserve_path_suffix === true || r.preserve_query_string === true) throw new ConnectionError('A managed Bulk Redirect list was edited outside Typeroll. Review it before publishing; customer rules are not overwritten.', 409, 'bulk_redirect_conflict');
      // Cloudflare returns Unicode paths decoded. Compare URL-normalized values
      // without decoding reserved delimiters such as %2F into a different path.
      if (!/^[a-z0-9.-]+(?:\/|$)/i.test(r.source_url)) throw new ConnectionError('The managed Bulk Redirect source changed format.', 409, 'bulk_redirect_conflict');
      const source = new URL('https://' + r.source_url), target = new URL(r.target_url);
      if (source.search || source.hash || source.username || source.password || source.port || !['https:', 'http:'].includes(target.protocol)) throw new ConnectionError('The managed Bulk Redirect URL changed format.', 409, 'bulk_redirect_conflict');
      items.push({ comment: item.comment, redirect: { source_url: source.host + canonicalSourcePath(source.pathname), target_url: target.href, status_code: r.status_code, include_subdomains: false, subpath_matching: false, preserve_path_suffix: false, preserve_query_string: false } });
    }
    cursor = page.result_info?.cursors?.after || '';
    if (cursor && cursors.has(cursor) || items.length > 50000) throw new Error('Invalid Bulk Redirect pagination');
    cursors.add(cursor);
  } while (cursor);
  if (items.length !== list.num_items) throw new ConnectionError('The Bulk Redirect list changed while it was being read. Retry publishing.', 409, 'bulk_redirect_conflict');
  return items;
}

/** Items of the base list that a staged operation carries over unchanged. */
function keepFor(ctx: BulkRedirectContext, pending: Pick<Pending, 'format' | 'prune'>, pruneOnly: boolean): (item: Item) => boolean {
  if (pending.format !== 2) return item => !legacyOwned(ctx, item);
  const prune = new Set(pending.prune ?? []);
  return item => (pruneOnly || !owned(ctx, item)) && !prune.has(pruneKey(item));
}

/** Stage before Pages replaces the site; activate only after candidate verification.
 * Pending operations survive process loss. A different site waits for the same
 * account operation, so it cannot erase entries staged by its neighbour.
 */
export async function prepareBulkRedirects(ctx: BulkRedirectContext, rules: PagesPathRedirect[], provider: ProviderClient, activate = false, rollback?: { publication: string; before: JournalRedirect[] }): Promise<boolean> {
  return stageBulkRedirects(ctx, rules, provider, activate, rollback, false);
}

/** `pruneOnly` writes no items of its own: it only drops items whose Site,
 * Version or host the Organization no longer holds, and keeps no rollback journal.
 */
async function stageBulkRedirects(ctx: BulkRedirectContext, rules: JournalRedirect[], provider: ProviderClient, activate: boolean, rollback: { publication: string; before: JournalRedirect[] } | undefined, pruneOnly: boolean): Promise<boolean> {
  if (!/^[a-f0-9]{32}$/.test(ctx.account) || !/^[a-zA-Z0-9_-]+$/.test(ctx.org)) throw new Error('Invalid Bulk Redirect account identity');
  const store = getStore(), stateKey = statePath(ctx.org, ctx.account), existing = await store.getDoc<State>(stateKey);
  if (!rules.length && !existing) return true;
  const items = pruneOnly ? [] : rollback ? journalItems(ctx, rules) : bulkRedirectItems(ctx, rules), lease = randomUUID();
  await store.createDocIfMissing(stateKey, { lease: null, until: 0 });
  const locked = await store.compareAndUpdateDoc<State>(stateKey, state => state.until < Date.now(), { lease, until: Date.now() + 120000 });
  if (!locked) return false;
  let state = (await store.getDoc<State>(stateKey))!;
  const save = async (pending: Pending | null) => {
    // A pending operation rewrites the account's list: receipts verified against the current one no longer hold.
    const cleared = pending ? { active_state: null } : {};
    if (!await store.compareAndUpdateDoc<State>(stateKey, current => current.lease === lease && current.until > Date.now(), { pending, until: Date.now() + 120000, ...cleared })) throw new ConnectionError('Bulk Redirect ownership changed; retrying from its checkpoint.', 409, 'bulk_redirect_conflict');
    state = { ...state, pending, ...cleared };
  };
  /** Record the list and rule now serving, read back under this lease. Best effort: without it nothing is reused. */
  const recordActive = async (list: any, hash: string, rule: any) => {
    if (!list?.id) return;
    const active_state: ActiveListState = { id: digest(JSON.stringify([ctx.account, list.id, list.name, list.modified_on ?? null, hash, rule?.id ?? null, rule?.version ?? null])),
      list_id: String(list.id), list: String(list.name), modified_on: list.modified_on ?? null, hash, rule_id: rule?.id ?? null, rule_version: rule?.version ?? null, recorded_at: Date.now() };
    await store.compareAndUpdateDoc<State>(stateKey, current => current.lease === lease && current.until > Date.now() && !current.pending, { active_state }).catch(fallBack('bulk-redirects/recordActive/compareAndUpdateDoc', null));
  };
  const call: ProviderClient = async (route, options) => {
    if (!await store.compareAndUpdateDoc<State>(stateKey, current => current.lease === lease && current.until > Date.now(), { until: Date.now() + 120000 })) throw new ConnectionError('Bulk Redirect ownership changed.', 409, 'bulk_redirect_conflict');
    return provider(route, options);
  };
  const recordOwner = async () => {
    if (pruneOnly) return;
    // Both keys: an older coordinator's rollback reads the per-host one.
    const owners = { ...state.owners, [owner(ctx)]: ctx.publication, [legacyOwnerKey(ctx.org, ctx.site, ctx.version, ctx.host)]: ctx.publication };
    if (!await store.compareAndUpdateDoc<State>(stateKey, current => current.lease === lease && current.until > Date.now(), { owners })) throw new ConnectionError('Bulk Redirect ownership changed.', 409, 'bulk_redirect_conflict');
    state.owners = owners;
  };
  try {
    const root = `/accounts/${ctx.account}`, name = identity(ctx), label = description(ctx);
    let { lists, entry } = await readBulkConfiguration(call, root);
    let rule = entry?.rules?.find((r: any) => r.ref === name);
    const listFor = (slot: Slot) => lists.find((list: any) => list.name === `${name}_${slot}`);
    for (const slot of ['a', 'b'] as const) {
      const list = listFor(slot);
      if (list && (list.kind !== 'redirect' || list.description !== label)) throw new ConnectionError('A Bulk Redirect list name is already in use. Existing lists are not replaced.', 409, 'bulk_redirect_conflict');
    }
    const active: Slot | null = rule ? (['a', 'b'] as const).find(slot => rule.action_parameters?.from_list?.name === `${name}_${slot}`) ?? null : null;
    if (rule && (!active || rule.action !== 'redirect' || rule.enabled === false || rule.expression !== `http.request.full_uri in $${name}_${active}` || rule.action_parameters?.from_list?.key !== 'http.request.full_uri')) throw new ConnectionError('The managed Bulk Redirect rule was edited outside Typeroll.', 409, 'bulk_redirect_conflict');
    if (rollback && state.pending?.job === ctx.job && state.pending.publication !== ctx.publication) await save(null);
    if (state.pending && (state.pending.publication !== ctx.publication || state.pending.job !== ctx.job)) {
      const job = await store.getDoc<{ status: string }>(state.pending.job);
      if (job && ['queued', 'running'].includes(job.status)) return false;
      // A stopped publication can only have activated its already verified
      // candidate. Rebase the next operation on the provider's actual pointer.
      await save(null);
    }
    if (!state.pending) {
      const previous = await listItems(call, root, active ? listFor(active) : null);
      const previousOwned = pruneOnly ? [] : previous.filter(item => owned(ctx, item));
      if (rollback) {
        // A newer publication of this Site's Version owns its own comment
        // identity. Restoring the old job must never replace that publication.
        if (sameMappings(previousOwned, journalItems(ctx, rollback.before))) return true;
        const recorded = [owner(ctx), legacyOwnerKey(ctx.org, ctx.site, ctx.version, ctx.host)].map(key => state.owners?.[key]);
        if (recorded.some(publication => publication && publication !== rollback.publication && publication !== ctx.publication)) throw new ConnectionError('A newer publication owns these Bulk Redirects. They were not rolled back.', 409, 'bulk_redirect_rollback_conflict');
        if (previousOwned.some(item => !item.comment.endsWith(publicationSuffix(rollback.publication)) && !item.comment.endsWith(publicationSuffix(ctx.publication)))) {
          throw new ConnectionError('A newer publication owns these Bulk Redirects. They were not rolled back.', 409, 'bulk_redirect_rollback_conflict');
        }
      } else if (!pruneOnly) {
        const journal = `${ctx.job}/bulk_redirect_rollback/state`;
        if (!await store.getDoc(journal)) {
          // Each entry keeps its host: this publication replaces its Version's
          // items on every host, and a rollback restores them where they were.
          const before: JournalRedirect[] = previousOwned.map(item => ({ from_path: new URL('https://' + item.redirect.source_url).pathname, to_path: item.redirect.target_url, status_code: item.redirect.status_code as 301 | 302, host: sourceHost(item) }));
          await store.createDocIfMissing(journal, { plan: await saveBulkPlan(journal, before), restored: false });
        }
      }
      // Other owners' items stay unless the Organization no longer backs them:
      // a deleted Site or Version, or a host its Site released. Ownership that
      // cannot be read prunes nothing.
      const others = previous.filter(item => !owned(ctx, item));
      const retained = others.length ? await retainedOwnership(ctx.org, pruneOnly ? undefined : owner(ctx)) : null;
      const prune = retained ? [...new Set(others.filter(item => !retained(item)).map(pruneKey))].sort() : [];
      // Publication comments are provenance, not redirect behavior. Recheck the
      // actual owned list before reusing its exact mappings, retain its bytes
      // and record the new owner under the same lease instead of rewriting an
      // account-wide list for a page-only edit. The owner ledger also prevents
      // an old rollback from treating an inherited comment as current authority.
      const unchanged = async () => {
        if (activate) { await recordOwner(); await recordActive(active ? listFor(active) : null, hashItems(previous), rule); }
        return true;
      };
      if (!prune.length && sameMappings(previousOwned, items)) return await unchanged();
      const desired = [...previous.filter(keepFor(ctx, { format: 2, prune }, pruneOnly)), ...items];
      if (hashItems(previous) === hashItems(desired)) return await unchanged();
      const sources = desired.map(item => item.redirect.source_url);
      if (new Set(sources).size !== sources.length) throw new ConnectionError('Another published Site already owns an overflow source URL.', 409, 'bulk_redirect_conflict');
      const slot = active === 'a' ? 'b' : 'a';
      if (!listFor(slot)) {
        const created = await call(`${root}/rules/lists`, { method: 'POST', body: { name: `${name}_${slot}`, description: label, kind: 'redirect' } });
        lists = [...lists, created];
      }
      // Reconstruct desired content from the unchanged active list on retry;
      // the pending owner excludes any other Typeroll list modification.
      await save({ job: ctx.job, publication: ctx.publication, base: active, slot, hash: hashItems(desired), format: 2, ...(prune.length ? { prune } : {}) });
    }
    const pending = state.pending!;
    const target = listFor(pending.slot);
    if (!target) throw new Error('Staged Bulk Redirect list is missing');
    if (active !== pending.base && active !== pending.slot) throw new ConnectionError('The active Bulk Redirect list changed outside this publication.', 409, 'bulk_redirect_conflict');
    if (!pending.prepared) {
      if (pending.operation) {
        const operation = await call(`${root}/rules/lists/bulk_operations/${pending.operation}`);
        if (operation.status === 'pending' || operation.status === 'running') return false;
        if (operation.status !== 'completed') throw new ConnectionError('Cloudflare could not prepare the Bulk Redirect list. Check the account URL quota and list status; the previous list remains active.', 409, 'bulk_redirect_prepare_failed');
      }
      const current = await listItems(call, root, target);
      if (hashItems(current) !== pending.hash) {
        if (pending.operation) throw new ConnectionError('Cloudflare returned different staged Bulk Redirect contents.', 409, 'bulk_redirect_conflict');
        const previous = await listItems(call, root, pending.base ? listFor(pending.base) : null);
        const desired = [...previous.filter(keepFor(ctx, pending, pruneOnly)), ...items];
        if (hashItems(desired) !== pending.hash) throw new ConnectionError('The frozen Bulk Redirect plan changed.', 409, 'bulk_redirect_conflict');
        const operation = await call(`${root}/rules/lists/${target.id}/items`, { method: 'PUT', body: desired });
        if (!/^[a-f0-9]{32}$/.test(operation?.operation_id ?? '')) throw new Error('Missing Bulk Redirect operation identity');
        await save({ ...pending, operation: operation.operation_id });
        return false;
      }
      await save({ ...pending, prepared: true });
    }
    if (!activate) return true;
    if (hashItems(await listItems(call, root, target)) !== pending.hash) throw new ConnectionError('The staged Bulk Redirect list changed before activation. Existing traffic was retained.', 409, 'bulk_redirect_conflict');
    // Re-read immediately before the pointer update, and only patch our own
    // rule. Never PUT an entire entry point containing customer rules.
    entry = await call(`${root}/rulesets/phases/${PHASE}/entrypoint`, { missing: true });
    rule = entry?.rules?.find((r: any) => r.ref === name);
    const body = { ref: name, description: label, action: 'redirect', enabled: true,
      expression: `http.request.full_uri in $${target.name}`,
      action_parameters: { from_list: { name: target.name, key: 'http.request.full_uri' } } };
    if (!rule || rule.action_parameters?.from_list?.name !== target.name) {
      if (rule && rule.action_parameters?.from_list?.name !== `${name}_${pending.base}`) throw new ConnectionError('The Bulk Redirect rule changed before activation.', 409, 'bulk_redirect_conflict');
      if (!entry) await call(`${root}/rulesets`, { method: 'POST', body: { name: 'Typeroll static redirect overflow', kind: 'root', phase: PHASE, rules: [body] } });
      else await call(`${root}/rulesets/${entry.id}/rules${rule ? `/${rule.id}` : ''}`, { method: rule ? 'PATCH' : 'POST', body });
    }
    const confirmed = await call(`${root}/rulesets/phases/${PHASE}/entrypoint`);
    const actual = confirmed.rules?.find((r: any) => r.ref === name);
    if (actual?.enabled !== true || actual?.expression !== body.expression || actual?.action_parameters?.from_list?.name !== target.name) return false;
    await recordOwner();
    await save(null);
    await recordActive(target, pending.hash, actual);
    return true;
  } catch (error) {
    // Lists allows one asynchronous item mutation at a time. A lost response
    // can leave that mutation running without a saved operation id. Waiting
    // is a normal checkpoint, not five failed coordinator attempts.
    if (error instanceof ProviderError && error.status === 429) return false;
    if (error instanceof ProviderError && [400, 403].includes(error.status)) throw new ConnectionError('Cloudflare refused static redirect overflow. The connection needs Account Filter Lists and Bulk URL Redirects edit access, free list/rule slots and enough account-wide URL quota for the active and staged lists. Existing customer rules are retained.', 409, 'bulk_redirect_capacity_or_access', { provider_codes: error.codes });
    throw error;
  } finally {
    await store.compareAndUpdateDoc<State>(stateKey, current => current.lease === lease, { lease: null, until: 0 });
  }
}

/** A parked domain candidate must not reserve the organization-wide staging
 * list while an owner considers approval. The frozen job plan can be staged
 * again against the latest active list immediately before switching traffic.
 */
export async function releaseStagedBulkRedirects(ctx: BulkRedirectContext): Promise<boolean> {
  const store = getStore(), key = statePath(ctx.org, ctx.account);
  const state = await store.getDoc<State>(key);
  if (!state?.pending || state.pending.job !== ctx.job || state.pending.publication !== ctx.publication) return true;
  if (!state.pending.prepared) return false;
  return Boolean(await store.compareAndUpdateDoc<State>(key, current => current.until < Date.now() &&
    current.pending?.job === ctx.job && current.pending.publication === ctx.publication && current.pending.prepared === true,
    { pending: null }));
}

const PRUNE_JOB = (org: string) => `organizations/${org}/publishing/bulk_redirect_prune`;

/**
 * Drop the Organization's managed items that no Site, Version or held host
 * backs any more, in every hosting account that has a managed list. Customer
 * rules and lists are never touched, and a list edited outside Typeroll still
 * stops with bulk_redirect_conflict. Returns true once every account is
 * settled; a false result leaves a checkpoint that the next attempt, or the
 * next publication in that account, finishes. Every publication prunes too.
 */
export async function pruneBulkRedirects(org: string, options: { clientFor?: (group: string) => Promise<ProviderClient>; passes?: number; delayMs?: number } = {}): Promise<boolean> {
  if (!/^[a-zA-Z0-9_-]+$/.test(org)) throw new Error('Invalid Bulk Redirect account identity');
  const store = getStore(), prefix = 'bulk_redirects_';
  const accounts = (await store.listDocs(`organizations/${org}/publishing`)).map(doc => doc.id)
    .filter(id => id.startsWith(prefix)).map(id => id.slice(prefix.length)).filter(account => /^[a-f0-9]{32}$/.test(account));
  if (!accounts.length) return true;
  const groups = ['default', ...(await store.listDocs(`${paths.org(org)}/hosting_groups`)).map(doc => doc.id).filter(id => id !== 'default')];
  const groupFor = new Map<string, string>();
  for (const group of groups) {
    const connection = await store.getDoc<{ status?: string; cloudflare?: { account_id?: string } }>(connectionPath(org, 'cloudflare', group));
    const account = connection?.status === 'connected' ? connection.cloudflare?.account_id : undefined;
    if (account && !groupFor.has(account)) groupFor.set(account, group);
  }
  const clientFor = options.clientFor ?? (async (group: string) => (await import('./cloudflare-oauth')).cloudflareClient(org, fetch, undefined, group));
  let settled = true;
  for (const account of accounts) {
    const group = groupFor.get(account);
    // No connected account to act through: the next publication there prunes.
    if (!group) { settled = false; continue; }
    const provider = await clientFor(group);
    const ctx: BulkRedirectContext = { org, account, site: '', version: '', host: '', publication: 'prune', job: PRUNE_JOB(org) };
    let done = false;
    for (let pass = 0; pass < (options.passes ?? 3) && !done; pass++) {
      if (pass) await new Promise(resolve => setTimeout(resolve, options.delayMs ?? 1000));
      done = await stageBulkRedirects(ctx, [], provider, true, undefined, true);
    }
    settled &&= done;
  }
  return settled;
}

/**
 * Bounded, best-effort pruning after a Site is deleted, a Version is deleted
 * or a Site releases a host. It never fails or holds up that operation.
 */
export async function pruneBulkRedirectsAfter(org: string, reason: 'site_deleted' | 'version_deleted' | 'host_released', timeoutMs = 15000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
    const result = await Promise.race([pruneBulkRedirects(org), timeout]);
    if (result !== true) console.warn(JSON.stringify({ event: 'bulk_redirect_prune_deferred', org_id: org, reason, result: result === 'timeout' ? 'timeout' : 'pending' }));
  } catch (error) {
    console.warn(JSON.stringify({ event: 'bulk_redirect_prune_failed', org_id: org, reason, message: error instanceof Error ? error.message : String(error) }));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Restore only this publication's sources after its DNS rollback. Other
 * sites and later publications retain their active mappings.
 */
export async function rollbackBulkRedirects(ctx: BulkRedirectContext, provider: ProviderClient): Promise<boolean> {
  const key = `${ctx.job}/bulk_redirect_rollback/state`;
  const journal = await getStore().getDoc<{ plan: BulkPlanReference; restored: boolean }>(key);
  if (!journal || journal.restored) return true;
  const before = await readBulkPlan(key, journal.plan);
  const ready = await prepareBulkRedirects({ ...ctx, publication: ctx.publication + ':rollback' }, before, provider, true, { publication: ctx.publication, before });
  if (ready) await getStore().updateDoc(key, { restored: true });
  return ready;
}

/** Rules checked in parallel at a time; the cursor is saved after each batch that passed. */
export const BULK_REDIRECT_CHECK_BATCH = 10;
/** Rules one attempt checks at most: a few batches, well inside a Worker invocation's subrequest budget. */
export const BULK_REDIRECT_CHECKS_PER_ATTEMPT = 50;
/** A verified rule is reused for this long, like a media delivery receipt; its original time is kept, never slid forward. */
export const BULK_REDIRECT_RECEIPT_TTL_MS = 24 * 60 * 60_000;
/** Reused rules checked again on every publication (at least one on each host), chosen per publication. */
export const BULK_REDIRECT_REUSE_SAMPLE = 5;

/**
 * What a Site's last fully verified publication proved on one host: each
 * rule's digest with the time it was answered as planned, against the
 * account's list and rule state named by `active_state`. Written only when
 * every rule of the publication is verified; never refreshed by a monitor.
 */
export interface BulkRedirectReceipt { format: 1; host: string; active_state: string | null; rules: Record<string, number>; saved_at: number }
export const bulkRedirectReceiptPath = (org: string, site: string, host: string) => `${paths.site(org, site)}/bulk_redirect_receipts/${digest(host.toLowerCase()).slice(0, 32)}`;
const ruleHost = (ctx: BulkRedirectContext, rule: PagesPathRedirect) => ((rule as JournalRedirect).host ?? ctx.host).toLowerCase();
const ruleDigest = (host: string, rule: PagesPathRedirect) => digest(JSON.stringify([host, rule.from_path, rule.to_path, rule.status_code]));

/**
 * `verified`: every rule answered as planned. `progress`: the saved cursor
 * advanced and rules remain, so the caller continues at once. `failed`: the
 * first unchecked batch did not answer as planned yet, so the caller waits.
 */
export type BulkRedirectVerification = 'verified' | 'progress' | 'failed';
export interface BulkRedirectCheck {
  status: BulkRedirectVerification;
  /** Rules of the publication. */
  total: number;
  /** New or changed rules (or all, when the list was rewritten or no receipt holds), and how many of them are checked. */
  changed: number;
  changed_checked: number;
  /** Rules reused from the receipt without a request, and reused rules checked again as a sample. */
  reused: number;
  sampled: number;
  /** The job phase that says so. */
  phase: string;
}

interface Plan { checks: Array<{ rule: PagesPathRedirect; host: string; digest: string; sample: boolean }>; reused: Map<string, Map<string, number>>; identity: string | null; changed: number }

/** Which rules this publication checks: every new or changed one, and a small sample of those a valid receipt vouches for. */
async function planBulkRedirectChecks(ctx: BulkRedirectContext, rules: PagesPathRedirect[], now: number): Promise<Plan> {
  const store = getStore();
  const identity = /^[a-f0-9]{32}$/.test(ctx.account) && ctx.site ? (await store.getDoc<State>(statePath(ctx.org, ctx.account)))?.active_state?.id ?? null : null;
  const hosts = [...new Set(rules.map(rule => ruleHost(ctx, rule)))];
  const receipts = new Map<string, BulkRedirectReceipt | null>();
  await Promise.all(hosts.map(async host => {
    let receipt: BulkRedirectReceipt | null = null;
    // A receipt that cannot be read grants no reuse.
    if (identity && ctx.site) receipt = await store.getDoc<BulkRedirectReceipt>(bulkRedirectReceiptPath(ctx.org, ctx.site, host)).catch(fallBack('bulk-redirects/planBulkRedirectChecks/getDoc', null));
    receipts.set(host, receipt?.format === 1 && receipt.host === host && receipt.active_state === identity && receipt.rules && typeof receipt.rules === 'object' ? receipt : null);
  }));
  const fresh: Plan['checks'] = [], reusable: Plan['checks'] = [];
  for (const rule of rules) {
    const host = ruleHost(ctx, rule), key = ruleDigest(host, rule), at = receipts.get(host)?.rules[key];
    const valid = typeof at === 'number' && Number.isFinite(at) && at <= now && now - at < BULK_REDIRECT_RECEIPT_TTL_MS;
    (valid ? reusable : fresh).push({ rule, host, digest: key, sample: valid });
  }
  // Deterministic per publication: a retry checks the same sample, the next publication another one.
  const order = (check: Plan['checks'][number]) => digest(`${ctx.publication}\0${check.digest}`);
  const ranked = [...reusable].sort((a, b) => order(a).localeCompare(order(b)));
  const sample = new Set(ranked.slice(0, BULK_REDIRECT_REUSE_SAMPLE));
  for (const host of hosts) if (![...sample].some(check => check.host === host)) { const first = ranked.find(check => check.host === host); if (first) sample.add(first); }
  const reused = new Map<string, Map<string, number>>();
  for (const check of reusable) if (!sample.has(check)) {
    const entries = reused.get(check.host) ?? new Map<string, number>();
    entries.set(check.digest, receipts.get(check.host)!.rules[check.digest]!);
    reused.set(check.host, entries);
  }
  // The sample first: a broken list or rewrite shows before the new rules are fetched.
  return { checks: [...ranked.filter(check => sample.has(check)), ...fresh], reused, identity, changed: fresh.length };
}

/**
 * Check the published redirects this publication has to prove, from the saved
 * cursor on, batch by batch, until all are verified, a batch fails or this
 * attempt's share is checked. Once all are verified, the receipt for each host
 * is saved; it is reused only against the same list and rule state.
 */
export async function inspectBulkRedirects(ctx: BulkRedirectContext, rules: PagesPathRedirect[], fetchImpl = createSafeFetch({ label: 'Published redirect', maxRedirects: 0, timeoutMs: 10000, maxBytes: 1024 }), now = Date.now()): Promise<BulkRedirectCheck> {
  const store = getStore(), key = `${ctx.job}/bulk_redirect_checks/progress`;
  const plan = await planBulkRedirectChecks(ctx, rules, now);
  const hash = digest(JSON.stringify([plan.identity, plan.checks.map(check => check.digest)]));
  const saved = await store.getDoc<{ hash: string; cursor: number; started_at?: number }>(key);
  const resumed = saved?.hash === hash;
  const start = resumed ? saved.cursor : 0, startedAt = resumed && Number.isFinite(saved.started_at) ? saved.started_at! : now;
  const sampled = plan.checks.length - plan.changed, reused = rules.length - plan.checks.length;
  const report = (status: BulkRedirectVerification, cursor: number): BulkRedirectCheck => {
    const changedChecked = Math.max(0, Math.min(plan.changed, cursor - sampled));
    return { status, total: rules.length, changed: plan.changed, changed_checked: changedChecked, reused, sampled,
      phase: `verifying static redirect overflow (${changedChecked} of ${plan.changed} new or changed, ${reused + sampled} reused${sampled ? `, ${sampled} of them checked again` : ''})` };
  };
  let cursor = start;
  while (cursor < plan.checks.length && cursor - start < BULK_REDIRECT_CHECKS_PER_ATTEMPT) {
    const batch = plan.checks.slice(cursor, cursor + Math.min(BULK_REDIRECT_CHECK_BATCH, start + BULK_REDIRECT_CHECKS_PER_ATTEMPT - cursor));
    const results = await mapPublicationParts(batch, async ({ rule, host }) => {
      try {
        const response = await fetchImpl(`https://${host}${rule.from_path}`, { method: 'GET', redirect: 'manual' });
        await response.body?.cancel();
        return response.status === rule.status_code && new URL(response.headers.get('location') || '', `https://${host}${rule.from_path}`).href === new URL(rule.to_path, `https://${host}`).href;
      } catch { return false; }
    }, 5);
    // A failing batch after passing ones is still progress: the next attempt starts at the failing batch.
    if (results.some(result => !result)) return report(cursor > start ? 'progress' : 'failed', cursor);
    cursor += batch.length;
    await store.setDoc(key, { hash, cursor, started_at: startedAt });
  }
  if (cursor < plan.checks.length) return report('progress', cursor);
  await saveBulkRedirectReceipts(ctx, plan, startedAt);
  return report('verified', cursor);
}

/** Checked rules count from when this publication's checks started; reused ones keep their original time. */
async function saveBulkRedirectReceipts(ctx: BulkRedirectContext, plan: Plan, verifiedAt: number) {
  if (!ctx.site) return;
  const store = getStore();
  // Only a list and rule state that held for the whole check is vouched for; otherwise the next publication checks again.
  const current = /^[a-f0-9]{32}$/.test(ctx.account) ? (await store.getDoc<State>(statePath(ctx.org, ctx.account)).catch(fallBack('bulk-redirects/saveBulkRedirectReceipts/getDoc', null)))?.active_state?.id ?? null : null;
  const identity = current === plan.identity ? plan.identity : null;
  const byHost = new Map<string, Record<string, number>>();
  for (const [host, entries] of plan.reused) byHost.set(host, Object.fromEntries(entries));
  for (const check of plan.checks) byHost.set(check.host, { ...byHost.get(check.host), [check.digest]: verifiedAt });
  await Promise.all([...byHost].map(([host, rules]) => store.setDoc(bulkRedirectReceiptPath(ctx.org, ctx.site, host),
    { format: 1, host, active_state: identity, rules, saved_at: Date.now() } satisfies BulkRedirectReceipt)
    .catch(() => { /* Only the next publication loses the optimization. */ })));
}

/** The status of inspectBulkRedirects alone. */
export async function checkBulkRedirects(ctx: BulkRedirectContext, rules: PagesPathRedirect[], fetchImpl?: Parameters<typeof inspectBulkRedirects>[2]): Promise<BulkRedirectVerification> {
  return (await inspectBulkRedirects(ctx, rules, fetchImpl)).status;
}

/** True once every rule is verified; see inspectBulkRedirects. */
export async function verifyBulkRedirects(ctx: BulkRedirectContext, rules: PagesPathRedirect[], fetchImpl?: Parameters<typeof inspectBulkRedirects>[2]): Promise<boolean> {
  return await checkBulkRedirects(ctx, rules, fetchImpl) === 'verified';
}
