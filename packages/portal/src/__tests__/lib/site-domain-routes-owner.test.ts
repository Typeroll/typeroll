// A site's domains can be set, prepared and switched by anyone with admin
// permission on the site, also through a share from another organization, so
// an agency can launch a site. The one exception: a hostname whose DNS record
// currently leads somewhere else is in use, and switching it is approved by
// the owning organization. The dev session (org `default`) is the share
// recipient here.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { Member, Organization, Site } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const OWNER = 'owner-org';
const RECIPIENT = 'default'; // dev session organization
const SITE = 'shared-site';
const cookies = { get: () => undefined } as never;
const enqueue = vi.hoisted(() => vi.fn());
vi.mock('../../lib/deploy/queue', () => ({ getDeployQueue: () => ({ enqueue }) }));

async function store() {
  return (await import('../../lib/datastore')).getStore();
}

async function seedSite(org: string, site: string) {
  const s = await store();
  await s.setDoc(paths.site(org, site), { name: site, hosting_adapter: 'cloudflare', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await s.setDoc(paths.version(org, site, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
}

async function seed() {
  const s = await store();
  await seedSite(OWNER, SITE);
  await seedSite(RECIPIENT, 'own-site');
  for (const org of [OWNER, RECIPIENT]) {
    await s.setDoc(paths.org(org), { name: org, slug: org, plan: 'free', created_at: new Date().toISOString() } satisfies Partial<Organization>);
  }
  await s.setDoc(`${paths.members(OWNER)}/owner-user`, { email: 'owner@owner.example', role: 'owner' } satisfies Partial<Member>);
  await s.setDoc(`${paths.members(RECIPIENT)}/dev-user`, { email: 'dev@typeroll.local', role: 'owner' } satisfies Partial<Member>);
  const { writeShare } = await import('../../lib/shares');
  await writeShare({ id: 'share-1', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: RECIPIENT, permission: 'admin', created_at: Date.now(), created_by: 'owner-user' });
}

async function orgKey(org: string) {
  const { createApiKey } = await import('../../lib/api-keys');
  return (await createApiKey({ orgId: org, siteId: null, name: org, createdBy: `admin@${org}.example` })).token;
}

type Route = () => Promise<Partial<Record<'GET' | 'PUT' | 'POST', APIRoute>>>;
const portal = {
  domains: () => import('../../pages/api/sites/[siteId]/publishing/domains'),
  cutover: () => import('../../pages/api/sites/[siteId]/publishing/cutover'),
  guide: () => import('../../pages/api/sites/[siteId]/publishing/domain-guide'),
} satisfies Record<string, Route>;
const api = {
  domains: () => import('../../pages/api/v1/sites/[siteId]/publishing/domains'),
  cutover: () => import('../../pages/api/v1/sites/[siteId]/publishing/cutover'),
  guide: () => import('../../pages/api/v1/sites/[siteId]/publishing/domain-guide'),
} satisfies Record<string, Route>;

async function call(route: Route, method: 'GET' | 'PUT' | 'POST', options: { token?: string; siteId?: string; body?: unknown } = {}): Promise<Response> {
  const siteId = options.siteId ?? SITE;
  const url = `http://localhost/api/sites/${siteId}/publishing/domains`;
  // The portal routes accept only same-origin cookie requests.
  const origin = new URL(process.env.PORTAL_PUBLIC_URL || url).origin;
  return (await route())[method]!({
    request: new Request(url, { method,
      headers: { 'content-type': 'application/json', origin, ...(options.token ? { authorization: `Bearer ${options.token}` } : {}) },
      ...(method === 'GET' ? {} : { body: JSON.stringify(options.body ?? {}) }) }),
    params: { siteId }, cookies, locals: {},
  } as never) as Promise<Response>;
}

const domainsOf = async (org = OWNER, site = SITE) => (await import('../../lib/publishing/domain-config')).getSiteDomains(org, site);

/** A published candidate for www.example.com that waits for its traffic switch, with the given prepared records. */
async function waitingCandidate(preparation: Record<string, unknown>, options: { org?: string; site?: string; extra?: Record<string, unknown> } = {}) {
  const org = options.org ?? OWNER, site = options.site ?? SITE, s = await store();
  const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
  await s.setDoc(`${paths.site(org, site)}/publishing_targets/main`, { last_publication: { publication_id: 'frozen' } });
  const revision = (await domainsOf(org, site)).revision;
  await s.updateDoc(siteDomainConfigPath(org, site), {
    published: { publication_id: 'frozen', hosts: { website_host: 'www.example.com', media_host: null, media_path_prefix: '' }, dns_mode: 'automatic' },
    candidate: { id: 'frozen', revision, job_id: 'job', source_publication_id: 'baseline' },
    preparation: { hostname: 'www.example.com', certificate_ready: true, requirements: [], dns_fingerprint: 'dns', ...preparation },
    ...options.extra,
  });
  await s.setDoc(paths.deploy(org, site, 'job'), { status: 'running', phase: 'awaiting domain cutover approval',
    started_at: '2020-01-01T00:00:00Z', git_publication: { publication_id: 'frozen', commit: 'unchanged' } });
  return { revision, candidate_id: 'frozen' };
}
const NEW_NAME = { has_existing_traffic: false };
const NAME_IN_USE = { has_existing_traffic: true, owner_approval_required: true };

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  enqueue.mockReset(); enqueue.mockResolvedValue(undefined);
  await seed();
});

describe('saving the domains of a shared site', () => {
  it('is open to an admin share recipient, in the portal and the API', async () => {
    const before = await domainsOf();
    const res = await call(portal.domains, 'PUT', { body: { revision: before.revision, dns_mode: 'automatic', website_host: 'www.example.com' } });
    expect(res.status).toBe(200);
    const saved = await domainsOf();
    expect(saved.desired.website_host).toBe('www.example.com');
    const again = await call(api.domains, 'PUT', { token: await orgKey(RECIPIENT), body: { revision: saved.revision, dns_mode: 'automatic', website_host: 'shop.example.com' } });
    expect(again.status).toBe(200);
    expect((await domainsOf()).desired.website_host).toBe('shop.example.com');
  });

  it('stays readable for an admin share recipient', async () => {
    expect((await call(portal.domains, 'GET')).status).toBe(200);
    expect((await call(api.domains, 'GET', { token: await orgKey(RECIPIENT) })).status).toBe(200);
  });
});

describe('switching traffic to a name that has no record yet', () => {
  it('is approved by an admin share recipient in the portal', async () => {
    const body = await waitingCandidate(NEW_NAME);
    const res = await call(portal.cutover, 'POST', { body });
    expect(res.status).toBe(200);
    expect(await domainsOf()).toMatchObject({ state: 'distributing', cutover_approved_revision: body.revision });
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('is approved by an admin share recipient organization key in the API', async () => {
    const body = await waitingCandidate(NEW_NAME);
    expect((await call(api.cutover, 'POST', { token: await orgKey(RECIPIENT), body })).status).toBe(200);
    expect(await domainsOf()).toMatchObject({ state: 'distributing' });
  });
});

describe('switching traffic of a name whose record leads somewhere else', () => {
  const refused = async (res: Response) => {
    expect(res.status).toBe(403);
    const text = JSON.stringify(await res.json());
    expect(text).toContain('owner_approval_required');
    expect(text).toContain('www.example.com');
    expect(text).toContain('An owner or administrator of the Organization that owns this site must approve this traffic switch');
    expect((await domainsOf()).cutover_approved_revision ?? null).toBeNull();
    expect(enqueue).not.toHaveBeenCalled();
  };

  it('is refused for an admin share recipient in the portal, by either door', async () => {
    const body = await waitingCandidate(NAME_IN_USE);
    await refused(await call(portal.cutover, 'POST', { body }));
    await refused(await call(portal.guide, 'POST', { body: { action: 'approve', ...body } }));
  });

  it('is refused for an admin share recipient organization key in the API, by either door', async () => {
    const body = await waitingCandidate(NAME_IN_USE), token = await orgKey(RECIPIENT);
    await refused(await call(api.cutover, 'POST', { token, body }));
    await refused(await call(api.guide, 'POST', { token, body: { action: 'approve', ...body } }));
  });

  it('is refused for a redirect host or a media host in use, too', async () => {
    const redirect = { hostname: 'example.com', target_host: 'www.example.com', certificate_ready: true, has_existing_traffic: true, owner_approval_required: true,
      requirements: [], dns_fingerprint: 'dns', action: 'approve_cutover', edge_certificate: 'active', rule: {}, blocker: null };
    const body = await waitingCandidate(NEW_NAME, { extra: { redirect_preparations: [redirect], desired: { website_host: 'www.example.com', media_host: null, media_path_prefix: '', redirect_hosts: ['example.com'] } } });
    const current = await domainsOf();
    const res = await call(portal.cutover, 'POST', { body: { ...body, revision: current.revision } });
    expect(res.status).toBe(403);
    const text = JSON.stringify(await res.json());
    expect(text).toContain('owner_approval_required');
    expect(text).toContain('example.com is in use');
    expect((await domainsOf()).cutover_approved_revision ?? null).toBeNull();
    const { ownerApprovalHosts } = await import('../../lib/publishing/domain-config');
    expect(ownerApprovalHosts({ ...current, media_preparation: { ...current.preparation!, hostname: 'media.example.com', owner_approval_required: true } })).toEqual(['media.example.com', 'example.com']);
  });

  it('is approved by the owner organization key', async () => {
    const body = await waitingCandidate(NAME_IN_USE);
    expect((await call(api.cutover, 'POST', { token: await orgKey(OWNER), body })).status).toBe(200);
    expect(await domainsOf()).toMatchObject({ state: 'distributing', cutover_approved_revision: body.revision });
  });

  it('is approved by an administrator of the owner organization in the portal', async () => {
    const body = await waitingCandidate(NAME_IN_USE, { org: RECIPIENT, site: 'own-site' });
    expect((await call(portal.cutover, 'POST', { siteId: 'own-site', body })).status).toBe(200);
    expect(await domainsOf(RECIPIENT, 'own-site')).toMatchObject({ state: 'distributing' });
  });

  it('is refused for a preparation stored before the rule, which states existing traffic and nothing more', async () => {
    const body = await waitingCandidate({ has_existing_traffic: true });
    await refused(await call(portal.cutover, 'POST', { body }));
    expect((await call(api.cutover, 'POST', { token: await orgKey(OWNER), body })).status).toBe(200);
    const { ownerApprovalHosts } = await import('../../lib/publishing/domain-config');
    const config = await domainsOf();
    const stored = (preparation: Record<string, unknown>) => ownerApprovalHosts({ ...config, preparation: { hostname: 'www.example.com', ...preparation } as never });
    expect(stored({ has_existing_traffic: true })).toEqual(['www.example.com']);
    expect(stored({ has_existing_traffic: true, owner_approval_required: false })).toEqual([]);
    expect(stored({ has_existing_traffic: false })).toEqual([]);
    expect(stored({})).toEqual([]);
  });

  it('needs no owner when the site already holds the name', async () => {
    const { ownerApprovalHosts } = await import('../../lib/publishing/domain-config');
    const config = await domainsOf();
    const flagged = { hostname: 'www.example.com', owner_approval_required: true } as never;
    expect(ownerApprovalHosts({ ...config, preparation: flagged })).toEqual(['www.example.com']);
    expect(ownerApprovalHosts({ ...config, preparation: flagged, active: { website_host: 'example.com', media_host: null, media_path_prefix: '', redirect_hosts: ['www.example.com'] } })).toEqual([]);
  });
});

describe('what a prepared hostname records', () => {
  const zone = [{ id: 'zone1', name: 'example.com', status: 'active', account: { id: 'account' } }];
  const pages = (records: unknown[]) => vi.fn(async (route: string, options?: any) => route.startsWith('/zones?') ? zone
    : route.includes('/dns_records') ? (options?.method ? {} : records) : { status: 'active' });
  const input = { accountId: 'account', project: 'typeroll-site', branch: 'main', hostname: 'www.example.com', dnsMode: 'automatic' as const };

  it('asks for the owner when an existing record leads somewhere else, whatever its type', async () => {
    const { preparePagesDomain } = await import('../../lib/publishing/domain-provider');
    for (const record of [{ id: 'r', type: 'A', content: '192.0.2.1', proxied: false }, { id: 'r', type: 'CNAME', content: 'other-project.pages.dev', proxied: true }]) {
      const provider = pages([record]);
      expect(await preparePagesDomain(provider, input)).toMatchObject({ action: 'approve_cutover', has_existing_traffic: true, owner_approval_required: true });
      expect(provider.mock.calls.some(([route, options]) => route.includes('/dns_records') && options?.method)).toBe(false);
    }
  });

  it('does not ask for the owner for a name without a record, which it creates, or one that already points at the site', async () => {
    const { preparePagesDomain } = await import('../../lib/publishing/domain-provider');
    const fresh = pages([]);
    const created = await preparePagesDomain(fresh, input);
    expect(created).toMatchObject({ action: 'verify', has_existing_traffic: false });
    expect(created.owner_approval_required).toBeUndefined();
    expect(fresh).toHaveBeenCalledWith('/zones/zone1/dns_records', expect.objectContaining({ method: 'POST' }));
    for (const content of ['typeroll-site.pages.dev', 'version-x.typeroll-site.pages.dev']) {
      const own = await preparePagesDomain(pages([{ id: 'r', type: 'CNAME', content, proxied: false }]), input);
      expect(own.owner_approval_required).toBe(false);
    }
  });

  it('asks for the owner for a redirect host whose record leads somewhere else, not for one that points at the site', async () => {
    const { prepareRedirectHost } = await import('../../lib/publishing/redirect-hosts');
    const { claimCloudflareResource } = await import('../../lib/publishing/cloudflare-account-claims');
    const account = 'a'.repeat(32);
    await (await store()).updateDoc(paths.site(OWNER, SITE), { hosting_config: { pages_project: 'typeroll-site' } });
    await claimCloudflareResource(OWNER, account, 'pages_project', 'typeroll-site', { siteId: SITE });
    const dns = (record: Record<string, unknown>) => vi.fn(async (route: string, options: { method?: string } = {}) => {
      if (options.method) return { id: 'created' };
      if (route.startsWith('/zones?')) return [{ id: 'zone', name: 'example.com', status: 'active', account: { id: account } }];
      if (route === '/zones/zone/ssl/verification') return [{ certificate_status: 'active' }];
      if (route.startsWith('/zones/zone/dns_records?')) return [{ id: 'apex', name: 'example.com', proxied: false, ttl: 3600, ...record }];
      if (route.endsWith('/entrypoint')) return null;
      throw new Error(`unexpected ${route}`);
    });
    const redirect = { host: 'example.com', target: 'www.example.com', dnsMode: 'automatic' as const, dnsAccountId: account, orgId: OWNER, siteId: SITE };
    const elsewhere = dns({ type: 'A', content: '203.0.113.7' });
    expect(await prepareRedirectHost(elsewhere, redirect)).toMatchObject({ has_existing_traffic: true, owner_approval_required: true });
    expect(elsewhere.mock.calls.some(([route, options]) => route.includes('/dns_records') && options?.method)).toBe(false);
    const own = await prepareRedirectHost(dns({ type: 'CNAME', content: 'typeroll-site.pages.dev' }), redirect);
    expect(own.has_existing_traffic).toBe(true);
    expect(own.owner_approval_required).toBe(false);
    // The same record seen from another site of the organization is not that site's own.
    expect(await prepareRedirectHost(dns({ type: 'CNAME', content: 'typeroll-site.pages.dev' }), { ...redirect, siteId: 'another-site' }).catch(error => error.code)).toBe('hostname_used_by_other_site');
  });
});
