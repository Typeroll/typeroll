import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { ConnectionError, connectionErrorGuidance } from '../../lib/publishing/connections';
import type { ProviderClient } from '../../lib/publishing/providers.mjs';

// A domain switch to an apex that still serves the old website DNS only, with redirect overflow for Bulk Redirects.
const account = 'a'.repeat(32);
const cloudflare = vi.hoisted(() => ({ client: null as null | ProviderClient }));
vi.mock('../../lib/publishing/cloudflare-oauth', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/publishing/cloudflare-oauth')>(),
  cloudflareClient: async () => cloudflare.client!,
}));
import { bulkRedirectCutoverIssue, preflightBulkRedirects, publicationRedirectOverflow } from '../../lib/publishing/bulk-redirects';
import { bulkRedirectOutlook } from '../../lib/publishing/bulk-redirect-outlook';
import { applyPreparedTraffic, trafficFingerprint } from '../../lib/publishing/domain-provider';
import { getSiteDomains, saveSiteDomains, siteDomainConfigPath } from '../../lib/publishing/domain-config';

type Record_ = { id?: string; name: string; type: string; content: string; proxied: boolean };
function cloudflareFixture(records: Record_[], zones: Array<{ name: string; account: string; status?: string }> = [{ name: 'gifsundsvall.example', account }]) {
  const calls: Array<{ route: string; method: string }> = [];
  const client: ProviderClient = async (route, options = {}) => {
    calls.push({ route, method: options.method ?? 'GET' });
    if (options.method) throw Error('No provider writes in a preflight');
    if (route.startsWith('/zones?')) {
      const query = new URL('https://api.invalid' + route).searchParams;
      return zones.filter(zone => zone.name === query.get('name')).map(zone => ({ id: 'zone', name: zone.name, status: zone.status ?? 'active', account: { id: zone.account } }));
    }
    if (route.startsWith('/zones/zone/dns_records?')) return records.filter(record => record.name === new URL('https://api.invalid' + route).searchParams.get('name'));
    if (route === `/accounts/${account}/rules/lists`) return [];
    if (route === `/accounts/${account}/rulesets/phases/http_request_redirect/entrypoint`) return null;
    throw Error('Unexpected provider call: ' + route);
  };
  return { client, calls };
}
const apex = 'gifsundsvall.example';
const dnsOnlyApex: Record_[] = [{ id: 'old', name: apex, type: 'A', content: '192.0.2.10', proxied: false }];

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); cloudflare.client = null;
  await getStore().setDoc('organizations/org/publishing_connections/cloudflare', { status: 'connected', revision: 'fixture', cloudflare: { account_id: account } });
});

it('passes a domain preparation whose future apex is DNS only, recording that it must be proxied at cutover', async () => {
  const fixture = cloudflareFixture(dnsOnlyApex);
  expect(await preflightBulkRedirects('org', 'default', account, apex, fixture.client, { cutover: true })).toEqual({
    host: apex, zone: apex, status: 'proxied_at_cutover', records: [{ type: 'A', content: '192.0.2.10', proxied: false }] });
  // Permissions, zone, records and the account's list configuration are read; nothing is written.
  expect(fixture.calls.map(call => call.method)).toEqual(expect.arrayContaining(['GET']));
  expect(fixture.calls.some(call => call.route.endsWith('/rules/lists'))).toBe(true);
  expect(fixture.calls.every(call => call.method === 'GET')).toBe(true);
});

it('still refuses the active host while its record is DNS only, with the found record and a next step', async () => {
  const error = await preflightBulkRedirects('org', 'default', account, apex, cloudflareFixture(dnsOnlyApex).client).catch(caught => caught);
  expect(error).toBeInstanceOf(ConnectionError);
  expect(error).toMatchObject({ code: 'bulk_redirect_hostname_required', status: 409,
    details: { host: apex, zone: apex, reason: 'record_not_proxied', cutover: false, retry_after_fix: true, records: [{ type: 'A', content: '192.0.2.10', proxied: false }] } });
  expect(error.message).toContain('found A 192.0.2.10 (DNS only)');
  expect(connectionErrorGuidance(error)).toEqual({ next_step: expect.stringContaining('orange cloud'), retry_after_fix: true,
    details: { host: apex, zone: apex, reason: 'record_not_proxied', cutover: false, records: [{ type: 'A', content: '192.0.2.10', proxied: false }] } });
  // A missing record is named as such.
  const missing = await preflightBulkRedirects('org', 'default', account, apex, cloudflareFixture([]).client).catch(caught => caught);
  expect(missing).toMatchObject({ code: 'bulk_redirect_hostname_required', details: { reason: 'record_missing', records: [] } });
});

it('keeps an active proxied host passing unchanged', async () => {
  const proxied = [{ name: apex, type: 'CNAME', content: 'project.pages.dev', proxied: true }];
  expect(await preflightBulkRedirects('org', 'default', account, apex, cloudflareFixture(proxied).client)).toMatchObject({ status: 'proxied' });
  expect(await preflightBulkRedirects('org', 'default', account, apex, cloudflareFixture(proxied).client, { cutover: true })).toMatchObject({ status: 'proxied' });
});

it('never defers for a pages.dev host, and still requires the zone in the hosting account at cutover', async () => {
  await expect(preflightBulkRedirects('org', 'default', account, 'project.pages.dev', cloudflareFixture([]).client, { cutover: true }))
    .rejects.toMatchObject({ code: 'bulk_redirect_hostname_required', details: { reason: 'pages_dev_host' } });
  await expect(preflightBulkRedirects('org', 'default', account, apex, cloudflareFixture(dnsOnlyApex, [{ name: apex, account: 'b'.repeat(32) }]).client, { cutover: true }))
    .rejects.toMatchObject({ code: 'domain_zone_required' });
  await expect(preflightBulkRedirects('org', 'default', account, apex, cloudflareFixture(dnsOnlyApex, [{ name: apex, account, status: 'pending' }]).client, { cutover: true }))
    .rejects.toMatchObject({ code: 'domain_zone_required' });
});

it('still requires Bulk Redirect permissions at cutover', async () => {
  await getStore().setDoc('organizations/org/publishing_connections/cloudflare', { status: 'disconnected', revision: 'fixture' });
  await expect(preflightBulkRedirects('org', 'default', account, apex, cloudflareFixture(dnsOnlyApex).client, { cutover: true }))
    .rejects.toMatchObject({ code: 'bulk_redirect_permissions_required', details: { retry_after_fix: true, next_step: expect.any(String) } });
});

it('after the switch reports a DNS-only or partly proxied website record, and accepts a proxied one', async () => {
  const dnsOnly = await bulkRedirectCutoverIssue(cloudflareFixture([{ name: apex, type: 'CNAME', content: 'project.pages.dev', proxied: false }]).client, account, apex, 335, 'external');
  expect(dnsOnly).toMatchObject({ code: 'bulk_redirect_record_not_proxied', host: apex, count: 335, dns_mode: 'external', retry_after_fix: true,
    records: [{ type: 'CNAME', proxied: false }], message: expect.stringContaining('335 static redirects'), next_step: expect.stringContaining('orange cloud') });
  const mixed = await bulkRedirectCutoverIssue(cloudflareFixture([{ name: apex, type: 'A', content: '192.0.2.10', proxied: true }, { name: apex, type: 'AAAA', content: '2001:db8::1', proxied: false }]).client, account, apex, 1, 'automatic');
  expect(mixed).toMatchObject({ code: 'bulk_redirect_record_not_proxied', dns_mode: 'automatic' });
  expect(await bulkRedirectCutoverIssue(cloudflareFixture([]).client, account, apex, 1, 'external')).toMatchObject({ code: 'bulk_redirect_record_not_proxied', records: [] });
  expect(await bulkRedirectCutoverIssue(cloudflareFixture([{ name: apex, type: 'CNAME', content: 'project.pages.dev', proxied: true }]).client, account, apex, 1, 'external')).toBeNull();
});

it('the approved automatic switch replaces the DNS-only record with a proxied one, so Bulk Redirects take effect', async () => {
  const records = [{ id: 'old', type: 'A', content: '192.0.2.10', proxied: false }];
  const provider = vi.fn(async (_route: string, _options?: any) => records);
  await applyPreparedTraffic(provider, { hostname: apex, provider_status: 'active', certificate_ready: true, zone_id: 'zone', action: 'approve_cutover', dns_fingerprint: trafficFingerprint(records),
    requirements: [{ phase: 'traffic', type: 'CNAME', name: apex, content: 'project.pages.dev', proxied: true, status: 'required' }] });
  expect(provider).toHaveBeenLastCalledWith('/zones/zone/dns_records/old', { method: 'PATCH', body: expect.objectContaining({ type: 'CNAME', content: 'project.pages.dev', proxied: true }) });
});

it('connectionErrorGuidance adds nothing for an error without guidance', () => {
  expect(connectionErrorGuidance(new ConnectionError('Plain.', 409, 'plain'))).toEqual({});
  expect(connectionErrorGuidance(new ConnectionError('Listed.', 409, 'listed', { missing_media: [{ id: 'x' }], secret_like: 'never' }))).toEqual({});
});

describe('domain guide outlook', () => {
  // The guide's outlook reads the snapshot a domain preparation republishes, with the runner's computation.
  const overflow = Array.from({ length: 2001 }, (_, i) => ({ from_path: `/wp-content/uploads/old-${i}.jpg`, to_path: '/', status_code: 301 as const }));
  async function seed(dnsMode: 'automatic' | 'external') {
    const store = getStore();
    await store.setDoc(paths.site('org', 'site'), { name: 'Site', publishing_mode: 'customer_git' });
    const { saveSnapshot } = await import('../../lib/publishing/publication-snapshot');
    const snapshot = { redirects: overflow, settings: {}, site: { domain: 'site-x.sites.example.net' }, pages: [] };
    const reference = await saveSnapshot({ orgId: 'org', siteId: 'site', jobId: 'published' }, snapshot);
    await store.setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { last_publication: { publication_id: 'p', snapshot_job_id: 'published', ...reference } });
    const config = await getSiteDomains('org', 'site');
    await saveSiteDomains('org', 'site', { revision: config.revision, website_host: apex, dns_mode: dnsMode });
    return { expected: publicationRedirectOverflow({ ...snapshot, site: { domain: apex } }).length };
  }
  it('reports the runner overflow count of the last publication and that automatic DNS proxies the record at the switch', async () => {
    const { expected } = await seed('automatic');
    cloudflare.client = cloudflareFixture(dnsOnlyApex).client;
    const { outlook } = await bulkRedirectOutlook('org', 'site', await getSiteDomains('org', 'site'));
    expect(expected).toBeGreaterThan(0);
    expect(outlook).toMatchObject({ count: expected, source: 'last_publication', host: apex, cutover: true, dns_mode: 'automatic', record: 'proxied_at_cutover', blocker: null });
  });
  it('keeps the switch ahead after a preparation published the future host, until the active host changes', async () => {
    await seed('automatic');
    cloudflare.client = cloudflareFixture(dnsOnlyApex).client;
    const config = await getSiteDomains('org', 'site');
    const hosts = (website_host: string) => ({ website_host, media_host: null, media_path_prefix: '' });
    const prepared = { ...config, state: 'preparing' as const, active: hosts('site-x.sites.example.net'),
      published: { hosts: hosts(apex), dns_mode: 'automatic' as const, publication_id: 'candidate', job_id: 'prepare' } };
    expect((await bulkRedirectOutlook('org', 'site', prepared)).outlook).toMatchObject({ cutover: true, record: 'proxied_at_cutover', blocker: null });
    const live = { ...prepared, state: 'live' as const, active: hosts(apex) };
    expect((await bulkRedirectOutlook('org', 'site', live)).outlook).toMatchObject({ cutover: false, blocker: { code: 'bulk_redirect_hostname_required' } });
  });
  it('tells external DNS that the owner must create the record proxied', async () => {
    await seed('external');
    cloudflare.client = cloudflareFixture(dnsOnlyApex).client;
    const { outlook } = await bulkRedirectOutlook('org', 'site', await getSiteDomains('org', 'site'));
    expect(outlook).toMatchObject({ record: 'owner_must_proxy', blocker: null, message: expect.stringContaining('bulk_redirect_record_not_proxied') });
  });
  it('reports what blocks preparing, with the code prepare would give', async () => {
    await seed('automatic');
    cloudflare.client = cloudflareFixture(dnsOnlyApex, []).client;
    const { outlook } = await bulkRedirectOutlook('org', 'site', await getSiteDomains('org', 'site'));
    expect(outlook).toMatchObject({ record: null, blocker: { code: 'domain_zone_required' } });
  });
  it('lists the overflow as a host_checks warning in the domain settings while the switch is ahead', async () => {
    const { expected } = await seed('external');
    cloudflare.client = cloudflareFixture(dnsOnlyApex).client;
    const { siteDomainsWithChecks } = await import('../../lib/publishing/host-checks');
    const read = await siteDomainsWithChecks('org', 'site', await getSiteDomains('org', 'site'));
    expect(read.host_checks?.blockers).toEqual([]);
    expect(read.host_checks?.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'bulk_redirects_need_proxied_record', severity: 'warning', host: apex,
      bulk_redirects: { count: expected, source: 'last_publication', dns_mode: 'external', record: 'owner_must_proxy', blocker: null } })]));
  });
  it('applies the strict requirement to the live host', async () => {
    await seed('automatic');
    await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: apex, media_host: null, media_path_prefix: '' }, state: 'live' });
    cloudflare.client = cloudflareFixture(dnsOnlyApex).client;
    const { outlook } = await bulkRedirectOutlook('org', 'site', await getSiteDomains('org', 'site'));
    expect(outlook).toMatchObject({ cutover: false, blocker: { code: 'bulk_redirect_hostname_required', next_step: expect.stringContaining('orange cloud') } });
  });
});
