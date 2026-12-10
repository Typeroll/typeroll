// Site DNS records: the people working on a site manage the DNS records of
// the zone that holds the site's own website domain, without a Cloudflare
// login. The portal, the public API, MCP and the platform operator use the
// same service (packages/portal/src/lib/publishing/site-dns) and these wire
// shapes. Cloudflare account ids and tokens never appear in them.

/** Address parsing for record validation (the same parser as the outbound-request guards). */
export { parseIpv4, parseIpv6 } from './network-address.js';

/** Record types people may create and edit. Every other type is shown read-only. */
export const SITE_DNS_RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'SRV', 'CAA'] as const;
export type SiteDnsRecordType = (typeof SITE_DNS_RECORD_TYPES)[number];
export const isSiteDnsRecordType = (value: unknown): value is SiteDnsRecordType =>
  typeof value === 'string' && (SITE_DNS_RECORD_TYPES as readonly string[]).includes(value);

/** Types Cloudflare can proxy. */
export const SITE_DNS_PROXIABLE_TYPES: readonly SiteDnsRecordType[] = ['A', 'AAAA', 'CNAME'];

/**
 * What a caller may do with a site's DNS:
 * - `view`: read the records and the log;
 * - `edit`: add, change and delete unprotected records (not CAA);
 * - `manage`: also CAA, enabling DNS for the site and its protection rules
 *   (owners and administrators of the owning organization).
 */
export type SiteDnsAccessLevel = 'none' | 'view' | 'edit' | 'manage';

/** Why a record cannot be changed by the caller. */
export type SiteDnsProtectionKind =
  /** Typeroll publishes the site through it or depends on it (traffic, redirects, media, certificates). */
  | 'typeroll'
  /** The organization protects it with a rule. */
  | 'organization'
  /** A record type Typeroll does not edit (NS, SOA, PTR, HTTPS, …). */
  | 'unsupported'
  /** CAA records: organization owners and administrators only. */
  | 'admin_only';

export interface SiteDnsProtection { kind: SiteDnsProtectionKind; reason: string; rule_id?: string }

export interface SiteDnsSrvData { priority: number; weight: number; port: number; target: string }
export interface SiteDnsCaaData { flags: number; tag: 'issue' | 'issuewild' | 'iodef'; value: string }

/** One record as every surface shows it. */
export interface SiteDnsRecord {
  id: string;
  type: string;
  /** Relative to the zone; `@` is the zone apex. */
  name: string;
  fqdn: string;
  content: string;
  priority: number | null;
  data: SiteDnsSrvData | SiteDnsCaaData | null;
  /** 1 means automatic. */
  ttl: number;
  proxied: boolean;
  proxiable: boolean;
  comment: string | null;
  protection: SiteDnsProtection | null;
  /** Whether this caller may change or delete it. */
  editable: boolean;
  /** Send back with a change or deletion; a stale version is refused. */
  version: string;
  modified_on: string | null;
}

/** Input for a new record or a change. Unknown fields are refused. */
export interface SiteDnsRecordInput {
  type: SiteDnsRecordType;
  /** Relative (`mail`, `@`) or a full name inside the zone. */
  name: string;
  content?: string;
  priority?: number;
  data?: Partial<SiteDnsSrvData> | Partial<SiteDnsCaaData>;
  ttl?: number;
  proxied?: boolean;
  comment?: string | null;
}

/**
 * A rule that makes matching records read-only for everyone below `manage`.
 * `name` is relative to the zone: `@`, `mail`, or `*.x` for every name below
 * `x` (`*._domainkey` covers every DKIM selector).
 */
export interface SiteDnsProtectionRule {
  id: string;
  name: string;
  /** Absent: every type. */
  types?: SiteDnsRecordType[];
  /** Case-insensitive prefix of the record content, e.g. `v=spf1`. */
  content_prefix?: string;
  /** One specific record, pinned. */
  record_id?: string;
  reason: string;
  created_at: string;
  created_by: string | null;
}

export type SiteDnsProtectionRuleInput = Omit<SiteDnsProtectionRule, 'id' | 'created_at' | 'created_by'> & { id?: string };

/** "Protect e-mail records": MX, SPF, DKIM and DMARC. */
export const SITE_DNS_EMAIL_PRESET: readonly SiteDnsProtectionRuleInput[] = [
  { name: '@', types: ['MX'], reason: 'E-mail delivery is managed by your organization.' },
  { name: '@', types: ['TXT'], content_prefix: 'v=spf1', reason: 'The SPF record is managed by your organization.' },
  { name: '*._domainkey', reason: 'DKIM keys are managed by your organization.' },
  { name: '_dmarc', types: ['TXT'], reason: 'The DMARC policy is managed by your organization.' },
];

export type SiteDnsScope = 'zone' | 'subtree';

export type SiteDnsState =
  | 'available'
  /** The installation turned the feature off (TYPEROLL_SITE_DNS_RECORDS=off). */
  | 'dns_feature_disabled'
  /** An organization owner or administrator has not enabled DNS for this site. */
  | 'dns_not_enabled'
  | 'dns_no_website_host'
  /** No zone for the website host in a connected Cloudflare account, or external DNS management. */
  | 'dns_external'
  | 'dns_zone_pending'
  /** A partial (CNAME) setup: records here are not authoritative. */
  | 'dns_partial_zone'
  | 'dns_access_not_granted'
  | 'dns_connection_unavailable'
  /** The zone holds the organization's own addresses (site address base, shared media host). */
  | 'dns_zone_ineligible'
  | 'dns_zone_ambiguous'
  /** The site's website host or zone changed since DNS was enabled. */
  | 'dns_binding_stale';

export type SiteDnsQuotaLevel = 'ok' | 'warning' | 'critical' | 'full';

export interface SiteDnsQuota {
  plan: 'free' | 'pro' | 'business' | 'enterprise' | 'unknown';
  used: number;
  /** null when Cloudflare does not say and the plan has no published quota. */
  limit: number | null;
  source: 'cloudflare' | 'derived';
  level: SiteDnsQuotaLevel;
  /** Records kept free for Typeroll's own records; only organization administrators may use them. */
  reserve: number;
}

/** Warn from 80 % and 95 % of the zone's record quota. */
export const SITE_DNS_QUOTA_WARNING = 0.8;
export const SITE_DNS_QUOTA_CRITICAL = 0.95;
/** Records reserved for Typeroll's own records (traffic, redirects, validation). */
export const SITE_DNS_QUOTA_RESERVE = 5;

export function siteDnsQuotaLevel(used: number, limit: number | null): SiteDnsQuotaLevel {
  if (limit === null || limit <= 0) return 'ok';
  if (used >= limit) return 'full';
  if (used >= limit * SITE_DNS_QUOTA_CRITICAL) return 'critical';
  if (used >= limit * SITE_DNS_QUOTA_WARNING) return 'warning';
  return 'ok';
}

/**
 * Cloudflare's published per-zone record quota when the zone's own usage
 * endpoint does not answer: Free zones created on or after 2024-09-01 have
 * 200, older Free zones 1,000, Pro and Business 3,500; Enterprise is by
 * contract.
 */
export function derivedSiteDnsQuota(plan: SiteDnsQuota['plan'], createdOn: string | null): number | null {
  if (plan === 'pro' || plan === 'business') return 3500;
  if (plan === 'free') {
    const created = createdOn ? Date.parse(createdOn) : NaN;
    return Number.isFinite(created) && created < Date.parse('2024-09-01T00:00:00Z') ? 1000 : 200;
  }
  return null;
}

export interface SiteDnsStatus {
  state: SiteDnsState;
  /** Plain-language explanation for the person looking at the page. */
  message: string;
  /** What to do about it, and who can. */
  action: string | null;
  enabled: boolean;
  access: SiteDnsAccessLevel;
  website_host: string | null;
  zone: { name: string; status: string; plan: SiteDnsQuota['plan']; name_servers: string[] } | null;
  scope: SiteDnsScope | null;
  /** In subtree scope: the website host whose names the site manages. */
  scope_host: string | null;
  quota: SiteDnsQuota | null;
  settings_revision: string | null;
  rules: SiteDnsProtectionRule[];
  organization_rules: SiteDnsProtectionRule[];
  enabled_at: string | null;
  enabled_by: string | null;
}

export type SiteDnsAuditAction = 'record_created' | 'record_updated' | 'record_deleted' | 'dns_enabled' | 'dns_disabled' | 'rules_updated' | 'organization_rules_updated';
export type SiteDnsAuditResult = 'applied' | 'failed' | 'refused';

export interface SiteDnsAuditActor {
  kind: 'org_member' | 'site_member' | 'platform_admin';
  id: string;
  email: string | null;
}

export interface SiteDnsAuditEntry {
  action: SiteDnsAuditAction;
  result: SiteDnsAuditResult;
  /** The refusal or failure code, e.g. dns_record_protected. */
  code: string | null;
  actor: SiteDnsAuditActor;
  /** MCP calls the public API, so its changes are recorded as 'api'. */
  via: 'portal' | 'api' | 'operator';
  record_id: string | null;
  /** The record as it was, or the settings as they were. */
  before: Record<string, unknown> | null;
  /** The record or settings as requested (refused) or as saved (applied). */
  after: Record<string, unknown> | null;
  reason: string | null;
  at: string;
  /** Deleted after SITE_DNS_AUDIT_RETENTION_DAYS. */
  delete_at: string;
}

export interface SiteDnsAuditView extends Omit<SiteDnsAuditEntry, 'delete_at'> { id: string }

export const SITE_DNS_AUDIT_RETENTION_DAYS = 730;

/** Storage of the site's DNS settings, its audit trail and the organization's default rules. */
export const siteDnsPaths = {
  settings: (orgId: string, siteId: string) => `organizations/${orgId}/sites/${siteId}/dns/settings`,
  audit: (orgId: string, siteId: string) => `organizations/${orgId}/sites/${siteId}/dns_audit`,
  organizationRules: (orgId: string) => `organizations/${orgId}/dns/protection`,
};

/** One site in an organization's DNS overview. */
export interface SiteDnsOverviewEntry {
  site_id: string;
  site_name: string;
  enabled: boolean;
  zone_name: string | null;
  scope: SiteDnsScope | null;
  /** The state and quota seen the last time anyone opened the site's DNS. */
  last_state: SiteDnsState | null;
  last_quota: SiteDnsQuota | null;
  last_checked_at: string | null;
  last_change_at: string | null;
  people_with_dns: number;
}
