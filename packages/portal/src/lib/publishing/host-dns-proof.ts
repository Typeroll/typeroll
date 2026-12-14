import { createSafeFetch } from '../net/safe-fetch';
import { cloudflareClient } from './cloudflare-oauth';
import { getConnection, ConnectionError } from './connections';
import { publicationHostname } from './domain-config';
import { findPublishingZone } from './domain-provider';

/**
 * Whether a host resolves at all, for a check that found no answer.
 *
 * A host that does not resolve is served by nobody, so it no longer reaches a
 * site. A lookup that merely failed proves nothing: a resolver can time out
 * or answer SERVFAIL while the host still resolves elsewhere. So "does not
 * resolve" needs conclusive, agreeing answers from independent sources:
 *
 * - public resolvers, queried over DNS-over-HTTPS for A and AAAA: NXDOMAIN or
 *   an answer without addresses is conclusive; an error, a timeout or any
 *   other DNS status is not;
 * - the host's Cloudflare zone, when a connection of the organization can read
 *   it as an active zone: no A, AAAA or CNAME record at the host and no
 *   wildcard above it, and no delegation (NS) below the zone apex.
 *
 * `unresolved` requires that no source saw an address or a record, and either
 * two public resolvers answered conclusively, or the zone was read and one
 * public resolver confirmed it. Anything else is `unknown` (or `resolves`
 * when a source saw one): fail closed.
 */

export type HostDnsStatus = 'unresolved' | 'resolves' | 'unknown';

export interface HostDnsSource {
  source: string;
  kind: 'resolver' | 'zone';
  /** none: conclusively no address or record; records: some were found; error: proves nothing. */
  result: 'none' | 'records' | 'error';
  detail: string;
}

export interface HostDnsProof { host: string; status: HostDnsStatus; sources: HostDnsSource[] }

export const PUBLIC_RESOLVERS = [
  { name: 'Cloudflare DNS', url: 'https://cloudflare-dns.com/dns-query' },
  { name: 'Google Public DNS', url: 'https://dns.google/resolve' },
] as const;

const dohFetch = createSafeFetch({ label: 'DNS-over-HTTPS query', maxRedirects: 0, timeoutMs: 5_000, maxBytes: 64 * 1024 });

const NOERROR = 0, NXDOMAIN = 3;
const ADDRESS_TYPES = { A: 1, AAAA: 28 } as const;

/** One public resolver: conclusive only when both A and AAAA answered NXDOMAIN or without addresses. */
async function askResolver(resolver: typeof PUBLIC_RESOLVERS[number], host: string, fetchImpl: typeof fetch): Promise<HostDnsSource> {
  const base = { source: resolver.name, kind: 'resolver' as const };
  const seen: string[] = [];
  for (const [type, code] of Object.entries(ADDRESS_TYPES)) {
    let body: { Status?: unknown; Answer?: unknown };
    try {
      const response = await fetchImpl(`${resolver.url}?name=${encodeURIComponent(host)}&type=${type}`, {
        headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) { void response.body?.cancel().catch(() => {}); return { ...base, result: 'error', detail: `${type} query answered HTTP ${response.status}` }; }
      body = await response.json();
    } catch (error) {
      return { ...base, result: 'error', detail: `${type} query failed: ${error instanceof Error ? error.message : 'no answer'}` };
    }
    const answers = Array.isArray(body?.Answer) ? body.Answer as Array<{ type?: unknown; data?: unknown }> : [];
    const addresses = answers.filter(answer => answer?.type === code).map(answer => String(answer.data));
    if (addresses.length) return { ...base, result: 'records', detail: `${type} ${addresses.slice(0, 4).join(', ')}` };
    if (body?.Status === NXDOMAIN) seen.push(`${type} NXDOMAIN`);
    else if (body?.Status === NOERROR) seen.push(`no ${type} record`);
    else return { ...base, result: 'error', detail: `${type} query answered DNS status ${String(body?.Status)}` };
  }
  return { ...base, result: 'none', detail: seen.join(', ') };
}

const TRAFFIC = new Set(['A', 'AAAA', 'CNAME']);

/**
 * The host's zone in Cloudflare, through the organization's connection and then
 * the given Hosting Groups' connections. Null when none can read it as active.
 */
async function askZone(orgId: string, groups: string[], host: string): Promise<HostDnsSource | null> {
  let failure: string | null = null;
  for (const groupId of [...new Set(['default', ...groups])]) {
    try {
      const connection = await getConnection(orgId, 'cloudflare', groupId);
      if (connection.status !== 'connected' || !connection.cloudflare) continue;
      const provider = await cloudflareClient(orgId, fetch, undefined, groupId);
      const zone = await findPublishingZone(provider, connection.cloudflare.account_id, host);
      const apex = String(zone.name);
      const source = `Cloudflare zone ${apex}`;
      const records = async (name: string) => {
        const list = await provider(`/zones/${zone.id}/dns_records?name=${encodeURIComponent(name)}&per_page=100`);
        if (!Array.isArray(list)) throw new Error('Cloudflare did not list the zone\'s records');
        return list as Array<{ type?: string; name?: string; content?: string }>;
      };
      const atHost = await records(host);
      const traffic = atHost.filter(record => TRAFFIC.has(String(record.type)));
      if (traffic.length) return { source, kind: 'zone', result: 'records', detail: traffic.slice(0, 4).map(record => `${record.type} ${record.content}`).join(', ') };
      // Between the host and the apex: a delegation hands the name to other nameservers, a wildcard may answer for it.
      const labels = host.split('.');
      for (let index = 0; index < labels.length; index++) {
        const name = labels.slice(index).join('.');
        if (name !== apex && !name.endsWith(`.${apex}`)) break;
        if (name !== apex && (name === host ? atHost : await records(name)).some(record => record.type === 'NS')) {
          return { source, kind: 'zone', result: 'error', detail: `${name} is delegated to other nameservers` };
        }
        if (name === host) continue;
        const wildcard = (await records(`*.${name}`)).filter(record => TRAFFIC.has(String(record.type)));
        if (wildcard.length) return { source, kind: 'zone', result: 'records', detail: `wildcard *.${name}: ${wildcard.slice(0, 2).map(record => `${record.type} ${record.content}`).join(', ')}` };
      }
      return { source, kind: 'zone', result: 'none', detail: `no A, AAAA or CNAME record for ${host} and no wildcard above it` };
    } catch (error) {
      if (error instanceof ConnectionError && error.code === 'domain_zone_required') continue;
      failure ??= error instanceof Error ? error.message : 'the zone could not be read';
    }
  }
  return failure ? { source: 'Cloudflare zone', kind: 'zone', result: 'error', detail: failure } : null;
}

/** The decision from the sources; kept apart so it can be pinned without a network. */
export function hostDnsStatus(sources: HostDnsSource[]): HostDnsStatus {
  if (sources.some(source => source.result === 'records')) return 'resolves';
  const resolvers = sources.filter(source => source.kind === 'resolver' && source.result === 'none').length;
  const zone = sources.some(source => source.kind === 'zone' && source.result === 'none');
  return resolvers >= 2 || (zone && resolvers >= 1) ? 'unresolved' : 'unknown';
}

/** Read-only: whether `host` conclusively resolves to nothing. */
export async function proveHostUnresolved(orgId: string, host: string, options: { groups?: string[]; fetchImpl?: typeof fetch } = {}): Promise<HostDnsProof> {
  const name = publicationHostname(host);
  const fetchImpl = options.fetchImpl ?? dohFetch;
  const [zone, ...resolvers] = await Promise.all([
    askZone(orgId, options.groups ?? [], name).catch(error => ({ source: 'Cloudflare zone', kind: 'zone' as const, result: 'error' as const, detail: error instanceof Error ? error.message : 'the zone could not be read' })),
    ...PUBLIC_RESOLVERS.map(resolver => askResolver(resolver, name, fetchImpl)),
  ]);
  const sources = [...resolvers, ...(zone ? [zone] : [])];
  return { host: name, status: hostDnsStatus(sources), sources };
}
