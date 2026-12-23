// Site DNS records: the one service behind the portal, the public API, MCP
// and the platform operator. It binds a site to the Cloudflare zone holding
// its website host (explicitly, by an organization owner or administrator),
// re-checks that binding on every call, and applies the same protection,
// quota, concurrency, rate-limit and audit rules for every caller.
//
// Cloudflare account ids and tokens stay inside: views carry zone names and
// plans only.

import { fallBack, ignoreError, logSkipped } from '../../runtime/error-log';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  isArchivedSite, paths, roleCanManageOrganization, SITE_DNS_AUDIT_RETENTION_DAYS, SITE_DNS_EMAIL_PRESET, siteDnsPaths,
  type Member, type Site, type SiteDnsAccessLevel, type SiteDnsAuditAction, type SiteDnsAuditEntry, type SiteDnsAuditView,
  type SiteDnsOverviewEntry, type SiteDnsProtectionRule, type SiteDnsQuota, type SiteDnsRecord, type SiteDnsScope,
  type SiteDnsState, type SiteDnsStatus, type SiteMember,
} from '@typeroll/shared';
import { getStore } from '../../datastore';
import { accessDecisions } from '../../access-provider';
import { rateLimit } from '../../rate-limit';
import { cloudflareClient } from '../cloudflare-oauth';
import { ConnectionError, getConnection } from '../connections';
import { cloudflareAccountOrganizations } from '../cloudflare-account-claims';
import { getOrganizationDomains, organizationDomainConfigPath, siteDomainConfigPath, siteDomainHosts, type DomainConfiguration, type OrganizationDomains } from '../domain-config';
import { listHostingGroups, siteHostingGroup } from '../hosting-groups';
import { ProviderError, type ProviderClient } from '../providers.mjs';
import type { SiteDnsActor } from './access';
import { mapCloudflareDnsError, SiteDnsError } from './errors';
import { parseProtectionRules, type ScopedRule, type ZoneRules } from './rules';
import {
  auditRecord, createSiteRecord, deleteSiteRecord, listSiteRecords, requestedRecord, updateSiteRecord, zoneQuota,
  type DnsZoneRef, type RecordChange, type ZoneSession,
} from './zone-records';

export const SITE_DNS_FEATURE_ENV = 'TYPEROLL_SITE_DNS_RECORDS';
/** Rate limits: reads per person or key, changes per person and per site, Cloudflare calls per account. */
export const SITE_DNS_LIMITS = {
  reads: { limit: 120, windowMs: 60_000 },
  writes: { limit: 20, windowMs: 10 * 60_000 },
  siteWrites: { limit: 200, windowMs: 24 * 60 * 60_000 },
  provider: { limit: 100, windowMs: 5 * 60_000 },
} as const;

export interface SiteRef { orgId: string; siteId: string }

/** The binding of a site to its zone. Internal: never returned to a caller. */
export interface SiteDnsBinding {
  group_id: string;
  account: 'hosting' | 'organization';
  account_id: string;
  zone_id: string;
  zone_name: string;
  website_host: string;
  plan: SiteDnsQuota['plan'];
  created_on: string | null;
}

export interface SiteDnsSettings {
  enabled: boolean;
  revision: string;
  scope: SiteDnsScope | null;
  binding: SiteDnsBinding | null;
  rules: SiteDnsProtectionRule[];
  enabled_at: string | null;
  enabled_by: string | null;
  updated_at: string | null;
  updated_by: string | null;
  last_state?: SiteDnsState | null;
  last_quota?: SiteDnsQuota | null;
  last_checked_at?: string | null;
  last_change_at?: string | null;
}

export interface OrganizationDnsRules { revision: string; rules: SiteDnsProtectionRule[]; updated_at: string | null; updated_by: string | null }

export function siteDnsFeatureEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = (env[SITE_DNS_FEATURE_ENV] ?? '').trim().toLowerCase();
  return value !== 'off' && value !== 'false' && value !== '0';
}

function assertFeature(): void {
  if (!siteDnsFeatureEnabled()) throw new SiteDnsError('DNS records are not available on this installation.', 404, 'dns_feature_disabled');
}

const ID = /^[A-Za-z0-9_-]{1,128}$/;
function assertRef(ref: SiteRef): void {
  if (!ID.test(ref.orgId) || !ID.test(ref.siteId)) throw new SiteDnsError('Site not found', 404, 'not_found');
}

const newRuleId = () => `rule_${randomBytes(8).toString('hex')}`;
const auditId = (now: number) => `${String(now).padStart(15, '0')}-${randomBytes(6).toString('hex')}`;
const nowIso = () => new Date().toISOString();

// ── Settings ──────────────────────────────────────────────────────────────

const EMPTY_SETTINGS = (): SiteDnsSettings => ({ enabled: false, revision: randomUUID(), scope: null, binding: null, rules: [], enabled_at: null, enabled_by: null, updated_at: null, updated_by: null });

export async function readSiteDnsSettings(ref: SiteRef): Promise<SiteDnsSettings & { id?: string }> {
  return (await getStore().getDoc<SiteDnsSettings>(siteDnsPaths.settings(ref.orgId, ref.siteId))) ?? EMPTY_SETTINGS();
}

export async function readOrganizationDnsRules(orgId: string): Promise<OrganizationDnsRules & { id?: string }> {
  return (await getStore().getDoc<OrganizationDnsRules>(siteDnsPaths.organizationRules(orgId))) ?? { revision: randomUUID(), rules: [], updated_at: null, updated_by: null };
}

function stripId<T extends object>(doc: T): Omit<T, 'id'> {
  const { id: _id, ...rest } = doc as T & { id?: string };
  void _id;
  return rest;
}

// ── Zone discovery ────────────────────────────────────────────────────────

interface RawZone { id: string; name: string; status: string; type?: string; created_on?: string; name_servers?: string[]; plan?: { legacy_id?: string }; account?: { id?: string } }
interface ZoneSource { groupId: string; account: 'hosting' | 'organization'; accountId: string; provider: ProviderClient }

function planOf(zone: RawZone): SiteDnsQuota['plan'] {
  const plan = zone.plan?.legacy_id;
  return plan === 'free' || plan === 'pro' || plan === 'business' || plan === 'enterprise' ? plan : 'unknown';
}

/** The Hosting Group's connection first, then the organization's (Default), each account once. */
async function zoneSources(orgId: string, siteId: string): Promise<{ sources: ZoneSource[]; unavailable: boolean }> {
  const group = await siteHostingGroup(orgId, siteId);
  const sources: ZoneSource[] = [];
  let unavailable = false;
  for (const id of [...new Set([group.id, 'default'])]) {
    const connection = await getConnection(orgId, 'cloudflare', id);
    if (connection.status !== 'connected' || !connection.cloudflare) continue;
    if (sources.some(source => source.accountId === connection.cloudflare!.account_id)) continue;
    try {
      sources.push({ groupId: id, account: id === group.id ? 'hosting' : 'organization', accountId: connection.cloudflare.account_id, provider: await cloudflareClient(orgId, fetch, undefined, id) });
    } catch (error) { logSkipped('service/zoneSources/push', error); unavailable = true; }
  }
  return { sources, unavailable };
}

async function findRawZone(provider: ProviderClient, accountId: string, host: string): Promise<RawZone | null> {
  const labels = host.split('.');
  for (let offset = 0; offset < labels.length - 1; offset++) {
    const name = labels.slice(offset).join('.');
    const zones: RawZone[] = await provider(`/zones?account.id=${encodeURIComponent(accountId)}&name=${encodeURIComponent(name)}&per_page=50`);
    const zone = (zones ?? []).find(candidate => candidate.name === name && candidate.account?.id === accountId);
    if (zone) return zone;
  }
  return null;
}

const under = (name: string, zone: string) => name === zone || name.endsWith(`.${zone}`);
/** example.com ↔ www.example.com: the website host's counterpart redirects to it. */
const counterpart = (host: string) => host.startsWith('www.') ? host.slice(4) : `www.${host}`;

function websiteHostOf(config: DomainConfiguration): string | null {
  return config.active?.website_host ?? config.published?.hosts.website_host ?? config.desired.website_host ?? null;
}

async function readSite(ref: SiteRef): Promise<Site & { id: string }> {
  assertRef(ref);
  const site = await getStore().getDoc<Site>(paths.site(ref.orgId, ref.siteId));
  if (!site) throw new SiteDnsError('Site not found', 404, 'not_found');
  return site;
}

async function domainConfig(ref: SiteRef): Promise<DomainConfiguration | null> {
  return getStore().getDoc<DomainConfiguration>(siteDomainConfigPath(ref.orgId, ref.siteId));
}

/**
 * The organizations whose sites may have records in a zone of this Cloudflare account: the site's own, and every
 * other organization with sites in the same account. A zone in a shared account can serve several of them.
 */
async function zoneOrganizations(orgId: string, accountId: string): Promise<string[]> {
  return [...new Set([orgId, ...await cloudflareAccountOrganizations(accountId)])];
}

/** Addresses of an organization itself (site address bases, the shared media host). A zone holding one is never a customer zone. */
async function organizationHosts(orgId: string, accountId: string): Promise<string[]> {
  const domains = await getOrganizationDomains(orgId);
  const groups = await listHostingGroups(orgId).catch(fallBack('service/organizationHosts/listHostingGroups', []));
  const hosts: Array<string | null | undefined> = [domains.sites_domain, domains.media_host, ...groups.map(group => group.sites_domain)];
  for (const org of await zoneOrganizations(orgId, accountId)) {
    if (org === orgId) continue;
    // Another organization's settings are read as stored: reading them never creates its defaults.
    const stored = await getStore().getDoc<OrganizationDomains>(organizationDomainConfigPath(org));
    const others = await getStore().listDocs<{ sites_domain?: string | null }>(`${paths.org(org)}/hosting_groups`);
    hosts.push(stored && Object.hasOwn(stored, 'sites_domain') ? stored.sites_domain : stored?.default_domain,
      stored && Object.hasOwn(stored, 'media_host') ? stored.media_host : stored?.default_domain,
      ...others.filter(group => group.id !== 'default').map(group => group.sites_domain));
  }
  return hosts.filter((host): host is string => Boolean(host));
}

/** Hosts other sites use inside `zone`, with their www counterparts: sites of the organization and of every other organization in the account. */
async function foreignHosts(ref: SiteRef, zone: string, accountId: string): Promise<string[]> {
  const store = getStore();
  const hosts = new Set<string>();
  for (const org of await zoneOrganizations(ref.orgId, accountId)) {
    for (const site of await store.listDocs<Site>(paths.sites(org))) {
      if (org === ref.orgId && site.id === ref.siteId) continue;
      const config = await store.getDoc<DomainConfiguration>(siteDomainConfigPath(org, site.id));
      if (!config) continue;
      const held = siteDomainHosts(config);
      for (const host of [...held.exclusive, ...held.media.map(entry => entry.host)]) {
        if (!under(host, zone)) continue;
        hosts.add(host);
        const pair = counterpart(host);
        if (under(pair, zone) && pair !== zone) hosts.add(pair);
      }
    }
  }
  return [...hosts].sort();
}

function ownNames(config: DomainConfiguration, zone: string) {
  const held = siteDomainHosts(config);
  const traffic = new Set<string>();
  for (const host of held.exclusive) {
    if (!under(host, zone)) continue;
    traffic.add(host);
    const pair = counterpart(host);
    if (under(pair, zone)) traffic.add(pair);
  }
  const media = new Set(held.media.map(entry => entry.host).filter(host => under(host, zone)));
  const validation = new Set<string>();
  for (const preparation of [config.preparation, config.approved_preparation]) {
    for (const requirement of preparation?.requirements ?? []) {
      if (requirement.type === 'TXT' && under(requirement.name, zone)) validation.add(requirement.name.toLowerCase());
    }
  }
  return { traffic, media, validation };
}

/** In subtree scope, the names the site manages: its website host, or the domain when the host is its www name. */
function scopeHostFor(websiteHost: string, zone: string): string {
  return websiteHost.startsWith('www.') && under(websiteHost.slice(4), zone) ? websiteHost.slice(4) : websiteHost;
}

type Discovery =
  | { ok: true; source: ZoneSource; zone: RawZone; websiteHost: string; shared: boolean }
  | { ok: false; state: SiteDnsState; message: string; action: string | null; zone?: RawZone | null; websiteHost: string | null };

const STATE_TEXT: Record<Exclude<SiteDnsState, 'available'>, { message: string; action: string | null }> = {
  dns_feature_disabled: { message: 'DNS records are not available on this installation.', action: null },
  dns_not_enabled: { message: 'DNS records for this site are not managed in Typeroll yet.', action: 'An owner or administrator of the organization can turn on DNS management for this site.' },
  dns_no_website_host: { message: 'The site has no website address yet, so there is no domain to manage.', action: 'Add the website address under Publishing first.' },
  dns_external: { message: 'The site’s domain is not in a Cloudflare account connected to the organization, so its DNS is managed elsewhere.', action: 'Change DNS records where the domain’s DNS is hosted, or ask the organization to move the domain to its Cloudflare account.' },
  dns_zone_pending: { message: 'The domain was added to Cloudflare but is not active yet: Cloudflare has not seen its nameservers at the registrar.', action: 'Change the nameservers at the registrar to the ones shown, then wait until Cloudflare marks the domain active.' },
  dns_partial_zone: { message: 'The domain uses a partial (CNAME) setup in Cloudflare, so its DNS records are hosted elsewhere and changes here would not take effect.', action: 'Change DNS records at the domain’s DNS provider.' },
  dns_access_not_granted: { message: 'Typeroll has no permission to read or change DNS records in the organization’s Cloudflare account.', action: 'An organization administrator can grant DNS access under Publishing → Cloudflare.' },
  dns_connection_unavailable: { message: 'The organization’s Cloudflare connection is not available right now.', action: 'An organization administrator can reconnect Cloudflare under Publishing.' },
  dns_zone_ineligible: { message: 'This domain also holds the organization’s own Typeroll addresses, so it cannot be managed from a single site.', action: 'The organization manages this domain in Cloudflare.' },
  dns_zone_ambiguous: { message: 'The domain is active in more than one connected Cloudflare account.', action: 'The organization must remove the domain from one of the accounts.' },
  dns_binding_stale: { message: 'The site’s domain changed since DNS management was turned on.', action: 'An owner or administrator of the organization can turn DNS management on again for the new domain.' },
};

function failure(state: Exclude<SiteDnsState, 'available'>, websiteHost: string | null, zone?: RawZone | null): Discovery {
  return { ok: false, state, ...STATE_TEXT[state], websiteHost, zone: zone ?? null };
}

async function discover(ref: SiteRef, config: DomainConfiguration | null): Promise<Discovery> {
  const websiteHost = config ? websiteHostOf(config) : null;
  if (!websiteHost) return failure('dns_no_website_host', null);
  if ((config?.active_dns_mode ?? config?.dns_mode) === 'external') return failure('dns_external', websiteHost);
  const { sources, unavailable } = await zoneSources(ref.orgId, ref.siteId);
  const found: Array<{ source: ZoneSource; zone: RawZone }> = [];
  let denied = false;
  for (const source of sources) {
    try {
      const zone = await findRawZone(source.provider, source.accountId, websiteHost);
      if (zone) found.push({ source, zone });
    } catch (error) {
      if (error instanceof ProviderError && (error.status === 401 || error.status === 403)) denied = true;
      else if (error instanceof ProviderError || error instanceof ConnectionError) return failure('dns_connection_unavailable', websiteHost);
      else throw error;
    }
  }
  if (!found.length) return failure(denied ? 'dns_access_not_granted' : unavailable ? 'dns_connection_unavailable' : sources.length ? 'dns_external' : 'dns_connection_unavailable', websiteHost);
  const longest = Math.max(...found.map(entry => entry.zone.name.length));
  const closest = found.filter(entry => entry.zone.name.length === longest);
  const active = closest.filter(entry => entry.zone.status === 'active');
  if (active.length > 1) return failure('dns_zone_ambiguous', websiteHost, active[0].zone);
  const chosen = active[0] ?? closest[0];
  if (chosen.zone.status !== 'active') return failure('dns_zone_pending', websiteHost, chosen.zone);
  if (chosen.zone.type && chosen.zone.type !== 'full') return failure('dns_partial_zone', websiteHost, chosen.zone);
  if ((await organizationHosts(ref.orgId, chosen.source.accountId)).some(host => under(host, chosen.zone.name))) return failure('dns_zone_ineligible', websiteHost, chosen.zone);
  const shared = (await foreignHosts(ref, chosen.zone.name, chosen.source.accountId)).length > 0;
  return { ok: true, source: chosen.source, zone: chosen.zone, websiteHost, shared };
}

function zoneView(zone: RawZone | null | undefined): SiteDnsStatus['zone'] {
  if (!zone) return null;
  return { name: zone.name, status: zone.status, plan: planOf(zone), name_servers: Array.isArray(zone.name_servers) ? zone.name_servers.filter(server => typeof server === 'string') : [] };
}

// ── Opening a bound zone ──────────────────────────────────────────────────

interface OpenZone { session: ZoneSession; settings: SiteDnsSettings & { id?: string }; binding: SiteDnsBinding; zone: RawZone; websiteHost: string; orgRules: SiteDnsProtectionRule[] }

async function rulesFor(ref: SiteRef, config: DomainConfiguration, binding: SiteDnsBinding, scope: SiteDnsScope, siteRules: SiteDnsProtectionRule[], orgRules: SiteDnsProtectionRule[], level: SiteDnsAccessLevel): Promise<ZoneRules> {
  const zone = binding.zone_name;
  const names = ownNames(config, zone);
  const rules: ScopedRule[] = [...orgRules.map(rule => ({ ...rule, source: 'organization' as const })), ...siteRules.map(rule => ({ ...rule, source: 'site' as const }))];
  return {
    zone, scope,
    scopeHost: scope === 'subtree' ? scopeHostFor(binding.website_host, zone) : null,
    foreignHosts: await foreignHosts(ref, zone, binding.account_id),
    trafficNames: names.traffic, mediaNames: names.media, validationNames: names.validation,
    rules, level,
  };
}

/** The bound zone, re-checked: still active, full, in the same account, and still holding the website host. */
async function openZone(ref: SiteRef, actor: SiteDnsActor): Promise<OpenZone> {
  assertFeature();
  const settings = await readSiteDnsSettings(ref);
  if (!settings.enabled || !settings.binding || !settings.scope) throw new SiteDnsError(STATE_TEXT.dns_not_enabled.message, 409, 'dns_not_enabled');
  const binding = settings.binding;
  const config = await domainConfig(ref);
  const websiteHost = config ? websiteHostOf(config) : null;
  if (!config || websiteHost !== binding.website_host || !under(websiteHost, binding.zone_name)) {
    throw new SiteDnsError(STATE_TEXT.dns_binding_stale.message, 409, 'dns_binding_stale');
  }
  const connection = await getConnection(ref.orgId, 'cloudflare', binding.group_id).catch(fallBack('service/openZone/getConnection', null));
  if (!connection || connection.status !== 'connected' || connection.cloudflare?.account_id !== binding.account_id) {
    throw new SiteDnsError(STATE_TEXT.dns_binding_stale.message, 409, 'dns_binding_stale');
  }
  let provider: ProviderClient;
  try { provider = await cloudflareClient(ref.orgId, fetch, undefined, binding.group_id); } catch (error) { return mapCloudflareDnsError(error); }
  let zone: RawZone | null;
  try { zone = await provider(`/zones/${encodeURIComponent(binding.zone_id)}`, { missing: true }); } catch (error) { return mapCloudflareDnsError(error); }
  if (!zone || zone.name !== binding.zone_name || zone.account?.id !== binding.account_id) throw new SiteDnsError(STATE_TEXT.dns_binding_stale.message, 409, 'dns_binding_stale');
  if (zone.status !== 'active') throw new SiteDnsError(STATE_TEXT.dns_zone_pending.message, 409, 'dns_zone_pending');
  if (zone.type && zone.type !== 'full') throw new SiteDnsError(STATE_TEXT.dns_partial_zone.message, 409, 'dns_partial_zone');
  if ((await organizationHosts(ref.orgId, binding.account_id)).some(host => under(host, zone!.name))) throw new SiteDnsError(STATE_TEXT.dns_zone_ineligible.message, 409, 'dns_zone_ineligible');
  const orgRules = (await readOrganizationDnsRules(ref.orgId)).rules;
  const rules = await rulesFor(ref, config, binding, settings.scope, settings.rules, orgRules, actor.level);
  const zoneRef: DnsZoneRef = { id: binding.zone_id, name: binding.zone_name, plan: planOf(zone), created_on: zone.created_on ?? binding.created_on };
  return { session: { provider, zone: zoneRef, rules }, settings, binding, zone, websiteHost, orgRules };
}

// ── Limits and audit ──────────────────────────────────────────────────────

const actorKey = (actor: SiteDnsActor) => `${actor.kind}:${actor.id}`;

async function limit(key: string, rule: { limit: number; windowMs: number }, scope: string): Promise<void> {
  const result = await rateLimit(key, rule.limit, rule.windowMs, { scope });
  if (!result.allowed) {
    throw new SiteDnsError('Too many DNS requests. Wait a moment and try again.', 429, 'dns_rate_limited', { retry_after: Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000)) });
  }
}

async function limitRead(ref: SiteRef, actor: SiteDnsActor): Promise<void> {
  await limit(`site-dns:r:${actorKey(actor)}`, SITE_DNS_LIMITS.reads, paths.site(ref.orgId, ref.siteId));
}

async function limitWrite(ref: SiteRef, actor: SiteDnsActor): Promise<void> {
  await limit(`site-dns:w:${actorKey(actor)}`, SITE_DNS_LIMITS.writes, paths.site(ref.orgId, ref.siteId));
  await limit('site-dns:w:site', SITE_DNS_LIMITS.siteWrites, paths.site(ref.orgId, ref.siteId));
}

async function limitProvider(ref: SiteRef, accountId: string): Promise<void> {
  await limit(`site-dns:cf:${accountId}`, SITE_DNS_LIMITS.provider, paths.org(ref.orgId));
}

async function writeAudit(ref: SiteRef, actor: SiteDnsActor, entry: Omit<SiteDnsAuditEntry, 'at' | 'delete_at' | 'actor' | 'via' | 'reason'>): Promise<void> {
  const now = Date.now();
  const record: SiteDnsAuditEntry = {
    ...entry,
    actor: { kind: actor.kind === 'key' ? 'org_member' : actor.kind, id: actor.id, email: actor.email },
    via: actor.via, reason: actor.reason ?? null,
    at: new Date(now).toISOString(),
    delete_at: new Date(now + SITE_DNS_AUDIT_RETENTION_DAYS * 86_400_000).toISOString(),
  };
  // Twice: a change that reached Cloudflare must not go unrecorded because of one failed write.
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await getStore().setDoc(`${siteDnsPaths.audit(ref.orgId, ref.siteId)}/${auditId(now)}`, record as unknown as Record<string, unknown>); return; }
    catch (error) { if (attempt === 1) throw error; }
  }
}

function refusalResult(error: SiteDnsError): 'refused' | 'failed' {
  return error.status >= 500 || error.code === 'dns_provider_rate_limited' ? 'failed' : 'refused';
}

// ── Public operations ─────────────────────────────────────────────────────

function denied(level: SiteDnsAccessLevel, required: SiteDnsAccessLevel): boolean {
  const rank: Record<SiteDnsAccessLevel, number> = { none: 0, view: 1, edit: 2, manage: 3 };
  return rank[level] < rank[required];
}

function assertCanChange(actor: SiteDnsActor): void {
  if (!actor.person) throw new SiteDnsError('DNS changes are made by a person: sign in, or use a personal connection. API keys can read DNS records only.', 403, 'dns_requires_person');
  if (denied(actor.level, 'edit')) throw new SiteDnsError('You can view this site’s DNS records but not change them.', 403, 'dns_edit_required');
}

function assertCanConfigure(actor: SiteDnsActor): void {
  if (!actor.person || !actor.canConfigure) throw new SiteDnsError('Only owners and administrators of the organization that owns this site turn DNS management on or change its protection rules.', 403, 'dns_manage_required');
}

/** The site's DNS state, what the caller may do, its zone and quota. */
export async function readSiteDnsStatus(ref: SiteRef, actor: SiteDnsActor): Promise<SiteDnsStatus> {
  assertRef(ref);
  const base = (settings: SiteDnsSettings, orgRules: SiteDnsProtectionRule[]): Omit<SiteDnsStatus, 'state' | 'message' | 'action' | 'website_host' | 'zone' | 'scope' | 'scope_host' | 'quota'> => ({
    enabled: settings.enabled, access: actor.level, settings_revision: settings.revision, rules: settings.rules, organization_rules: orgRules,
    enabled_at: settings.enabled_at, enabled_by: settings.enabled_by,
  });
  if (!siteDnsFeatureEnabled()) {
    return { state: 'dns_feature_disabled', ...STATE_TEXT.dns_feature_disabled, enabled: false, access: actor.level, website_host: null, zone: null, scope: null, scope_host: null, quota: null, settings_revision: null, rules: [], organization_rules: [], enabled_at: null, enabled_by: null };
  }
  await readSite(ref);
  await limitRead(ref, actor);
  const settings = await readSiteDnsSettings(ref);
  const orgRules = (await readOrganizationDnsRules(ref.orgId)).rules;
  if (!settings.enabled) {
    const config = await domainConfig(ref);
    // Only the people who may turn it on learn what turning it on would bind.
    if (!actor.canConfigure && actor.kind !== 'platform_admin') {
      return { state: 'dns_not_enabled', ...STATE_TEXT.dns_not_enabled, ...base(settings, orgRules), website_host: config ? websiteHostOf(config) : null, zone: null, scope: null, scope_host: null, quota: null };
    }
    const found = await discover(ref, config);
    if (!found.ok) return { state: found.state, message: found.message, action: found.action, ...base(settings, orgRules), website_host: found.websiteHost, zone: zoneView(found.zone), scope: null, scope_host: null, quota: null };
    const scope: SiteDnsScope = found.shared ? 'subtree' : 'zone';
    return { state: 'dns_not_enabled', ...STATE_TEXT.dns_not_enabled, ...base(settings, orgRules), website_host: found.websiteHost, zone: zoneView(found.zone), scope, scope_host: scope === 'subtree' ? scopeHostFor(found.websiteHost, found.zone.name) : null, quota: null };
  }
  try {
    const open = await openZone(ref, actor);
    await limitProvider(ref, open.binding.account_id);
    const quota = await zoneQuota(open.session.provider, open.session.zone);
    await remember(ref, settings, 'available', quota);
    return { state: 'available', message: 'DNS records for this domain are managed here.', action: null, ...base(settings, orgRules), website_host: open.websiteHost,
      zone: zoneView(open.zone), scope: settings.scope, scope_host: open.session.rules.scopeHost, quota };
  } catch (error) {
    if (!(error instanceof SiteDnsError) || !(error.code in STATE_TEXT)) throw error;
    const state = error.code as Exclude<SiteDnsState, 'available'>;
    await remember(ref, settings, state, null);
    const config = await domainConfig(ref);
    return { state, ...STATE_TEXT[state], ...base(settings, orgRules), website_host: config ? websiteHostOf(config) : null, zone: null, scope: settings.scope, scope_host: null, quota: null };
  }
}

/** Keep the last seen state for the organization overview; at most once per ten minutes unless it changed. */
async function remember(ref: SiteRef, settings: SiteDnsSettings & { id?: string }, state: SiteDnsState, quota: SiteDnsQuota | null): Promise<void> {
  if (!('id' in settings) || !settings.id) return;
  const fresh = settings.last_checked_at && Date.now() - Date.parse(settings.last_checked_at) < 10 * 60_000;
  if (fresh && settings.last_state === state && JSON.stringify(settings.last_quota ?? null) === JSON.stringify(quota)) return;
  await getStore().updateDoc(siteDnsPaths.settings(ref.orgId, ref.siteId), { last_state: state, last_quota: quota, last_checked_at: nowIso() }).catch(ignoreError('service/remember/updateDoc'));
}

export async function listSiteDnsRecords(ref: SiteRef, actor: SiteDnsActor): Promise<{ records: SiteDnsRecord[]; quota: SiteDnsQuota; zone: string; scope: SiteDnsScope; scope_host: string | null }> {
  assertRef(ref);
  if (denied(actor.level, 'view')) throw new SiteDnsError('You cannot see this site’s DNS records.', 403, 'dns_role_required');
  await limitRead(ref, actor);
  const open = await openZone(ref, actor);
  await limitProvider(ref, open.binding.account_id);
  const listed = await listSiteRecords(open.session);
  return { ...listed, zone: open.binding.zone_name, scope: open.session.rules.scope, scope_host: open.session.rules.scopeHost };
}

async function change(ref: SiteRef, actor: SiteDnsActor, action: Extract<SiteDnsAuditAction, 'record_created' | 'record_updated' | 'record_deleted'>, input: { recordId?: unknown; body?: unknown }, run: (session: ZoneSession) => Promise<RecordChange>) {
  assertRef(ref);
  assertFeature();
  const site = await readSite(ref);
  assertCanChange(actor);
  if (actor.kind === 'platform_admin' && !actor.reason?.trim()) throw new SiteDnsError('A reason is required for this change.', 400, 'reason_required');
  if (isArchivedSite(site)) throw new SiteDnsError('This site is archived. Restore it before changing its DNS records.', 409, 'site_archived');
  await limitWrite(ref, actor);
  const open = await openZone(ref, actor);
  await limitProvider(ref, open.binding.account_id);
  const recordId = typeof input.recordId === 'string' && /^[a-f0-9]{32}$/.test(input.recordId) ? input.recordId : null;
  try {
    const result = await run(open.session);
    await writeAudit(ref, actor, { action, result: 'applied', code: null, record_id: result.record?.id ?? result.before?.id ?? recordId, before: auditRecord(result.before), after: auditRecord(result.after) });
    await getStore().updateDoc(siteDnsPaths.settings(ref.orgId, ref.siteId), { last_change_at: nowIso() }).catch(ignoreError('service/change/updateDoc'));
    return { record: result.record, previous: auditRecord(result.before) };
  } catch (error) {
    if (error instanceof SiteDnsError) {
      await writeAudit(ref, actor, { action, result: refusalResult(error), code: error.code, record_id: recordId, before: null, after: input.body === undefined ? null : requestedRecord(input.body, open.binding.zone_name) }).catch(ignoreError('service/change/writeAudit'));
    }
    throw error;
  }
}

export function createSiteDnsRecord(ref: SiteRef, actor: SiteDnsActor, body: unknown) {
  return change(ref, actor, 'record_created', { body }, session => createSiteRecord(session, body));
}

export function updateSiteDnsRecord(ref: SiteRef, actor: SiteDnsActor, recordId: unknown, body: unknown) {
  const { record_version: version, ...record } = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  return change(ref, actor, 'record_updated', { recordId, body: record }, session => updateSiteRecord(session, recordId, record, version));
}

export function deleteSiteDnsRecord(ref: SiteRef, actor: SiteDnsActor, recordId: unknown, version: unknown) {
  return change(ref, actor, 'record_deleted', { recordId }, session => deleteSiteRecord(session, recordId, version));
}

/** The site's DNS log, newest first: everything for managers, applied changes and one's own attempts for everyone else. */
export async function listSiteDnsAudit(ref: SiteRef, actor: SiteDnsActor, options: { limit?: number } = {}): Promise<SiteDnsAuditView[]> {
  assertRef(ref);
  if (denied(actor.level, 'view')) throw new SiteDnsError('You cannot see this site’s DNS records.', 403, 'dns_role_required');
  await limitRead(ref, actor);
  const now = Date.now();
  const store = getStore();
  const entries = await store.listDocs<SiteDnsAuditEntry>(siteDnsPaths.audit(ref.orgId, ref.siteId));
  const expired = entries.filter(entry => !(Date.parse(entry.delete_at) > now));
  await Promise.all(expired.slice(0, 50).map(entry => store.deleteDoc(`${siteDnsPaths.audit(ref.orgId, ref.siteId)}/${entry.id}`).catch(ignoreError('service/listSiteDnsAudit/deleteDoc'))));
  const all = actor.level === 'manage';
  const max = Math.max(1, Math.min(options.limit ?? 100, 500));
  return entries.filter(entry => Date.parse(entry.delete_at) > now)
    .filter(entry => all || entry.result === 'applied' || entry.actor.id === actor.id)
    .sort((a, b) => b.id.localeCompare(a.id)).slice(0, max)
    .map(({ delete_at: _deleteAt, ...entry }) => { void _deleteAt; return entry; });
}

export interface SiteDnsSettingsInput {
  revision?: unknown;
  enabled?: unknown;
  scope?: unknown;
  rules?: unknown;
  /** Adds the e-mail preset rules that are not there yet. */
  apply_preset?: unknown;
}

/** Turn DNS management on or off for the site, choose the scope and edit the site's protection rules. */
export async function updateSiteDnsSettings(ref: SiteRef, actor: SiteDnsActor, body: unknown): Promise<SiteDnsStatus> {
  assertRef(ref);
  assertFeature();
  await readSite(ref);
  assertCanConfigure(actor);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SiteDnsError('Send the settings as a JSON object.', 400, 'dns_settings_invalid');
  const input = body as SiteDnsSettingsInput & Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!['revision', 'enabled', 'scope', 'rules', 'apply_preset'].includes(key)) throw new SiteDnsError(`Unknown field “${key}”.`, 400, 'dns_settings_invalid', { field: key });
  }
  await limitWrite(ref, actor);
  const path = siteDnsPaths.settings(ref.orgId, ref.siteId);
  const store = getStore();
  const current = await store.getDoc<SiteDnsSettings>(path);
  const settings = current ?? EMPTY_SETTINGS();
  // Before the first save there is nothing to be stale against.
  if (current && input.revision !== current.revision) {
    throw new SiteDnsError('The DNS settings changed after you loaded them. Reload and try again.', 409, 'dns_settings_revision_conflict');
  }
  const now = nowIso();
  const next: SiteDnsSettings = { ...stripId(settings), revision: randomUUID(), updated_at: now, updated_by: actor.id };
  const actions: SiteDnsAuditAction[] = [];

  if (input.rules !== undefined || input.apply_preset !== undefined) {
    let rules = input.rules === undefined ? settings.rules : parseProtectionRules(input.rules, settings.rules, actor.id, now, newRuleId);
    if (input.apply_preset !== undefined) {
      if (input.apply_preset !== 'email') throw new SiteDnsError('The available preset is “email”.', 400, 'dns_settings_invalid', { field: 'apply_preset' });
      const missing = SITE_DNS_EMAIL_PRESET.filter(preset => !rules.some(rule => rule.name === preset.name && JSON.stringify(rule.types ?? []) === JSON.stringify(preset.types ?? []) && (rule.content_prefix ?? '') === (preset.content_prefix ?? '')));
      rules = [...rules, ...parseProtectionRules(missing, [], actor.id, now, newRuleId)];
    }
    next.rules = rules;
    actions.push('rules_updated');
  }

  if (input.enabled === false && settings.enabled) {
    Object.assign(next, { enabled: false, binding: null, scope: null, last_state: 'dns_not_enabled' });
    actions.push('dns_disabled');
  } else if (input.enabled === true) {
    const found = await discover(ref, await domainConfig(ref));
    if (!found.ok) throw new SiteDnsError(found.message, 409, found.state, { action: found.action });
    const requested = input.scope === undefined ? (found.shared ? 'subtree' : 'zone') : input.scope;
    if (requested !== 'zone' && requested !== 'subtree') throw new SiteDnsError('Scope is “zone” or “subtree”.', 400, 'dns_settings_invalid', { field: 'scope' });
    if (requested === 'zone' && found.shared) {
      throw new SiteDnsError('Other sites of the organization use this domain too. Choose the subtree scope: the site then manages its own names only.', 409, 'dns_zone_shared');
    }
    Object.assign(next, {
      enabled: true, scope: requested,
      binding: { group_id: found.source.groupId, account: found.source.account, account_id: found.source.accountId, zone_id: found.zone.id, zone_name: found.zone.name,
        website_host: found.websiteHost, plan: planOf(found.zone), created_on: found.zone.created_on ?? null },
      enabled_at: settings.enabled && settings.binding?.zone_id === found.zone.id ? settings.enabled_at : now,
      enabled_by: settings.enabled && settings.binding?.zone_id === found.zone.id ? settings.enabled_by : actor.id,
    });
    actions.push('dns_enabled');
  } else if (input.enabled !== undefined && input.enabled !== false) {
    throw new SiteDnsError('Enabled is true or false.', 400, 'dns_settings_invalid', { field: 'enabled' });
  } else if (input.scope !== undefined) {
    throw new SiteDnsError('Send the scope together with enabled: true.', 400, 'dns_settings_invalid', { field: 'scope' });
  }

  const saved = await store.compareAndReplaceDoc(path, current, next as unknown as Record<string, unknown>);
  if (!saved) throw new SiteDnsError('The DNS settings changed after you loaded them. Reload and try again.', 409, 'dns_settings_revision_conflict');
  const summary = (value: SiteDnsSettings) => ({ enabled: value.enabled, scope: value.scope, zone: value.binding?.zone_name ?? null, rules: value.rules.length });
  for (const action of actions) {
    await writeAudit(ref, actor, { action, result: 'applied', code: null, record_id: null, before: summary(settings), after: action === 'rules_updated' ? { ...summary(next), rule_list: next.rules } : summary(next) });
  }
  return readSiteDnsStatus(ref, actor);
}

/** The organization's default protection rules (all of its sites). */
export async function updateOrganizationDnsRules(orgId: string, actor: SiteDnsActor, body: unknown): Promise<OrganizationDnsRules> {
  assertFeature();
  if (!ID.test(orgId)) throw new SiteDnsError('Organization not found', 404, 'not_found');
  assertCanConfigure(actor);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SiteDnsError('Send the rules as a JSON object.', 400, 'dns_rules_invalid');
  const input = body as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!['revision', 'rules', 'apply_preset'].includes(key)) throw new SiteDnsError(`Unknown field “${key}”.`, 400, 'dns_rules_invalid', { field: key });
  await limit(`site-dns:org-rules:${actorKey(actor)}`, SITE_DNS_LIMITS.writes, paths.org(orgId));
  const path = siteDnsPaths.organizationRules(orgId);
  const store = getStore();
  const current = await store.getDoc<OrganizationDnsRules>(path);
  const existing = current ?? { revision: '', rules: [], updated_at: null, updated_by: null };
  if (current && input.revision !== current.revision) throw new SiteDnsError('The rules changed after you loaded them. Reload and try again.', 409, 'dns_rules_revision_conflict');
  const now = nowIso();
  let rules = input.rules === undefined ? existing.rules : parseProtectionRules(input.rules, existing.rules, actor.id, now, newRuleId);
  if (input.apply_preset !== undefined) {
    if (input.apply_preset !== 'email') throw new SiteDnsError('The available preset is “email”.', 400, 'dns_rules_invalid', { field: 'apply_preset' });
    const missing = SITE_DNS_EMAIL_PRESET.filter(preset => !rules.some(rule => rule.name === preset.name && JSON.stringify(rule.types ?? []) === JSON.stringify(preset.types ?? []) && (rule.content_prefix ?? '') === (preset.content_prefix ?? '')));
    rules = [...rules, ...parseProtectionRules(missing, [], actor.id, now, newRuleId)];
  }
  const next: OrganizationDnsRules = { revision: randomUUID(), rules, updated_at: now, updated_by: actor.id };
  const saved = await store.compareAndReplaceDoc(path, current, next as unknown as Record<string, unknown>);
  if (!saved) throw new SiteDnsError('The rules changed after you loaded them. Reload and try again.', 409, 'dns_rules_revision_conflict');
  return next;
}

export async function readOrganizationDnsRulesFor(orgId: string, actor: SiteDnsActor): Promise<OrganizationDnsRules> {
  if (!ID.test(orgId)) throw new SiteDnsError('Organization not found', 404, 'not_found');
  if (actor.kind !== 'platform_admin' && !actor.canConfigure) throw new SiteDnsError('Only owners and administrators of the organization see its DNS protection rules.', 403, 'dns_manage_required');
  return stripId(await readOrganizationDnsRules(orgId));
}

// ── Who has DNS access, and the organization overview ─────────────────────

export interface SiteDnsAccessEntry {
  user_id: string;
  email: string | null;
  display_name: string | null;
  level: Exclude<SiteDnsAccessLevel, 'none' | 'view'>;
  source: 'organization_role' | 'site_member';
  role: string;
  since: string | null;
}

/** Owners and administrators of the organization, and site members with `dns` (with a provider: who holds `dns`). */
export async function listSiteDnsAccess(ref: SiteRef): Promise<SiteDnsAccessEntry[]> {
  assertRef(ref);
  const store = getStore();
  const decisions = accessDecisions();
  if (!decisions.managesMembership) {
    // An external provider decides: whoever holds `dns` in the Site's group (its default group without
    // access_group) may act; owners and administrators among them manage, anyone else edits (access.ts).
    const site = await store.getDoc<Site>(paths.site(ref.orgId, ref.siteId));
    const group = typeof site?.access_group === 'string' && site.access_group ? site.access_group : '';
    const [organization, inGroup] = await Promise.all([decisions.organizationPeople(ref.orgId), decisions.organizationPeople(ref.orgId, { group })]);
    const roles = new Map(organization.map(person => [person.user_id, person.role]));
    return inGroup.filter(person => person.group?.capabilities.includes('typeroll.site.dns')).map(person => {
      const role = person.group?.internal ? roles.get(person.user_id) ?? person.role : null;
      const manages = !!role && roleCanManageOrganization(role);
      return {
        user_id: person.user_id, email: person.email, display_name: person.display_name, level: manages ? 'manage' as const : 'edit' as const,
        source: person.group?.internal ? 'organization_role' as const : 'site_member' as const,
        role: role ?? (person.group?.internal ? 'member' : 'external'), since: null,
      };
    });
  }
  const members = await store.listDocs<Member>(paths.members(ref.orgId));
  const siteMembers = await store.listDocs<SiteMember>(paths.siteMembers(ref.orgId, ref.siteId));
  return [
    ...members.filter(entry => roleCanManageOrganization(entry.role)).map(entry => ({
      user_id: entry.id, email: entry.email ?? null, display_name: entry.display_name ?? null, level: 'manage' as const,
      source: 'organization_role' as const, role: entry.role, since: entry.joined_at ?? null,
    })),
    ...siteMembers.filter(entry => (entry.capabilities ?? []).includes('dns')).map(entry => ({
      user_id: entry.id, email: entry.email ?? null, display_name: entry.display_name ?? null, level: 'edit' as const,
      source: 'site_member' as const, role: entry.role, since: entry.updated_at ?? entry.added_at ?? null,
    })),
  ];
}

/** Every site of the organization with its DNS state as last seen. Reads stored data only. */
export async function listOrganizationSiteDns(orgId: string): Promise<SiteDnsOverviewEntry[]> {
  if (!ID.test(orgId)) throw new SiteDnsError('Organization not found', 404, 'not_found');
  const store = getStore();
  const sites = await store.listDocs<Site>(paths.sites(orgId));
  return Promise.all(sites.map(async site => {
    const settings = await store.getDoc<SiteDnsSettings>(siteDnsPaths.settings(orgId, site.id));
    const people = (await store.listDocs<SiteMember>(paths.siteMembers(orgId, site.id))).filter(entry => (entry.capabilities ?? []).includes('dns')).length;
    return {
      site_id: site.id, site_name: site.name ?? site.id, enabled: settings?.enabled === true,
      zone_name: settings?.binding?.zone_name ?? null, scope: settings?.scope ?? null,
      last_state: settings?.last_state ?? null, last_quota: settings?.last_quota ?? null,
      last_checked_at: settings?.last_checked_at ?? null, last_change_at: settings?.last_change_at ?? null,
      people_with_dns: people,
    };
  }));
}
