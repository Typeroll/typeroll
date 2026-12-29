import { logSkipped } from '../runtime/error-log';
import { readPreviousHosts } from './previous-hosts';
import { retainedSourceProjects } from './hosting-migration-guard';
import { refreshServingAlarm } from './serving-check';
import { domainPublicationIntent } from './domain-publication-intent';
import { getConnection, ConnectionError } from './connections';
import { cloudflareClient } from './cloudflare-oauth';
import { siteHostingGroup } from './hosting-groups';
import { coveredByUniversalSsl, describeAddressRecords, findZone, inactiveZoneMessage, websiteRecordProxyStep, websiteRecordState, type AddressRecordSummary, type ZoneSummary } from './domain-provider';
import { classifyHostname } from '../domain-pair';
import { observeWebsiteHost, providerDashboard, type ProviderHint } from './serving-host';
import type { DomainConfiguration, PublicationHosts } from './domain-config';

type Provider = (route: string, options?: { method?: string; body?: unknown; missing?: boolean }) => Promise<any>;

export interface HostCheckItem {
  code: 'apex_zone_required' | 'apex_zone_in_other_account' | 'zone_not_active' | 'domain_zone_required' |
    'redirect_zone_required' | 'redirect_host_certificate_unavailable' | 'zone_check_unavailable' | 'redirect_outside_cloudflare' |
    'previous_host_saas_hostname' | 'bulk_redirects_need_proxied_record' | 'website_record_not_proxied' | 'host_decision_required' | import('./previous-hosts').PreviousHostIssueCode | import('./www-redirect').ImplicitRedirectIssueCode;
  /** `info` is a note about the live site (HostChecks.notes): nothing to resolve. */
  severity: 'blocking' | 'warning' | 'info';
  host: string;
  message: string;
  /** What resolves it, when the message alone does not say. */
  remedy?: string;
  zone?: { name: string; status: string; name_servers: string[] };
  /** The provider that answers the host now, from its response headers. */
  provider?: ProviderHint;
  /** website_record_not_proxied: the address records of the live website host as Cloudflare reports them. */
  records?: AddressRecordSummary[];
  /** bulk_redirects_need_proxied_record: the overflow count, who proxies the website record and what blocks it (BulkRedirectOutlook). */
  bulk_redirects?: { count: number; source: string; dns_mode: string; record: string | null; blocker: { code: string; message: string; next_step?: string } | null };
}

export interface HostCheck {
  host: string;
  role: 'website' | 'redirect';
  /** `apex` is the zone name itself; without a visible zone, a two-label name is treated as an apex. */
  kind: 'apex' | 'subdomain';
  zone: { name: string; status: string; account: 'hosting' | 'organization'; name_servers: string[] } | null;
  zone_check: 'found' | 'not_found' | 'unavailable';
}

export interface HostChecks {
  checked_at: string;
  hosts: HostCheck[];
  blockers: HostCheckItem[];
  warnings: HostCheckItem[];
  /** Facts about the live site that ask for nothing, for example a website record that is DNS only. Omitted when empty. */
  notes?: HostCheckItem[];
  /** Every host of the domain that answers today and the decision it has (host-plan.ts). Omitted before a website host is saved. */
  plan?: import('./host-plan').HostPlan;
}

export interface ZoneSource { account: 'hosting' | 'organization'; accountId: string; provider: Provider }

export { coveredByUniversalSsl };

/**
 * Classify saved future hosts against the zones Typeroll can read, before any build or DNS step.
 * Pages accepts an apex custom domain only when it is an active zone in the Pages project's account.
 */
/** The zone each host was found in by checkPublicationHosts, so a later check of the same read does not look it up again. */
const foundZones = new WeakMap<HostChecks, Map<string, { zone: ZoneSummary; source: ZoneSource }>>();

export async function checkPublicationHosts(hosts: PublicationHosts, dnsMode: DomainConfiguration['dns_mode'], sources: ZoneSource[]): Promise<HostChecks> {
  const result: HostChecks = { checked_at: new Date().toISOString(), hosts: [], blockers: [], warnings: [] };
  const add = (item: HostCheckItem) => (item.severity === 'blocking' ? result.blockers : result.warnings).push(item);
  const zones = new Map<string, { zone: ZoneSummary; source: ZoneSource }>();
  foundZones.set(result, zones);
  const targets: Array<{ host: string; role: HostCheck['role'] }> = [
    ...(hosts.website_host ? [{ host: hosts.website_host, role: 'website' as const }] : []),
    ...(hosts.redirect_hosts ?? []).map(host => ({ host, role: 'redirect' as const })),
  ];
  for (const { host, role } of targets) {
    let found: { zone: ZoneSummary; source: ZoneSource } | null = null;
    let unavailable = sources.length === 0;
    // The hosting account first: an apex must be a zone where the Pages project lives.
    for (const source of sources) {
      try {
        const zone = await findZone(source.provider, source.accountId, host);
        if (zone) { found = { zone, source }; zones.set(host, found); break; }
      } catch (error) { logSkipped('host-checks/checkPublicationHosts/findZone', error); unavailable = true; }
    }
    const zone = found ? { name: found.zone.name, status: found.zone.status, account: found.source.account, name_servers: found.zone.name_servers ?? [] } : null;
    const kind: HostCheck['kind'] = zone ? (zone.name === host ? 'apex' : 'subdomain') : classifyHostname(host).kind === 'apex' ? 'apex' : 'subdomain';
    result.hosts.push({ host, role, kind, zone, zone_check: zone ? 'found' : unavailable ? 'unavailable' : 'not_found' });
    const zoneDetail = zone ? { name: zone.name, status: zone.status, name_servers: zone.name_servers } : undefined;
    if (zone && zone.status !== 'active') {
      // A pending zone serves nothing. External DNS for a plain subdomain can still live elsewhere.
      const severity = role === 'website' && kind === 'subdomain' && dnsMode === 'external' ? 'warning' : 'blocking';
      add({ code: 'zone_not_active', severity, host, zone: zoneDetail, message: inactiveZoneMessage(zone) });
      continue;
    }
    if (role === 'website') {
      if (kind === 'apex' && zone && zone.account !== 'hosting') {
        add({ code: 'apex_zone_in_other_account', severity: 'blocking', host, zone: zoneDetail,
          message: `Cloudflare Pages accepts the apex ${host} only when ${zone.name} is a zone in the hosting account that serves the site. It is in the organization's DNS account instead. Move the zone to the Hosting Group's Cloudflare account, use a subdomain such as www.${host} as the website host, or select a Hosting Group connected to the account with the zone.` });
      } else if (kind === 'apex' && !zone && !unavailable) {
        add({ code: 'apex_zone_required', severity: 'blocking', host,
          message: `Cloudflare Pages serves an apex hostname such as ${host} only when the domain is an active zone in the hosting account's Cloudflare account, with Cloudflare nameservers. External DNS cannot point an apex at Pages. Add ${host} to that Cloudflare account and change its nameservers, or use a subdomain such as www.${host} as the website host and redirect the apex at your DNS provider.` });
      } else if (kind === 'apex' && !zone) {
        add({ code: 'zone_check_unavailable', severity: 'warning', host,
          message: `Typeroll could not read zones in the connected Cloudflare accounts. An apex such as ${host} works only when the domain is an active zone in the hosting account; confirm this before preparing.` });
      } else if (!zone && dnsMode === 'automatic' && !unavailable) {
        add({ code: 'domain_zone_required', severity: 'blocking', host,
          message: `${host} is not in a zone in the connected Cloudflare accounts, so Typeroll cannot manage its DNS. Add the domain in Cloudflare or select external DNS management and apply the returned records yourself.` });
      }
      continue;
    }
    if (zone && !coveredByUniversalSsl(host, zone.name)) {
      add({ code: 'redirect_host_certificate_unavailable', severity: dnsMode === 'automatic' ? 'blocking' : 'warning', host, zone: zoneDetail,
        message: `${host} is more than one level below ${zone.name}. Cloudflare's Universal SSL certificate covers only ${zone.name} and its first-level subdomains, so a redirect on this host needs an advanced certificate. Use a first-level name such as www.${zone.name}.` });
    } else if (!zone && !unavailable) {
      add(dnsMode === 'automatic'
        ? { code: 'redirect_zone_required', severity: 'blocking', host, message: `${host} must be in an active Cloudflare zone in a connected account so its redirect can run at Cloudflare's edge. Add the domain in Cloudflare, or select external DNS management and serve the 301 redirect at your DNS provider; Typeroll verifies it after the switch.` }
        : { code: 'redirect_outside_cloudflare', severity: 'warning', host, message: `${host} is not in a connected Cloudflare zone. Serve a permanent redirect (301) to https://${hosts.website_host} that keeps the path and query at your DNS or hosting provider. Typeroll verifies it after the traffic switch.` });
    } else if (!zone) {
      add({ code: 'zone_check_unavailable', severity: 'warning', host, message: `Typeroll could not read zones in the connected Cloudflare accounts to confirm that ${host} is in an active zone.` });
    }
  }
  return result;
}

/**
 * Before a traffic switch: whether the current website host is answered by a
 * provider that serves customer domains as Cloudflare for SaaS custom
 * hostnames (for example Kinsta). Such a hostname outranks the zone's own
 * record, so Cloudflare Pages cannot validate the host while it exists, even
 * after Typeroll switches the record (CH-07). A warning, not a blocker: the
 * domain can only be removed there around the switch. Read-only; any failure
 * to observe returns null.
 */
export async function previousHostSaasCheck(host: string, fetchImpl?: typeof fetch): Promise<HostCheckItem | null> {
  try {
    const observed = await observeWebsiteHost(host, '', fetchImpl);
    const hint = observed.provider_hint;
    if (observed.publication || !hint?.cloudflare_for_saas) return null;
    return { code: 'previous_host_saas_hostname', severity: 'warning', host, provider: hint,
      message: `${host} is still answered by ${hint.name} (${hint.evidence}), which attaches customer domains as Cloudflare for SaaS custom hostnames. That hostname outranks your own DNS: Cloudflare Pages cannot validate ${host} while it exists, even after Typeroll switches the record, and gives up after a while (the domain becomes deactivated and visitors get HTTP 522). Remove ${host} from ${providerDashboard(hint)} right before or right after approving the switch, inside the validation window. If it is removed later, retry validation afterwards (guide_publishing_domain_change with action retry_validation).` };
  } catch {
    return null;
  }
}

/**
 * Add the plan of the domain's hosts. Before a switch, a host that answers today and is neither the website, a
 * redirect or the media host nor excluded with a reason is a blocker: nothing moves while a host is undecided.
 * A plan that cannot be built leaves the checks as they were.
 */
export async function withHostPlan(checks: HostChecks, config: DomainConfiguration, sources: readonly ZoneSource[]): Promise<HostChecks> {
  try {
    // Loaded on use: host-plan depends on redirect-hosts, which depends on this module.
    const { buildHostPlan, hostPlanBlockers } = await import('./host-plan');
    const plan = await buildHostPlan(config, sources);
    if (!plan) return checks;
    checks.plan = plan;
    checks.blockers.push(...hostPlanBlockers(plan, config));
  } catch (error) { logSkipped('host-checks/withHostPlan', error); }
  return checks;
}

/** A switch to the desired website host is still ahead and the host has existing traffic to take over. */
export function previousHostSwitchPending(config: DomainConfiguration): boolean {
  const host = config.desired.website_host;
  return !!host && config.active?.website_host !== host && config.preparation?.hostname === host && config.preparation.has_existing_traffic === true &&
    ['preparing', 'ready_to_switch', 'distributing'].includes(config.state);
}

/**
 * Previous website addresses whose 301 cannot be created within the zone's rule quota or the connection's
 * permissions, read from the latest preparation. They are warnings: the new website still goes live and the
 * old address keeps its noindex fallback, but the user sees why before approving the switch.
 */
export function previousHostCheckItems(config: Pick<DomainConfiguration, 'state' | 'previous_host_preparations'>): HostCheckItem[] {
  if (!['preparing', 'ready_to_switch'].includes(config.state)) return [];
  return (config.previous_host_preparations ?? []).flatMap(item => item.issue
    ? [{ code: item.issue.code, severity: 'warning' as const, host: item.host, message: item.issue.message, remedy: item.issue.remedy }] : []);
}

/** Host checks with the previous-address warnings of the current preparation. */
export function withPreviousHostChecks(checks: HostChecks, config: Pick<DomainConfiguration, 'state' | 'previous_host_preparations'>): HostChecks {
  const items = previousHostCheckItems(config);
  return items.length ? { ...checks, warnings: [...checks.warnings, ...items] } : checks;
}


/**
 * A live Site whose DNS Typeroll manages (automatic DNS) and whose active website host is answered by a DNS-only
 * record: Cloudflare Pages serves it directly, and the zone's rules for the host (Typeroll's compression
 * Configuration Rule, redirect rules, Bulk Redirects) do not act on it. That is a working setup and may be chosen on
 * purpose, so this is a note (`info`), never a warning or a blocker: nothing is asked for and publishing, preparing
 * and switching go on. The same for any website host: an apex, a www name or any other subdomain. Silent with
 * external DNS and when the record cannot be read. `checked` is the checkPublicationHosts result of the same read:
 * its zone is reused instead of looked up again. Read only.
 */
export async function liveWebsiteRecordCheck(config: DomainConfiguration, sources: ZoneSource[], checked?: HostChecks | null): Promise<HostCheckItem | null> {
  const host = config.active?.website_host;
  if (config.state !== 'live' || !host || host.endsWith('.pages.dev') || (config.active_dns_mode ?? config.dns_mode) !== 'automatic') return null;
  const note = async (zone: ZoneSummary, source: ZoneSource): Promise<HostCheckItem | null> => {
    if (zone.status !== 'active') return null;
    const state = await websiteRecordState(source.provider, zone, host);
    if (!state.dnsOnly) return null;
    return { code: 'website_record_not_proxied', severity: 'info', host, records: state.records,
      zone: { name: zone.name, status: zone.status, name_servers: zone.name_servers ?? [] },
      message: `${host} is live and its website record in ${zone.name} is DNS only: ${describeAddressRecords(state.records)}${state.wildcard ? ` (the wildcard record ${state.wildcard})` : ''}. The site is served without Cloudflare's proxy, so the rules of ${zone.name} do not act on ${host} (Typeroll's compression Configuration Rule, redirect rules and Bulk Redirects among them). Publishing is not affected.`,
      remedy: websiteRecordProxyStep(host, zone.name) };
  };
  try {
    const known = checked ? foundZones.get(checked)?.get(host) : undefined;
    if (known) return await note(known.zone, known.source);
    for (const source of sources) {
      const zone = await findZone(source.provider, source.accountId, host);
      if (zone) return await note(zone, source);
    }
  } catch (error) { logSkipped('host-checks/liveWebsiteRecordCheck', error); }
  return null;
}

const cache = new Map<string, { expires: number; value: HostChecks }>();

/** Connected Cloudflare accounts that can show this site's zones, hosting account first. */
export async function siteZoneSources(orgId: string, siteId: string): Promise<ZoneSource[]> {
  const group = await siteHostingGroup(orgId, siteId);
  const sources: ZoneSource[] = [];
  for (const id of [...new Set([group.id, 'default'])]) {
    const connection = await getConnection(orgId, 'cloudflare', id);
    if (connection.status !== 'connected' || !connection.cloudflare) continue;
    if (sources.some(source => source.accountId === connection.cloudflare!.account_id)) continue;
    try {
      sources.push({ account: id === group.id ? 'hosting' : 'organization', accountId: connection.cloudflare.account_id,
        provider: await cloudflareClient(orgId, fetch, undefined, id) });
    } catch (error) { logSkipped('host-checks/siteZoneSources/push', error); /* An expired grant must not hide the saved settings; checks report "unavailable". */ }
  }
  return sources;
}

/** Host checks for the saved future hosts, briefly cached because settings pages poll. */
export async function siteHostChecks(orgId: string, siteId: string, config: DomainConfiguration): Promise<HostChecks | null> {
  if (!config.desired.website_host) return null;
  // The www opt-out and the excluded hosts change the plan without changing the revision.
  const key = `${orgId}\0${siteId}\0${config.revision}\0${config.state}\0${config.www_redirect !== false}\0${JSON.stringify(config.excluded_hosts ?? [])}`;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const sources = await siteZoneSources(orgId, siteId);
  const value = await checkPublicationHosts(config.desired, config.dns_mode, sources);
  // Loaded on use: see siteDomainsWithChecks.
  await withHostPlan(value, config, sources);
  const www = await (await import('./www-redirect')).plannedWwwRedirectCheck(config, sources);
  // A counterpart without a decision is already a blocker; the warning would say the same twice.
  if (www && !value.plan?.undecided.includes(www.host)) value.warnings.push(www);
  const saas = previousHostSwitchPending(config) ? await previousHostSaasCheck(config.desired.website_host) : null;
  if (saas) value.warnings.push(saas);
  const bulk = await bulkRedirectCheck(orgId, siteId, config);
  if (bulk) value.warnings.push(bulk);
  const record = await liveWebsiteRecordCheck(config, sources, value);
  if (record) value.notes = [record];
  cache.set(key, { expires: Date.now() + 60_000, value });
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return value;
}

/**
 * Before a switch to a new website host: the redirect overflow that becomes Bulk Redirects, and who proxies the
 * website record they need. A warning, never a blocker here: prepare runs the same preflight before it builds.
 */
async function bulkRedirectCheck(orgId: string, siteId: string, config: DomainConfiguration): Promise<HostCheckItem | null> {
  const host = config.desired.website_host;
  if (!host || config.active?.website_host === host) return null;
  try {
    const { bulkRedirectOutlook } = await import('./bulk-redirect-outlook');
    const { outlook } = await bulkRedirectOutlook(orgId, siteId, config);
    if (!outlook.count) return null;
    return { code: 'bulk_redirects_need_proxied_record', severity: 'warning', host, message: outlook.message,
      ...(outlook.blocker?.next_step ? { remedy: outlook.blocker.next_step } : {}),
      bulk_redirects: { count: outlook.count, source: outlook.source, dns_mode: outlook.dns_mode, record: outlook.record,
        blocker: outlook.blocker ? { code: outlook.blocker.code, message: outlook.blocker.message, ...(outlook.blocker.next_step ? { next_step: outlook.blocker.next_step } : {}) } : null } };
  } catch (error) {
    logSkipped('host-checks/bulkRedirectCheck', error);
    return null;
  }
}

/** The saved domain settings with structured host checks, as returned by the UI, API and MCP. */
export async function siteDomainsWithChecks(orgId: string, siteId: string, config: DomainConfiguration, versionId = 'main') {
  // Loaded on use: www-redirect depends on redirect-hosts, which depends on this module.
  const { withImplicitRedirectChecks, withImplicitRedirects } = await import('./www-redirect');
  let host_checks: HostChecks | null = null;
  try { const checks = await siteHostChecks(orgId, siteId, config); host_checks = checks && withImplicitRedirectChecks(withPreviousHostChecks(checks, config), config); }
  catch (error) {
    // Reading settings must keep working when Cloudflare is unreachable or a grant expired.
    console.warn(JSON.stringify({ event: 'publishing_host_checks_unavailable', org_id: orgId, site_id: siteId, code: error instanceof ConnectionError ? error.code : 'provider_unavailable' }));
  }
  // A standing "served by another host" alarm is re-checked on read, so a fixed host clears.
  const current = await refreshServingAlarm(orgId, siteId, config);
  return { ...withImplicitRedirects(current), previous_hosts: await readPreviousHosts(current, undefined, await retainedSourceProjects(orgId, siteId)), host_checks, next_publication: versionId === 'main' ? domainPublicationIntent(current) : null };
}

/** Stop before building a candidate that Cloudflare cannot serve. */
export function assertHostChecks(checks: HostChecks | null) {
  const first = checks?.blockers[0];
  if (first) throw new ConnectionError(checks!.blockers.map(item => item.message).join(' '), 409, first.code, { blockers: checks!.blockers });
}
