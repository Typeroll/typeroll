// Platform administration of site DNS through the Core operator API: the
// same rules as the portal, a reason on every change, refusals as results,
// and never the organization's settings or Cloudflare identifiers.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { FakeCloudflareDns } from '../helpers/fake-cloudflare-dns';

const cf = vi.hoisted(() => ({ fake: null as unknown as { client(account: string): unknown } }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: vi.fn(async () => cf.fake.client('acct-agency')) }));

import { getStore } from '../../lib/datastore';
import { OPERATOR_API_METHOD_NAMES, createOperatorApi, type OperatorApiMethods } from '../../lib/operator-api';
import { connectionPath } from '../../lib/publishing/connections';
import { organizationDomainConfigPath, siteDomainConfigPath } from '../../lib/publishing/domain-config';
import { updateSiteDnsSettings } from '../../lib/publishing/site-dns/service';
import { ADMIN_USER, OWNER, SITE, addSiteMember, ref, seedOwner } from './site-members-fixtures';

const operator = { id: 'ops-1', email: 'ops@platform.example' };
let api: OperatorApiMethods;
let fake: FakeCloudflareDns;

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await seedOwner();
  fake = new FakeCloudflareDns();
  cf.fake = fake;
  const store = getStore();
  await store.setDoc(connectionPath(OWNER, 'cloudflare'), { status: 'connected', revision: 'r', cloudflare: { account_id: 'acct-agency', account_name: 'Agency', bucket: 'b', endpoint: 'https://r2.example' } });
  await store.setDoc(organizationDomainConfigPath(OWNER), { revision: 'o', default_domain: null, sites_domain: 'sites.agency.test', media_host: null, dns_mode: 'automatic', verified_at: null });
  const hosts = { website_host: 'www.customer.test', media_host: null, media_path_prefix: '' };
  await store.setDoc(siteDomainConfigPath(OWNER, SITE), { revision: 'd', desired: hosts, active: hosts, media_aliases: [], dns_mode: 'automatic', state: 'live' });
  const zone = fake.addZone({ id: 'zone0000000000000000000000000001', name: 'customer.test', account: 'acct-agency' });
  fake.addRecord(zone.id, { type: 'CNAME', name: 'www.customer.test', content: 'site-a.pages.dev', comment: 'Typeroll static publication' });
  await addSiteMember({ userId: 'customer-user', email: 'kund@customer.test' }, 'editor', ['dns']);
  api = createOperatorApi();
});

const enable = () => updateSiteDnsSettings(ref, { kind: 'org_member', id: ADMIN_USER.userId, email: ADMIN_USER.email, level: 'manage', person: true, canConfigure: true, via: 'portal' }, { enabled: true });

describe('operator API: site DNS', () => {
  it('exposes reads and one change method, nothing that enables DNS or edits rules', () => {
    const dns = OPERATOR_API_METHOD_NAMES.filter(name => /dns/i.test(name));
    expect(dns.sort()).toEqual(['changeSiteDnsRecord', 'listOrganizationSiteDns', 'listSiteDnsAccess', 'listSiteDnsRecords', 'readSiteDns', 'readSiteDnsAudit']);
  });

  it('reads the state before DNS is on, with the zone it would bind', async () => {
    expect(await api.readSiteDns({ ...ref, operator })).toMatchObject({ ok: true, value: { state: 'dns_not_enabled', zone: { name: 'customer.test' }, access: 'manage' } });
    expect(await api.listSiteDnsRecords({ ...ref, operator })).toMatchObject({ ok: false, status: 409, code: 'dns_not_enabled' });
  });

  it('changes records with a reason, under the same protection, logged with the reason', async () => {
    await enable();
    expect(await api.changeSiteDnsRecord({ ...ref, operator, action: 'create', reason: '', record: { type: 'TXT', name: 'x', content: 'y' } }).catch(error => error.code)).toBe('invalid_request');
    const created = await api.changeSiteDnsRecord({ ...ref, operator, action: 'create', reason: 'Ticket 7', record: { type: 'TXT', name: 'x', content: 'y' } });
    expect(created).toMatchObject({ ok: true, value: { record: { fqdn: 'x.customer.test' } } });
    if (!created.ok) return;
    const record = created.value.record!;
    const updated = await api.changeSiteDnsRecord({ ...ref, operator, action: 'update', reason: 'Ticket 7', recordId: record.id, version: record.version, record: { type: 'TXT', name: 'x', content: 'z' } });
    expect(updated).toMatchObject({ ok: true, value: { previous: { content: 'y' } } });
    const www = (await api.listSiteDnsRecords({ ...ref, operator }));
    if (!www.ok) throw new Error('list failed');
    const typeroll = www.value.records.find(entry => entry.name === 'www')!;
    expect(await api.changeSiteDnsRecord({ ...ref, operator, action: 'delete', reason: 'Ticket 7', recordId: typeroll.id, version: typeroll.version }))
      .toMatchObject({ ok: false, status: 409, code: 'dns_record_protected' });
    const audit = await api.readSiteDnsAudit({ ...ref, operator, limit: 10 });
    expect(audit).toMatchObject({ ok: true });
    if (audit.ok) expect(audit.value.entries[0]).toMatchObject({ result: 'refused', via: 'operator', reason: 'Ticket 7', actor: { kind: 'platform_admin', id: 'ops-1' } });
  });

  it('lists who has DNS access and the organization overview without Cloudflare identifiers', async () => {
    await enable();
    const people = await api.listSiteDnsAccess({ ...ref, operator });
    expect(people.ok && people.value.people.map(person => person.source).sort()).toEqual(['organization_role', 'organization_role', 'site_member']);
    const overview = await api.listOrganizationSiteDns(OWNER);
    expect(overview).toMatchObject({ ok: true, value: { protection: { rules: [] } } });
    const text = JSON.stringify([overview, await api.readSiteDns({ ...ref, operator }), await api.listSiteDnsRecords({ ...ref, operator })]);
    expect(text).not.toContain('acct-agency');
    expect(text).not.toContain('zone0000000000000000000000000001');
  });

  it('refuses bad ids and a missing administrator', async () => {
    await expect(api.readSiteDns({ orgId: '../x', siteId: SITE, operator })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(api.readSiteDns({ ...ref, operator: undefined as never })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(api.readSiteDnsAudit({ ...ref, operator, limit: 0 })).rejects.toMatchObject({ code: 'invalid_request' });
  });
});
