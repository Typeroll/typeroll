// DNS and rule copies for a hosting migration whose zone moves with the site
// (mode `zone_moves`): the zone is created, pending, in the target hosting
// account; its records are copied exactly as the owner reviewed them, with
// the migrated hosts pointed at the new Pages project; Typeroll's own rules
// are copied too. Nothing here touches the zone that serves visitors today.

import { createHash } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { ConnectionError } from './connections';
import { dnsRecordBody } from './domain-cutover-journal';
import { findZone, type ZoneSummary } from './domain-provider';
import { REDIRECT_PHASE } from './redirect-hosts';
import { TRANSPORT_PHASE } from './transport-compression';

/** The phase of the path rule of a site's own media host (media-domain.ts). */
export const MEDIA_PATH_PHASE = 'http_request_transform';
import { ProviderError, type ProviderClient } from './providers.mjs';
import { withoutRedirects } from '../net/no-redirect.mjs';

export interface DnsPlanItem {
  action: 'copy' | 'switch' | 'skip';
  record: { type: string; name: string; content: string; proxied?: boolean; ttl?: number; priority?: number; data?: unknown; comment?: string | null; tags?: string[]; settings?: unknown };
  /** For `switch`: the record it replaces in the current zone. */
  replaces?: { type: string; content: string; proxied?: boolean }[];
  reason?: string;
}
/** Something in the zone that does not move with it; the owner acknowledges each and handles it in the new account. */
export interface ManualItem { kind: 'record' | 'rule' | 'page_rule' | 'setting' | 'email_routing' | 'workers_route' | 'unreadable'; item: string; reason: string }
export interface DnsPlan { digest: string; zone_name: string; source_zone_id: string; target_zone_id: string; items: DnsPlanItem[]; manual: ManualItem[]; warnings: string[]; /** Reviewed records the pending target zone does not hold; apply_dns adds them. */ missing?: string[]; reviewed_at: string; expires_at: number }

/** Phases whose Typeroll-owned rules (ref `typeroll_…`) move with the zone. */
export const COPIED_RULE_PHASES = [REDIRECT_PHASE, TRANSPORT_PHASE, MEDIA_PATH_PHASE] as const;
const copiedTypes = new Set(['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS', 'HTTPS', 'SVCB', 'PTR', 'LOC', 'NAPTR', 'CERT', 'DS', 'DNSKEY', 'SSHFP', 'TLSA', 'URI', 'SMIMEA']);
const normal = (value: unknown) => String(value ?? '').toLowerCase().replace(/\.$/, '');
const pagesDev = (project: string) => `${project}.pages.dev`;
const pointsAt = (record: { type?: string; content?: string }, project: string) =>
  record.type === 'CNAME' && (normal(record.content) === pagesDev(project) || normal(record.content).endsWith(`.${pagesDev(project)}`));
const stable = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().filter(key => item[key] !== undefined).map(key => [key, item[key]])) : item);
export const planDigest = (items: DnsPlanItem[], manual: ManualItem[] = []) => createHash('sha256').update(stable(manual.length ? { items, manual } : items)).digest('hex');

/** Every record of a zone; refuses inventories larger than guided migration supports. */
export async function zoneRecords(provider: ProviderClient, zoneId: string): Promise<any[]> {
  const records = await provider(`/zones/${zoneId}/dns_records?per_page=5000`);
  if (!Array.isArray(records) || records.length >= 5000) throw new ConnectionError('The zone has too many DNS records for a guided hosting migration. Move it with your DNS administrator.', 409, 'zone_inventory_too_large');
  return records;
}

/**
 * The exact copy the owner reviews. Records of the migrated hosts that send
 * traffic to the old Pages project are switched to the new project; every
 * other record is copied with its proxy status, TTL and comment unchanged.
 */
export function buildDnsPlan(input: { records: any[]; zoneName: string; websiteHost: string; redirectHosts: string[]; oldProject: string; newProject: string; mediaHosts?: string[] }): { items: DnsPlanItem[]; warnings: string[] } {
  const items: DnsPlanItem[] = [], warnings: string[] = [];
  const website = normal(input.websiteHost);
  const websiteRecords = input.records.filter(record => normal(record.name) === website && ['A', 'AAAA', 'CNAME'].includes(record.type));
  for (const record of input.records) {
    const name = normal(record.name);
    const body = dnsRecordBody(record) as DnsPlanItem['record'];
    if (record.type === 'NS' && name === normal(input.zoneName)) { items.push({ action: 'skip', record: body, reason: 'Cloudflare assigns the zone nameservers.' }); continue; }
    if (record.type === 'SOA') { items.push({ action: 'skip', record: body, reason: 'Cloudflare manages the SOA record.' }); continue; }
    if (input.mediaHosts?.includes(name) && ADDRESS.has(record.type)) { items.push({ action: 'skip', record: body, reason: 'The site\'s media host. Typeroll connects it to the receiver\'s storage, which creates its record.' }); continue; }
    if (record.meta?.read_only === true) {
      items.push({ action: 'skip', record: body, reason: 'Cloudflare manages this record for a product in the current account; it is listed for you to set up again.' }); continue;
    }
    if (!copiedTypes.has(record.type)) { items.push({ action: 'skip', record: body, reason: `Record type ${record.type} is not copied; add it in the new account yourself.` }); continue; }
    if (name === website && ['A', 'AAAA', 'CNAME'].includes(record.type)) continue;
    if (input.redirectHosts.map(normal).includes(name) && pointsAt(record, input.oldProject)) {
      items.push({ action: 'switch', record: { ...body, content: pagesDev(input.newProject), proxied: true }, replaces: [{ type: record.type, content: record.content, proxied: record.proxied }], reason: 'Redirect host moves to the new Pages project.' });
      continue;
    }
    if (pointsAt(record, input.oldProject)) warnings.push(`${record.name} points at the old Pages project ${pagesDev(input.oldProject)} and is copied unchanged. It stops working when the old project is removed at cleanup; point it elsewhere first.`);
    items.push({ action: 'copy', record: body });
  }
  if (websiteRecords.length) {
    const first = websiteRecords[0];
    items.push({ action: 'switch', record: { type: 'CNAME', name: first.name, content: pagesDev(input.newProject), proxied: true, ttl: 1, comment: 'Typeroll static publication' },
      replaces: websiteRecords.map(record => ({ type: record.type, content: record.content, proxied: record.proxied })), reason: 'The website host moves to the new Pages project.' });
  } else {
    warnings.push(`${input.websiteHost} has no address record in the current zone; Typeroll adds the proxied CNAME to ${pagesDev(input.newProject)}.`);
    items.push({ action: 'switch', record: { type: 'CNAME', name: input.websiteHost, content: pagesDev(input.newProject), proxied: true, ttl: 1, comment: 'Typeroll static publication' }, reason: 'The website host moves to the new Pages project.' });
  }
  return { items: items.sort((a, b) => stable([a.record.name, a.record.type, a.record.content]).localeCompare(stable([b.record.name, b.record.type, b.record.content]))), warnings };
}

const identity = (record: any) => stable([record.type, normal(record.name), record.type === 'CNAME' ? normal(record.content) : record.content, record.priority ?? null, record.data ?? null]);

const ADDRESS = new Set(['A', 'AAAA', 'CNAME']);

/**
 * Planned records that clash with what the target zone already holds: a CNAME
 * beside any other record of its name (at the zone apex, which Cloudflare
 * flattens, only beside A, AAAA or CNAME records), or other A/AAAA records of
 * the same name.
 */
function conflictingRecords(current: any[], wanted: Array<{ type: string; name: string; content?: string }>, zoneName: string) {
  const apex = normal(zoneName);
  return wanted.filter(record => !current.some(item => identity(item) === identity(record)) &&
    current.some(item => normal(item.name) === normal(record.name) && (
      ((item.type === 'CNAME' || record.type === 'CNAME') && (normal(record.name) !== apex || (ADDRESS.has(item.type) && ADDRESS.has(record.type)))) ||
      (item.type === record.type && ['A', 'AAAA'].includes(record.type) && !wanted.some(other => identity(other) === identity(item))))));
}

/**
 * What the pending target zone already holds when the plan is reviewed, for
 * example records staged in a zone added outside Typeroll. Records identical to
 * planned ones are kept as they are. Records the plan does not have stay in the
 * new zone and go live with it, so the owner acknowledges each one with the
 * items that do not move (they are part of the plan digest; a change before
 * apply_dns makes the plan stale). Clashing records are named now; apply_dns
 * refuses until they are removed. Typeroll never deletes them.
 */
export function reviewTargetRecords(targetRecords: any[], items: DnsPlanItem[], zoneName: string, mediaHosts: string[] = []): { manual: ManualItem[]; warnings: string[]; missing: string[] } {
  const wanted = items.filter(item => item.action !== 'skip').map(item => item.record);
  const own = targetRecords.filter(record => record.type !== 'SOA' && !(record.type === 'NS' && normal(record.name) === normal(zoneName)));
  const conflicts = conflictingRecords(own, wanted, zoneName);
  // A media host needs its name free: connecting it to the receiver's storage creates the record.
  const mediaHost = (record: any) => mediaHosts.includes(normal(record.name)) && ADDRESS.has(record.type);
  const blocking = own.filter(record => mediaHost(record) && record.meta?.read_only !== true);
  const clashing = new Set([...conflicts, ...blocking].map(record => normal(record.name)));
  const manual: ManualItem[] = [];
  for (const record of own) {
    if (wanted.some(item => identity(item) === identity(record)) || clashing.has(normal(record.name)) || mediaHost(record)) continue;
    manual.push({ kind: 'record', item: `${record.type} ${record.name} → ${record.content} (already in the new zone)`, reason: 'It was added to the new zone before this migration (not by Typeroll) and is not in the current zone. It stays and goes live when the new zone becomes active; delete it in the new account if it should not, then review again.' });
  }
  const missing = wanted.filter(item => !own.some(record => identity(record) === identity(item))).map(item => `${item.type} ${item.name} → ${item.content}`.slice(0, 300));
  const warnings = conflicts.length || blocking.length ? [`The new zone already has different records for ${[...clashing].join(', ')}. apply_dns refuses until you remove them in the new account (Typeroll does not delete records it did not create); then review again.`] : [];
  return { manual: manual.sort((a, b) => a.item.localeCompare(b.item)), warnings, missing };
}

/**
 * Create the reviewed records in the pending target zone. An identical record
 * already there is kept; a different record with the same name and type (or a
 * CNAME clash) stops before anything is written.
 */
export async function applyDnsPlan(provider: ProviderClient, zoneId: string, items: DnsPlanItem[], zoneName: string, mediaHosts: string[] = []): Promise<{ created: Array<{ id: string; type: string; name: string }>; kept: number }> {
  const current = await zoneRecords(provider, zoneId);
  const wanted = items.filter(item => item.action !== 'skip').map(item => item.record);
  const conflicts = [...conflictingRecords(current, wanted, zoneName), ...current.filter(record => mediaHosts.includes(normal(record.name)) && ADDRESS.has(record.type) && record.meta?.read_only !== true)];
  if (conflicts.length) throw new ConnectionError(`The new zone already has different records for ${[...new Set(conflicts.map(record => record.name))].join(', ')}. Remove them in the new account or review the DNS plan again; nothing was written.`, 409, 'target_zone_records_conflict');
  const created: Array<{ id: string; type: string; name: string }> = [];
  let kept = 0;
  for (const record of wanted) {
    const existing = current.find(item => identity(item) === identity(record));
    if (existing) {
      if (Boolean(existing.proxied) !== Boolean(record.proxied)) throw new ConnectionError(`The new zone has ${record.type} ${record.name} with a different proxy status. Fix it there or review the DNS plan again.`, 409, 'target_zone_records_conflict');
      kept++; continue;
    }
    const saved = await provider(`/zones/${zoneId}/dns_records`, { method: 'POST', body: record });
    created.push({ id: String(saved?.id ?? ''), type: record.type, name: record.name });
  }
  return { created, kept };
}

const typerollRule = (rule: any) => typeof rule?.ref === 'string' && rule.ref.startsWith('typeroll_');
const ruleBody = (rule: any) => Object.fromEntries(['ref', 'description', 'expression', 'action', 'action_parameters', 'enabled'].filter(key => rule[key] !== undefined).map(key => [key, rule[key]]));

/**
 * Copy Typeroll's own rules (redirects, HTML transport) to the target zone.
 * Rules of other owners are named, never copied. A refusal while the zone is
 * pending is reported, so the step runs again right after activation.
 */
export async function copyTyperollRules(source: ProviderClient, sourceZoneId: string, target: ProviderClient, targetZoneId: string): Promise<{ copied: string[]; not_copied: string[]; refused: string | null }> {
  const copied: string[] = [], notCopied: string[] = [];
  for (const phase of COPIED_RULE_PHASES) {
    let from: any;
    try { from = await source(`/zones/${sourceZoneId}/rulesets/phases/${phase}/entrypoint`, { missing: true }); }
    catch (error) {
      // A connection that may not read one kind of rule does not stop the move: the plan's manual list names it (zoneInventory).
      if (!(error instanceof ProviderError) || error.status >= 500 || error.status === 429) throw error;
      notCopied.push(`${phase}: the rules could not be read (HTTP ${error.status})`);
      continue;
    }
    const rules: any[] = Array.isArray(from?.rules) ? from.rules : [];
    for (const rule of rules.filter(rule => !typerollRule(rule))) notCopied.push(`${phase}: ${rule.description || rule.ref || rule.id}`);
    const ours = rules.filter(typerollRule);
    if (!ours.length) continue;
    try {
      const to = await target(`/zones/${targetZoneId}/rulesets/phases/${phase}/entrypoint`, { missing: true });
      const existing: any[] = Array.isArray(to?.rules) ? to.rules : [];
      const add = ours.filter(rule => {
        const same = existing.find(item => item.ref === rule.ref);
        if (!same) return true;
        if (stable(ruleBody(same)) !== stable(ruleBody(rule))) throw new ConnectionError(`The new zone already has a different rule ${rule.ref}. Remove it there, then continue the migration.`, 409, 'target_zone_rule_conflict');
        return false;
      });
      if (!add.length) { copied.push(...ours.map(rule => rule.ref)); continue; }
      if (!to) await target(`/zones/${targetZoneId}/rulesets`, { method: 'POST', body: { name: 'Typeroll', kind: 'zone', phase, rules: add.map(ruleBody) } });
      else for (const rule of add) await target(`/zones/${targetZoneId}/rulesets/${to.id}/rules`, { method: 'POST', body: ruleBody(rule) });
      copied.push(...ours.map(rule => rule.ref));
    } catch (error) {
      if (error instanceof ProviderError && error.status < 500 && error.status !== 429) return { copied, not_copied: notCopied, refused: `Cloudflare refused to write ${phase} rules in the new zone (HTTP ${error.status}${error.codes.length ? `, code ${error.codes.join(', ')}` : ''}).` };
      throw error;
    }
  }
  return { copied, not_copied: notCopied, refused: null };
}

/** Cloudflare's error codes for a zone that cannot be added. */
const ZONE_LIMIT_CODE = 1118;      // "You have exceeded the limit for adding zones. Please activate some zones."
const ZONE_EXISTS_CODE = 1061;     // "<name> already exists"

/** Names of the pending zones this connection can see in the account; null when they cannot be listed. */
export async function pendingZoneNames(provider: ProviderClient, accountId: string): Promise<string[] | null> {
  try {
    const zones = await provider(`/zones?account.id=${encodeURIComponent(accountId)}&status=pending&per_page=50`);
    return Array.isArray(zones) ? zones.filter((zone: any) => zone?.status === 'pending' && typeof zone.name === 'string').map((zone: any) => String(zone.name)).sort() : null;
  } catch { return null; }
}

/**
 * Create the zone, pending, in the target account. An existing pending zone of
 * the same name (also one created outside Typeroll) is adopted as it is; its
 * records are reviewed with the plan. Cloudflare's refusals become actionable
 * codes: the account's limit on pending zones (1118), a rate limit (any other
 * 429, with Retry-After), missing permission (403) and a zone this connection
 * cannot see (1061).
 */
export async function ensureTargetZone(provider: ProviderClient, accountId: string, name: string): Promise<{ zone: ZoneSummary; created: boolean }> {
  const existing = await findZone(provider, accountId, name);
  if (existing && existing.name === name) {
    if (existing.status === 'active') throw new ConnectionError(`${name} is already active in the target account. Choose the DNS switch mode instead.`, 409, 'target_zone_already_active');
    return { zone: existing, created: false };
  }
  const addYourself = `add ${name} yourself in Cloudflare → Add a domain (keep the current nameservers and skip the record scan), then run create_zone again; Typeroll uses that pending zone`;
  try {
    // jump_start false: Cloudflare must not import records on its own; only the reviewed plan is written.
    await provider('/zones', { method: 'POST', body: { account: { id: accountId }, name, type: 'full', jump_start: false } });
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    if (error.codes.includes(ZONE_LIMIT_CODE)) {
      const pending = await pendingZoneNames(provider, accountId);
      const listed = pending === null ? 'Typeroll cannot list them with this connection' : pending.length ? `pending now: ${pending.join(', ')}` : 'this connection sees none of them';
      throw new ConnectionError(`Cloudflare refuses to add another zone to the target account: it has reached its limit of zones waiting for activation (Cloudflare code ${ZONE_LIMIT_CODE}; ${listed}). Activate some of them (finish their nameserver change) or remove the ones you no longer need in Cloudflare, or ${addYourself}.`,
        409, 'target_zone_limit', { cloudflare_code: ZONE_LIMIT_CODE, pending_zones: pending ?? null, retryable: false });
    }
    if (error.status === 429) {
      const wait = error.retryAfter ?? 60;
      throw new ConnectionError(`Cloudflare is rate limiting zone creation in the target account (HTTP 429${error.codes.length ? `, code ${error.codes.join(', ')}` : ''}). Nothing was created. Run create_zone again in ${wait} seconds.`,
        503, 'zone_create_rate_limited', { cloudflare_codes: error.codes, retry_after_seconds: wait, retryable: true });
    }
    if (error.codes.includes(ZONE_EXISTS_CODE)) {
      throw new ConnectionError(`${name} already exists in Cloudflare, but this connection cannot see it in the target account. If it is in the target account, give the connection Zone Read and Zone Write for it and run create_zone again; if it belongs to another account, remove it there first.`, 409, 'target_zone_not_visible', { cloudflare_code: ZONE_EXISTS_CODE });
    }
    if (error.status === 403) throw new ConnectionError(`Cloudflare refused to create the zone ${name} in the target account: this connection may not add domains. Add ${name} yourself in Cloudflare → Add a domain (keep the current nameservers and skip the record scan), then run create_zone again; Typeroll uses that pending zone.`, 409, 'zone_create_permission_required');
    throw error;
  }
  const zone = await findZone(provider, accountId, name);
  if (!zone || zone.name !== name) throw new ConnectionError('Cloudflare did not return the new zone. Run create_zone again.', 502);
  return { zone, created: true };
}

/** The nameservers the public DNS currently delegates the zone to. Null when that cannot be read. */
export async function publicNameServers(zoneName: string): Promise<string[] | null> {
  try { return (await new Resolver({ timeout: 3000, tries: 2 }).resolveNs(zoneName)).map(normal).sort(); }
  catch { return null; }
}

export const sameNameServers = (actual: string[] | null, expected: string[] | undefined) =>
  !!actual?.length && !!expected?.length && JSON.stringify([...actual].map(normal).sort()) === JSON.stringify([...expected].map(normal).sort());

/** Rule phases whose rules stay in the old zone unless they are Typeroll's own (copied). */
const INVENTORIED_PHASES = ['http_request_firewall_custom', 'http_request_firewall_managed', 'http_ratelimit', 'http_request_cache_settings', 'http_request_origin',
  'http_request_transform', 'http_request_late_transform', 'http_response_headers_transform', 'http_response_compression', 'http_config_settings', 'http_request_dynamic_redirect', 'http_request_redirect'];

/**
 * Everything in the current zone that the reviewed copy does not carry over:
 * records Cloudflare manages itself (R2 and Workers custom domains, Email
 * Routing), rules that are not Typeroll's, page rules, Workers routes, Email
 * Routing and zone settings that differ from a new zone's defaults. The owner
 * acknowledges the list before anything is written; what cannot be read is
 * listed too, never assumed empty.
 */
export async function zoneInventory(provider: ProviderClient, zoneId: string, records: any[]): Promise<ManualItem[]> {
  const items: ManualItem[] = [];
  const unreadable = (what: string, error: unknown) => items.push({ kind: 'unreadable', item: what, reason: `Typeroll could not read it (${error instanceof ProviderError ? `HTTP ${error.status}` : 'unavailable'}); check it in the current zone and recreate it in the new account if needed.` });
  for (const record of records) {
    if (record.meta?.read_only === true) items.push({ kind: 'record', item: `${record.type} ${record.name} → ${record.content}`, reason: 'Cloudflare manages this record for a product in the current account (for example an R2 or Workers custom domain, or Email Routing); it is not copied. Set the product up again in the new account.' });
  }
  for (const phase of INVENTORIED_PHASES) {
    try {
      const set = await provider(`/zones/${zoneId}/rulesets/phases/${phase}/entrypoint`, { missing: true });
      for (const rule of Array.isArray(set?.rules) ? set.rules : []) {
        if (typeof rule?.ref === 'string' && rule.ref.startsWith('typeroll_') && (COPIED_RULE_PHASES as readonly string[]).includes(phase)) continue;
        items.push({ kind: 'rule', item: `${phase}: ${rule.description || rule.ref || rule.id}`, reason: 'Not copied: it is not Typeroll\'s. Recreate it in the new zone if you still need it.' });
      }
    } catch (error) { if (!(error instanceof ProviderError) || error.status >= 500) throw error; unreadable(`${phase} rules`, error); }
  }
  const read = async (what: string, route: string) => {
    try { return await provider(route, { missing: true }); }
    catch (error) { if (!(error instanceof ProviderError) || error.status >= 500) throw error; unreadable(what, error); return undefined; }
  };
  const pageRules = await read('page rules', `/zones/${zoneId}/pagerules`);
  for (const rule of Array.isArray(pageRules) ? pageRules : []) items.push({ kind: 'page_rule', item: `Page rule ${rule.targets?.[0]?.constraint?.value ?? rule.id}`, reason: 'Page rules are not copied. Recreate it in the new zone.' });
  const routes = await read('Workers routes', `/zones/${zoneId}/workers/routes`);
  for (const route of Array.isArray(routes) ? routes : []) items.push({ kind: 'workers_route', item: `Workers route ${route.pattern} → ${route.script ?? 'no script'}`, reason: 'Workers routes belong to the current account. Set the Worker up in the new account.' });
  const email = await read('Email Routing', `/zones/${zoneId}/email/routing`);
  if (email?.enabled === true) items.push({ kind: 'email_routing', item: 'Email Routing', reason: 'Email Routing is enabled. Enable it in the new zone and recreate its rules and addresses; mail may bounce until then.' });
  const setting = async (id: string) => (await read(`setting ${id}`, `/zones/${zoneId}/settings/${id}`))?.value;
  const ssl = await setting('ssl');
  if (ssl !== undefined && ssl !== 'full') items.push({ kind: 'setting', item: `SSL/TLS mode ${ssl}`, reason: 'Set the same SSL/TLS encryption mode in the new zone.' });
  const hsts = (await setting('security_header'))?.strict_transport_security;
  if (hsts?.enabled === true) items.push({ kind: 'setting', item: `HSTS (max-age ${hsts.max_age ?? '?'}${hsts.include_subdomains ? ', include subdomains' : ''}${hsts.preload ? ', preload' : ''})`, reason: 'Enable HSTS with the same values in the new zone.' });
  if (await setting('always_use_https') === 'on') items.push({ kind: 'setting', item: 'Always Use HTTPS', reason: 'Turn it on in the new zone.' });
  const tls = await setting('min_tls_version');
  if (tls !== undefined && tls !== '1.0') items.push({ kind: 'setting', item: `Minimum TLS version ${tls}`, reason: 'Set the same minimum TLS version in the new zone.' });
  return items;
}

/**
 * A zone signed with DNSSEC cannot change account without taking the domain
 * down: resolvers reject the new zone's answers while the registrar still
 * publishes the old DS record. The move waits until DNSSEC is off in the
 * current zone and the parent publishes no DS record; anything unreadable
 * blocks too.
 */
export async function dnssecBlockers(provider: ProviderClient, zoneId: string, zoneName: string, dsRecords: (zone: string) => Promise<string[] | null>): Promise<Array<{ code: string; message: string }>> {
  const blockers: Array<{ code: string; message: string }> = [];
  let status: string | null = null;
  try { status = String((await provider(`/zones/${zoneId}/dnssec`))?.status ?? '') || null; }
  catch (error) { if (!(error instanceof ProviderError) || error.status >= 500) throw error; }
  if (status === null) blockers.push({ code: 'dnssec_unverified', message: `Typeroll could not read whether DNSSEC is on for ${zoneName}. A signed zone cannot move without downtime; check DNS → Settings → DNSSEC in the current account, then check again.` });
  else if (status !== 'disabled') blockers.push({ code: 'dnssec_enabled', message: `DNSSEC is ${status} for ${zoneName}. Moving a signed zone takes the domain down. Disable DNSSEC in the current zone, remove the DS record at the registrar, wait until it has expired (at least a day), then check again.` });
  const ds = await dsRecords(zoneName);
  if (ds === null) blockers.push({ code: 'dnssec_unverified', message: `Typeroll could not read whether the registrar publishes a DS record for ${zoneName}. Check again in a moment.` });
  else if (ds.length) blockers.push({ code: 'ds_record_present', message: `The registrar still publishes a DS record for ${zoneName}. Remove it at the registrar and wait until it has expired (at least a day), then check again.` });
  return blockers;
}

/** DS records the parent zone publishes, read over DNS over HTTPS. Null when that cannot be read. */
export async function publicDsRecords(zoneName: string, fetchImpl: typeof fetch = fetch): Promise<string[] | null> {
  try {
    const response = await withoutRedirects(fetchImpl)(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(zoneName)}&type=DS`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return null;
    const body = await response.json() as { Status?: number; Answer?: Array<{ type?: number; data?: string }> };
    if (body.Status !== 0 && body.Status !== 3) return null;
    return (body.Answer ?? []).filter(answer => answer.type === 43).map(answer => String(answer.data ?? ''));
  } catch { return null; }
}

/**
 * Where the domain is registered, read from Cloudflare Registrar in one account.
 * A domain registered with Cloudflare does not change nameservers at a
 * registrar: it moves between accounts (start in the current account, accept in
 * the new one), and Cloudflare manages its DS record.
 */
export interface RegistrarInfo {
  /** cloudflare: registered with Cloudflare Registrar in the account read; other: not there; unknown: could not be read. */
  registrar: 'cloudflare' | 'other' | 'unknown';
  current_registrar: string | null;
  /** The nameservers the registration delegates to. */
  name_servers: string[] | null;
  /** Reasons Cloudflare gives why the domain cannot move between accounts now. */
  move_ineligible: string[];
  error?: string;
}

/**
 * Read the registration from the Registrar API (`/registrar/registrations`). It names neither nameservers nor why
 * a move between accounts is refused, so `move_ineligible` holds only what the registration itself shows; Cloudflare
 * checks the rest when the move is started. The older `/registrar/domains` resource, which had both, reached its end
 * of life on 2026-09-27; it is still asked when the new one has no answer, and trusted only when it answers.
 */
export async function readRegistrar(provider: ProviderClient, accountId: string, name: string, now = Date.now()): Promise<RegistrarInfo> {
  const root = `/accounts/${encodeURIComponent(accountId)}/registrar`;
  let refused: ProviderError | null = null;
  const read = async (route: string, retired = false) => {
    try { return await provider(route, { missing: true }); }
    catch (error) {
      // Whatever a retired endpoint answers says nothing about the registration.
      if (error instanceof ProviderError && (retired || error.status < 500)) { refused ??= error; return null; }
      throw error;
    }
  };
  const registration = await read(`${root}/registrations/${encodeURIComponent(name)}`);
  if (registration) {
    const reasons: string[] = [];
    const status = String(registration.status ?? 'active');
    if (status !== 'active') reasons.push(`the registration is ${status}`);
    const created = Date.parse(String(registration.created_at ?? ''));
    if (Number.isFinite(created) && now - created < 10 * 86_400_000) reasons.push('it was registered less than 10 days ago');
    return { registrar: 'cloudflare', current_registrar: 'Cloudflare', name_servers: null, move_ineligible: reasons };
  }
  const domain = await read(`${root}/domains/${encodeURIComponent(name)}`, true);
  const unanswered = refused as ProviderError | null;
  if (!domain) {
    return unanswered ? { registrar: 'unknown', current_registrar: null, name_servers: null, move_ineligible: [], error: `HTTP ${unanswered.status}` }
      : { registrar: 'other', current_registrar: null, name_servers: null, move_ineligible: [] };
  }
  const cloudflare = domain.cloudflare_registration === true || /^cloudflare/i.test(String(domain.current_registrar ?? ''));
  const reasons = Array.isArray(domain.domain_move?.ineligibility_reasons) ? domain.domain_move.ineligibility_reasons.map((reason: unknown) => typeof reason === 'string' ? reason : JSON.stringify(reason)) : [];
  return { registrar: cloudflare ? 'cloudflare' : 'other', current_registrar: typeof domain.current_registrar === 'string' ? domain.current_registrar : null,
    name_servers: Array.isArray(domain.name_servers) ? domain.name_servers.map(normal).sort() : null, move_ineligible: cloudflare ? reasons : [] };
}

/** Certificate states that are, or become, usable when a pending zone is activated. */
const READY_CERTIFICATES = new Set(['active', 'pending_deployment', 'holding_deployment']);

/** Which of these hosts a certificate of the zone covers already. What cannot be read counts as not covered. */
export async function certificateCover(provider: ProviderClient, zoneId: string, hosts: string[]): Promise<{ readable: boolean; missing: string[] }> {
  let packs: any;
  try { packs = await provider(`/zones/${zoneId}/ssl/certificate_packs?status=all`, { missing: true }); }
  catch (error) { if (!(error instanceof ProviderError) || error.status >= 500) throw error; packs = null; }
  if (!Array.isArray(packs)) return { readable: false, missing: hosts };
  const names = new Set<string>(packs.filter(pack => READY_CERTIFICATES.has(String(pack?.status))).flatMap(pack => Array.isArray(pack.hosts) ? pack.hosts.map(normal) : []));
  return { readable: true, missing: hosts.filter(host => !names.has(normal(host)) && !names.has(`*.${normal(host).split('.').slice(1).join('.')}`)) };
}

/** Days Cloudflare keeps a zone pending on the Free plan before it deletes it. */
const PENDING_ZONE_DAYS = 28;
/** When Cloudflare deletes the pending target zone; null when it is active, on a paid plan or its age is unknown. */
export function pendingZoneExpiry(zone: { target_status: string | null; target_created_on?: string | null; target_plan?: string | null } | null | undefined): string | null {
  const created = Date.parse(zone?.target_created_on ?? '');
  if (zone?.target_status !== 'pending' || !Number.isFinite(created) || (zone.target_plan && zone.target_plan !== 'free')) return null;
  return new Date(created + PENDING_ZONE_DAYS * 86_400_000).toISOString();
}

/** How a zone gets back to the old account, for the way the domain is registered. */
export function moveBackSteps(zoneName: string, sourceNameServers: string[], registrar: RegistrarInfo['registrar'] | null | undefined): string {
  if (registrar === 'cloudflare') {
    return `${zoneName} is registered with Cloudflare Registrar, so it has to be moved back to the old account in Cloudflare (Domain Registration), and its nameservers there must be ${sourceNameServers.join(', ')}. Cloudflare locks a domain for 30 days after a move and does not say whether that blocks a move back; ask Cloudflare support. Otherwise fix the new account instead.`;
  }
  return `At the registrar, set the nameservers of ${zoneName} back to ${sourceNameServers.join(', ')}.`;
}

/** The steps that change who serves the zone, for the way the domain is registered. */
export function nameServerSteps(zoneName: string, targetNameServers: string[], registrar: RegistrarInfo['registrar'] | null | undefined): string {
  const servers = targetNameServers.length ? targetNameServers.join(', ') : 'the ones Cloudflare shows for the new zone';
  if (registrar === 'cloudflare') {
    return `${zoneName} is registered with Cloudflare Registrar, so its nameservers do not change at a registrar: move the domain between Cloudflare accounts, which Cloudflare offers only in its dashboard. In the current account start the move to the target account (Domain Registration → Manage domains → ${zoneName} → Configuration); in the target account accept it under Domain Registration → Manage domains within 5 days. After the move Cloudflare locks the domain against transfers for 30 days, so treat it as final. Call expect_activation after accepting; Typeroll then checks that the registration and public DNS use the new zone's nameservers (${servers}). Leave DNSSEC off in the current zone; enable it in the new zone only after the migration has committed (Cloudflare Registrar adds the DS record).`;
  }
  // Cloudflare's API does not list every registration it holds, so "not found" is not proof of another registrar.
  const hint = ` (If ${zoneName} is registered with Cloudflare Registrar, move it between Cloudflare accounts instead: start the move in the current account and accept it in the target account within 5 days${registrar === 'unknown' ? '; Typeroll could not read the registration' : ''}.)`;
  return `At the registrar, set the nameservers of ${zoneName} to ${servers}. Then call expect_activation; Typeroll checks for up to a day. check_activation checks once now.${hint}`;
}
