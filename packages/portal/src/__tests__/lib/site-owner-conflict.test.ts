// A site id is unique within an organization, not across them, and a share
// takes effect without its recipient accepting it. When a site id names sites
// of more than one organization for a caller, none is chosen: the caller is
// told to name the owning organization. A site of the caller's own
// organization always wins. The dev session (org `default`, user `dev-user`)
// is the recipient here.

import { beforeEach, describe, expect, it } from 'vitest';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { Member, Organization, SharePermission, Site } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { withAccessRequest } from '../../lib/organization-access';

const FIRST = 'first-owner';
const SECOND = 'second-owner';
const RECIPIENT = 'default';
const USER = 'dev-user';
const SITE = 'client-site';
const cookies = { get: () => undefined } as never;

async function store() {
  return (await import('../../lib/datastore')).getStore();
}

async function seedSite(org: string, name: string) {
  const s = await store();
  await s.setDoc(paths.org(org), { name: org, slug: org, plan: 'free', created_at: new Date().toISOString() } satisfies Partial<Organization>);
  await s.setDoc(paths.site(org, SITE), { name, hosting_adapter: 'cloudflare', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await s.setDoc(paths.version(org, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
}

async function share(owner: string, permission: SharePermission = 'write') {
  const { writeShare } = await import('../../lib/shares');
  await writeShare({ id: `share-${owner}`, site_id: SITE, owner_org_id: owner, shared_with_org_id: RECIPIENT, permission, created_at: Date.now(), created_by: 'owner-user' });
}

async function siteMembership(owner: string) {
  const s = await store();
  await s.setDoc(paths.siteMember(owner, SITE, USER), { user_id: USER, site_id: SITE, owner_org_id: owner, email: 'dev@typeroll.local', role: 'editor', capabilities: [] });
  await s.setDoc(paths.userSiteMembership(USER, owner, SITE), { owner_org_id: owner, site_id: SITE });
}

const devSession = { userId: USER, email: 'dev@typeroll.local', orgId: RECIPIENT } as never;

/** A page opened in the portal, as a browser sends it. */
function pageRequest<T>(query: string, headers: Record<string, string>, work: () => Promise<T>): Promise<T> {
  return withAccessRequest(new Request(`http://localhost/app/sites/${SITE}${query}`, { headers }), work);
}

/** Cookies as a page sets them; `header()` is what the browser sends back. */
function cookieJar() {
  const kept = new Map<string, string>();
  return {
    cookies: { get: () => undefined, set: (name: string, value: string) => { kept.set(name, value); } } as never,
    header: () => [...kept].map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('; '),
  };
}

/** A session request to a site route, optionally naming the owning organization. */
function sessionRequest<T>(organization: string | undefined, work: () => Promise<T>): Promise<T> {
  const request = new Request(`http://localhost/api/sites/${SITE}/pages`, { headers: organization ? { 'Typeroll-Organization': organization } : {} });
  return withAccessRequest(request, work);
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  const s = await store();
  await s.setDoc(paths.org(RECIPIENT), { name: 'Recipient', slug: RECIPIENT, plan: 'free', created_at: new Date().toISOString() } satisfies Partial<Organization>);
  await s.setDoc(`${paths.members(RECIPIENT)}/${USER}`, { email: 'dev@typeroll.local', role: 'owner' } satisfies Partial<Member>);
  await seedSite(FIRST, 'First');
  await seedSite(SECOND, 'Second');
});

describe('a session and a site id shared by more than one organization', () => {
  it('reaches the one site when only one organization shares it', async () => {
    await share(FIRST);
    const { requireSiteAccess } = await import('../../lib/access');
    const guard = await sessionRequest(undefined, () => requireSiteAccess(cookies, SITE));
    expect(guard.ok && guard.value).toMatchObject({ access: 'share', owner_org_id: FIRST, permission: 'write', site: { name: 'First' } });
  });

  it('is refused with 409 and the owning organizations when two organizations share it', async () => {
    await share(FIRST);
    await share(SECOND, 'admin');
    const { requireSiteAccess, resolveSiteContext, loadSiteContext } = await import('../../lib/access');
    const guard = await sessionRequest(undefined, () => requireSiteAccess(cookies, SITE));
    expect(guard.ok).toBe(false);
    if (guard.ok) return;
    expect(guard.response.status).toBe(409);
    expect(await guard.response.json()).toMatchObject({ code: 'site_owner_ambiguous', site_id: SITE, organizations: [FIRST, SECOND] });
    expect(await sessionRequest(undefined, () => resolveSiteContext(devSession, SITE, undefined))).toBeNull();
    expect(await sessionRequest(undefined, () => loadSiteContext({ cookies, params: { siteId: SITE }, locals: {} as never })))
      .toEqual({ redirect: `/app?ambiguous_site=${SITE}` });
  });

  it('uses the organization the request names, and refuses a name that is not one of them', async () => {
    await share(FIRST);
    await share(SECOND, 'admin');
    const { requireSiteAccess } = await import('../../lib/access');
    const first = await sessionRequest(FIRST, () => requireSiteAccess(cookies, SITE));
    expect(first.ok && first.value).toMatchObject({ owner_org_id: FIRST, permission: 'write', site: { name: 'First' } });
    const second = await sessionRequest(SECOND, () => requireSiteAccess(cookies, SITE));
    expect(second.ok && second.value).toMatchObject({ owner_org_id: SECOND, permission: 'admin', site: { name: 'Second' } });
    const other = await sessionRequest('someone-else', () => requireSiteAccess(cookies, SITE));
    expect(!other.ok && other.response.status).toBe(409);
  });

  it('resolves again once one of the shares has ended', async () => {
    await share(FIRST);
    await share(SECOND);
    const { endShare } = await import('../../lib/shares');
    await endShare(SECOND, SITE, `share-${SECOND}`);
    const { requireSiteAccess } = await import('../../lib/access');
    const guard = await sessionRequest(undefined, () => requireSiteAccess(cookies, SITE));
    expect(guard.ok && guard.value.owner_org_id).toBe(FIRST);
  });

  it('keeps the site of the caller\'s own organization, whoever else shares the id', async () => {
    await seedSite(RECIPIENT, 'Own');
    await share(FIRST, 'admin');
    await share(SECOND, 'admin');
    const { requireSiteAccess } = await import('../../lib/access');
    const guard = await sessionRequest(undefined, () => requireSiteAccess(cookies, SITE));
    expect(guard.ok && guard.value).toMatchObject({ access: 'organization', owner_org_id: RECIPIENT, is_owner: true, site: { name: 'Own' } });
  });

  it('is refused when one organization shares the id and the person is a site member of another\'s', async () => {
    await siteMembership(FIRST);
    await share(SECOND, 'admin');
    const { requireSiteAccess, resolveSiteContext } = await import('../../lib/access');
    const guard = await sessionRequest(undefined, () => requireSiteAccess(cookies, SITE));
    expect(!guard.ok && guard.response.status).toBe(409);
    if (!guard.ok) expect(await guard.response.json()).toMatchObject({ code: 'site_owner_ambiguous', organizations: [FIRST, SECOND] });
    expect(await sessionRequest(FIRST, () => resolveSiteContext(devSession, SITE, undefined)))
      .toMatchObject({ access: 'site_member', owner_org_id: FIRST, permission: 'write' });
    expect(await sessionRequest(SECOND, () => resolveSiteContext(devSession, SITE, undefined)))
      .toMatchObject({ access: 'share', owner_org_id: SECOND, permission: 'admin' });
  });

  it('prefers the share when the share and the site membership are of the same organization', async () => {
    await siteMembership(FIRST);
    await share(FIRST, 'admin');
    const { resolveSiteContext } = await import('../../lib/access');
    expect(await sessionRequest(undefined, () => resolveSiteContext(devSession, SITE, undefined)))
      .toMatchObject({ access: 'share', owner_org_id: FIRST, permission: 'admin' });
  });
});

describe('choosing the owner in the portal', () => {
  const sameOrigin = { 'sec-fetch-site': 'same-origin' };

  it('opens the site a dashboard link names and keeps the choice for the pages and API calls that follow', async () => {
    await share(FIRST);
    await share(SECOND, 'admin');
    const { loadSiteContext, requireSiteAccess, resolveSiteContext } = await import('../../lib/access');
    const jar = cookieJar();
    const opened = await pageRequest(`?owner=${SECOND}`, sameOrigin, () => loadSiteContext({ cookies: jar.cookies, params: { siteId: SITE }, locals: {} as never }));
    expect(opened).toMatchObject({ owner_org_id: SECOND, permission: 'admin', site: { name: 'Second' } });
    expect(jar.header()).toContain('typeroll_site_owner=');
    // The layout resolves the same site within that request, before the cookie exists.
    expect(await pageRequest(`?owner=${SECOND}`, sameOrigin, () => resolveSiteContext(devSession, SITE, undefined))).toMatchObject({ owner_org_id: SECOND });
    const later = { cookie: jar.header() };
    expect(await pageRequest('/pages', later, () => loadSiteContext({ cookies: jar.cookies, params: { siteId: SITE }, locals: {} as never }))).toMatchObject({ owner_org_id: SECOND });
    const api = await withAccessRequest(new Request(`http://localhost/api/sites/${SITE}/pages`, { headers: later }), () => requireSiteAccess(cookies, SITE));
    expect(api.ok && api.value.owner_org_id).toBe(SECOND);
    // Choosing the other one replaces the choice.
    await pageRequest(`?owner=${FIRST}`, { ...sameOrigin, ...later }, () => loadSiteContext({ cookies: jar.cookies, params: { siteId: SITE }, locals: {} as never }));
    const after = await withAccessRequest(new Request(`http://localhost/api/sites/${SITE}/pages`, { headers: { cookie: jar.header() } }), () => requireSiteAccess(cookies, SITE));
    expect(after.ok && after.value.owner_org_id).toBe(FIRST);
  });

  it('takes the choice only from a link followed within the portal, and never on an API route', async () => {
    await share(FIRST);
    await share(SECOND, 'admin');
    const { loadSiteContext, requireSiteAccess } = await import('../../lib/access');
    const dashboard = { redirect: `/app?ambiguous_site=${SITE}` };
    const elsewhere: Array<Record<string, string>> = [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'none' }, {}, { referer: 'https://elsewhere.example/page' }];
    for (const headers of elsewhere) {
      const jar = cookieJar();
      expect(await pageRequest(`?owner=${SECOND}`, headers, () => loadSiteContext({ cookies: jar.cookies, params: { siteId: SITE }, locals: {} as never }))).toEqual(dashboard);
      expect(jar.header()).toBe('');
    }
    // Without Sec-Fetch-Site (plain http), the page the link was on decides.
    expect(await pageRequest(`?owner=${SECOND}`, { referer: 'http://localhost/app' }, () => loadSiteContext({ cookies: cookieJar().cookies, params: { siteId: SITE }, locals: {} as never })))
      .toMatchObject({ owner_org_id: SECOND });
    const api = await withAccessRequest(new Request(`http://localhost/api/sites/${SITE}/pages?owner=${SECOND}`, { headers: sameOrigin }), () => requireSiteAccess(cookies, SITE));
    expect(!api.ok && api.response.status).toBe(409);
  });

  it('selects only among sites the person reaches: another name, in a link or a kept choice, changes nothing', async () => {
    await seedSite('unrelated-owner', 'Unrelated');
    await share(FIRST);
    const { loadSiteContext, requireSiteAccess } = await import('../../lib/access');
    const jar = cookieJar();
    expect(await pageRequest('?owner=unrelated-owner', sameOrigin, () => loadSiteContext({ cookies: jar.cookies, params: { siteId: SITE }, locals: {} as never }))).toMatchObject({ owner_org_id: FIRST });
    expect(jar.header()).toBe('');
    const kept = { cookie: `typeroll_site_owner=${encodeURIComponent(`${SITE}=unrelated-owner`)}` };
    const api = await withAccessRequest(new Request(`http://localhost/api/sites/${SITE}/pages`, { headers: kept }), () => requireSiteAccess(cookies, SITE));
    expect(api.ok && api.value.owner_org_id).toBe(FIRST);
    // With two candidates, a kept choice that names neither leaves the id ambiguous.
    await share(SECOND);
    const both = await withAccessRequest(new Request(`http://localhost/api/sites/${SITE}/pages`, { headers: kept }), () => requireSiteAccess(cookies, SITE));
    expect(!both.ok && both.response.status).toBe(409);
  });

  it('reaches a shared site whose id the organization also has, and goes back to the own site', async () => {
    await seedSite(RECIPIENT, 'Own');
    await share(FIRST, 'write');
    const { loadSiteContext } = await import('../../lib/access');
    const jar = cookieJar();
    const open = (query: string) => pageRequest(query, { ...sameOrigin, cookie: jar.header() }, () => loadSiteContext({ cookies: jar.cookies, params: { siteId: SITE }, locals: {} as never }));
    expect(await open('')).toMatchObject({ owner_org_id: RECIPIENT, is_owner: true });
    expect(await open(`?owner=${FIRST}`)).toMatchObject({ access: 'share', owner_org_id: FIRST, permission: 'write', is_owner: false });
    expect(await open('/pages')).toMatchObject({ owner_org_id: FIRST });
    expect(await open(`?owner=${RECIPIENT}`)).toMatchObject({ owner_org_id: RECIPIENT, is_owner: true });
    expect(await open('/pages')).toMatchObject({ owner_org_id: RECIPIENT });
    // An organization that shares nothing is no choice: the own site.
    expect(await open(`?owner=${SECOND}`)).toMatchObject({ owner_org_id: RECIPIENT, is_owner: true });
  });

  it('builds links that name the owner only where the id needs it', async () => {
    const { siteOwnerLink } = await import('../../lib/access');
    expect(siteOwnerLink(SITE, FIRST, false)).toBe(`/app/sites/${SITE}`);
    expect(siteOwnerLink(SITE, FIRST, true)).toBe(`/app/sites/${SITE}?owner=${FIRST}`);
  });
});

describe('an organization API key and a site id shared by more than one organization', () => {
  async function call(headers: Record<string, string> = {}) {
    const { createApiKey } = await import('../../lib/api-keys');
    const { token } = await createApiKey({ orgId: RECIPIENT, siteId: null, name: 'org', createdBy: 'dev@typeroll.local' });
    const { requireApiKey } = await import('../../lib/api-auth');
    return requireApiKey(new Request(`http://localhost/api/v1/sites/${SITE}/pages`, { headers: { authorization: `Bearer ${token}`, ...headers } }), SITE);
  }

  it('reaches the one site when only one organization shares it', async () => {
    await share(FIRST);
    const res = await call();
    expect(res.ok && res.value).toMatchObject({ orgId: FIRST, tokenOrgId: RECIPIENT, permission: 'write' });
  });

  it('is refused with 409 until the request names the owning organization', async () => {
    await share(FIRST);
    await share(SECOND, 'admin');
    const refused = await call();
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.response.status).toBe(409);
    expect(await refused.response.json()).toMatchObject({ code: 'site_owner_ambiguous', site_id: SITE, organizations: [FIRST, SECOND] });
    const first = await call({ 'Typeroll-Organization': FIRST });
    expect(first.ok && first.value).toMatchObject({ orgId: FIRST, permission: 'write', site: { name: 'First' } });
    const second = await call({ 'Typeroll-Organization': SECOND });
    expect(second.ok && second.value).toMatchObject({ orgId: SECOND, permission: 'admin', site: { name: 'Second' } });
  });

  it('reaches a shared site whose id the organization also has when the request names its owner', async () => {
    await seedSite(RECIPIENT, 'Own');
    await share(FIRST, 'write');
    const named = await call({ 'Typeroll-Organization': FIRST });
    expect(named.ok && named.value).toMatchObject({ orgId: FIRST, tokenOrgId: RECIPIENT, permission: 'write', site: { name: 'First' } });
    // An organization that shares nothing: the own site is resolved, and the declared name does not match it.
    const other = await call({ 'Typeroll-Organization': SECOND });
    expect(!other.ok && other.response.status).toBe(409);
  });

  it('keeps the site of the key\'s own organization, whoever else shares the id', async () => {
    await seedSite(RECIPIENT, 'Own');
    await share(FIRST, 'admin');
    await share(SECOND, 'admin');
    const res = await call();
    expect(res.ok && res.value).toMatchObject({ orgId: RECIPIENT, permission: 'admin', site: { name: 'Own' } });
  });
});
