// The portal's own taxonomy routes (/api/sites/{siteId}/taxonomies/...): the
// same service as the public API, for signed-in members; changes need write
// access. requireSiteAccess is stubbed so the tests can vary the permission.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import type { Site, SiteVersion } from '@typeroll/shared';

const ORG = 'orgone';
const SITE = 'mysite';
const access = { permission: 'admin' as 'read' | 'write' | 'admin' };

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.resetModules();
  access.permission = 'admin';
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false } satisfies Partial<SiteVersion>);
  await getStore().setDoc(paths.contentType(ORG, SITE, 'news'), { name: 'news', label_singular: 'Article', label_plural: 'Articles', route_template: '/news/{slug}', created_at: '',
    fields: [{ name: 'category', label: 'Category', type: 'select', options: ['Sport'] }] });
  vi.doMock('../../lib/access', async () => {
    const actual = await vi.importActual<typeof import('../../lib/access')>('../../lib/access');
    return {
      ...actual,
      requireSiteAccess: vi.fn(async (_c: unknown, siteId: string | undefined) => siteId !== SITE
        ? { ok: false as const, response: actual.json({ error: 'Not found' }, 404) }
        : { ok: true as const, value: { session: { orgId: ORG, userId: 'u1' }, site: { id: SITE, name: 'My Site', hosting_adapter: 'cloudflare', status: 'live', created_at: '' },
          versionId: MAIN_VERSION_ID, owner_org_id: ORG, permission: access.permission } }),
    };
  });
});

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
async function call(module: () => Promise<Partial<Record<Method, APIRoute>>>, method: Method, params: Record<string, string>, body?: unknown, query = ''): Promise<Response> {
  const handler = (await module())[method];
  if (!handler) throw new Error(`No ${method} handler`);
  const request = new Request(`http://localhost/api/sites/${SITE}/taxonomies${query}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return handler({ request, params: { siteId: SITE, ...params }, cookies: { get: () => undefined } as never, locals: {} as never } as never) as Promise<Response>;
}
const list = () => import('../../pages/api/sites/[siteId]/taxonomies/index');
const one = () => import('../../pages/api/sites/[siteId]/taxonomies/[taxonomyId]/index');
const field = () => import('../../pages/api/sites/[siteId]/taxonomies/[taxonomyId]/fields/[contentType]/[field]');
const terms = () => import('../../pages/api/sites/[siteId]/taxonomies/[taxonomyId]/terms/index');

describe('portal taxonomy routes', () => {
  it('create, link, read and list through the same service as the API', async () => {
    const created = await call(list, 'POST', {}, { label: 'Topics', archive_path: '/topics/{term}/' });
    expect(created.status).toBe(201);
    expect((await call(terms, 'POST', { taxonomyId: 'topics' }, { label: 'Sport' })).status).toBe(201);
    const linked = await call(field, 'PUT', { taxonomyId: 'topics', contentType: 'news', field: 'category' }, {});
    expect(await linked.json()).toMatchObject({ matches: [{ value: 'Sport', term_id: 'sport', by: 'label' }], unmatched_values: [] });
    const read = await (await call(one, 'GET', { taxonomyId: 'topics' })).json();
    expect(read.taxonomy).toMatchObject({ id: 'topics', label: 'Topics', fields: [{ content_type: 'news', field: 'category' }], terms: [{ id: 'sport', usage: 0 }] });
    expect((await (await call(list, 'GET', {}, undefined, '?content_type=news')).json()).taxonomies.map((entry: { id: string }) => entry.id)).toEqual(['topics']);
  });
  it('needs write access for changes, not for reads', async () => {
    access.permission = 'read';
    expect((await call(list, 'GET', {})).status).toBe(200);
    expect((await call(list, 'POST', {}, { label: 'Topics' })).status).toBe(403);
  });
});
