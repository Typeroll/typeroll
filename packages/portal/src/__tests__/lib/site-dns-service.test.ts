// The site DNS service against an in-memory Cloudflare: turning DNS on and
// binding the zone, the states a site can be in, what each person may
// change, protection, scope on a shared zone, versions, quota, the audit
// trail and rate limits. No network: the Cloudflare client is the fake.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { FakeCloudflareDns } from '../helpers/fake-cloudflare-dns';

const cf = vi.hoisted(() => ({ accounts: new Map<string, string>(), fake: null as unknown as { client(account: string): unknown } }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({
  cloudflareClient: vi.fn(async (_orgId: string, _fetch: unknown, _revision: unknown, groupId = 'default') => cf.fake.client(cf.accounts.get(groupId) ?? 'missing')),
}));

import { getStore } from '../../lib/datastore';
import { connectionPath, disconnect } from '../../lib/publishing/connections';
import { joinCloudflareAccount } from '../../lib/publishing/cloudflare-account-claims';
import { organizationDomainConfigPath, siteDomainConfigPath } from '../../lib/publishing/domain-config';
import type { SiteDnsActor } from '../../lib/publishing/site-dns/access';
import { SiteDnsError } from '../../lib/publishing/site-dns/errors';
import { ProviderError } from '../../lib/publishing/providers.mjs';
import {
  SITE_DNS_FEATURE_ENV, SITE_DNS_LIMITS, createSiteDnsRecord, deleteSiteDnsRecord, listOrganizationSiteDns, listSiteDnsAccess,
  listSiteDnsAudit, listSiteDnsRecords, readSiteDnsStatus, updateOrganizationDnsRules, updateSiteDnsRecord, updateSiteDnsSettings,
} from '../../lib/publishing/site-dns/service';
import { ADMIN_USER, EDITOR_USER, OWNER, SIBLING, SITE, addSiteMember, ref, seedOwner } from './site-members-fixtures';

const ACCOUNT = 'acct0000000000000000000000000001';
const OTHER_ACCOUNT = 'acct0000000000000000000000000002';
const CUSTOMER = { userId: 'customer-user', email: 'kund@customer.test' };
const SECOND = { userId: 'second-user', email: 'second@customer.test' };

const admin: SiteDnsActor = { kind: 'org_member', id: ADMIN_USER.userId, email: ADMIN_USER.email, level: 'manage', person: true, canConfigure: true, via: 'portal' };
const customer: SiteDnsActor = { kind: 'site_member', id: CUSTOMER.userId, email: CUSTOMER.email, level: 'edit', person: true, canConfigure: false, via: 'portal' };
const second: SiteDnsActor = { kind: 'site_member', id: SECOND.userId, email: SECOND.email, level: 'edit', person: true, canConfigure: false, via: 'api' };
const key: SiteDnsActor = { kind: 'key', id: 'api_key:tr_abc', email: null, level: 'view', person: false, canConfigure: false, via: 'api' };
const ops: SiteDnsActor = { kind: 'platform_admin', id: 'ops-1', email: 'ops@platform.example', level: 'manage', person: true, canConfigure: false, via: 'operator', reason: 'Customer ticket 42' };

let fake: FakeCloudflareDns;
let zoneId: string;

async function refusal(work: Promise<unknown>): Promise<{ status: number; code: string; details?: Record<string, unknown> }> {
  try { await work; } catch (error) {
    if (error instanceof SiteDnsError) return { status: error.status, code: error.code, ...(error.details ? { details: error.details } : {}) };
    throw error;
  }
  throw new Error('expected a refusal');
}

async function connect(groupId: string, account: string): Promise<void> {
  cf.accounts.set(groupId, account);
  await getStore().setDoc(connectionPath(OWNER, 'cloudflare', groupId), {
    status: 'connected', revision: `rev-${groupId}`, cloudflare: { account_id: account, account_name: 'Agency', bucket: 'b', endpoint: 'https://r2.example' },
  });
}

async function hosts(siteId: string, websiteHost: string | null, extra: Record<string, unknown> = {}): Promise<void> {
  const value = { website_host: websiteHost, media_host: null, media_path_prefix: '', ...(websiteHost?.startsWith('www.') ? { redirect_hosts: [websiteHost.slice(4)] } : {}) };
  await getStore().setDoc(siteDomainConfigPath(OWNER, siteId), {
    revision: `r-${siteId}`, desired: value, active: websiteHost ? value : null, media_aliases: [], dns_mode: 'automatic', state: websiteHost ? 'live' : 'unconfigured', ...extra,
  });
}

const status = () => readSiteDnsStatus(ref, admin);
async function enable(body: Record<string, unknown> = {}) {
  const current = await status();
  return updateSiteDnsSettings(ref, admin, { revision: current.settings_revision, enabled: true, ...body });
}
const recordsFor = async (actor: SiteDnsActor) => (await listSiteDnsRecords(ref, actor)).records;
const find = async (actor: SiteDnsActor, type: string, name: string) => (await recordsFor(actor)).find(record => record.type === type && record.name === name)!;

beforeEach(async () => {
  vi.clearAllMocks();
  delete process.env[SITE_DNS_FEATURE_ENV];
  makeTmpFixtures();
  await resetDatastore();
  await seedOwner();
  fake = new FakeCloudflareDns();
  cf.fake = fake;
  cf.accounts.clear();
  await connect('default', ACCOUNT);
  await getStore().setDoc(organizationDomainConfigPath(OWNER), { revision: 'org-domains', default_domain: null, sites_domain: 'sites.agency.test', media_host: 'media.agency.test', dns_mode: 'automatic', verified_at: null });
  await hosts(SITE, 'www.customer.test');
  zoneId = fake.addZone({ id: 'zone0000000000000000000000000001', name: 'customer.test', account: ACCOUNT, quota: 200 }).id;
  fake.addRecord(zoneId, { type: 'CNAME', name: 'www.customer.test', content: 'site-a.pages.dev', proxied: true, comment: 'Typeroll static publication' });
  fake.addRecord(zoneId, { type: 'A', name: 'customer.test', content: '192.0.2.1', proxied: true, comment: 'Typeroll website redirect' });
  fake.addRecord(zoneId, { type: 'MX', name: 'customer.test', content: 'mx1.mail.example', priority: 10 });
  fake.addRecord(zoneId, { type: 'TXT', name: 'customer.test', content: '"v=spf1 include:_spf.mail.example ~all"' });
  fake.addRecord(zoneId, { type: 'NS', name: 'legacy.customer.test', content: 'ns1.elsewhere.example' });
  await addSiteMember(CUSTOMER, 'editor', ['dns']);
});

afterEach(() => { delete process.env[SITE_DNS_FEATURE_ENV]; });

describe('turning DNS on', () => {
  it('shows the zone an administrator would bind, and nothing to a site member', async () => {
    expect(await status()).toMatchObject({ state: 'dns_not_enabled', enabled: false, access: 'manage', website_host: 'www.customer.test', zone: { name: 'customer.test', status: 'active', plan: 'free' }, scope: 'zone' });
    expect(await readSiteDnsStatus(ref, customer)).toMatchObject({ state: 'dns_not_enabled', access: 'edit', zone: null, scope: null });
    expect(await refusal(listSiteDnsRecords(ref, customer))).toMatchObject({ status: 409, code: 'dns_not_enabled' });
  });

  it('binds the zone, reports the quota and logs who turned it on', async () => {
    const enabled = await enable();
    expect(enabled).toMatchObject({ state: 'available', enabled: true, scope: 'zone', zone: { name: 'customer.test' }, quota: { used: 5, limit: 200, source: 'cloudflare', level: 'ok', reserve: 5 } });
    const audit = await listSiteDnsAudit(ref, admin);
    expect(audit).toEqual([expect.objectContaining({ action: 'dns_enabled', result: 'applied', actor: expect.objectContaining({ id: ADMIN_USER.userId }), via: 'portal' })]);
  });

  it('refuses people who may not configure it', async () => {
    for (const actor of [customer, key, ops]) {
      expect(await refusal(updateSiteDnsSettings(ref, actor, { enabled: true }))).toMatchObject({ status: 403, code: 'dns_manage_required' });
    }
  });

  it('refuses a stale settings revision and unknown fields', async () => {
    await enable();
    expect(await refusal(updateSiteDnsSettings(ref, admin, { revision: 'stale', enabled: false }))).toMatchObject({ status: 409, code: 'dns_settings_revision_conflict' });
    const { settings_revision: revision } = await status();
    expect(await refusal(updateSiteDnsSettings(ref, admin, { revision, zone_id: 'x' }))).toMatchObject({ status: 400, code: 'dns_settings_invalid' });
  });

  it('turning it off stops every change but keeps the log', async () => {
    await enable();
    const { settings_revision: revision } = await status();
    expect(await updateSiteDnsSettings(ref, admin, { revision, enabled: false })).toMatchObject({ enabled: false });
    expect(await refusal(createSiteDnsRecord(ref, customer, { type: 'TXT', name: 'x', content: 'y' }))).toMatchObject({ status: 409, code: 'dns_not_enabled' });
    expect((await listSiteDnsAudit(ref, admin)).map(entry => entry.action)).toEqual(['dns_disabled', 'dns_enabled']);
  });

  it('reports the installation flag being off', async () => {
    process.env[SITE_DNS_FEATURE_ENV] = 'off';
    expect(await status()).toMatchObject({ state: 'dns_feature_disabled', enabled: false });
    expect(await refusal(updateSiteDnsSettings(ref, admin, { enabled: true }))).toMatchObject({ code: 'dns_feature_disabled' });
  });
});

describe('zone states', () => {
  it('external DNS mode, no website host, pending, partial and unknown zones', async () => {
    await hosts(SITE, 'www.customer.test', { dns_mode: 'external' });
    expect((await status()).state).toBe('dns_external');
    await hosts(SITE, null);
    expect((await status()).state).toBe('dns_no_website_host');
    await hosts(SITE, 'www.customer.test');
    fake.zones[0].status = 'pending';
    expect(await status()).toMatchObject({ state: 'dns_zone_pending', zone: { name: 'customer.test', name_servers: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'] } });
    fake.zones[0].status = 'active';
    fake.zones[0].type = 'partial';
    expect((await status()).state).toBe('dns_partial_zone');
    fake.zones[0].type = 'full';
    await hosts(SITE, 'www.elsewhere.test');
    expect((await status()).state).toBe('dns_external');
  });

  it('a token without DNS access, and a disconnected organization', async () => {
    fake.denied.add(ACCOUNT);
    expect((await status()).state).toBe('dns_access_not_granted');
    await getStore().setDoc(connectionPath(OWNER, 'cloudflare'), { status: 'disconnected', revision: 'gone' });
    expect((await status()).state).toBe('dns_connection_unavailable');
  });

  it('never offers a zone that holds the organization’s own addresses', async () => {
    await getStore().setDoc(organizationDomainConfigPath(OWNER), { revision: 'org-domains', default_domain: null, sites_domain: 'sites.customer.test', media_host: null, dns_mode: 'automatic', verified_at: null });
    expect((await status()).state).toBe('dns_zone_ineligible');
    expect(await refusal(enable())).toMatchObject({ status: 409, code: 'dns_zone_ineligible' });
  });

  it('a website host that moved after enabling makes the binding stale', async () => {
    await enable();
    await hosts(SITE, 'www.renamed.test');
    expect((await status()).state).toBe('dns_binding_stale');
    expect(await refusal(createSiteDnsRecord(ref, customer, { type: 'TXT', name: 'x', content: 'y' }))).toMatchObject({ code: 'dns_binding_stale' });
  });

  it('a zone moved to another account is stale, never followed', async () => {
    await enable();
    fake.zones[0].account = OTHER_ACCOUNT;
    expect((await status()).state).toBe('dns_binding_stale');
  });

  it('the Hosting Group’s connection is used before the organization’s', async () => {
    await getStore().setDoc(`${paths.org(OWNER)}/hosting_groups/group-eu`, { name: 'EU', sites_domain: null });
    await getStore().updateDoc(paths.site(OWNER, SITE), { hosting_group_id: 'group-eu' });
    await connect('group-eu', OTHER_ACCOUNT);
    fake.zones[0].account = OTHER_ACCOUNT;
    await enable();
    const settings = await getStore().getDoc<{ binding: { group_id: string; account: string } }>(`organizations/${OWNER}/sites/${SITE}/dns/settings`);
    expect(settings?.binding).toMatchObject({ group_id: 'group-eu', account: 'hosting' });
  });
});

describe('records', () => {
  beforeEach(async () => { await enable(); });

  it('lists the zone with Typeroll’s records protected, and no Cloudflare identifiers', async () => {
    const records = await recordsFor(customer);
    const by = (type: string, name: string) => records.find(record => record.type === type && record.name === name)!;
    expect(by('CNAME', 'www')).toMatchObject({ protection: { kind: 'typeroll' }, editable: false });
    expect(by('A', '@')).toMatchObject({ protection: { kind: 'typeroll' }, editable: false });
    expect(by('MX', '@')).toMatchObject({ protection: null, editable: true, priority: 10 });
    expect(by('NS', 'legacy')).toMatchObject({ protection: { kind: 'unsupported' }, editable: false });
    const text = JSON.stringify(await listSiteDnsRecords(ref, customer));
    expect(text).not.toContain(ACCOUNT);
    expect(text).not.toContain(zoneId);
  });

  it('a site member adds, changes and deletes a record, each logged with before and after', async () => {
    const created = await createSiteDnsRecord(ref, customer, { type: 'TXT', name: '_dmarc', content: 'v=DMARC1; p=none' });
    expect(created.record).toMatchObject({ type: 'TXT', name: '_dmarc', fqdn: '_dmarc.customer.test', editable: true });
    const id = created.record!.id;
    const updated = await updateSiteDnsRecord(ref, customer, id, { record_version: created.record!.version, type: 'TXT', name: '_dmarc', content: 'v=DMARC1; p=quarantine' });
    expect(updated.previous).toMatchObject({ content: 'v=DMARC1; p=none' });
    await deleteSiteDnsRecord(ref, customer, id, updated.record!.version);
    expect(fake.records.some(record => record.id === id)).toBe(false);
    const audit = await listSiteDnsAudit(ref, customer);
    expect(audit.slice(0, 3).map(entry => [entry.action, entry.result])).toEqual([['record_deleted', 'applied'], ['record_updated', 'applied'], ['record_created', 'applied']]);
    expect(audit[1]).toMatchObject({ before: { content: 'v=DMARC1; p=none' }, after: { content: 'v=DMARC1; p=quarantine' }, actor: { kind: 'site_member', id: CUSTOMER.userId } });
  });

  it('refuses names Typeroll publishes through, and certificate validation names', async () => {
    expect(await refusal(createSiteDnsRecord(ref, customer, { type: 'A', name: 'www', content: '203.0.113.10' }))).toMatchObject({ status: 409, code: 'dns_record_protected' });
    expect(await refusal(createSiteDnsRecord(ref, admin, { type: 'AAAA', name: '@', content: '2001:db8::1' }))).toMatchObject({ status: 409, code: 'dns_record_protected' });
    expect(await refusal(createSiteDnsRecord(ref, customer, { type: 'TXT', name: '_acme-challenge', content: 'x' }))).toMatchObject({ code: 'dns_record_protected' });
    const www = await find(admin, 'CNAME', 'www');
    expect(await refusal(updateSiteDnsRecord(ref, admin, www.id, { record_version: www.version, type: 'CNAME', name: 'www', content: 'evil.example' }))).toMatchObject({ code: 'dns_record_protected' });
    expect(await refusal(deleteSiteDnsRecord(ref, admin, www.id, www.version))).toMatchObject({ code: 'dns_record_protected' });
    expect(fake.calls.filter(call => call.method !== 'GET')).toEqual([]);
  });

  it('CAA is for organization administrators', async () => {
    const caa = { type: 'CAA', name: '@', data: { flags: 0, tag: 'issue', value: 'letsencrypt.org' } };
    expect(await refusal(createSiteDnsRecord(ref, customer, caa))).toMatchObject({ status: 403, code: 'dns_caa_admin_only' });
    const created = await createSiteDnsRecord(ref, admin, caa);
    expect(created.record).toMatchObject({ type: 'CAA', data: { tag: 'issue', value: 'letsencrypt.org' } });
    expect((await find(customer, 'CAA', '@'))).toMatchObject({ protection: { kind: 'admin_only' }, editable: false });
    expect(await refusal(deleteSiteDnsRecord(ref, customer, created.record!.id, created.record!.version))).toMatchObject({ code: 'dns_caa_admin_only' });
  });

  it('a stale version is refused with the current record', async () => {
    const mx = await find(customer, 'MX', '@');
    await updateSiteDnsRecord(ref, admin, mx.id, { record_version: mx.version, type: 'MX', name: '@', content: 'mx2.mail.example', priority: 20 });
    const conflict = await refusal(updateSiteDnsRecord(ref, customer, mx.id, { record_version: mx.version, type: 'MX', name: '@', content: 'mx3.mail.example', priority: 5 }));
    expect(conflict).toMatchObject({ status: 409, code: 'dns_record_version_conflict', details: { current: { content: 'mx2.mail.example', priority: 20 } } });
    expect(await refusal(deleteSiteDnsRecord(ref, customer, mx.id, 'wrong'))).toMatchObject({ code: 'dns_record_version_conflict' });
    expect(await refusal(updateSiteDnsRecord(ref, customer, mx.id, { record_version: (await find(customer, 'MX', '@')).version, type: 'TXT', name: '@', content: 'x' })))
      .toMatchObject({ status: 400, code: 'dns_record_invalid', details: { field: 'type' } });
  });

  it('a record of another zone does not exist for the site', async () => {
    const other = fake.addZone({ id: 'zone0000000000000000000000000002', name: 'other.test', account: ACCOUNT });
    const foreign = fake.addRecord(other.id, { type: 'TXT', name: 'other.test', content: 'secret' });
    expect(await refusal(deleteSiteDnsRecord(ref, admin, foreign.id, 'x'))).toMatchObject({ status: 404, code: 'dns_record_not_found' });
    expect(await refusal(updateSiteDnsRecord(ref, admin, '../../zones', { record_version: 'x', type: 'TXT', name: 'a', content: 'b' }))).toMatchObject({ status: 404 });
    expect(fake.records).toContainEqual(expect.objectContaining({ id: foreign.id }));
  });

  it('the request never names a zone or account', async () => {
    expect(await refusal(createSiteDnsRecord(ref, admin, { type: 'TXT', name: 'x', content: 'y', zone_id: 'zone0000000000000000000000000002' })))
      .toMatchObject({ status: 400, code: 'dns_record_invalid', details: { field: 'zone_id' } });
    // A name is always inside the site's zone: "x.other.test" means x.other.test.customer.test.
    expect((await createSiteDnsRecord(ref, admin, { type: 'TXT', name: 'x.other.test', content: 'y' })).record).toMatchObject({ fqdn: 'x.other.test.customer.test' });
  });

  it('CNAME exclusivity and duplicates are refused before Cloudflare is asked', async () => {
    await createSiteDnsRecord(ref, customer, { type: 'A', name: 'shop', content: '203.0.113.10' });
    expect(await refusal(createSiteDnsRecord(ref, customer, { type: 'CNAME', name: 'shop', content: 'shops.example' }))).toMatchObject({ code: 'dns_record_conflict' });
    expect(await refusal(createSiteDnsRecord(ref, customer, { type: 'A', name: 'shop', content: '203.0.113.10' }))).toMatchObject({ code: 'dns_record_duplicate' });
    expect(await refusal(createSiteDnsRecord(ref, customer, { type: 'TXT', name: 'www', content: 'x' }))).toMatchObject({ code: 'dns_record_protected' });
  });

  it('API keys read but never change records', async () => {
    expect((await recordsFor(key)).length).toBeGreaterThan(0);
    expect(await refusal(createSiteDnsRecord(ref, key, { type: 'TXT', name: 'x', content: 'y' }))).toMatchObject({ status: 403, code: 'dns_requires_person' });
  });

  it('a platform administrator changes records with a reason, recorded in the log', async () => {
    expect(await refusal(createSiteDnsRecord(ref, { ...ops, reason: null }, { type: 'TXT', name: 'ops', content: 'x' }))).toMatchObject({ status: 400, code: 'reason_required' });
    await createSiteDnsRecord(ref, ops, { type: 'TXT', name: 'ops', content: 'x' });
    expect((await listSiteDnsAudit(ref, admin))[0]).toMatchObject({ action: 'record_created', via: 'operator', reason: 'Customer ticket 42', actor: { kind: 'platform_admin', id: 'ops-1' } });
  });

  it('archived sites are read-only', async () => {
    await getStore().updateDoc(paths.site(OWNER, SITE), { lifecycle: { status: 'archived' } });
    expect(await refusal(createSiteDnsRecord(ref, admin, { type: 'TXT', name: 'x', content: 'y' }))).toMatchObject({ code: 'site_archived' });
  });

  it('Cloudflare’s own refusals are mapped and logged', async () => {
    const original = fake.client.bind(fake);
    let codes = [81045];
    let status = 400;
    fake.client = account => {
      const client = original(account);
      return async (route, options = {}) => {
        if (options.method === 'POST') throw new ProviderError('Cloudflare', status, codes);
        return client(route, options);
      };
    };
    expect(await refusal(createSiteDnsRecord(ref, customer, { type: 'TXT', name: 'x', content: 'y' }))).toMatchObject({ status: 409, code: 'dns_quota_exceeded' });
    codes = [971]; status = 429;
    expect(await refusal(createSiteDnsRecord(ref, customer, { type: 'TXT', name: 'z', content: 'y' }))).toMatchObject({ code: 'dns_provider_rate_limited' });
    const [failed, refused] = await listSiteDnsAudit(ref, admin);
    expect(refused).toMatchObject({ action: 'record_created', result: 'refused', code: 'dns_quota_exceeded', after: { name: 'x.customer.test' } });
    expect(failed).toMatchObject({ result: 'failed', code: 'dns_provider_rate_limited' });
  });
});

describe('protection rules', () => {
  beforeEach(async () => { await enable(); });

  it('the e-mail preset protects MX, SPF, DKIM and DMARC from site members, not from administrators', async () => {
    const { settings_revision: revision } = await status();
    const next = await updateSiteDnsSettings(ref, admin, { revision, apply_preset: 'email' });
    expect(next.rules.map(rule => rule.name).sort()).toEqual(['*._domainkey', '@', '@', '_dmarc']);
    const mx = await find(customer, 'MX', '@');
    expect(mx).toMatchObject({ protection: { kind: 'organization' }, editable: false });
    expect((await find(customer, 'TXT', '@'))).toMatchObject({ protection: { kind: 'organization' } });
    expect(await refusal(deleteSiteDnsRecord(ref, customer, mx.id, mx.version))).toMatchObject({ status: 409, code: 'dns_record_protected' });
    expect(await refusal(createSiteDnsRecord(ref, customer, { type: 'TXT', name: 'sel1._domainkey', content: 'v=DKIM1; p=abc' }))).toMatchObject({ code: 'dns_record_protected' });
    // A TXT on @ that is not SPF stays the customer's.
    await createSiteDnsRecord(ref, customer, { type: 'TXT', name: '@', content: 'google-site-verification=abc' });
    const adminMx = await find(admin, 'MX', '@');
    expect(adminMx.editable).toBe(true);
    await updateSiteDnsRecord(ref, admin, adminMx.id, { record_version: adminMx.version, type: 'MX', name: '@', content: 'mx9.mail.example', priority: 10 });
    // Applying the preset twice adds nothing.
    const again = await updateSiteDnsSettings(ref, admin, { revision: next.settings_revision, apply_preset: 'email' });
    expect(again.rules).toHaveLength(4);
  });

  it('organization rules apply to every site', async () => {
    await updateOrganizationDnsRules(OWNER, admin, { rules: [{ name: 'mail', reason: 'Mail server' }] });
    await createSiteDnsRecord(ref, admin, { type: 'A', name: 'mail', content: '203.0.113.20' });
    expect(await find(customer, 'A', 'mail')).toMatchObject({ protection: { kind: 'organization', reason: 'Mail server' }, editable: false });
    expect(await refusal(updateOrganizationDnsRules(OWNER, customer, { rules: [] }))).toMatchObject({ code: 'dns_manage_required' });
    expect(await refusal(updateOrganizationDnsRules(OWNER, admin, { revision: 'stale', rules: [] }))).toMatchObject({ code: 'dns_rules_revision_conflict' });
  });

  it('refuses invalid rules', async () => {
    const { settings_revision: revision } = await status();
    expect(await refusal(updateSiteDnsSettings(ref, admin, { revision, rules: [{ name: 'a b', reason: 'x' }] }))).toMatchObject({ code: 'dns_rules_invalid' });
    expect(await refusal(updateSiteDnsSettings(ref, admin, { revision, rules: [{ name: 'mail' }] }))).toMatchObject({ code: 'dns_rules_invalid' });
  });
});

describe('a zone shared with another site', () => {
  beforeEach(async () => {
    await hosts(SIBLING, 'shop.customer.test');
    fake.addRecord(zoneId, { type: 'CNAME', name: 'shop.customer.test', content: 'site-b.pages.dev', comment: 'Typeroll static publication' });
    fake.addRecord(zoneId, { type: 'TXT', name: 'x.shop.customer.test', content: 'shop' });
  });

  it('enables in subtree scope only, and hides the other site’s names', async () => {
    expect(await status()).toMatchObject({ scope: 'subtree' });
    const { settings_revision: revision } = await status();
    expect(await refusal(updateSiteDnsSettings(ref, admin, { revision, enabled: true, scope: 'zone' }))).toMatchObject({ status: 409, code: 'dns_zone_shared' });
    expect(await enable()).toMatchObject({ state: 'available', scope: 'subtree', scope_host: 'customer.test' });
    const names = (await recordsFor(customer)).map(record => record.fqdn);
    expect(names).not.toContain('shop.customer.test');
    expect(names).not.toContain('x.shop.customer.test');
    expect(await refusal(createSiteDnsRecord(ref, admin, { type: 'TXT', name: 'y.shop', content: 'z' }))).toMatchObject({ status: 403, code: 'dns_name_out_of_scope' });
    const shop = fake.records.find(record => record.name === 'x.shop.customer.test')!;
    expect(await refusal(deleteSiteDnsRecord(ref, admin, shop.id, 'x'))).toMatchObject({ status: 404, code: 'dns_record_not_found' });
  });
});

describe('a zone in a Cloudflare account another organization uses too', () => {
  const SHARED_ACCOUNT = 'a'.repeat(32);
  const NEIGHBOUR = 'neighbour-org';
  let sharedZone: string;

  beforeEach(async () => {
    await connect('default', SHARED_ACCOUNT);
    sharedZone = fake.addZone({ id: 'zone0000000000000000000000000009', name: 'customer.test', account: SHARED_ACCOUNT, quota: 200 }).id;
    fake.addRecord(sharedZone, { type: 'CNAME', name: 'www.customer.test', content: 'site-a.pages.dev', proxied: true, comment: 'Typeroll static publication' });
    // The other organization's site serves a name in the same zone; its record carries no Typeroll comment.
    fake.addRecord(sharedZone, { type: 'CNAME', name: 'shop.customer.test', content: 'site-n.pages.dev', proxied: true });
    fake.addRecord(sharedZone, { type: 'TXT', name: 'x.shop.customer.test', content: 'shop' });
    await getStore().setDoc(paths.org(NEIGHBOUR), { name: 'Neighbour' });
    await getStore().setDoc(paths.site(NEIGHBOUR, 'their-site'), { name: 'Their site' });
    const value = { website_host: 'shop.customer.test', media_host: null, media_path_prefix: '' };
    await getStore().setDoc(siteDomainConfigPath(NEIGHBOUR, 'their-site'), { revision: 'r-their-site', desired: value, active: value, media_aliases: [], dns_mode: 'automatic', state: 'live' });
    await getStore().setDoc(connectionPath(NEIGHBOUR, 'cloudflare'), { status: 'connected', revision: 'rev-neighbour', cloudflare: { account_id: SHARED_ACCOUNT, account_name: 'Agency', bucket: 'n', endpoint: 'https://r2.example' } });
    for (const orgId of [OWNER, NEIGHBOUR]) await joinCloudflareAccount({ orgId, userId: ADMIN_USER.userId }, SHARED_ACCOUNT, 'default', { confirmed: true });
  });

  it('enables in subtree scope only, and keeps the other organization’s names out of reach', async () => {
    expect(await status()).toMatchObject({ scope: 'subtree' });
    const { settings_revision: revision } = await status();
    expect(await refusal(updateSiteDnsSettings(ref, admin, { revision, enabled: true, scope: 'zone' }))).toMatchObject({ status: 409, code: 'dns_zone_shared' });
    expect(await enable()).toMatchObject({ state: 'available', scope: 'subtree' });
    const names = (await recordsFor(customer)).map(record => record.fqdn);
    expect(names).toContain('www.customer.test');
    expect(names).not.toContain('shop.customer.test');
    expect(names).not.toContain('x.shop.customer.test');
    expect(await refusal(createSiteDnsRecord(ref, admin, { type: 'TXT', name: 'y.shop', content: 'z' }))).toMatchObject({ status: 403, code: 'dns_name_out_of_scope' });
    for (const name of ['shop.customer.test', 'x.shop.customer.test']) {
      const record = fake.records.find(item => item.name === name)!;
      expect(await refusal(deleteSiteDnsRecord(ref, customer, record.id, 'x'))).toMatchObject({ status: 404, code: 'dns_record_not_found' });
    }
    expect(fake.records.some(record => record.name === 'shop.customer.test')).toBe(true);
  });

  it('keeps those names out of reach after the other organization disconnected, while its sites are still there', async () => {
    await disconnect(NEIGHBOUR, 'cloudflare', 'rev-neighbour');
    expect(await enable()).toMatchObject({ state: 'available', scope: 'subtree' });
    expect((await recordsFor(customer)).map(record => record.fqdn)).not.toContain('shop.customer.test');
  });

  it('never offers a zone that holds the other organization’s own addresses', async () => {
    await getStore().setDoc(organizationDomainConfigPath(NEIGHBOUR), { revision: 'n-domains', default_domain: null, sites_domain: 'sites.customer.test', media_host: null, dns_mode: 'automatic', verified_at: null });
    expect(await status()).toMatchObject({ state: 'dns_zone_ineligible' });
  });
});

describe('quota', () => {
  beforeEach(async () => { await enable(); });

  it('keeps the last records for Typeroll, then refuses when full', async () => {
    fake.zones[0].quota = 10;
    expect((await listSiteDnsRecords(ref, customer)).quota).toMatchObject({ used: 5, limit: 10, level: 'ok' });
    expect(await refusal(createSiteDnsRecord(ref, customer, { type: 'TXT', name: 'a', content: '1' }))).toMatchObject({ status: 409, code: 'dns_quota_reserved' });
    for (let index = 0; index < 5; index++) await createSiteDnsRecord(ref, admin, { type: 'TXT', name: `n${index}`, content: 'x' });
    expect((await listSiteDnsRecords(ref, admin)).quota).toMatchObject({ used: 10, level: 'full' });
    expect(await refusal(createSiteDnsRecord(ref, admin, { type: 'TXT', name: 'b', content: '1' }))).toMatchObject({ status: 409, code: 'dns_quota_exceeded' });
  });

  it('derives the quota from the plan when Cloudflare does not report it', async () => {
    fake.usageEndpoint = false;
    expect((await listSiteDnsRecords(ref, customer)).quota).toMatchObject({ used: 5, limit: 200, source: 'derived' });
    fake.zones[0].created_on = '2023-01-01T00:00:00Z';
    expect((await readSiteDnsStatus(ref, admin)).quota).toMatchObject({ limit: 1000 });
    fake.zones[0].plan = 'pro';
    expect((await readSiteDnsStatus(ref, admin)).quota).toMatchObject({ plan: 'pro', limit: 3500 });
  });
});

describe('the audit log', () => {
  beforeEach(async () => {
    await enable();
    await addSiteMember(SECOND, 'editor', ['dns']);
  });

  it('shows administrators every attempt, others applied changes and their own attempts', async () => {
    await createSiteDnsRecord(ref, customer, { type: 'TXT', name: 'ok', content: 'x' });
    await refusal(createSiteDnsRecord(ref, customer, { type: 'A', name: 'www', content: '203.0.113.1' }));
    await refusal(createSiteDnsRecord(ref, second, { type: 'A', name: 'www', content: '203.0.113.2' }));
    const mine = await listSiteDnsAudit(ref, customer);
    expect(mine.filter(entry => entry.result === 'refused').map(entry => entry.actor.id)).toEqual([CUSTOMER.userId]);
    const all = await listSiteDnsAudit(ref, admin);
    expect(all.filter(entry => entry.result === 'refused').map(entry => entry.actor.id).sort()).toEqual([CUSTOMER.userId, SECOND.userId].sort());
    expect(all.find(entry => entry.actor.id === SECOND.userId)).toMatchObject({ code: 'dns_record_protected', via: 'api', after: { type: 'A', name: 'www.customer.test' } });
  });
});

describe('limits', () => {
  it('rate limits changes per person', async () => {
    await enable();
    const writes = SITE_DNS_LIMITS.writes as { limit: number };
    const original = writes.limit;
    writes.limit = 2;
    try {
      await createSiteDnsRecord(ref, customer, { type: 'TXT', name: 'a', content: '1' });
      await createSiteDnsRecord(ref, customer, { type: 'TXT', name: 'b', content: '1' });
      const limited = await refusal(createSiteDnsRecord(ref, customer, { type: 'TXT', name: 'c', content: '1' }));
      expect(limited).toMatchObject({ status: 429, code: 'dns_rate_limited' });
      expect(limited.details?.retry_after).toBeGreaterThan(0);
      await createSiteDnsRecord(ref, admin, { type: 'TXT', name: 'd', content: '1' });
    } finally { writes.limit = original; }
  });
});

describe('who has DNS access, and the organization overview', () => {
  it('lists owners, administrators and site members with dns', async () => {
    await addSiteMember(SECOND, 'editor', ['forms']);
    const people = await listSiteDnsAccess(ref);
    expect(people.map(person => [person.user_id, person.level, person.source]).sort()).toEqual([
      [ADMIN_USER.userId, 'manage', 'organization_role'], [CUSTOMER.userId, 'edit', 'site_member'], ['owner-user', 'manage', 'organization_role'],
    ].sort());
    expect(people.map(person => person.user_id)).not.toContain(EDITOR_USER.userId);
  });

  it('summarizes every site from stored data', async () => {
    await enable();
    await readSiteDnsStatus(ref, admin);
    const overview = await listOrganizationSiteDns(OWNER);
    expect(overview.find(site => site.site_id === SITE)).toMatchObject({ enabled: true, zone_name: 'customer.test', scope: 'zone', last_state: 'available', people_with_dns: 1 });
    expect(overview.find(site => site.site_id === SIBLING)).toMatchObject({ enabled: false, zone_name: null });
    expect(JSON.stringify(overview)).not.toContain(ACCOUNT);
  });
});
