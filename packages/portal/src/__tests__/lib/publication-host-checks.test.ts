import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { checkPublicationHosts, assertHostChecks, liveWebsiteRecordCheck, type ZoneSource } from '../../lib/publishing/host-checks';
import type { DomainConfiguration } from '../../lib/publishing/domain-config';
import { parsePublicationHosts } from '../../lib/publishing/domain-config';

const mocks = vi.hoisted(() => ({ cloudflare: vi.fn() }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => mocks.cloudflare }));

const HOSTING = 'a'.repeat(32), ORGANIZATION = 'b'.repeat(32);
/** Synthetic Cloudflare zone listing: `zones` maps a zone name to its status in one account. */
function zoneProvider(accountId: string, zones: Record<string, string>) {
  return vi.fn(async (route: string) => {
    const name = new URL(`https://api.invalid${route}`).searchParams.get('name');
    return zones[name!] ? [{ id: `zone-${name}`, name, status: zones[name!], account: { id: accountId }, name_servers: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'] }] : [];
  });
}
const source = (account: ZoneSource['account'], accountId: string, zones: Record<string, string>): ZoneSource => ({ account, accountId, provider: zoneProvider(accountId, zones) });

describe('future host checks before preparation', () => {
  it('reports a pending apex zone and its redirect host with the assigned nameservers', async () => {
    const checks = await checkPublicationHosts({ website_host: 'moveria.se', media_host: null, media_path_prefix: '', redirect_hosts: ['www.moveria.se'] }, 'automatic',
      [source('hosting', HOSTING, { 'moveria.se': 'pending' })]);
    expect(checks.hosts).toEqual([
      expect.objectContaining({ host: 'moveria.se', role: 'website', kind: 'apex', zone_check: 'found', zone: expect.objectContaining({ status: 'pending', account: 'hosting' }) }),
      expect.objectContaining({ host: 'www.moveria.se', role: 'redirect', kind: 'subdomain' }),
    ]);
    expect(checks.blockers.map(item => [item.code, item.host])).toEqual([['zone_not_active', 'moveria.se'], ['zone_not_active', 'www.moveria.se']]);
    expect(checks.blockers[0].message).toContain('ada.ns.cloudflare.com');
    expect(checks.blockers[0].zone).toEqual({ name: 'moveria.se', status: 'pending', name_servers: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'] });
    expect(() => assertHostChecks(checks)).toThrow(expect.objectContaining({ code: 'zone_not_active', status: 409 }));
  });

  it('blocks an apex with external DNS when the domain is not a zone in the hosting account', async () => {
    const checks = await checkPublicationHosts({ website_host: 'example.com', media_host: null, media_path_prefix: '' }, 'external', [source('hosting', HOSTING, {})]);
    expect(checks.blockers).toEqual([expect.objectContaining({ code: 'apex_zone_required', severity: 'blocking', host: 'example.com' })]);
    expect(checks.blockers[0].message).toContain('www.example.com');
  });

  it('requires the apex zone in the hosting account, not only in the organization DNS account', async () => {
    const checks = await checkPublicationHosts({ website_host: 'example.com', media_host: null, media_path_prefix: '' }, 'automatic',
      [source('hosting', HOSTING, {}), source('organization', ORGANIZATION, { 'example.com': 'active' })]);
    expect(checks.blockers.map(item => item.code)).toEqual(['apex_zone_in_other_account']);
  });

  it('accepts an active apex zone with a first-level redirect host and rejects deeper ones', async () => {
    const hosts = (redirect_hosts: string[]) => ({ website_host: 'example.com', media_host: null, media_path_prefix: '', redirect_hosts });
    const ok = await checkPublicationHosts(hosts(['www.example.com']), 'automatic', [source('hosting', HOSTING, { 'example.com': 'active' })]);
    expect(ok).toMatchObject({ blockers: [], warnings: [] });
    const deep = await checkPublicationHosts(hosts(['www.shop.example.com']), 'automatic', [source('hosting', HOSTING, { 'example.com': 'active' })]);
    expect(deep.blockers.map(item => item.code)).toEqual(['redirect_host_certificate_unavailable']);
    const external = await checkPublicationHosts(hosts(['www.shop.example.com']), 'external', [source('hosting', HOSTING, { 'example.com': 'active' })]);
    expect(external).toMatchObject({ blockers: [], warnings: [expect.objectContaining({ code: 'redirect_host_certificate_unavailable' })] });
  });

  it('allows an external subdomain without a zone and asks for the redirect at the other provider', async () => {
    const checks = await checkPublicationHosts({ website_host: 'www.example.org', media_host: null, media_path_prefix: '', redirect_hosts: ['example.org'] }, 'external', [source('hosting', HOSTING, {})]);
    expect(checks.blockers).toEqual([]);
    expect(checks.warnings).toEqual([expect.objectContaining({ code: 'redirect_outside_cloudflare', host: 'example.org' })]);
    const automatic = await checkPublicationHosts({ website_host: 'www.example.org', media_host: null, media_path_prefix: '' }, 'automatic', [source('hosting', HOSTING, {})]);
    expect(automatic.blockers.map(item => item.code)).toEqual(['domain_zone_required']);
  });

  it('never turns an unreadable zone list into a blocker', async () => {
    const failing: ZoneSource = { account: 'hosting', accountId: HOSTING, provider: vi.fn(async () => { throw new Error('HTTP 403'); }) };
    const checks = await checkPublicationHosts({ website_host: 'example.com', media_host: null, media_path_prefix: '' }, 'external', [failing]);
    expect(checks.blockers).toEqual([]);
    expect(checks.warnings).toEqual([expect.objectContaining({ code: 'zone_check_unavailable' })]);
    expect(checks.hosts[0]).toMatchObject({ kind: 'apex', zone_check: 'unavailable' });
  });
});

describe('redirect host settings', () => {
  it('normalizes, sorts and de-duplicates a list or comma separated input', () => {
    expect(parsePublicationHosts({ website_host: 'moveria.se', redirect_hosts: 'WWW.moveria.se, www.moveria.se old.moveria.se' }))
      .toEqual({ website_host: 'moveria.se', media_host: null, media_path_prefix: '', redirect_hosts: ['old.moveria.se', 'www.moveria.se'] });
    expect(parsePublicationHosts({ website_host: 'moveria.se', redirect_hosts: [] })).toEqual({ website_host: 'moveria.se', media_host: null, media_path_prefix: '' });
  });
  it('rejects redirect hosts that serve content, have no target or are URLs', () => {
    expect(() => parsePublicationHosts({ website_host: 'moveria.se', redirect_hosts: ['moveria.se'] })).toThrow(expect.objectContaining({ code: 'redirect_host_conflict' }));
    expect(() => parsePublicationHosts({ website_host: 'moveria.se', media_host: 'media.moveria.se', redirect_hosts: ['media.moveria.se'] })).toThrow(expect.objectContaining({ code: 'redirect_host_conflict' }));
    expect(() => parsePublicationHosts({ redirect_hosts: ['www.moveria.se'] })).toThrow(expect.objectContaining({ code: 'website_host_required' }));
    expect(() => parsePublicationHosts({ website_host: 'moveria.se', redirect_hosts: ['https://www.moveria.se/'] })).toThrow(expect.objectContaining({ code: 'invalid_hostname' }));
    expect(() => parsePublicationHosts({ website_host: 'moveria.se', redirect_hosts: ['a.se', 'b.se', 'c.se', 'd.se', 'e.se'] })).toThrow(expect.objectContaining({ code: 'too_many_redirect_hosts' }));
  });
});

describe('site domain API checks', () => {
  beforeEach(async () => {
    makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks();
    const { getStore } = await import('../../lib/datastore');
    const { connectionPath } = await import('../../lib/publishing/connections');
    await getStore().setDoc(paths.site('org', 'site'), { publishing_mode: 'customer_git', name: 'Synthetic site' });
    await getStore().setDoc(connectionPath('org', 'cloudflare'), { status: 'connected', revision: 'cf', cloudflare: { account_id: HOSTING, bucket: '' } });
    await getStore().setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { job_id: null, lease_id: null, lease_until: 0, last_publication: { snapshot_job_id: 'old', content_cutoff: '2026-10-01T00:00:00Z' } });
    mocks.cloudflare.mockImplementation(zoneProvider(HOSTING, { 'moveria.se': 'pending' }));
  });

  it('returns structured blockers with the saved settings and refuses preparation before any build', async () => {
    const { getSiteDomains, saveSiteDomains } = await import('../../lib/publishing/domain-config');
    const { siteDomainsWithChecks } = await import('../../lib/publishing/host-checks');
    const { prepareDomainTransition } = await import('../../lib/publishing/domain-transition');
    const { getStore } = await import('../../lib/datastore');
    const initial = await getSiteDomains('org', 'site');
    const saved = await saveSiteDomains('org', 'site', { revision: initial.revision, website_host: 'moveria.se', redirect_hosts: ['www.moveria.se'], dns_mode: 'automatic' });
    const response = await siteDomainsWithChecks('org', 'site', saved);
    expect(response.desired).toEqual({ website_host: 'moveria.se', media_host: null, media_path_prefix: '', redirect_hosts: ['www.moveria.se'] });
    expect(response.host_checks?.blockers.map(item => item.code)).toEqual(['zone_not_active', 'zone_not_active']);
    await expect(prepareDomainTransition('org', 'site', { revision: saved.revision })).rejects.toMatchObject({ code: 'zone_not_active', details: { blockers: expect.any(Array) } });
    expect(await getStore().listDocs(paths.deploys('org', 'site'))).toEqual([]);
    expect(mocks.cloudflare.mock.calls.every(([, options]) => !options?.method)).toBe(true);
  });

  it('blocks preparation while a host of the zone that answers has no decision', async () => {
    const { getSiteDomains, saveSiteDomains } = await import('../../lib/publishing/domain-config');
    const { siteDomainsWithChecks } = await import('../../lib/publishing/host-checks');
    const { prepareDomainTransition } = await import('../../lib/publishing/domain-transition');
    const { getStore } = await import('../../lib/datastore');
    const records = [{ type: 'A', name: 'moveria.se', content: '192.0.2.10', proxied: false }, { type: 'A', name: 'www.moveria.se', content: '192.0.2.10', proxied: false }];
    mocks.cloudflare.mockImplementation(async (route: string, options?: { method?: string }) => {
      if (options?.method) throw new Error(`no provider writes: ${options.method} ${route}`);
      const url = new URL(`https://api.invalid${route}`);
      if (url.pathname === '/zones') return url.searchParams.get('name') === 'moveria.se' ? [{ id: 'zone', name: 'moveria.se', status: 'active', account: { id: HOSTING }, name_servers: [] }] : [];
      if (url.pathname.endsWith('/dns_records')) return records.filter(record => (!url.searchParams.get('name') || record.name === url.searchParams.get('name')) && (!url.searchParams.get('content') || record.content === url.searchParams.get('content')));
      return [];
    });
    const initial = await getSiteDomains('org', 'site');
    const saved = await saveSiteDomains('org', 'site', { revision: initial.revision, website_host: 'moveria.se', dns_mode: 'automatic' });
    const response = await siteDomainsWithChecks('org', 'site', saved);
    expect(response.host_checks?.blockers).toEqual([expect.objectContaining({ code: 'host_decision_required', host: 'www.moveria.se', message: expect.stringContaining('points to A 192.0.2.10, DNS only') })]);
    expect(response.host_checks?.plan).toMatchObject({ zone: 'moveria.se', switch_ahead: true, undecided: ['www.moveria.se'] });
    await expect(prepareDomainTransition('org', 'site', { revision: saved.revision })).rejects.toMatchObject({ code: 'host_decision_required', details: { blockers: [expect.objectContaining({ host: 'www.moveria.se' })] } });
    expect(await getStore().listDocs(paths.deploys('org', 'site'))).toEqual([]);

    // Excluding the host with a reason is a decision; it changes no revision.
    await expect(saveSiteDomains('org', 'site', { revision: saved.revision, website_host: 'moveria.se', dns_mode: 'automatic', excluded_hosts: [{ host: 'www.moveria.se' }] })).rejects.toMatchObject({ code: 'invalid_excluded_hosts' });
    const excluded = await saveSiteDomains('org', 'site', { revision: saved.revision, website_host: 'moveria.se', dns_mode: 'automatic', excluded_hosts: [{ host: 'www.moveria.se', reason: 'Serves the webshop' }] });
    expect(excluded).toMatchObject({ revision: saved.revision, excluded_hosts: [{ host: 'www.moveria.se', reason: 'Serves the webshop' }] });
    const decided = await siteDomainsWithChecks('org', 'site', excluded);
    expect(decided.host_checks?.blockers.map(item => item.code)).not.toContain('host_decision_required');
    expect(decided.host_checks?.plan?.hosts[1]).toMatchObject({ host: 'www.moveria.se', decision: 'excluded', reason: 'Serves the webshop' });
  });

  it('keeps settings readable when Cloudflare is unavailable', async () => {
    const { getSiteDomains, saveSiteDomains } = await import('../../lib/publishing/domain-config');
    const { siteDomainsWithChecks } = await import('../../lib/publishing/host-checks');
    mocks.cloudflare.mockRejectedValue(new Error('unavailable'));
    const initial = await getSiteDomains('org', 'site');
    const saved = await saveSiteDomains('org', 'site', { revision: initial.revision, website_host: 'www.moveria.se', dns_mode: 'external' });
    const response = await siteDomainsWithChecks('org', 'site', saved);
    expect(response.revision).toBe(saved.revision);
    expect(response.host_checks?.blockers).toEqual([]);
  });
});

it('does not describe a main domain candidate as the destination of a test Version', async () => {
  const { siteDomainsWithChecks } = await import('../../lib/publishing/host-checks');
  mocks.cloudflare.mockRejectedValue(new Error('unavailable'));
  const config = {revision:'r',active:{website_host:'old.example.com',media_host:null,media_path_prefix:''},desired:{website_host:'new.example.com',media_host:null,media_path_prefix:''},dns_mode:'external' as const,state:'declared' as const,media_aliases:[]};
  expect((await siteDomainsWithChecks('org','site',config,'design-test')).next_publication).toBeNull();
  expect((await siteDomainsWithChecks('org','site',config,'main')).next_publication).toMatchObject({revision:'r',updates_current_host:true});
});

describe('the website record of a live site', () => {
  // The website host may be an apex, a www name or any other subdomain, also one several levels below the zone.
  const HOSTS = ['example.com', 'www.example.com', 'blog.example.com', 'docs.eu.example.com'];
  const live = (host: string, change: Partial<DomainConfiguration> = {}): DomainConfiguration => {
    const hosts = { website_host: host, media_host: null, media_path_prefix: '' };
    return { revision: 'r', desired: hosts, active: hosts, media_aliases: [], dns_mode: 'automatic', active_dns_mode: 'automatic', state: 'live', ...change };
  };
  /** One active zone example.com whose DNS answers `records` for any name. */
  function zoneWith(records: any[] | Error) {
    const provider = vi.fn(async (route: string, options?: { method?: string }) => {
      if (options?.method) throw new Error(`no provider writes: ${options.method} ${route}`);
      if (route.startsWith('/zones?')) return route.includes('name=example.com&') ? [{ id: 'zone', name: 'example.com', status: 'active', account: { id: HOSTING }, name_servers: [] }] : [];
      if (records instanceof Error) throw records;
      return records;
    });
    return { provider, sources: [{ account: 'hosting', accountId: HOSTING, provider } satisfies ZoneSource] };
  }
  const cname = (host: string, proxied: boolean, content = 'project.pages.dev') => [{ id: 'own', type: 'CNAME', name: host, content, proxied }];

  it.each(HOSTS)('notes, without warning or blocking, that %s has a DNS-only record under automatic DNS', async host => {
    const { provider, sources } = zoneWith(cname(host, false));
    const item = await liveWebsiteRecordCheck(live(host), sources);
    expect(item).toMatchObject({ code: 'website_record_not_proxied', severity: 'info', host, zone: { name: 'example.com' },
      records: [{ type: 'CNAME', content: 'project.pages.dev', proxied: false }] });
    expect(item!.message).toContain(`${host} is live and its website record in example.com is DNS only`);
    expect(item!.message).toContain('Publishing is not affected');
    // DNS only is a working choice: nothing is asked for, and nothing is claimed about certificates.
    expect(item!.remedy).toMatch(/^No action is required\./);
    expect(item!.remedy).toContain(host);
    expect(`${item!.message} ${item!.remedy}`).not.toMatch(/certificate|Universal SSL|creates it proxied/i);
    if (!host.startsWith('www.')) expect(`${item!.message} ${item!.remedy}`).not.toContain('www.');
    expect(provider.mock.calls.every(([, options]) => !options?.method)).toBe(true);
  });

  it('keeps the note out of blockers and warnings, and looks the zone up once', async () => {
    const { provider, sources } = zoneWith(cname('blog.example.com', false));
    const config = live('blog.example.com');
    const checked = await checkPublicationHosts(config.desired, config.dns_mode, sources);
    const zoneReads = () => provider.mock.calls.filter(([route]) => route.startsWith('/zones?')).length;
    const before = zoneReads();
    const item = await liveWebsiteRecordCheck(config, sources, checked);
    expect(item).toMatchObject({ severity: 'info' });
    expect(zoneReads()).toBe(before);
    expect([...checked.blockers, ...checked.warnings].map(entry => entry.code)).not.toContain('website_record_not_proxied');
    expect(() => assertHostChecks({ ...checked, notes: [item!] })).not.toThrow();
  });

  it('uses one rule for what DNS only means: any DNS-only address record that answers the host, a wildcard included', async () => {
    const check = (records: any[]) => liveWebsiteRecordCheck(live('blog.example.com'), zoneWith(records).sources);
    // The same finding as the publication's compression report, whatever the record leads to.
    expect(await check(cname('blog.example.com', false, 'old-host.example.net'))).toMatchObject({ severity: 'info' });
    expect(await check([{ id: 'a', type: 'A', name: 'blog.example.com', content: '192.0.2.1', proxied: false }])).toMatchObject({ severity: 'info', records: [{ type: 'A', proxied: false }] });
    const wildcard = await check(cname('*.example.com', false));
    expect(wildcard).toMatchObject({ severity: 'info', records: [{ type: 'CNAME', proxied: false }] });
    expect(wildcard!.message).toContain('the wildcard record *.example.com');
    expect(await check(cname('*.example.com', true))).toBeNull();
    // A name with a record of its own is not answered by a wildcard.
    expect(await check([{ id: 't', type: 'TXT', name: 'blog.example.com', content: 'v=spf1 -all' }, ...cname('*.example.com', false)])).toBeNull();
  });

  it.each(HOSTS)('says nothing for %s when the record is proxied', async host => {
    expect(await liveWebsiteRecordCheck(live(host), zoneWith(cname(host, true)).sources)).toBeNull();
  });

  it.each(HOSTS)('says nothing for %s when DNS is managed outside Typeroll: DNS only is the customer\'s choice there', async host => {
    const { provider, sources } = zoneWith(cname(host, false));
    expect(await liveWebsiteRecordCheck(live(host, { dns_mode: 'external', active_dns_mode: 'external' }), sources)).toBeNull();
    expect(provider).not.toHaveBeenCalled();
  });

  it('says nothing before the site is live, for a pages.dev address, or when the record cannot be judged', async () => {
    const dnsOnly = zoneWith(cname('blog.example.com', false));
    for (const state of ['declared', 'preparing', 'ready_to_switch', 'distributing', 'failed', 'outdated'] as const) {
      expect(await liveWebsiteRecordCheck(live('blog.example.com', { state }), dnsOnly.sources)).toBeNull();
    }
    expect(dnsOnly.provider).not.toHaveBeenCalled();
    expect(await liveWebsiteRecordCheck(live('project.pages.dev'), dnsOnly.sources)).toBeNull();
    expect(await liveWebsiteRecordCheck(live('blog.example.com'), zoneWith([]).sources)).toBeNull();
    expect(await liveWebsiteRecordCheck(live('blog.example.com'), zoneWith(new Error('Cloudflare is down')).sources)).toBeNull();
    expect(await liveWebsiteRecordCheck(live('blog.example.com'), [])).toBeNull();
  });
});
