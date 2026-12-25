import { digest } from './providers.mjs';
import { pagesBranchHost } from './pages-alias';
import { ConnectionError } from './connections';
import { publicationHostname } from './domain-config';
import { assertTrafficNotOwnedByOtherOrganization, cloudflareResourceOwner } from './cloudflare-account-claims';
import { ProviderError } from './providers.mjs';

type Provider = (route: string, options?: { method?: string; body?: unknown; missing?: boolean }) => Promise<any>;
export interface DnsRequirement {
  phase: 'validation' | 'traffic'; type: 'TXT' | 'CNAME' | 'A'; name: string; content: string;
  proxied?: boolean; status: 'required' | 'configured';
}
export interface DomainPreparation {
  hostname: string; provider_status: string; certificate_ready: boolean;
  requirements: DnsRequirement[]; dns_fingerprint: string | null;
  action: 'verify' | 'configure_dns' | 'approve_cutover' | 'complete_validation';
  has_existing_traffic?: boolean;
  /**
   * The hostname has address records that lead somewhere other than this site's own deployment, so switching it
   * takes a name that is in use. Unless the site already holds the hostname, the switch is approved by an owner or
   * administrator of the owning Organization (domain-config: ownerApprovalHosts). Present whenever
   * `has_existing_traffic` is true; a preparation stored before this field existed has none and is read as in use.
   */
  owner_approval_required?: boolean;
  /** `resolution` says how to proceed: accept the validation window on approval, or apply a multi-record change externally. */
  validation_blocker?: { code: 'domain_prevalidation_unavailable'; message: string; resolution?: 'accept_validation_window' | 'external_dns_change' } | null;
  zone_id?: string;
  previous_records?: Array<{ id: string; type: string; name: string; content: string; proxied?: boolean; ttl?: number }>;
}

export function trafficFingerprint(records: Array<{ id: string; type: string; content: string; proxied?: boolean; [key: string]: any }>) {
  return digest(JSON.stringify(records.map(({ id, type, content, proxied, ttl, comment, tags, settings }) => ({ id, type, content, proxied, ttl, comment: comment ?? '', tags: [...tags ?? []].sort(), settings: Object.fromEntries(Object.entries(settings ?? {}).sort(([a], [b]) => a.localeCompare(b))) })).sort((a, b) => a.id.localeCompare(b.id))));
}

/** `plan`: Cloudflare's plan id (free, pro, business, enterprise); it sets per-zone rule quotas. */
export interface ZoneSummary { id: string; name: string; status: string; name_servers?: string[]; activated_on?: string; created_on?: string; plan?: string }

function zoneSummary(zone: any): ZoneSummary {
  return { id: String(zone.id), name: String(zone.name), status: String(zone.status ?? 'unknown'),
    ...(Array.isArray(zone.name_servers) ? { name_servers: zone.name_servers.filter((server: unknown) => typeof server === 'string') } : {}),
    ...(typeof zone.activated_on === 'string' ? { activated_on: zone.activated_on } : {}),
    ...(typeof zone.created_on === 'string' ? { created_on: zone.created_on } : {}),
    ...(typeof zone.plan?.legacy_id === 'string' ? { plan: zone.plan.legacy_id } : {}) };
}

/** The closest zone for a hostname in one account, whatever its status. */
export async function findZone(provider: Provider, accountId: string, hostname: string): Promise<ZoneSummary | null> {
  const parts = publicationHostname(hostname).split('.');
  for (let offset = 0; offset < parts.length - 1; offset++) {
    const name = parts.slice(offset).join('.');
    const zones = await provider(`/zones?account.id=${encodeURIComponent(accountId)}&name=${encodeURIComponent(name)}&per_page=50`);
    const zone = zones.find((zone: any) => zone.name === name && zone.account?.id === accountId);
    if (zone) return zoneSummary(zone);
  }
  return null;
}

/** What a zone that is not active means, in Cloudflare's terms (pending = nameservers not seen yet). */
export function inactiveZoneMessage(zone: Pick<ZoneSummary, 'name' | 'status' | 'name_servers'>) {
  return `${zone.name} is in the Cloudflare account, but its status is ${zone.status}, not active. Cloudflare does not proxy records or issue certificates for a zone until it sees the assigned nameservers at the registrar${zone.name_servers?.length ? ` (${zone.name_servers.join(', ')})` : ''}. Change the nameservers at the registrar, keep the existing records DNS only, and wait until Cloudflare marks the zone active.`;
}

/** Resolve actual zone boundaries in the selected account, including multi-label public suffixes. */
export async function findPublishingZone(provider: Provider, accountId: string, hostname: string) {
  const parts = publicationHostname(hostname).split('.');
  let inactive: ZoneSummary | null = null;
  for (let offset = 0; offset < parts.length - 1; offset++) {
    const name = parts.slice(offset).join('.');
    const zones = await provider(`/zones?account.id=${encodeURIComponent(accountId)}&name=${encodeURIComponent(name)}&per_page=50`);
    const zone = zones.find((zone: any) => zone.name === name && zone.account?.id === accountId && zone.status === 'active');
    if (zone) return zone;
    const other = zones.find((zone: any) => zone.name === name && zone.account?.id === accountId);
    if (other && !inactive) inactive = zoneSummary(other);
  }
  if (inactive) throw new ConnectionError(inactiveZoneMessage(inactive), 409, 'domain_zone_required', { zone: { name: inactive.name, status: inactive.status, name_servers: inactive.name_servers ?? [] } });
  throw new ConnectionError('This hostname is not in an active zone in the organization’s connected Cloudflare account. Add the domain to that account or use external DNS management.', 409, 'domain_zone_required');
}

/** Universal SSL covers the zone apex and first-level subdomains only. */
export function coveredByUniversalSsl(host: string, zoneName: string) {
  return host === zoneName || (host.endsWith(`.${zoneName}`) && host.slice(0, -zoneName.length - 1).split('.').length === 1);
}

/** An address record of a hostname as Cloudflare reports it. */
export interface AddressRecordSummary { type: string; content: string; proxied: boolean }

/**
 * The address records (A, AAAA, CNAME) that answer `hostname` in a zone, and whether Cloudflare proxies the host:
 * true when every one is proxied, false when any is DNS only, null when the zone has none (a record in another zone
 * may answer the host, which this read cannot tell). Without any record of exactly that name, the closest wildcard
 * record of the zone answers the host, as in DNS; `wildcard` then names it. Pass `zoneName` to look for one. One
 * read, plus one per level between the host and the zone when a wildcard is looked for; throws what the provider throws.
 */
export async function hostProxyState(provider: Provider, zoneId: string, hostname: string, zoneName?: string): Promise<{ proxied: boolean | null; records: AddressRecordSummary[]; wildcard: string | null }> {
  const read = async (name: string) => {
    const found = await provider(`/zones/${zoneId}/dns_records?name=${encodeURIComponent(name)}&per_page=100`);
    return (Array.isArray(found) ? found : []).filter((record: any) => record.name === undefined || String(record.name).toLowerCase().replace(/\.$/, '') === name);
  };
  const address = (found: any[]): AddressRecordSummary[] => found.filter(record => ['A', 'AAAA', 'CNAME'].includes(record?.type))
    .map(record => ({ type: String(record.type), content: String(record.content ?? ''), proxied: record.proxied === true }));
  const exact = await read(hostname);
  let records = address(exact), wildcard: string | null = null;
  // A wildcard answers only a name that has no record of its own, of any type.
  if (!exact.length && zoneName && hostname.endsWith(`.${zoneName}`)) {
    const labels = hostname.slice(0, -zoneName.length - 1).split('.');
    for (let skip = 1; skip <= labels.length && !records.length; skip++) {
      const name = `*.${[...labels.slice(skip), zoneName].join('.')}`;
      records = address(await read(name));
      if (records.length) wildcard = name;
    }
  }
  return { proxied: records.length ? records.every(record => record.proxied) : null, records, wildcard };
}

export const describeAddressRecords = (records: AddressRecordSummary[]) => records.length
  ? records.map(record => `${record.type} ${record.content} (${record.proxied ? 'proxied' : 'DNS only'})`).join(', ') : 'no address record';

/**
 * The one rule for "the live website host is DNS only", shared by the publication's compression report, the host
 * checks and the domain guide: an address record answers the host in its zone (its own, or the closest wildcard)
 * and at least one of them is DNS only. Null when no such record was found.
 */
export async function websiteRecordState(provider: Provider, zone: Pick<ZoneSummary, 'id' | 'name'>, hostname: string) {
  const state = await hostProxyState(provider, zone.id, hostname, zone.name);
  return { ...state, dnsOnly: state.proxied === false };
}

/**
 * What a DNS-only website record leaves open. Proxying is a choice, not a repair: the site is served either way, so
 * the step asks for nothing and makes no promise about certificates. The same text for any host of the zone.
 */
export function websiteRecordProxyStep(host: string, zoneName: string): string {
  return `No action is required. Turning on the Cloudflare proxy (orange cloud) for the website record of ${host} in Cloudflare → DNS → Records of ${zoneName} is optional: do it only if you want Cloudflare's proxy features on this host (the zone's rules, cache and firewall). A later publication then reports the record as proxied.`;
}

const describeRecord = (record: { type: string; name: string; content: string; proxied?: boolean }) => `${record.type} ${record.name} ${record.content} (${record.proxied ? 'proxied' : 'DNS only'})`;

/**
 * Cloudflare Pages validates this hostname over HTTP only once its record points at Pages, and offers no
 * pre-validation. The switch therefore has a window until Cloudflare validates it; Cloudflare does not
 * document its length. A single reviewed record can be switched by Typeroll after explicit acceptance.
 * `reported` is Cloudflare's own error text, when it gives one: supporting evidence, not a requirement.
 */
function prevalidationBlocker(hostname: string, traffic: DnsRequirement, previous: NonNullable<DomainPreparation['previous_records']>, reported: string | null): NonNullable<DomainPreparation['validation_blocker']> {
  const restore = previous.map(describeRecord).join(', ');
  const switchStep = previous.length === 1
    ? 'At a quiet time, approve the switch and accept the validation window (Switch website traffic in Publishing, or approve_publishing_domain_cutover with accept_validation_window: true). Typeroll then changes this one reviewed record, waits for Cloudflare to validate the hostname and verifies the published site before marking it live.'
    : `At a quiet time, replace the ${previous.length} current records with the proxied ${traffic.type} ${traffic.name} → ${traffic.content} yourself or through your AI agent, then prepare the domain change again. Typeroll does not delete several records automatically.`;
  return { code: 'domain_prevalidation_unavailable', resolution: previous.length === 1 ? 'accept_validation_window' : 'external_dns_change',
    message: `Cloudflare Pages validates ${hostname} only after its record points at Pages (${reported ? `Cloudflare reports "${reported}"` : `its current ${previous.length === 1 ? 'record points' : 'records point'} elsewhere`}), and it cannot validate the hostname while the current website keeps serving it. Expect a short window after the switch in which ${hostname} does not answer until Cloudflare finishes validation; Cloudflare does not document how long this takes. Before switching, keep the zone active with DNS-only records and wait until its Universal SSL certificate is active (SSL/TLS → Edge Certificates; Cloudflare issues it 15 minutes to 24 hours after the zone becomes active). ${switchStep} To roll back, restore ${restore}. Retrying the build or reconnecting the account does not change this requirement.` };
}

const cnameNotSet = (domain: any) => domain.verification_data?.error_message === 'CNAME record not set';
/**
 * Whether Cloudflare validates the custom domain over HTTP. While a new domain is still initializing or
 * pending, Cloudflare may not name the method yet; Pages custom domains are validated over HTTP unless they
 * report TXT validation, so an unnamed method counts as HTTP then.
 */
function httpValidation(domain: any) {
  const method = domain.validation_data?.method;
  return method === 'http' || (!method && ['initializing', 'pending'].includes(String(domain.status ?? 'pending')));
}
/** Whether any address record answers the hostname from somewhere other than this project (its production or a branch alias). */
function leadsElsewhere(records: Array<{ type: string; content: string }>, project: string) {
  return records.some(record => {
    const content = String(record.content).toLowerCase().replace(/\.$/, '');
    return !(record.type === 'CNAME' && (content === `${project}.pages.dev` || content.endsWith(`.${project}.pages.dev`)));
  });
}
/** Whether any address record answers the hostname from somewhere other than this project's Pages address. */
function pointsElsewhere(records: Array<{ type: string; content: string }>, traffic: DnsRequirement) {
  const target = traffic.content.toLowerCase().replace(/\.$/, '');
  return records.some(record => !(record.type === 'CNAME' && String(record.content).toLowerCase().replace(/\.$/, '') === target));
}

function trafficRequirement(hostname: string, project: string, branch: string, deployment?: { aliases?: unknown; short_id?: unknown } | null): DnsRequirement {
  return { phase: 'traffic', type: 'CNAME', name: hostname, content: pagesBranchHost(project, branch, deployment), proxied: true, status: 'required' };
}

/** Cloudflare Pages refuses a custom domain with this code when a Pages project already has the hostname. */
export const PAGES_DOMAIN_TAKEN_CODE = 8000018;
/** Cloudflare lists Pages projects ten at a time. */
const PAGES_PROJECT_PAGE = 10;

/**
 * The Pages project of the account, other than `except`, that has the hostname as a custom domain, or null when
 * none of the projects read lists it. Read-only: the project list carries each project's domains, so this is one
 * request per ten projects, at most `maxPages` of them.
 */
export async function findPagesProjectWithDomain(provider: Provider, accountId: string, hostname: string, except: string, maxPages = 10): Promise<string | null> {
  const host = hostname.toLowerCase();
  for (let page = 1; page <= maxPages; page++) {
    // The first page is the plain list: an option Cloudflare does not support must not look like missing access.
    const projects = await provider(`/accounts/${accountId}/pages/projects${page > 1 ? `?page=${page}` : ''}`);
    if (!Array.isArray(projects)) return null;
    const found = projects.find((project: any) => typeof project?.name === 'string' && project.name !== except
      && Array.isArray(project.domains) && project.domains.some((domain: unknown) => typeof domain === 'string' && domain.toLowerCase() === host));
    if (found) return found.name;
    if (projects.length < PAGES_PROJECT_PAGE) return null;
  }
  return null;
}

/**
 * The refusal for a hostname that another Pages project holds. A project of another Typeroll Organization in a
 * shared account is not named.
 */
export async function pagesDomainTakenError(input: { accountId: string; project: string; hostname: string; orgId?: string }, other: string | null): Promise<ConnectionError> {
  let owner: string | null = null;
  // A project whose owner cannot be read is not named.
  try { owner = other ? await cloudflareResourceOwner(input.accountId, 'pages_project', other) : null; } catch { other = null; }
  if (owner && input.orgId && owner !== input.orgId) {
    return new ConnectionError('This hostname is attached to a site of another Typeroll Organization. Typeroll will not replace it. Choose another hostname, or have that Organization remove the hostname from its site first.', 409, 'hostname_used_by_other_organization');
  }
  const where = other
    ? `the Cloudflare Pages project ${other} in this Cloudflare account`
    : 'another Cloudflare Pages project, normally in this Cloudflare account (Typeroll could not tell which one)';
  const remove = other
    ? `Cloudflare → Workers & Pages → ${other} → Custom domains → remove ${input.hostname}`
    : `Cloudflare → Workers & Pages → open each project → Custom domains → remove ${input.hostname} where it is listed`;
  return new ConnectionError(`${input.hostname} is attached as a custom domain to ${where}, so Cloudflare refuses to attach it to this site's project ${input.project}. `
    + `Remove it there first (${remove})${owner ? '; if that project is another Typeroll site, release the domain from that site instead' : ''}, then prepare the domain change again. Nothing was changed.`,
  409, 'pages_domain_attached_elsewhere', { hostname: input.hostname, project: input.project, attached_project: other, cloudflare_code: PAGES_DOMAIN_TAKEN_CODE });
}

/** Register the hostname after a verified build, without overwriting existing customer traffic. */
/** `orgId` is the Organization publishing: a hostname that serves another Organization's Pages project in the same account is never prepared for replacement. */
export async function preparePagesDomain(provider: Provider, input: { accountId: string; project: string; branch: string; hostname: string; dnsMode: 'automatic' | 'external'; configureTraffic?: boolean; dnsProvider?: Provider; dnsAccountId?: string; orgId?: string;
  /** The verified deployment; its branch alias is the DNS target (Cloudflare shortens long branch names). */
  deployment?: { aliases?: unknown; short_id?: unknown } | null }): Promise<DomainPreparation> {
  const hostname = publicationHostname(input.hostname);
  if (!/^[a-z0-9-]{1,58}$/.test(input.project) || !/^(main|version-[a-z0-9-]+)$/.test(input.branch)) throw new ConnectionError('Invalid publishing target');
  const root = `/accounts/${input.accountId}/pages/projects/${input.project}/domains`;
  const dns = input.dnsProvider ?? provider;
  const readDns = async () => {
    if (input.dnsMode === 'external') return null;
    const zone = await findPublishingZone(dns, input.dnsAccountId ?? input.accountId, hostname);
    const records = await dns(`/zones/${zone.id}/dns_records?name=${encodeURIComponent(hostname)}&per_page=100`);
    return { zone, records };
  };
  // Certificate state and automatic DNS discovery are independent fresh reads.
  // Drain both before registration or traffic writes, including on failure.
  const [domainRead, dnsRead] = await Promise.allSettled([
    provider(`${root}/${hostname}`, { missing: true }),
    readDns(),
  ] as const);
  if (domainRead.status === 'rejected') throw domainRead.reason;
  if (dnsRead.status === 'rejected') throw dnsRead.reason;
  let domain = domainRead.value;
  let discovered = dnsRead.value;
  const addressRecordsOf = (records: any[]) => records.filter((record: any) => ['A', 'AAAA', 'CNAME'].includes(record.type));
  // Ownership of the hostname's current traffic is settled before anything is registered for it.
  const assertOwnTraffic = async () => {
    if (input.orgId && discovered) await assertTrafficNotOwnedByOtherOrganization(input.orgId, addressRecordsOf(discovered.records), { project: input.project });
  };
  await assertOwnTraffic();
  if (!domain) {
    try { await provider(root, { method: 'POST', body: { name: hostname } }); }
    catch (error) {
      if (!(error instanceof ProviderError && error.codes.includes(PAGES_DOMAIN_TAKEN_CODE))) throw error;
      // Cloudflare says a Pages project already has this hostname, and it is not this one: name the project.
      // The lookup is a courtesy; when it fails the refusal is still the specific one.
      const other = await findPagesProjectWithDomain(provider, input.accountId, hostname, input.project).catch(() => null);
      throw await pagesDomainTakenError({ accountId: input.accountId, project: input.project, hostname, orgId: input.orgId }, other);
    }
    domain = await provider(`${root}/${hostname}`);
    // Registration can affect provider-managed records. Never reuse DNS state
    // across that mutation, even when its initial read was already complete.
    discovered = await readDns();
    await assertOwnTraffic();
  }
  const traffic = trafficRequirement(hostname, input.project, input.branch, input.deployment);
  const requirements: DnsRequirement[] = [];
  const validation = domain.validation_data;
  if (validation?.method === 'txt' && typeof validation.txt_name === 'string' && typeof validation.txt_value === 'string') {
    requirements.push({ phase: 'validation', type: 'TXT', name: validation.txt_name, content: validation.txt_value,
      status: validation.status === 'active' ? 'configured' : 'required' });
  }
  requirements.push(traffic);
  const result: DomainPreparation = { hostname, provider_status: String(domain.status ?? 'pending'),
    certificate_ready: domain.status === 'active', validation_blocker: null, requirements, dns_fingerprint: null, action: 'configure_dns' };
  if (input.dnsMode === 'external') {
    result.action = result.certificate_ready ? 'approve_cutover' : 'complete_validation';
    return result;
  }
  const { zone, records } = discovered!;
  const addressRecords = addressRecordsOf(records);
  result.has_existing_traffic = addressRecords.length > 0;
  // Always stated when there are records: a stored preparation without it predates the rule and is read as in use.
  if (addressRecords.length) result.owner_approval_required = leadsElsewhere(addressRecords, input.project);
  result.zone_id = zone.id;
  result.previous_records = addressRecords.map(({ id, type, name, content, proxied, ttl }: any) => ({ id, type, name, content, proxied, ttl }));
  result.dns_fingerprint = trafficFingerprint(addressRecords);
  if (addressRecords.length === 1 && addressRecords[0].type === 'CNAME' && addressRecords[0].content === traffic.content && addressRecords[0].proxied === true) {
    traffic.status = 'configured'; result.action = 'verify'; return result;
  }
  // A version address Typeroll pointed at another alias of this same project
  // (a full branch name Cloudflare never served) is corrected in place. It is
  // Typeroll's own test address, never a customer's live website.
  const stale = addressRecords.length === 1 ? addressRecords[0] : null;
  if (input.branch !== 'main' && input.configureTraffic !== false && stale?.type === 'CNAME' && stale.proxied === true
      && stale.comment === 'Typeroll static publication' && String(stale.content).toLowerCase().replace(/\.$/, '').endsWith(`.${input.project}.pages.dev`)) {
    await dns(`/zones/${zone.id}/dns_records/${stale.id}`, { method: 'PATCH', body: {
      type: traffic.type, name: traffic.name, content: traffic.content, proxied: true, ttl: 1, comment: 'Typeroll static publication' } });
    result.previous_records = [];
    result.dns_fingerprint = null;
    result.has_existing_traffic = false;
    traffic.status = 'configured'; result.action = 'verify'; return result;
  }
  if (addressRecords.length) {
    if (!result.certificate_ready && httpValidation(domain) && (pointsElsewhere(addressRecords, traffic) || cnameNotSet(domain))) {
      result.validation_blocker = prevalidationBlocker(hostname, traffic, result.previous_records!, cnameNotSet(domain) ? 'CNAME record not set' : null);
    }
    result.action = result.certificate_ready ? 'approve_cutover' : 'complete_validation';
    return result;
  }
  if (input.configureTraffic === false) return result;
  // A brand new hostname has no old website to interrupt. Never delete or replace records here.
  await dns(`/zones/${zone.id}/dns_records`, { method: 'POST', body: {
    type: traffic.type, name: traffic.name, content: traffic.content, proxied: true, ttl: 1,
    comment: 'Typeroll static publication',
  } });
  traffic.status = 'configured'; result.action = 'verify';
  return result;
}

/** Whether an approval may switch this reviewed record before Cloudflare can validate the hostname. */
export function validationWindowAllowed(preparation: DomainPreparation | null | undefined) {
  return preparation?.validation_blocker?.code === 'domain_prevalidation_unavailable' && Boolean(preparation.zone_id) && preparation.previous_records?.length === 1;
}

/** Apply only the reviewed traffic change; concurrent DNS edits invalidate approval. */
export async function applyPreparedTraffic(provider: Provider, approved: DomainPreparation, options: { acceptValidationWindow?: boolean } = {}): Promise<void> {
  if (!approved.zone_id || !approved.dns_fingerprint) throw new ConnectionError('Apply the reviewed DNS records with your DNS administrator or AI agent, then verify again.', 409, 'external_dns_required');
  const requirement = approved.requirements.find(record => record.phase === 'traffic');
  if (!requirement || requirement.name !== approved.hostname) throw new ConnectionError('Prepare domain verification again.', 409);
  const root = `/zones/${approved.zone_id}/dns_records`;
  const records = (await provider(`${root}?name=${encodeURIComponent(approved.hostname)}&per_page=100`)).filter((record: any) => ['A', 'AAAA', 'CNAME'].includes(record.type));
  if (records.length === 1 && records[0].type === requirement.type && records[0].content === requirement.content && records[0].proxied === true) return;
  if (trafficFingerprint(records) !== approved.dns_fingerprint) throw new ConnectionError('DNS changed after the traffic switch was reviewed. Verify the domain and approve the new records before retrying.', 409, 'dns_revision_conflict');
  // The accepted window is the only case where a record changes before Cloudflare confirms a certificate.
  if (records.length && !approved.certificate_ready && !(options.acceptValidationWindow && validationWindowAllowed(approved))) throw new ConnectionError('Cloudflare has not confirmed a working certificate. Keep current traffic in place and complete domain validation first.', 409, 'domain_certificate_pending');
  if (records.length > 1) throw new ConnectionError('This hostname has multiple address records. Your DNS administrator or AI agent must apply the reviewed change; Typeroll will not delete them automatically.', 409, 'external_dns_required');
  const body = { type: requirement.type, name: approved.hostname, content: requirement.content, proxied: true, ttl: 1, comment: 'Typeroll static publication' };
  await provider(records.length ? `${root}/${records[0].id}` : root, { method: records.length ? 'PATCH' : 'POST', body });
}
