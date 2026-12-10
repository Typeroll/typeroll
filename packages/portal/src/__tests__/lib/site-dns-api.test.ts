// Who reaches the site DNS routes, in the portal and through the public API
// (and MCP, which calls it): organization owners and administrators manage,
// site members with `dns` edit records, API keys read, and everyone else is
// refused with a stable code. The Cloudflare client is an in-memory fake.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { FakeCloudflareDns } from '../helpers/fake-cloudflare-dns';

const mocks = vi.hoisted(() => ({ session: vi.fn(), fake: null as unknown as { client(account: string): unknown } }));
vi.mock('../../lib/auth', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/auth')>(), getSession: mocks.session }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: vi.fn(async () => mocks.fake.client('acct-agency')) }));

import { getStore } from '../../lib/datastore';
import { createApiKey, createPersonalConnection } from '../../lib/api-keys';
import { withAccessRequest } from '../../lib/organization-access';
import { rememberOrganization } from '../../lib/organization-session';
import { connectionPath } from '../../lib/publishing/connections';
import { organizationDomainConfigPath, siteDomainConfigPath } from '../../lib/publishing/domain-config';
import { writeShare } from '../../lib/shares';
import { GET as sessionStatus } from '../../pages/api/sites/[siteId]/dns/index';
import { PUT as sessionSettings } from '../../pages/api/sites/[siteId]/dns/settings';
import { GET as sessionAudit } from '../../pages/api/sites/[siteId]/dns/audit';
import { GET as sessionAccess } from '../../pages/api/sites/[siteId]/dns/access';
import { GET as sessionList, POST as sessionCreate } from '../../pages/api/sites/[siteId]/dns/records/index';
import { PATCH as sessionPatch, DELETE as sessionDelete } from '../../pages/api/sites/[siteId]/dns/records/[recordId]';
import { GET as sessionOrgDns, PUT as sessionOrgRules } from '../../pages/api/orgs/[orgId]/dns';
import { GET as v1Status } from '../../pages/api/v1/sites/[siteId]/dns/index';
import { PUT as v1Settings } from '../../pages/api/v1/sites/[siteId]/dns/settings';
import { GET as v1Access } from '../../pages/api/v1/sites/[siteId]/dns/access';
import { GET as v1List, POST as v1Create } from '../../pages/api/v1/sites/[siteId]/dns/records/index';
import { DELETE as v1Delete } from '../../pages/api/v1/sites/[siteId]/dns/records/[recordId]';
import { GET as v1OrgDns, PUT as v1OrgRules } from '../../pages/api/v1/organization/dns';
import { ADMIN_USER, EDITOR_USER, OWNER, OWNER_USER, SITE, addSiteMember, seedOwner } from './site-members-fixtures';

type Handler = (context: never) => Promise<Response> | Response;
const CUSTOMER = { userId: 'customer-user', email: 'kund@customer.test' };
const PLAIN = { userId: 'plain-user', email: 'plain@customer.test' };
const RECIPIENT = 'recipient-org';
const RECIPIENT_ADMIN = { userId: 'recipient-admin', email: 'admin@recipient.example' };
const TXT = { type: 'TXT', name: '_dmarc', content: 'v=DMARC1; p=none' };

let fake: FakeCloudflareDns;
const cookies = { get: () => undefined, set: vi.fn(), delete: vi.fn() };

function as(session: object | null) { mocks.session.mockResolvedValue(session); }
const OWNER_SESSION = { ...OWNER_USER, orgId: OWNER };
const ADMIN_SESSION = { ...ADMIN_USER, orgId: OWNER };
const EDITOR_SESSION = { ...EDITOR_USER, orgId: OWNER };
const CUSTOMER_SESSION = { ...CUSTOMER, orgId: undefined };
const PLAIN_SESSION = { ...PLAIN, orgId: undefined };
const SHARE_SESSION = { ...RECIPIENT_ADMIN, orgId: RECIPIENT };

async function call(handler: Handler, pathname: string, params: Record<string, string>, init: { method?: string; body?: unknown } = {}): Promise<Response> {
  const request = new Request(`https://portal.test${pathname}`, {
    method: init.method ?? 'GET',
    ...(init.body !== undefined ? { body: JSON.stringify(init.body), headers: { 'Content-Type': 'application/json' } } : {}),
  });
  return withAccessRequest(request, async () => handler({ cookies, params, locals: { versionId: 'main' }, request, url: new URL(request.url) } as never));
}

function v1(pathname: string, token: string, init: { method?: string; body?: unknown; org?: string | null } = {}): Request {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (init.org !== null) headers['Typeroll-Organization'] = init.org ?? OWNER;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(`https://portal.test${pathname}`, { method: init.method ?? 'GET', headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
}
const run = (handler: Handler, request: Request, params: Record<string, string> = {}) =>
  withAccessRequest(request, async () => handler({ request, params, url: new URL(request.url), cookies: { get: () => undefined }, locals: { versionId: 'main' } } as never));

const refusal = async (response: Response) => {
  const body = await response.clone().json().catch(() => ({})) as { code?: string; error?: string | { code?: string } };
  return { status: response.status, code: body.code ?? (typeof body.error === 'object' ? body.error?.code : undefined) };
};
const site = { siteId: SITE };
const dnsPath = `/api/sites/${SITE}/dns`;
const v1Path = `/api/v1/sites/${SITE}/dns`;

async function enableAsOwner(): Promise<void> {
  as(OWNER_SESSION);
  const status = await (await call(sessionStatus as Handler, dnsPath, site)).json() as { settings_revision: string | null };
  const enabled = await call(sessionSettings as Handler, `${dnsPath}/settings`, site, { method: 'PUT', body: { revision: status.settings_revision, enabled: true } });
  expect(enabled.status).toBe(200);
}

beforeEach(async () => {
  vi.clearAllMocks();
  makeTmpFixtures();
  await resetDatastore();
  await seedOwner();
  fake = new FakeCloudflareDns();
  mocks.fake = fake;
  const store = getStore();
  await store.setDoc(connectionPath(OWNER, 'cloudflare'), { status: 'connected', revision: 'r', cloudflare: { account_id: 'acct-agency', account_name: 'Agency', bucket: 'b', endpoint: 'https://r2.example' } });
  await store.setDoc(organizationDomainConfigPath(OWNER), { revision: 'o', default_domain: null, sites_domain: 'sites.agency.test', media_host: null, dns_mode: 'automatic', verified_at: null });
  const hosts = { website_host: 'www.customer.test', media_host: null, media_path_prefix: '', redirect_hosts: ['customer.test'] };
  await store.setDoc(siteDomainConfigPath(OWNER, SITE), { revision: 'd', desired: hosts, active: hosts, media_aliases: [], dns_mode: 'automatic', state: 'live' });
  const zone = fake.addZone({ id: 'zone0000000000000000000000000001', name: 'customer.test', account: 'acct-agency' });
  fake.addRecord(zone.id, { type: 'CNAME', name: 'www.customer.test', content: 'site-a.pages.dev', proxied: true, comment: 'Typeroll static publication' });
  fake.addRecord(zone.id, { type: 'MX', name: 'customer.test', content: 'mx1.mail.example', priority: 10 });
  await addSiteMember(CUSTOMER, 'editor', ['dns']);
  await addSiteMember(PLAIN, 'editor', ['forms', 'publish']);
  await store.setDoc(paths.org(RECIPIENT), { name: 'Recipient' });
  await store.setDoc(`${paths.members(RECIPIENT)}/${RECIPIENT_ADMIN.userId}`, { role: 'admin', email: RECIPIENT_ADMIN.email });
  await writeShare({ id: 'share-admin', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: RECIPIENT, permission: 'admin', created_at: Date.now(), created_by: OWNER_USER.email });
  await enableAsOwner();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('portal session routes', () => {
  it('owners and administrators manage; a site member with dns edits', async () => {
    for (const session of [OWNER_SESSION, ADMIN_SESSION]) {
      as(session);
      expect(await (await call(sessionStatus as Handler, dnsPath, site)).json()).toMatchObject({ state: 'available', access: 'manage' });
    }
    as(CUSTOMER_SESSION);
    const status = await call(sessionStatus as Handler, dnsPath, site);
    expect(status.headers.get('Cache-Control')).toBe('no-store');
    expect(await status.json()).toMatchObject({ state: 'available', access: 'edit' });
    const created = await call(sessionCreate as Handler, `${dnsPath}/records`, site, { method: 'POST', body: TXT });
    expect(created.status).toBe(201);
    const { record } = await created.json() as { record: { id: string; version: string } };
    const patched = await call(sessionPatch as Handler, `${dnsPath}/records/${record.id}`, { ...site, recordId: record.id },
      { method: 'PATCH', body: { ...TXT, content: 'v=DMARC1; p=reject', record_version: record.version } });
    expect(patched.status).toBe(200);
    const { record: next } = await patched.json() as { record: { version: string } };
    const deleted = await call(sessionDelete as Handler, `${dnsPath}/records/${record.id}?record_version=${next.version}`, { ...site, recordId: record.id }, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect(await refusal(await call(sessionSettings as Handler, `${dnsPath}/settings`, site, { method: 'PUT', body: { enabled: false } })))
      .toEqual({ status: 403, code: 'dns_manage_required' });
    expect(await refusal(await call(sessionAccess as Handler, `${dnsPath}/access`, site))).toEqual({ status: 403, code: 'dns_manage_required' });
    expect((await call(sessionAudit as Handler, `${dnsPath}/audit`, site)).status).toBe(200);
  });

  it('a site member without dns gets capability_required, like every other capability', async () => {
    as(PLAIN_SESSION);
    const response = await call(sessionList as Handler, `${dnsPath}/records`, site);
    expect(await refusal(response)).toEqual({ status: 403, code: 'capability_required' });
    expect(await response.json()).toMatchObject({ capability: 'dns', details: { capability: 'dns' } });
  });

  it('an organization editor and a legacy admin share are refused', async () => {
    // An editor of the organization never holds dns: the capability gate refuses first.
    as(EDITOR_SESSION);
    expect(await refusal(await call(sessionList as Handler, `${dnsPath}/records`, site))).toEqual({ status: 403, code: 'capability_required' });
    as(SHARE_SESSION);
    expect(await refusal(await call(sessionList as Handler, `${dnsPath}/records`, site))).toEqual({ status: 403, code: 'dns_share_not_allowed' });
    expect(fake.calls.filter(entry => entry.method !== 'GET')).toEqual([]);
  });

  it('the organization overview is for owners and administrators', async () => {
    as(OWNER_SESSION);
    const overview = await call(sessionOrgDns as Handler, `/api/orgs/${OWNER}/dns`, { orgId: OWNER });
    expect(overview.status).toBe(200);
    const body = await overview.json() as { sites: Array<{ site_id: string; enabled: boolean }>; protection: { revision: string } };
    expect(body.sites.find(entry => entry.site_id === SITE)).toMatchObject({ enabled: true });
    const saved = await call(sessionOrgRules as Handler, `/api/orgs/${OWNER}/dns`, { orgId: OWNER }, { method: 'PUT', body: { revision: body.protection.revision, apply_preset: 'email' } });
    expect(saved.status).toBe(200);
    as(EDITOR_SESSION);
    expect((await call(sessionOrgDns as Handler, `/api/orgs/${OWNER}/dns`, { orgId: OWNER })).status).toBe(403);
    as(CUSTOMER_SESSION);
    expect((await call(sessionOrgDns as Handler, `/api/orgs/${OWNER}/dns`, { orgId: OWNER })).status).toBeGreaterThanOrEqual(401);
  });
});

describe('public API', () => {
  it('a site member’s personal connection with dns changes records; a read-only one does not', async () => {
    const token = (await createPersonalConnection(CUSTOMER.userId, 'Agent')).token;
    expect(await (await run(v1Status as Handler, v1(v1Path, token), site)).json()).toMatchObject({ access: 'edit' });
    const created = await run(v1Create as Handler, v1(`${v1Path}/records`, token, { method: 'POST', body: TXT }), site);
    expect(created.status).toBe(201);
    const readOnly = (await createPersonalConnection(CUSTOMER.userId, 'Read', 'api_token', { read_only: true })).token;
    expect((await run(v1List as Handler, v1(`${v1Path}/records`, readOnly), site)).status).toBe(200);
    expect((await run(v1Create as Handler, v1(`${v1Path}/records`, readOnly, { method: 'POST', body: { ...TXT, name: 'other' } }), site)).status).toBe(403);
    expect(await refusal(await run(v1Access as Handler, v1(`${v1Path}/access`, token), site))).toEqual({ status: 403, code: 'dns_manage_required' });
  });

  it('a site member without dns gets capability_required', async () => {
    const token = (await createPersonalConnection(PLAIN.userId, 'Agent')).token;
    const response = await run(v1List as Handler, v1(`${v1Path}/records`, token), site);
    expect(await refusal(response)).toEqual({ status: 403, code: 'capability_required' });
    expect(await response.json()).toMatchObject({ capability: 'dns', details: { capability: 'dns' } });
  });

  it('organization and site API keys read, but every change needs a person', async () => {
    const orgKey = (await createApiKey({ orgId: OWNER, siteId: null, name: 'org', createdBy: OWNER_USER.email })).token;
    const siteKey = (await createApiKey({ orgId: OWNER, siteId: SITE, name: 'site', createdBy: OWNER_USER.email })).token;
    for (const key of [orgKey, siteKey]) {
      expect(await (await run(v1Status as Handler, v1(v1Path, key), site)).json()).toMatchObject({ access: 'view' });
      expect((await run(v1List as Handler, v1(`${v1Path}/records`, key), site)).status).toBe(200);
      expect(await refusal(await run(v1Create as Handler, v1(`${v1Path}/records`, key, { method: 'POST', body: TXT }), site))).toEqual({ status: 403, code: 'dns_requires_person' });
      expect(await refusal(await run(v1Settings as Handler, v1(`${v1Path}/settings`, key, { method: 'PUT', body: { enabled: false } }), site))).toEqual({ status: 403, code: 'dns_manage_required' });
    }
    expect((await run(v1OrgDns as Handler, v1('/api/v1/organization/dns', orgKey))).status).toBe(200);
    expect(await refusal(await run(v1OrgRules as Handler, v1('/api/v1/organization/dns', orgKey, { method: 'PUT', body: { rules: [] } })))).toEqual({ status: 403, code: 'dns_manage_required' });
  });

  it('an owner’s personal connection manages; an organization editor’s is refused at the capability gate', async () => {
    await rememberOrganization(OWNER_USER.userId, OWNER);
    const owner = (await createPersonalConnection(OWNER_USER.userId, 'Owner agent')).token;
    expect(await (await run(v1Status as Handler, v1(v1Path, owner), site)).json()).toMatchObject({ access: 'manage' });
    const caa = await run(v1Create as Handler, v1(`${v1Path}/records`, owner, { method: 'POST', body: { type: 'CAA', name: '@', data: { tag: 'issue', value: 'letsencrypt.org' } } }), site);
    expect(caa.status).toBe(201);
    const { record } = await caa.json() as { record: { id: string; version: string } };
    const removed = await run(v1Delete as Handler, v1(`${v1Path}/records/${record.id}?record_version=${record.version}`, owner, { method: 'DELETE' }), { ...site, recordId: record.id });
    expect([removed.status, await removed.clone().text()]).toEqual([200, expect.any(String)]);
    expect((await run(v1Access as Handler, v1(`${v1Path}/access`, owner), site)).status).toBe(200);

    await rememberOrganization(EDITOR_USER.userId, OWNER);
    const editor = (await createPersonalConnection(EDITOR_USER.userId, 'Editor agent')).token;
    expect(await refusal(await run(v1List as Handler, v1(`${v1Path}/records`, editor), site))).toEqual({ status: 403, code: 'capability_required' });
  });

  it('a legacy admin share’s organization key is refused', async () => {
    const key = (await createApiKey({ orgId: RECIPIENT, siteId: null, name: 'recipient', createdBy: RECIPIENT_ADMIN.email })).token;
    const response = await run(v1List as Handler, v1(`${v1Path}/records`, key, { org: null }), site);
    expect([response.status, await response.clone().text()]).toEqual([403, expect.stringContaining('dns_share_not_allowed')]);
  });

  it('never returns the Cloudflare account or zone id', async () => {
    const orgKey = (await createApiKey({ orgId: OWNER, siteId: null, name: 'org', createdBy: OWNER_USER.email })).token;
    for (const handler of [v1Status, v1List]) {
      const text = await (await run(handler as Handler, v1(handler === v1List ? `${v1Path}/records` : v1Path, orgKey), site)).text();
      expect(text).not.toContain('acct-agency');
      expect(text).not.toContain('zone0000000000000000000000000001');
    }
  });
});
