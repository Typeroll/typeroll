// Whether a host conclusively resolves to nothing (lib/publishing/host-dns-proof.ts):
// agreeing public resolvers, or a readable Cloudflare zone plus one resolver.
// A failing lookup proves nothing.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';

const cloudflare = vi.hoisted(() => ({ provider: vi.fn() }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => cloudflare.provider }));

import { hostDnsStatus, proveHostUnresolved, type HostDnsSource } from '../../lib/publishing/host-dns-proof';
import { connectionPath } from '../../lib/publishing/connections';

const ORG = 'org';
const HOST = 'www.example.com';

type Answer = { Status: number; Answer?: Array<{ type: number; data: string }> } | Error | number;
/** DNS-over-HTTPS answers per resolver host and record type; a number is an HTTP status, an Error a failed request. */
function doh(answers: Record<string, Partial<Record<'A' | 'AAAA', Answer>>>): typeof fetch {
  return (async (input: string | URL) => {
    const url = new URL(String(input));
    const answer = answers[url.hostname]?.[url.searchParams.get('type') as 'A' | 'AAAA'];
    if (answer === undefined) throw new Error(`unexpected query ${url}`);
    if (answer instanceof Error) throw answer;
    if (typeof answer === 'number') return new Response('unavailable', { status: answer });
    return Response.json(answer);
  }) as typeof fetch;
}
const nx = { A: { Status: 3 }, AAAA: { Status: 3 } };
const nodata = { A: { Status: 0, Answer: [] }, AAAA: { Status: 0 } };

async function connect() {
  await getStore().setDoc(connectionPath(ORG, 'cloudflare'), { status: 'connected', revision: 'r', cloudflare: { account_id: 'acc' } });
}
/** A zone example.com in the account; `records` by exact name. */
function zone(records: Record<string, Array<{ type: string; content: string }>> = {}) {
  cloudflare.provider.mockImplementation(async (route: string, options?: { method?: string }) => {
    if (options?.method && options.method !== 'GET') throw new Error(`unexpected write ${route}`);
    if (route.startsWith('/zones?')) {
      const name = new URLSearchParams(route.split('?')[1]).get('name');
      return name === 'example.com' ? [{ id: 'z1', name: 'example.com', status: 'active', account: { id: 'acc' } }] : [];
    }
    const match = route.match(/^\/zones\/z1\/dns_records\?name=([^&]+)/);
    if (match) return records[decodeURIComponent(match[1])] ?? [];
    throw new Error(`unexpected read ${route}`);
  });
}

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks();
  cloudflare.provider.mockImplementation(async () => { throw new Error('no zone access in this test'); });
});

describe('hostDnsStatus', () => {
  const source = (kind: HostDnsSource['kind'], result: HostDnsSource['result']): HostDnsSource => ({ source: kind, kind, result, detail: '' });
  it('needs two agreeing resolvers, or the zone and one resolver, and nothing that resolves', () => {
    expect(hostDnsStatus([source('resolver', 'none'), source('resolver', 'none')])).toBe('unresolved');
    expect(hostDnsStatus([source('resolver', 'none'), source('zone', 'none')])).toBe('unresolved');
    expect(hostDnsStatus([source('resolver', 'none'), source('resolver', 'error')])).toBe('unknown');
    expect(hostDnsStatus([source('zone', 'none'), source('resolver', 'error'), source('resolver', 'error')])).toBe('unknown');
    expect(hostDnsStatus([source('resolver', 'none'), source('resolver', 'none'), source('zone', 'records')])).toBe('resolves');
    expect(hostDnsStatus([])).toBe('unknown');
  });
});

describe('proveHostUnresolved', () => {
  it('is unresolved when both public resolvers answer NXDOMAIN or no address for A and AAAA', async () => {
    const proof = await proveHostUnresolved(ORG, HOST, { fetchImpl: doh({ 'cloudflare-dns.com': nx, 'dns.google': nodata }) });
    expect(proof).toMatchObject({ host: HOST, status: 'unresolved' });
    expect(proof.sources.map(source => source.result)).toEqual(['none', 'none']);
  });

  it('stays unknown when a resolver fails, times out or answers SERVFAIL, and no zone can be read', async () => {
    for (const failing of [{ A: new Error('timeout'), AAAA: { Status: 3 } }, { A: 503, AAAA: { Status: 3 } }, { A: { Status: 2 }, AAAA: { Status: 3 } }, { A: { Status: 3 }, AAAA: { Status: 5 } }] as const) {
      const proof = await proveHostUnresolved(ORG, HOST, { fetchImpl: doh({ 'cloudflare-dns.com': nx, 'dns.google': failing }) });
      expect(proof.status).toBe('unknown');
    }
  });

  it('resolves when any resolver returns an address', async () => {
    const proof = await proveHostUnresolved(ORG, HOST, { fetchImpl: doh({ 'cloudflare-dns.com': nx, 'dns.google': { A: { Status: 0, Answer: [{ type: 5, data: 'x.pages.dev.' }, { type: 1, data: '192.0.2.1' }] }, AAAA: { Status: 0 } } }) });
    expect(proof).toMatchObject({ status: 'resolves', sources: expect.arrayContaining([expect.objectContaining({ result: 'records', detail: 'A 192.0.2.1' })]) });
  });

  it('accepts a readable Cloudflare zone without records plus one resolver', async () => {
    await connect(); zone();
    const proof = await proveHostUnresolved(ORG, HOST, { fetchImpl: doh({ 'cloudflare-dns.com': nx, 'dns.google': { A: new Error('timeout'), AAAA: new Error('timeout') } }) });
    expect(proof.status).toBe('unresolved');
    expect(proof.sources.find(source => source.kind === 'zone')).toMatchObject({ source: 'Cloudflare zone example.com', result: 'none' });
    // The zone alone is not enough.
    const alone = await proveHostUnresolved(ORG, HOST, { fetchImpl: doh({ 'cloudflare-dns.com': { A: 503, AAAA: 503 }, 'dns.google': { A: new Error('timeout'), AAAA: new Error('timeout') } }) });
    expect(alone.status).toBe('unknown');
  });

  it('does not count a zone with a record, a wildcard or a delegation as empty', async () => {
    await connect();
    const fetchImpl = doh({ 'cloudflare-dns.com': nx, 'dns.google': nx });
    zone({ [HOST]: [{ type: 'CNAME', content: 'site.pages.dev' }] });
    expect((await proveHostUnresolved(ORG, HOST, { fetchImpl })).status).toBe('resolves');
    zone({ '*.example.com': [{ type: 'A', content: '192.0.2.1' }] });
    expect((await proveHostUnresolved(ORG, HOST, { fetchImpl })).status).toBe('resolves');
    zone({ 'shop.example.com': [{ type: 'NS', content: 'ns1.elsewhere.test' }] });
    const delegated = await proveHostUnresolved(ORG, 'www.shop.example.com', { fetchImpl: doh({ 'cloudflare-dns.com': nx, 'dns.google': { A: 503, AAAA: 503 } }) });
    expect(delegated.status).toBe('unknown');
    expect(delegated.sources.find(source => source.kind === 'zone')).toMatchObject({ result: 'error', detail: expect.stringContaining('delegated') });
  });
});
