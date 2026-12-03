// A site's Hosting Group is one of the owner organization's Hosting Groups.
// An administrator of an organization the site is shared with must not move
// it between them, through the portal or the API. The dev session (org
// `default`) is the share recipient here.

import { beforeEach, describe, expect, it } from 'vitest';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { Member, Organization, Site } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const OWNER = 'owner-org';
const RECIPIENT = 'default'; // dev session organization
const SITE = 'shared-site';
const cookies = { get: () => undefined } as never;
const MOVE = { hosting_group_id: 'group-two', previous_group_id: 'default' };

async function store() {
  return (await import('../../lib/datastore')).getStore();
}

async function seed() {
  const s = await store();
  await s.setDoc(paths.site(OWNER, SITE), { name: 'Shared', hosting_adapter: 'cloudflare', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await s.setDoc(paths.version(OWNER, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
  for (const org of [OWNER, RECIPIENT]) {
    await s.setDoc(paths.org(org), { name: org, slug: org, plan: 'free', created_at: new Date().toISOString() } satisfies Partial<Organization>);
  }
  await s.setDoc(`${paths.members(OWNER)}/owner-user`, { email: 'owner@owner.example', role: 'owner' } satisfies Partial<Member>);
  await s.setDoc(`${paths.members(RECIPIENT)}/dev-user`, { email: 'dev@typeroll.local', role: 'owner' } satisfies Partial<Member>);
  await s.setDoc(`${paths.org(OWNER)}/hosting_groups/group-two`, { name: 'Second', revision: 'r1', sites_domain: 'second.example', dns_mode: 'automatic' });
  const { writeShare } = await import('../../lib/shares');
  await writeShare({ id: 'share-1', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: RECIPIENT, permission: 'admin', created_at: Date.now(), created_by: 'owner-user' });
}

async function orgKey(org: string) {
  const { createApiKey } = await import('../../lib/api-keys');
  return (await createApiKey({ orgId: org, siteId: null, name: org, createdBy: `admin@${org}.example` })).token;
}

const portalRoute = () => import('../../pages/api/sites/[siteId]/publishing/hosting-group');
const apiRoute = () => import('../../pages/api/v1/sites/[siteId]/publishing/hosting-group');

async function put(route: () => Promise<{ PUT: APIRoute }>, token?: string, siteId = SITE): Promise<Response> {
  const handler = (await route()).PUT;
  const url = `http://localhost/api/sites/${siteId}/publishing/hosting-group`;
  // The portal route accepts only same-origin cookie requests.
  const origin = new URL(process.env.PORTAL_PUBLIC_URL || url).origin;
  return handler({
    request: new Request(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(MOVE),
    }),
    params: { siteId }, cookies, locals: {},
  } as never) as Promise<Response>;
}

const hostingGroupOf = async () => (await (await store()).getDoc<Site>(paths.site(OWNER, SITE)))?.hosting_group_id ?? 'default';

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await seed();
});

describe('Hosting Group assignment', () => {
  it('refuses an admin share recipient in the portal', async () => {
    const res = await put(portalRoute);
    expect(res.status).toBe(403);
    expect(await hostingGroupOf()).toBe('default');
  });

  it('lets an administrator of the owner organization move the site in the portal', async () => {
    const s = await store();
    await s.setDoc(paths.site(RECIPIENT, 'own-site'), { name: 'Own', hosting_adapter: 'cloudflare', created_at: new Date().toISOString() } satisfies Partial<Site>);
    await s.setDoc(paths.version(RECIPIENT, 'own-site', MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
    await s.setDoc(`${paths.org(RECIPIENT)}/hosting_groups/group-two`, { name: 'Second', revision: 'r1', sites_domain: 'second.example', dns_mode: 'automatic' });
    const res = await put(portalRoute, undefined, 'own-site');
    expect(res.status).toBe(200);
    expect((await s.getDoc<Site>(paths.site(RECIPIENT, 'own-site')))?.hosting_group_id).toBe('group-two');
  });

  it('refuses an admin share recipient organization key in the API', async () => {
    const res = await put(apiRoute, await orgKey(RECIPIENT));
    expect(res.status).toBe(403);
    expect(await hostingGroupOf()).toBe('default');
  });

  it('lets the owner organization move the site', async () => {
    const res = await put(apiRoute, await orgKey(OWNER));
    expect(res.status).toBe(200);
    expect(await hostingGroupOf()).toBe('group-two');
  });
});
