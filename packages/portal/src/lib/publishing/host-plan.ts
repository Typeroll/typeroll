import { domainToASCII } from 'node:url';
import { logSkipped } from '../runtime/error-log';
import { ConnectionError } from './connections';
import { findZone } from './domain-provider';
import { publicationHostname, sameRedirectHosts, type DomainConfiguration, type PublicationHosts } from './domain-config';
import { previousWebsiteHosts } from './previous-hosts';
import { REDIRECT_PLACEHOLDER_ADDRESS } from './redirect-hosts';
import type { HostCheckItem, ZoneSource } from './host-checks';
import { hostNetwork } from './host-probes';

// A domain switch names every host of the domain that answers today: the zone apex, www and every
// other name that leads to the same place (an alias). Each is the website host, a redirect host or
// the media host, or it is excluded with a reason. A host that answers and has no decision blocks
// preparing and approving the switch: nothing is left to a default while traffic moves.
//
// Read-only: DNS records of zones Typeroll can read, and one public request per host otherwise.

export interface ExcludedHost { host: string; reason: string }

export interface PlannedHost {
  host: string;
  /** `alias`: another name in the zone whose records lead where the apex or www lead. */
  kind: 'apex' | 'www' | 'alias';
  /** `previous`: an earlier website address of this site, which has its own redirect. */
  decision: 'website' | 'redirect' | 'media' | 'previous' | 'excluded' | 'undecided';
  /** `default`: the www redirect Typeroll already verified for this host. */
  source?: 'default';
  reason?: string;
  /** Where the host leads today. `pages`: a Cloudflare Pages project. `unknown`: the zone cannot be read; see `answers`. */
  points_to: 'pages' | 'redirect_only' | 'elsewhere' | 'nothing' | 'unknown';
  records?: Array<{ type: string; content: string; proxied: boolean }>;
  /** Whether the host answered a public request, when its records cannot be read. */
  answers?: boolean | null;
}

export interface HostPlan {
  checked_at: string;
  /** The zone the hosts were read from, or null when no connected account shows it. */
  zone: string | null;
  /** A switch of the website or redirect hosts is ahead: undecided hosts that answer block it. */
  switch_ahead: boolean;
  hosts: PlannedHost[];
  undecided: string[];
}

type Provider = ZoneSource['provider'];
type DnsRecord = { type: string; name: string; content: string; proxied?: boolean };

const ascii = (host: string) => domainToASCII(String(host).trim().replace(/\.$/, '')).toLowerCase();
const MAX_REASON = 200;

/** Hosts left out of a switch on purpose, each with the reason. Absent input keeps the saved list. */
export function parseExcludedHosts(input: unknown, previous: ExcludedHost[] | null | undefined, hosts: PublicationHosts): ExcludedHost[] {
  if (input === undefined || input === null) return (previous ?? []).filter(item => !taken(hosts).has(item.host));
  const invalid = () => new ConnectionError('Send excluded_hosts as a list of { host, reason }: a hostname left out of the domain switch and why, for example { "host": "www.example.com", "reason": "Serves the webshop" }.', 400, 'invalid_excluded_hosts');
  if (!Array.isArray(input)) throw invalid();
  const result: ExcludedHost[] = [];
  for (const entry of input) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalid();
    const { host: rawHost, reason: rawReason } = entry as Record<string, unknown>;
    const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
    if (!rawHost || !reason) throw invalid();
    if (reason.length > MAX_REASON) throw new ConnectionError(`Keep the reason for an excluded host within ${MAX_REASON} characters.`, 400, 'invalid_excluded_hosts');
    const host = publicationHostname(rawHost);
    if (taken(hosts).has(host)) throw new ConnectionError(`${host} is the website, media or a redirect host of this site, so it cannot also be excluded. Remove it from one of the two.`, 400, 'excluded_host_in_use');
    if (!result.some(item => item.host === host)) result.push({ host, reason });
  }
  return result.sort((a, b) => a.host.localeCompare(b.host));
}

const taken = (hosts: PublicationHosts) => new Set([hosts.website_host, hosts.media_host, ...(hosts.redirect_hosts ?? [])].filter((host): host is string => !!host));

export const sameExcludedHosts = (left: ExcludedHost[] | null | undefined, right: ExcludedHost[] | null | undefined) =>
  JSON.stringify(left ?? []) === JSON.stringify(right ?? []);

/** A change of the website host or the redirect hosts still has to be prepared and approved. */
export function switchAhead(config: Pick<DomainConfiguration, 'desired' | 'active'>): boolean {
  const target = config.desired.website_host;
  if (!target) return false;
  return config.active?.website_host !== target || !sameRedirectHosts(config.desired, config.active ?? { website_host: null, media_host: null, media_path_prefix: '' });
}

function pointsTo(records: DnsRecord[]): PlannedHost['points_to'] {
  if (!records.length) return 'nothing';
  const value = (record: DnsRecord) => String(record.content).toLowerCase().replace(/\.$/, '');
  if (records.every(record => record.proxied === true && ((record.type === 'A' && value(record) === REDIRECT_PLACEHOLDER_ADDRESS) || (record.type === 'AAAA' && value(record) === '100::')))) return 'redirect_only';
  if (records.every(record => record.type === 'CNAME' && value(record).endsWith('.pages.dev'))) return 'pages';
  return 'elsewhere';
}

async function list(provider: Provider, zoneId: string, query: string): Promise<DnsRecord[]> {
  const found: DnsRecord[] = [];
  for (let page = 1; ; page++) {
    const batch: DnsRecord[] = await provider(`/zones/${zoneId}/dns_records?${query}&per_page=100&page=${page}`);
    found.push(...batch.filter(record => ['A', 'AAAA', 'CNAME'].includes(record.type)));
    if (batch.length < 100) return found;
  }
}

/** Whether anything answers the host over https or http. Null when that cannot be told. */
export async function hostAnswers(host: string, fetchImpl: typeof fetch = hostNetwork.fetch): Promise<boolean | null> {
  const ask = async (scheme: string) => {
    try {
      const response = await fetchImpl(`${scheme}://${host}/`, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(8_000), headers: { 'User-Agent': 'Typeroll-Serving-Check/1.0' } });
      void response.body?.cancel().catch(() => {});
      return true;
    } catch { return false; }
  };
  try { return (await Promise.all([ask('https'), ask('http')])).some(Boolean); }
  catch { return null; }
}

function decide(config: DomainConfiguration, host: string): Pick<PlannedHost, 'decision' | 'source' | 'reason'> {
  const desired = config.desired, target = desired.website_host!;
  if (host === target) return { decision: 'website' };
  if (desired.redirect_hosts?.includes(host)) return { decision: 'redirect' };
  if (host === desired.media_host) return { decision: 'media' };
  const excluded = config.excluded_hosts?.find(item => item.host === host);
  if (excluded) return { decision: 'excluded', reason: excluded.reason };
  let previous: string[] = [];
  try { previous = previousWebsiteHosts(config, target); } catch (error) { logSkipped('host-plan/decide/previousWebsiteHosts', error); }
  if (previous.includes(host)) return { decision: 'previous' };
  // A www redirect Typeroll already verified for this pair is a standing decision.
  if (config.www_redirect !== false && config.implicit_redirects?.some(item => item.host === host && item.target_host === target && item.status === 'verified')) return { decision: 'redirect', source: 'default' };
  return { decision: 'undecided' };
}

/** The apex and www of a two- or three-label name, when the zone is not known. */
function pairByName(target: string): Array<{ host: string; kind: PlannedHost['kind'] }> {
  const labels = target.split('.');
  if (labels.length === 2 && labels[0] !== 'www') return [{ host: target, kind: 'apex' }, { host: `www.${target}`, kind: 'www' }];
  if (labels.length === 3 && labels[0] === 'www') return [{ host: labels.slice(1).join('.'), kind: 'apex' }, { host: target, kind: 'www' }];
  return [];
}

/**
 * The hosts of the future website host's domain and the decision each has. Never throws: a zone that
 * cannot be read gives the apex and www by name, with a public request instead of their records.
 */
export async function buildHostPlan(config: DomainConfiguration, sources: readonly ZoneSource[], fetchImpl?: typeof fetch): Promise<HostPlan | null> {
  const target = config.desired.website_host;
  if (!target || target.endsWith('.pages.dev')) return null;
  const plan: HostPlan = { checked_at: new Date().toISOString(), zone: null, switch_ahead: switchAhead(config), hosts: [], undecided: [] };
  const add = (host: PlannedHost) => { if (!plan.hosts.some(item => item.host === host.host)) plan.hosts.push(host); };
  let read = false;
  // With external DNS the connected account may hold a zone that does not serve the domain: only public answers count.
  if (config.dns_mode === 'automatic') for (const source of sources) {
    try {
      const zone = await findZone(source.provider, source.accountId, target);
      if (!zone || zone.status !== 'active') continue;
      const apex = ascii(zone.name), www = `www.${apex}`;
      const named = async (host: string) => (await list(source.provider, zone.id, `name=${encodeURIComponent(host)}`)).filter(record => ascii(record.name) === host);
      const [apexRecords, wwwRecords] = await Promise.all([named(apex), named(www)]);
      const summary = (records: DnsRecord[]) => records.map(record => ({ type: record.type, content: record.content, proxied: record.proxied === true }));
      add({ host: apex, kind: 'apex', ...decide(config, apex), points_to: pointsTo(apexRecords), records: summary(apexRecords) });
      add({ host: www, kind: 'www', ...decide(config, www), points_to: pointsTo(wwwRecords), records: summary(wwwRecords) });
      // Aliases: names that lead where the apex or www lead today, by a CNAME to them or the same address.
      const leads = [...apexRecords, ...wwwRecords].filter(record => pointsTo([record]) === 'elsewhere');
      const queries = [...new Set([`type=CNAME&content=${encodeURIComponent(apex)}`, `type=CNAME&content=${encodeURIComponent(www)}`,
        ...leads.map(record => `type=${record.type}&content=${encodeURIComponent(record.content)}`)])];
      const aliases = new Map<string, DnsRecord[]>();
      for (const query of queries) for (const record of await list(source.provider, zone.id, query)) {
        const name = ascii(record.name);
        if (name === apex || name === www || name.startsWith('*')) continue;
        aliases.set(name, [...aliases.get(name) ?? [], record]);
      }
      for (const [host, records] of [...aliases].sort(([a], [b]) => a.localeCompare(b))) {
        const decision = decide(config, host);
        // A mail or control panel name often shares the web server's address without being a website.
        const answers = decision.decision === 'undecided' ? await hostAnswers(host, fetchImpl) : null;
        if (decision.decision === 'undecided' && answers !== true) continue;
        add({ host, kind: 'alias', ...decision, points_to: pointsTo(records), records: summary(records), ...(answers == null ? {} : { answers }) });
      }
      plan.zone = zone.name; read = true;
      break;
    } catch (error) { logSkipped('host-plan/buildHostPlan/zone', error); }
  }
  if (!read) {
    for (const { host, kind } of pairByName(target)) {
      const decision = decide(config, host);
      add({ host, kind, ...decision, points_to: 'unknown', answers: decision.decision === 'undecided' ? await hostAnswers(host, fetchImpl) : null });
    }
  }
  plan.undecided = plan.hosts.filter(host => host.decision === 'undecided' && (host.points_to === 'unknown' ? host.answers === true : host.points_to !== 'nothing')).map(host => host.host);
  return plan;
}

const leadsTo = (host: PlannedHost) => host.points_to === 'unknown' ? 'answers today'
  : `points to ${(host.records ?? []).map(record => `${record.type} ${record.content}${record.proxied ? ', proxied' : ', DNS only'}`).join('; ') || 'its current records'}`;

/** A host that answers and has no decision blocks preparing and approving a switch. */
export function hostPlanBlockers(plan: HostPlan | null, config: Pick<DomainConfiguration, 'desired' | 'dns_mode'>): HostCheckItem[] {
  if (!plan?.switch_ahead) return [];
  const target = config.desired.website_host;
  return plan.hosts.filter(host => plan.undecided.includes(host.host)).map(host => ({
    code: 'host_decision_required' as const, severity: 'blocking' as const, host: host.host,
    message: `${host.host} ${leadsTo(host)} and has no decision in this domain switch, so it would keep answering from there after ${target} moves.`,
    remedy: config.dns_mode === 'external'
      ? `Add ${host.host} to redirect_hosts and make it answer 301 to https://${target} with the same path at your DNS provider (Typeroll verifies it at the switch), or list it in excluded_hosts with the reason it stays where it is.`
      : `Add ${host.host} to redirect_hosts: Typeroll switches it in the same approval as ${target} and restores both if the switch fails. Or list it in excluded_hosts with the reason it stays where it is.`,
  }));
}
