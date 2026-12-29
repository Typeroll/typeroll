import { describe, expect, it, vi } from 'vitest';
import { buildHostPlan, hostPlanBlockers, parseExcludedHosts, switchAhead } from '../../lib/publishing/host-plan';
import type { DomainConfiguration } from '../../lib/publishing/domain-config';
import type { ZoneSource } from '../../lib/publishing/host-checks';

const ACCOUNT = 'a'.repeat(32);
type DnsRecord = { type: string; name: string; content: string; proxied?: boolean };

/** A synthetic Cloudflare account with one active zone and its DNS records, honouring the name and content filters. */
function zone(name: string, records: DnsRecord[], status = 'active'): ZoneSource {
  const provider = vi.fn(async (route: string) => {
    const url = new URL(`https://api.invalid${route}`);
    if (url.pathname === '/zones') return url.searchParams.get('name') === name ? [{ id: 'zone', name, status, account: { id: ACCOUNT } }] : [];
    const byName = url.searchParams.get('name'), type = url.searchParams.get('type'), content = url.searchParams.get('content');
    return records.filter(record => (!byName || record.name === byName) && (!type || record.type === type) && (!content || record.content === content));
  });
  return { account: 'hosting', accountId: ACCOUNT, provider };
}
const answering = (...hosts: string[]) => (async (input: string | URL) => {
  if (hosts.includes(new URL(String(input)).host)) return new Response(null, { status: 200 });
  throw new TypeError('fetch failed');
}) as typeof fetch;

const hosts = (website_host: string, redirect_hosts?: string[]) => ({ website_host, media_host: null, media_path_prefix: '', ...(redirect_hosts ? { redirect_hosts } : {}) });
const config = (overrides: Partial<DomainConfiguration> = {}): DomainConfiguration => ({
  revision: 'r1', desired: hosts('example.com'), active: null, media_aliases: [], dns_mode: 'automatic', state: 'draft', ...overrides,
} as DomainConfiguration);
const OLD = '192.0.2.10';

describe('hosts of the domain', () => {
  it('lists the apex, www and every alias that answers, each with a decision', async () => {
    const source = zone('example.com', [
      { type: 'A', name: 'example.com', content: OLD, proxied: false },
      { type: 'CNAME', name: 'www.example.com', content: 'example.com', proxied: false },
      { type: 'CNAME', name: 'shop.example.com', content: 'example.com' },
      { type: 'A', name: 'mail.example.com', content: OLD },
      { type: 'A', name: 'other.example.com', content: '198.51.100.7' },
    ]);
    const plan = (await buildHostPlan(config(), [source], answering('shop.example.com')))!;
    expect(plan).toMatchObject({ zone: 'example.com', switch_ahead: true, undecided: ['www.example.com', 'shop.example.com'] });
    expect(plan.hosts).toEqual([
      expect.objectContaining({ host: 'example.com', kind: 'apex', decision: 'website', points_to: 'elsewhere' }),
      expect.objectContaining({ host: 'www.example.com', kind: 'www', decision: 'undecided', points_to: 'elsewhere', records: [{ type: 'CNAME', content: 'example.com', proxied: false }] }),
      // The mail name shares the address but answers no web request, and the unrelated name leads elsewhere.
      expect.objectContaining({ host: 'shop.example.com', kind: 'alias', decision: 'undecided', answers: true }),
    ]);
  });

  it('requires a decision for each: a redirect host or an exclusion with its reason settles it', async () => {
    const records = [{ type: 'A', name: 'example.com', content: OLD }, { type: 'A', name: 'www.example.com', content: OLD }, { type: 'A', name: 'shop.example.com', content: OLD }];
    const undecided = config();
    const blockers = hostPlanBlockers(await buildHostPlan(undecided, [zone('example.com', records)], answering('shop.example.com')), undecided);
    expect(blockers.map(item => [item.code, item.severity, item.host])).toEqual([['host_decision_required', 'blocking', 'www.example.com'], ['host_decision_required', 'blocking', 'shop.example.com']]);
    expect(blockers[0].message).toContain(`www.example.com points to A ${OLD}, DNS only`);
    expect(blockers[0].remedy).toContain('excluded_hosts');

    const decided = config({ desired: hosts('example.com', ['www.example.com']), excluded_hosts: [{ host: 'shop.example.com', reason: 'Serves the webshop' }] });
    const plan = (await buildHostPlan(decided, [zone('example.com', records)], answering('shop.example.com')))!;
    expect(plan.undecided).toEqual([]);
    expect(plan.hosts.map(host => [host.host, host.decision, host.reason])).toEqual([['example.com', 'website', undefined], ['www.example.com', 'redirect', undefined], ['shop.example.com', 'excluded', 'Serves the webshop']]);
    expect(hostPlanBlockers(plan, decided)).toEqual([]);
  });

  it('leaves a host without records alone, and counts a verified default www redirect as decided', async () => {
    const apexOnly = (await buildHostPlan(config(), [zone('example.com', [{ type: 'A', name: 'example.com', content: OLD }])]))!;
    expect(apexOnly.hosts[1]).toMatchObject({ host: 'www.example.com', decision: 'undecided', points_to: 'nothing' });
    expect(apexOnly.undecided).toEqual([]);

    const verified = config({ implicit_redirects: [{ host: 'www.example.com', target_host: 'example.com', status: 'verified' }] as DomainConfiguration['implicit_redirects'] });
    const plan = (await buildHostPlan(verified, [zone('example.com', [{ type: 'A', name: 'www.example.com', content: '192.0.2.1', proxied: true }])]))!;
    expect(plan.hosts[1]).toMatchObject({ decision: 'redirect', source: 'default', points_to: 'redirect_only' });
    expect(plan.undecided).toEqual([]);
  });

  it('does not block a live site with no switch ahead', async () => {
    const live = config({ active: hosts('example.com'), state: 'live' });
    expect(switchAhead(live)).toBe(false);
    const plan = (await buildHostPlan(live, [zone('example.com', [{ type: 'A', name: 'www.example.com', content: OLD }])]))!;
    expect(plan).toMatchObject({ switch_ahead: false, undecided: ['www.example.com'] });
    expect(hostPlanBlockers(plan, live)).toEqual([]);
    // Adding a redirect host is a switch again.
    expect(switchAhead(config({ active: hosts('example.com'), desired: hosts('example.com', ['www.example.com']) }))).toBe(true);
  });

  it('asks the apex and www publicly when the zone cannot be read or DNS is external', async () => {
    const external = config({ desired: hosts('www.example.com'), dns_mode: 'external' });
    const source = zone('example.com', []);
    const plan = (await buildHostPlan(external, [source], answering('example.com')))!;
    expect(source.provider).not.toHaveBeenCalled();
    expect(plan).toMatchObject({ zone: null, undecided: ['example.com'] });
    expect(plan.hosts).toEqual([
      expect.objectContaining({ host: 'example.com', kind: 'apex', decision: 'undecided', points_to: 'unknown', answers: true }),
      expect.objectContaining({ host: 'www.example.com', kind: 'www', decision: 'website', points_to: 'unknown' }),
    ]);
    expect(hostPlanBlockers(plan, external)[0]).toMatchObject({ host: 'example.com', message: expect.stringContaining('answers today'), remedy: expect.stringContaining('at your DNS provider') });

    const failing: ZoneSource = { account: 'hosting', accountId: ACCOUNT, provider: vi.fn(async () => { throw new Error('HTTP 403'); }) };
    const silent = (await buildHostPlan(config(), [failing], answering()))!;
    expect(silent).toMatchObject({ zone: null, undecided: [] });
    expect(silent.hosts[1]).toMatchObject({ host: 'www.example.com', answers: false });
  });

  it('has no plan without a custom website host', async () => {
    expect(await buildHostPlan(config({ desired: hosts('site.pages.dev') }), [])).toBeNull();
    expect(await buildHostPlan(config({ desired: { website_host: null, media_host: null, media_path_prefix: '' } }), [])).toBeNull();
  });
});

describe('excluded hosts', () => {
  const desired = hosts('example.com', ['www.example.com']);
  it('normalizes, de-duplicates and sorts the list, and keeps the saved one when absent', () => {
    expect(parseExcludedHosts([{ host: 'Shop.Example.com', reason: ' Serves the webshop ' }, { host: 'blog.example.com', reason: 'Stays on the old host' }, { host: 'shop.example.com', reason: 'again' }], null, desired))
      .toEqual([{ host: 'blog.example.com', reason: 'Stays on the old host' }, { host: 'shop.example.com', reason: 'Serves the webshop' }]);
    const saved = [{ host: 'shop.example.com', reason: 'Serves the webshop' }, { host: 'www.example.com', reason: 'Was excluded before it became a redirect host' }];
    expect(parseExcludedHosts(undefined, saved, desired)).toEqual([saved[0]]);
    expect(parseExcludedHosts([], saved, desired)).toEqual([]);
  });
  it('requires a reason and refuses a host that already has a role', () => {
    expect(() => parseExcludedHosts([{ host: 'shop.example.com' }], null, desired)).toThrow(expect.objectContaining({ code: 'invalid_excluded_hosts', status: 400 }));
    expect(() => parseExcludedHosts('shop.example.com', null, desired)).toThrow(expect.objectContaining({ code: 'invalid_excluded_hosts' }));
    expect(() => parseExcludedHosts([{ host: 'shop.example.com', reason: 'x'.repeat(201) }], null, desired)).toThrow(expect.objectContaining({ code: 'invalid_excluded_hosts' }));
    expect(() => parseExcludedHosts([{ host: 'www.example.com', reason: 'Stays' }], null, desired)).toThrow(expect.objectContaining({ code: 'excluded_host_in_use' }));
  });
});
