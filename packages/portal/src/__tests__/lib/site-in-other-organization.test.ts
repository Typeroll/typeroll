// A Site address opened while the person works in another of their
// Organizations: the portal opens it there through /app/switch (which selects
// the Organization as the switcher does) instead of landing on the dashboard
// without a word; a Site nobody of theirs reaches gets a notice there. The dev
// session (org `default`, user `dev-user`) is the person.

import { beforeEach, describe, expect, it } from 'vitest';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { Member, Organization, Site } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { withAccessRequest } from '../../lib/organization-access';

const ACTIVE = 'default', OTHER = 'second-org', THIRD = 'third-org', STRANGER = 'stranger-org';
const USER = 'dev-user', SITE = 'client-site';
const ORIGIN = 'https://portal.test';
const noCookies = { get: () => undefined, set: () => {}, delete: () => {} } as never;

const store = async () => (await import('../../lib/datastore')).getStore();

async function organization(org: string, member: boolean) {
  const s = await store();
  await s.setDoc(paths.org(org), { name: org, slug: org, plan: 'free', created_at: '2026-01-01T00:00:00Z' } satisfies Partial<Organization>);
  if (!member) return;
  await s.setDoc(`${paths.members(org)}/${USER}`, { email: 'dev@typeroll.local', role: 'owner' } satisfies Partial<Member>);
  await (await import('../../lib/organization-session')).rememberOrganization(USER, org);
}
async function site(org: string, id = SITE) {
  const s = await store();
  await s.setDoc(paths.site(org, id), { name: `${org} site`, hosting_adapter: 'cloudflare', created_at: '2026-01-01T00:00:00Z' } satisfies Partial<Site>);
  await s.setDoc(paths.version(org, id, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01T00:00:00Z', robots_blocked: false });
}
async function open(path: string, siteId = SITE) {
  const { loadSiteContext } = await import('../../lib/access');
  const url = new URL(path, ORIGIN);
  return withAccessRequest(new Request(url), () => loadSiteContext({ cookies: noCookies, params: { siteId }, locals: {} as never, url }));
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await organization(ACTIVE, true);
  await organization(OTHER, true);
  await organization(STRANGER, false);
});

describe('a Site address opened in the wrong Organization', () => {
  it('opens the Site of the active Organization as before', async () => {
    await site(ACTIVE);
    await site(OTHER);
    expect(await open(`/app/sites/${SITE}`)).toMatchObject({ owner_org_id: ACTIVE, access: 'organization' });
  });

  it('goes through the switch to the person\'s other Organization that has the Site, keeping the page asked for', async () => {
    await site(OTHER);
    expect(await open(`/app/sites/${SITE}`)).toEqual({ redirect: `/app/switch?organization_id=${OTHER}&next=${encodeURIComponent(`/app/sites/${SITE}`)}` });
    expect(await open(`/app/sites/${SITE}/pages?q=menu`)).toEqual({ redirect: `/app/switch?organization_id=${OTHER}&next=${encodeURIComponent(`/app/sites/${SITE}/pages?q=menu`)}` });
  });

  it('says on the dashboard that no such Site is available, for a Site of an Organization the person is not in and for one that does not exist', async () => {
    await site(STRANGER);
    expect(await open(`/app/sites/${SITE}`)).toEqual({ redirect: `/app?site_unavailable=${SITE}` });
    expect(await open('/app/sites/nowhere', 'nowhere')).toEqual({ redirect: '/app?site_unavailable=nowhere' });
  });

  it('chooses none when two of the person\'s other Organizations have a Site with this id', async () => {
    await organization(THIRD, true);
    await site(OTHER);
    await site(THIRD);
    expect(await open(`/app/sites/${SITE}`)).toEqual({ redirect: `/app?site_unavailable=${SITE}` });
  });
});

describe('/app/switch with a Site page to open', () => {
  const visit = async (query: string, headers: Record<string, string> = {}) => {
    const { GET } = await import('../../pages/app/switch');
    const url = new URL(`/app/switch?${query}`, ORIGIN);
    const set: string[] = [];
    const cookies = { get: () => undefined, set: (name: string, value: string) => { set.push(`${name}=${value}`); }, delete: () => {} };
    const response = await GET({ cookies, url, request: new Request(url, { headers }) } as never) as Response;
    return { response, set };
  };
  const next = encodeURIComponent(`/app/sites/${SITE}/pages?q=menu`);

  it('selects the Organization and opens the page', async () => {
    const { response, set } = await visit(`organization_id=${OTHER}&next=${next}`);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`/app/sites/${SITE}/pages?q=menu`);
    expect(set.some(cookie => cookie.includes(OTHER))).toBe(true);
  });

  it('asks first when the link came from another site, and continues to the same page', async () => {
    const { response, set } = await visit(`organization_id=${OTHER}&next=${next}`, { 'sec-fetch-site': 'cross-site' });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(`href="/app/switch?organization_id=${OTHER}&amp;next=${next}"`);
    expect(set).toEqual([]);
  });

  it('opens only Site pages of this portal, and nothing for an Organization the person is not in', async () => {
    for (const elsewhere of ['https://attacker.invalid/app/sites/x', '//attacker.invalid/app/sites/x', '/app/settings/members', '/login'])
      expect((await visit(`organization_id=${OTHER}&next=${encodeURIComponent(elsewhere)}`)).response.headers.get('location'), elsewhere).toBe('/app');
    const refused = await visit(`organization_id=${STRANGER}&next=${next}`);
    expect(refused.response.headers.get('location')).toBe('/app');
    expect(refused.set).toEqual([]);
  });
});

describe('the dashboard', () => {
  it('shows the notice for a Site that is not available', async () => {
    const fs = await import('node:fs');
    const page = fs.readFileSync(new URL('../../pages/app/index.astro', import.meta.url), 'utf8');
    expect(page).toContain('Astro.url.searchParams.get(SITE_UNAVAILABLE_PARAM)');
    expect(page).toContain('data-site-unavailable');
    expect((await import('../../lib/access')).SITE_UNAVAILABLE_PARAM).toBe('site_unavailable');
  });
});
