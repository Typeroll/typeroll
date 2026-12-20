// Record operations on one bound Cloudflare zone: list, create, change and
// delete, with validation, protection, optimistic concurrency and the zone's
// record quota. The zone id comes from the site's stored binding, never from
// a request; record ids are always read back through that zone, so an id
// from another zone is simply not found.
//
// No store access here: scripts/qualify-site-dns.mjs runs exactly this
// module against a real test zone.

import { logSkipped } from '../../runtime/error-log';
import {
  derivedSiteDnsQuota, siteDnsQuotaLevel, SITE_DNS_QUOTA_RESERVE,
  type SiteDnsQuota, type SiteDnsRecord,
} from '@typeroll/shared';
import type { ProviderClient } from '../providers.mjs';
import { mapCloudflareDnsError, SiteDnsError } from './errors';
import { assertCandidateAllowed, assertRecordId, mayChange, nameInScope, recordProtection, recordVersion, recordView, type RawDnsRecord, type ZoneRules } from './rules';
import { validateRecordInput, type CloudflareRecordBody } from './validation';

export interface DnsZoneRef {
  id: string;
  name: string;
  plan: SiteDnsQuota['plan'];
  created_on: string | null;
}

export interface ZoneSession {
  provider: ProviderClient;
  zone: DnsZoneRef;
  rules: ZoneRules;
}

const PAGE = 1000;
const MAX_PAGES = 10;

async function call<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (error) { return mapCloudflareDnsError(error); }
}

/** Every record of the zone (all names; the caller filters by scope). */
export async function listZoneRecords(provider: ProviderClient, zoneId: string): Promise<{ records: RawDnsRecord[]; total: number }> {
  const records: RawDnsRecord[] = [];
  let total = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await call(() => provider(`/zones/${encodeURIComponent(zoneId)}/dns_records?per_page=${PAGE}&page=${page}`, { envelope: true }));
    const items: RawDnsRecord[] = Array.isArray(result?.result) ? result.result : [];
    records.push(...items.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string'));
    total = Number(result?.result_info?.total_count ?? records.length);
    const pages = Number(result?.result_info?.total_pages ?? 1);
    if (page >= pages || items.length < PAGE) break;
  }
  return { records, total };
}

async function getZoneRecord(provider: ProviderClient, zoneId: string, recordId: string): Promise<RawDnsRecord | null> {
  return call(() => provider(`/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(recordId)}`, { missing: true }));
}

/** The zone's record usage against its quota; Cloudflare's own numbers when it gives them. */
export async function zoneQuota(provider: ProviderClient, zone: DnsZoneRef, knownTotal?: number): Promise<SiteDnsQuota> {
  let used: number | null = null;
  let limit: number | null = null;
  let source: SiteDnsQuota['source'] = 'derived';
  try {
    const usage = await provider(`/zones/${encodeURIComponent(zone.id)}/dns_records/usage`, { missing: true });
    if (usage && Number.isInteger(usage.record_usage)) {
      used = usage.record_usage;
      limit = Number.isInteger(usage.record_quota) && usage.record_quota > 0 ? usage.record_quota : null;
      source = 'cloudflare';
    }
  } catch (error) { logSkipped('zone-records/zoneQuota/provider', error); /* Older accounts or tokens without the endpoint fall back to the published quotas. */ }
  if (used === null) {
    used = knownTotal ?? (await listZoneRecords(provider, zone.id)).total;
    limit = derivedSiteDnsQuota(zone.plan, zone.created_on);
  }
  return { plan: zone.plan, used, limit, source, level: siteDnsQuotaLevel(used, limit), reserve: SITE_DNS_QUOTA_RESERVE };
}

/** The records the site reaches, newest rules applied, and the zone quota. */
export async function listSiteRecords(session: ZoneSession): Promise<{ records: SiteDnsRecord[]; quota: SiteDnsQuota }> {
  const { records, total } = await listZoneRecords(session.provider, session.zone.id);
  const visible = records.filter(record => nameInScope(record.name, session.rules))
    .map(record => recordView(record, session.rules))
    .sort((a, b) => a.fqdn.split('.').reverse().join('.').localeCompare(b.fqdn.split('.').reverse().join('.')) || a.type.localeCompare(b.type) || a.content.localeCompare(b.content));
  return { records: visible, quota: await zoneQuota(session.provider, session.zone, total) };
}

function assertQuota(quota: SiteDnsQuota, level: ZoneRules['level']): void {
  if (quota.limit === null) return;
  const remaining = quota.limit - quota.used;
  if (remaining <= 0) {
    throw new SiteDnsError(`The zone has reached its record limit (${quota.used} of ${quota.limit}). Delete records you no longer use, or ask your organization to upgrade the zone’s plan.`, 409, 'dns_quota_exceeded', { used: quota.used, limit: quota.limit });
  }
  if (remaining <= quota.reserve && level !== 'manage') {
    throw new SiteDnsError(`Only ${remaining} records are left before the zone’s limit of ${quota.limit}. They are kept for the records your website needs; ask your organization to make room.`, 409, 'dns_quota_reserved', { used: quota.used, limit: quota.limit, reserve: quota.reserve });
  }
}

/** A record as stored for the audit trail and the undo hint. */
export function auditRecord(record: RawDnsRecord | CloudflareRecordBody | null): Record<string, unknown> | null {
  if (!record) return null;
  const { type, name, content, ttl, proxied, priority, data, comment } = record as RawDnsRecord;
  return { ...('id' in record ? { id: record.id } : {}), type, name, content: content ?? null, ttl: ttl ?? 1, proxied: proxied === true,
    ...(priority !== undefined && priority !== null ? { priority } : {}), ...(data ? { data } : {}), comment: comment ?? null };
}

export interface RecordChange { record: SiteDnsRecord | null; before: RawDnsRecord | null; after: CloudflareRecordBody | null; quota?: SiteDnsQuota }

async function readForChange(session: ZoneSession, recordId: unknown, version: unknown): Promise<RawDnsRecord> {
  const id = assertRecordId(recordId);
  const current = await getZoneRecord(session.provider, session.zone.id, id);
  // A record of another zone, or one outside this site's names, does not exist for this site.
  if (!current || !nameInScope(current.name, session.rules)) throw new SiteDnsError('The record does not exist.', 404, 'dns_record_not_found');
  const protection = recordProtection(current, session.rules);
  if (!mayChange(protection, session.rules.level)) {
    if (protection?.kind === 'admin_only') throw new SiteDnsError(protection.reason, 403, 'dns_caa_admin_only');
    throw new SiteDnsError(`This record is protected: ${protection?.reason ?? 'you cannot change it'}`, 409, 'dns_record_protected', protection ? { protection: protection.kind, reason: protection.reason } : undefined);
  }
  if (typeof version !== 'string' || version !== recordVersion(current)) {
    throw new SiteDnsError('Someone changed this record after you loaded it. Review the current value and try again.', 409, 'dns_record_version_conflict', { current: recordView(current, session.rules) });
  }
  return current;
}

export async function createSiteRecord(session: ZoneSession, input: unknown): Promise<RecordChange> {
  const candidate = validateRecordInput(input, session.zone.name);
  const { records, total } = await listZoneRecords(session.provider, session.zone.id);
  assertCandidateAllowed(candidate, records, session.rules);
  assertQuota(await zoneQuota(session.provider, session.zone, total), session.rules.level);
  const created: RawDnsRecord = await call(() => session.provider(`/zones/${encodeURIComponent(session.zone.id)}/dns_records`, { method: 'POST', body: candidate }));
  return { record: recordView(created, session.rules), before: null, after: candidate };
}

export async function updateSiteRecord(session: ZoneSession, recordId: unknown, input: unknown, version: unknown): Promise<RecordChange> {
  const current = await readForChange(session, recordId, version);
  const candidate = validateRecordInput(input, session.zone.name, current);
  const { records } = await listZoneRecords(session.provider, session.zone.id);
  assertCandidateAllowed(candidate, records, session.rules, current.id);
  const updated: RawDnsRecord = await call(() => session.provider(`/zones/${encodeURIComponent(session.zone.id)}/dns_records/${encodeURIComponent(current.id)}`, { method: 'PATCH', body: candidate }));
  return { record: recordView(updated, session.rules), before: current, after: candidate };
}

export async function deleteSiteRecord(session: ZoneSession, recordId: unknown, version: unknown): Promise<RecordChange> {
  const current = await readForChange(session, recordId, version);
  await call(() => session.provider(`/zones/${encodeURIComponent(session.zone.id)}/dns_records/${encodeURIComponent(current.id)}`, { method: 'DELETE' }));
  return { record: null, before: current, after: null };
}

/** What a refused or failed request asked for, for the audit trail (never raises). */
export function requestedRecord(input: unknown, zone: string): Record<string, unknown> | null {
  try { return auditRecord(validateRecordInput(input, zone)); } catch {
    if (!input || typeof input !== 'object') return null;
    const { type, name, content } = input as Record<string, unknown>;
    return { type: typeof type === 'string' ? type.slice(0, 10) : null, name: typeof name === 'string' ? name.slice(0, 253) : null, content: typeof content === 'string' ? content.slice(0, 300) : null };
  }
}
