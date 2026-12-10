// Which records of a zone a site reaches, which of them are protected and
// why, and whether a requested record would collide with a protected one.
// Pure: the zone context is assembled by the service from the site's domain
// settings and the protection rules.

import { createHash } from 'node:crypto';
import {
  isSiteDnsRecordType, parseIpv6, SITE_DNS_PROXIABLE_TYPES,
  type SiteDnsAccessLevel, type SiteDnsCaaData, type SiteDnsProtection, type SiteDnsProtectionRule,
  type SiteDnsRecord, type SiteDnsScope, type SiteDnsSrvData,
} from '@typeroll/shared';
import { SiteDnsError } from './errors';
import { REDIRECT_PLACEHOLDER_A, relativeName, type CloudflareRecordBody } from './validation';

/** A record as Cloudflare returns it. Only these fields are read. */
export interface RawDnsRecord {
  id: string;
  type: string;
  name: string;
  content?: string;
  priority?: number;
  data?: Record<string, unknown>;
  ttl?: number;
  proxied?: boolean;
  proxiable?: boolean;
  comment?: string | null;
  modified_on?: string;
  meta?: { read_only?: boolean } & Record<string, unknown>;
}

export type ScopedRule = SiteDnsProtectionRule & { source: 'site' | 'organization' };

export interface ZoneRules {
  zone: string;
  scope: SiteDnsScope;
  /** Subtree scope: names equal to or below this host. */
  scopeHost: string | null;
  /** Hosts of other sites in the zone; their names are never reached. */
  foreignHosts: string[];
  /** Website, www counterpart, redirect and previous hosts: their address records publish the site. */
  trafficNames: ReadonlySet<string>;
  /** The site's own media hosts: every record on them is Typeroll's. */
  mediaNames: ReadonlySet<string>;
  /** Names Cloudflare Pages asked to validate the website host with. */
  validationNames: ReadonlySet<string>;
  rules: readonly ScopedRule[];
  level: SiteDnsAccessLevel;
}

const ADDRESS_TYPES = new Set(['A', 'AAAA', 'CNAME']);
const CERTIFICATE_TARGET = /\.(?:dcv\.cloudflare\.com|acm-validations\.aws|comodoca\.com|sectigo\.com|digicert\.com|letsencrypt\.org)$/i;
const RECORD_ID = /^[a-f0-9]{32}$/;
const AAAA_PLACEHOLDER = parseIpv6('100::')!.join(',');
const isAaaaPlaceholder = (value: string | undefined) => parseIpv6((value ?? '').toLowerCase())?.join(',') === AAAA_PLACEHOLDER;

export function assertRecordId(id: unknown): string {
  if (typeof id !== 'string' || !RECORD_ID.test(id)) throw new SiteDnsError('The record does not exist.', 404, 'dns_record_not_found');
  return id;
}

const under = (name: string, host: string) => name === host || name.endsWith(`.${host}`);

/** Whether the site reaches records at `fqdn`. */
export function nameInScope(fqdn: string, rules: Pick<ZoneRules, 'zone' | 'scope' | 'scopeHost' | 'foreignHosts'>): boolean {
  if (!under(fqdn, rules.zone)) return false;
  if (rules.foreignHosts.some(host => under(fqdn, host))) return false;
  if (rules.scope === 'subtree') return rules.scopeHost !== null && under(fqdn, rules.scopeHost);
  return true;
}

function textOf(record: Pick<RawDnsRecord, 'content'>): string {
  return (record.content ?? '').replace(/^"|"$/g, '');
}

export function ruleMatches(rule: SiteDnsProtectionRule, record: Pick<RawDnsRecord, 'id' | 'type' | 'name' | 'content'>, zone: string): boolean {
  if (rule.record_id) return rule.record_id === record.id;
  const pattern = rule.name.trim().toLowerCase();
  const base = pattern === '@' ? zone : pattern.startsWith('*.') ? pattern.slice(2) : pattern;
  const absolute = base === '@' ? zone : base === zone || base.endsWith(`.${zone}`) ? base : `${base}.${zone}`;
  const nameMatches = pattern.startsWith('*.') ? record.name.endsWith(`.${absolute}`) : record.name === absolute;
  if (!nameMatches) return false;
  if (rule.types?.length && !rule.types.includes(record.type as never)) return false;
  if (rule.content_prefix && !textOf(record).toLowerCase().startsWith(rule.content_prefix.toLowerCase())) return false;
  return true;
}

/** Why `record` is protected, or null. Independent of who asks. */
export function recordProtection(record: Pick<RawDnsRecord, 'id' | 'type' | 'name' | 'content' | 'comment' | 'meta'>, rules: ZoneRules): SiteDnsProtection | null {
  const type = record.type;
  const first = record.name.split('.')[0];
  if (!isSiteDnsRecordType(type)) {
    return { kind: 'unsupported', reason: `${type} records are shown for reference and cannot be changed here.` };
  }
  if (record.meta?.read_only === true) return { kind: 'typeroll', reason: 'Cloudflare manages this record for a Typeroll service.' };
  if (record.comment && /^\s*typeroll/i.test(record.comment)) return { kind: 'typeroll', reason: 'Typeroll publishes the site through this record.' };
  if (type === 'A' && record.content === REDIRECT_PLACEHOLDER_A) return { kind: 'typeroll', reason: 'Typeroll redirects this address to the website.' };
  if (type === 'AAAA' && isAaaaPlaceholder(record.content)) return { kind: 'typeroll', reason: 'Typeroll redirects this address to the website.' };
  if (ADDRESS_TYPES.has(type) && rules.trafficNames.has(record.name)) return { kind: 'typeroll', reason: 'The website is published at this address.' };
  if (rules.mediaNames.has(record.name)) return { kind: 'typeroll', reason: 'The site’s images and files are served from this address.' };
  if (first === '_acme-challenge' || first === '_cf-custom-hostname' || record.name.includes('._acme-challenge.') || rules.validationNames.has(record.name)) {
    return { kind: 'typeroll', reason: 'This record proves domain ownership for the website’s certificate.' };
  }
  if (type === 'CNAME' && (/^_[0-9a-f]{16,}$/.test(first) || CERTIFICATE_TARGET.test(record.content ?? ''))) {
    return { kind: 'typeroll', reason: 'This record validates a certificate.' };
  }
  const rule = rules.rules.find(candidate => ruleMatches(candidate, record, rules.zone));
  if (rule) return { kind: 'organization', reason: rule.reason || 'Your organization manages this record.', rule_id: rule.id };
  if (type === 'CAA') return { kind: 'admin_only', reason: 'CAA records decide who may issue certificates for the domain. Organization owners and administrators change them.' };
  return null;
}

/** Whether a caller at `level` may change a record with this protection. */
export function mayChange(protection: SiteDnsProtection | null, level: SiteDnsAccessLevel): boolean {
  if (level !== 'edit' && level !== 'manage') return false;
  if (!protection) return true;
  if (protection.kind === 'typeroll' || protection.kind === 'unsupported') return false;
  return level === 'manage';
}

/** A stable fingerprint of what the caller saw; a change or deletion must send it back. */
export function recordVersion(record: RawDnsRecord): string {
  const canonical = [record.id, record.type, record.name, record.content ?? '', record.priority ?? null, record.data ?? null,
    record.ttl ?? null, record.proxied === true, record.comment ?? '', record.modified_on ?? ''];
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 24);
}

function recordData(record: RawDnsRecord): SiteDnsSrvData | SiteDnsCaaData | null {
  const data = record.data;
  if (!data || typeof data !== 'object') return null;
  if (record.type === 'SRV') return { priority: Number(data.priority ?? 0), weight: Number(data.weight ?? 0), port: Number(data.port ?? 0), target: String(data.target ?? '') };
  if (record.type === 'CAA') return { flags: Number(data.flags ?? 0), tag: String(data.tag ?? 'issue') as SiteDnsCaaData['tag'], value: String(data.value ?? '') };
  return null;
}

/** The record as every surface shows it. Cloudflare's zone and account fields are dropped. */
export function recordView(record: RawDnsRecord, rules: ZoneRules): SiteDnsRecord {
  const protection = recordProtection(record, rules);
  return {
    id: record.id,
    type: record.type,
    name: relativeName(record.name, rules.zone),
    fqdn: record.name,
    content: record.content ?? '',
    priority: record.type === 'MX' && Number.isInteger(record.priority) ? record.priority! : null,
    data: recordData(record),
    ttl: Number.isInteger(record.ttl) ? record.ttl! : 1,
    proxied: record.proxied === true,
    proxiable: record.proxiable === true || (record.proxiable === undefined && SITE_DNS_PROXIABLE_TYPES.includes(record.type as never)),
    comment: record.comment ?? null,
    protection,
    editable: mayChange(protection, rules.level),
    version: recordVersion(record),
    modified_on: record.modified_on ?? null,
  };
}

function sameValue(left: Pick<RawDnsRecord, 'type' | 'content' | 'priority' | 'data'>, right: CloudflareRecordBody): boolean {
  if (left.type !== right.type) return false;
  if (right.data) return JSON.stringify(recordData(left as RawDnsRecord)) === JSON.stringify(right.data);
  const a = (left.content ?? '').toLowerCase().replace(/\.$/, '');
  const b = (right.content ?? '').toLowerCase().replace(/\.$/, '');
  return a === b && (right.type !== 'MX' || left.priority === right.priority);
}

function refuseProtected(protection: SiteDnsProtection, name: string): never {
  if (protection.kind === 'admin_only') throw new SiteDnsError(protection.reason, 403, 'dns_caa_admin_only', { name });
  throw new SiteDnsError(`This record is protected: ${protection.reason}`, 409, 'dns_record_protected', { name, protection: protection.kind, reason: protection.reason, ...(protection.rule_id ? { rule_id: protection.rule_id } : {}) });
}

/**
 * Refuse a requested record that would land outside the site's names, be
 * protected itself, or collide with a protected record. `selfId` is the
 * record being changed.
 */
export function assertCandidateAllowed(candidate: CloudflareRecordBody, existing: readonly RawDnsRecord[], rules: ZoneRules, selfId?: string): void {
  if (!nameInScope(candidate.name, rules)) {
    throw new SiteDnsError(rules.scope === 'subtree'
      ? `This site manages ${rules.scopeHost} and the names below it only.`
      : 'That name belongs to another site or is outside this domain.', 403, 'dns_name_out_of_scope', { name: candidate.name });
  }
  const own = recordProtection({ id: selfId ?? '', type: candidate.type, name: candidate.name, content: candidate.data ? undefined : candidate.content, comment: candidate.comment ?? null }, rules);
  if (own && !mayChange(own, rules.level)) refuseProtected(own, candidate.name);
  const sameName = existing.filter(record => record.name === candidate.name && record.id !== selfId);
  const collides = candidate.type === 'CNAME' ? sameName : sameName.filter(record => record.type === 'CNAME');
  for (const record of collides) {
    const protection = recordProtection(record, rules);
    if (protection && !mayChange(protection, rules.level)) refuseProtected(protection, candidate.name);
  }
  if (collides.length) {
    throw new SiteDnsError(candidate.type === 'CNAME'
      ? 'A CNAME cannot share its name with other records. Delete or rename the other records on this name first.'
      : 'This name has a CNAME record, which cannot share its name with other records. Change the CNAME first.', 409, 'dns_record_conflict', { name: candidate.name });
  }
  if (sameName.some(record => sameValue(record, candidate))) {
    throw new SiteDnsError('An identical record already exists.', 409, 'dns_record_duplicate', { name: candidate.name });
  }
}

/** The organization's protection rule input, validated. */
export function parseProtectionRules(value: unknown, existing: readonly SiteDnsProtectionRule[], actor: string | null, now: string, newId: () => string): SiteDnsProtectionRule[] {
  if (!Array.isArray(value)) throw new SiteDnsError('Send rules as a list.', 400, 'dns_rules_invalid', { field: 'rules' });
  if (value.length > 100) throw new SiteDnsError('At most 100 protection rules.', 400, 'dns_rules_invalid', { field: 'rules' });
  return value.map((raw, index) => {
    const field = `rules[${index}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SiteDnsError('Each rule is an object.', 400, 'dns_rules_invalid', { field });
    const input = raw as Record<string, unknown>;
    for (const key of Object.keys(input)) {
      if (!['id', 'name', 'types', 'content_prefix', 'record_id', 'reason', 'created_at', 'created_by'].includes(key)) throw new SiteDnsError(`Unknown rule field “${key}”.`, 400, 'dns_rules_invalid', { field: `${field}.${key}` });
    }
    const name = typeof input.name === 'string' ? input.name.trim().toLowerCase().replace(/\.$/, '') : '';
    if (!name || name.length > 253 || !/^(?:@|(?:\*\.)?[a-z0-9_](?:[a-z0-9_.-]*[a-z0-9_])?)$/.test(name)) {
      throw new SiteDnsError('A rule names @, a name such as mail, or *.name for every name below it.', 400, 'dns_rules_invalid', { field: `${field}.name` });
    }
    let types: SiteDnsProtectionRule['types'];
    if (input.types !== undefined && input.types !== null) {
      if (!Array.isArray(input.types) || !input.types.every(isSiteDnsRecordType)) throw new SiteDnsError('Rule types are A, AAAA, CNAME, TXT, MX, SRV or CAA.', 400, 'dns_rules_invalid', { field: `${field}.types` });
      types = [...new Set(input.types)];
    }
    const prefix = input.content_prefix;
    if (prefix !== undefined && prefix !== null && (typeof prefix !== 'string' || prefix.length > 100)) throw new SiteDnsError('A content prefix is text of at most 100 characters.', 400, 'dns_rules_invalid', { field: `${field}.content_prefix` });
    const recordId = input.record_id;
    if (recordId !== undefined && recordId !== null && (typeof recordId !== 'string' || !RECORD_ID.test(recordId))) throw new SiteDnsError('A pinned record id is the record’s 32-character id.', 400, 'dns_rules_invalid', { field: `${field}.record_id` });
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason || reason.length > 200) throw new SiteDnsError('Give each rule a reason of at most 200 characters; people see it on protected records.', 400, 'dns_rules_invalid', { field: `${field}.reason` });
    const previous = typeof input.id === 'string' ? existing.find(rule => rule.id === input.id) : undefined;
    return {
      id: previous?.id ?? newId(),
      name,
      ...(types?.length ? { types } : {}),
      ...(typeof prefix === 'string' && prefix ? { content_prefix: prefix } : {}),
      ...(typeof recordId === 'string' ? { record_id: recordId } : {}),
      reason,
      created_at: previous?.created_at ?? now,
      created_by: previous?.created_by ?? actor,
    };
  });
}
