// Demo sites: an ordinary site with one marker (Site.kind = "demo") that is
// created from the same bootstrap, listed apart until it is promoted, and
// promoted with the same permission as archiving. These pin the marker at
// every door: creation (session, REST), listing (REST filter, dashboard page)
// and promotion (session, REST), plus what promotion must leave alone.

import { describe, it, expect, beforeEach } from 'vitest';
import type { APIRoute } from 'astro';
import { paths, siteKind } from '@typeroll/shared';
import type { Page, Site, SiteShare } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'agencyorg';
const OTHER_ORG = 'customerorg';
const DEV_ORG = 'default'; // the development session's organization

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
});

async function store() {
  return (await import('../../lib/datastore')).getStore();
}

async function makeKey(orgId: string, siteId: string | null): Promise<string> {
  const { createApiKey } = await import('../../lib/api-keys');
  return (await createApiKey({ orgId, siteId, name: 'test', createdBy: 'admin@example.com' })).token;
}

async function call(route: string, method: 'GET' | 'POST' | 'PATCH', token: string, options: { path?: string; params?: Record<string, string>; body?: unknown } = {}) {
  const mod = await import(/* @vite-ignore */ route) as Record<string, APIRoute>;
  const request = new Request(`https://api.example${options.path ?? '/api/v1/sites'}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const res = await mod[method]!({ request, params: options.params ?? {}, cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, any> };
}

const SITES_ROUTE = '../../pages/api/v1/sites/index';
const SITE_ROUTE = '../../pages/api/v1/sites/[siteId]/index';
const PROMOTE_ROUTE = '../../pages/api/v1/sites/[siteId]/promote';

describe('creating a demo site', () => {
  it('stores the marker and seeds the same published home page, header, footer and menus as any new site', async () => {
    const { createSite } = await import('../../lib/site-create');
    const { siteId, site } = await createSite({ orgId: ORG, name: 'Acme Bakery demo', kind: 'demo' });
    expect(site.kind).toBe('demo');
    const s = await store();
    expect((await s.getDoc<Site>(paths.site(ORG, siteId)))?.kind).toBe('demo');
    expect(await s.getDoc<Page>(`${paths.pages(ORG, siteId)}/home`)).toMatchObject({ path: '/', status: 'published' });
    for (const kind of ['header', 'footer']) expect(await s.getDoc(paths.partial(ORG, siteId, kind))).toMatchObject({ status: 'published' });
    expect((await s.listDocs(paths.menus(ORG, siteId))).map(menu => menu.id).sort()).toEqual(['footer', 'primary']);
  });

  it('leaves an ordinary site without a stored kind, as every existing site is', async () => {
    const { createSite } = await import('../../lib/site-create');
    const { siteId } = await createSite({ orgId: ORG, name: 'Ordinary' });
    const doc = await (await store()).getDoc<Site>(paths.site(ORG, siteId));
    expect(doc && 'kind' in doc).toBe(false);
  });

  it('parses the requested kind', async () => {
    const { parseNewSiteKind } = await import('../../lib/site-create-input');
    expect(parseNewSiteKind(undefined)).toEqual({});
    expect(parseNewSiteKind(null)).toEqual({});
    expect(parseNewSiteKind('')).toEqual({});
    expect(parseNewSiteKind('site')).toEqual({});
    expect(parseNewSiteKind('demo')).toEqual({ kind: 'demo' });
    expect(parseNewSiteKind('Demo').error).toContain('kind must be');
    expect(parseNewSiteKind(true).error).toContain('kind must be');
  });

  it('POST /api/v1/sites accepts kind "demo" and reports the kind of every new site', async () => {
    const token = await makeKey(ORG, null);
    const demo = await call(SITES_ROUTE, 'POST', token, { body: { name: 'Pitch', kind: 'demo' } });
    expect(demo.status).toBe(201);
    expect(demo.json.site.kind).toBe('demo');
    expect((await (await store()).getDoc<Site>(paths.site(ORG, demo.json.id)))?.kind).toBe('demo');

    const ordinary = await call(SITES_ROUTE, 'POST', token, { body: { name: 'Real', kind: 'site' } });
    expect(ordinary.status).toBe(201);
    expect(ordinary.json.site.kind).toBe('site');

    const refused = await call(SITES_ROUTE, 'POST', token, { body: { name: 'Nope', kind: 'prototype' } });
    expect(refused.status).toBe(400);
    expect(refused.json.code).toBe('invalid_kind');
  });

  it('the portal form creates a demo site and opens it', async () => {
    const { POST } = await import('../../pages/api/sites/create');
    const form = new FormData();
    form.set('name', 'Form demo');
    form.set('kind', 'demo');
    const request = new Request('http://127.0.0.1:4321/api/sites/create', { method: 'POST', body: form });
    const redirect = (path: string) => new Response(null, { status: 302, headers: { Location: path } });
    const res = await POST({ request, cookies: { get: () => undefined }, redirect } as never) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/app/sites/form-demo');
    expect((await (await store()).getDoc<Site>(paths.site(DEV_ORG, 'form-demo')))?.kind).toBe('demo');
  });
});

describe('listing demo sites', () => {
  async function seed() {
    const s = await store();
    await s.setDoc(paths.site(ORG, 'real'), { name: 'Real', created_at: '2026-01-01T00:00:00Z' });
    await s.setDoc(paths.site(ORG, 'pitch'), { name: 'Pitch', kind: 'demo', created_at: '2026-02-01T00:00:00Z' });
    await s.setDoc(paths.site(ORG, 'promoted'), { name: 'Promoted', kind: null, created_at: '2026-03-01T00:00:00Z' });
    await s.setDoc(paths.site(OTHER_ORG, 'shared-demo'), { name: 'Shared demo', kind: 'demo', created_at: '2026-01-01T00:00:00Z' });
    const { writeShare } = await import('../../lib/shares');
    await writeShare({ id: 'share-1', site_id: 'shared-demo', owner_org_id: OTHER_ORG, shared_with_org_id: ORG, permission: 'admin', created_at: Date.now(), created_by: 'owner@customer.example' } satisfies SiteShare);
  }

  it('GET /api/v1/sites lists every site with its kind by default, so existing callers see no change', async () => {
    await seed();
    const { status, json } = await call(SITES_ROUTE, 'GET', await makeKey(ORG, null));
    expect(status).toBe(200);
    expect(Object.fromEntries(json.sites.map((site: { id: string; kind: string }) => [site.id, site.kind]))).toEqual({
      real: 'site', pitch: 'demo', promoted: 'site', 'shared-demo': 'demo',
    });
  });

  it('filters by kind, including shared-in sites, and refuses an unknown kind', async () => {
    await seed();
    const token = await makeKey(ORG, null);
    const demos = await call(SITES_ROUTE, 'GET', token, { path: '/api/v1/sites?kind=demo' });
    expect(demos.json.sites.map((site: { id: string }) => site.id).sort()).toEqual(['pitch', 'shared-demo']);
    const sites = await call(SITES_ROUTE, 'GET', token, { path: '/api/v1/sites?kind=site' });
    expect(sites.json.sites.map((site: { id: string }) => site.id).sort()).toEqual(['promoted', 'real']);
    const refused = await call(SITES_ROUTE, 'GET', token, { path: '/api/v1/sites?kind=demos' });
    expect(refused.status).toBe(400);
    expect(refused.json.code).toBe('invalid_kind');
  });

  it('GET /api/v1/sites/{siteId} reports the kind, and PATCH cannot change it', async () => {
    await seed();
    const token = await makeKey(ORG, null);
    const read = await call(SITE_ROUTE, 'GET', token, { path: '/api/v1/sites/pitch', params: { siteId: 'pitch' } });
    expect(read.json.kind).toBe('demo');
    const patched = await call(SITE_ROUTE, 'PATCH', token, { path: '/api/v1/sites/pitch', params: { siteId: 'pitch' }, body: { kind: null, name: 'Renamed' } });
    expect(patched.status).toBe(400);
    expect(patched.json.code).toBe('kind_not_writable');
    expect((await (await store()).getDoc<Site>(paths.site(ORG, 'pitch')))).toMatchObject({ name: 'Pitch', kind: 'demo' });
  });

  it('pages the dashboard demo list newest first, with a name search and the archived switch', async () => {
    const { demoSitesPage, splitSitesByKind, demoSitesUrl, dashboardView } = await import('../../lib/site-list');
    const archived = { status: 'archived' as const, archived_at: '2026-05-01T00:00:00Z', archived_by: 'u1' };
    const all = [
      { id: 'real', name: 'Real', created_at: '2026-01-05' },
      ...Array.from({ length: 30 }, (_, i) => ({ id: `demo-${i}`, name: i % 2 ? `Bakery ${i}` : `Florist ${i}`, kind: 'demo' as const, created_at: `2026-01-${String(i + 1).padStart(2, '0')}` })),
      { id: 'old-demo', name: 'Bakery old', kind: 'demo' as const, created_at: '2025-12-01', lifecycle: archived },
    ];
    expect(splitSitesByKind(all).sites.map(site => site.id)).toEqual(['real']);
    expect(splitSitesByKind(all).demos).toHaveLength(31);

    const first = demoSitesPage(all, {});
    expect(first).toMatchObject({ total: 30, matching: 30, archived: 1, page: 1, pages: 2, query: '' });
    expect(first.items).toHaveLength(24);
    expect(first.items[0]!.id).toBe('demo-29');
    expect(demoSitesPage(all, { page: '2' }).items.map(site => site.id)).toEqual(['demo-5', 'demo-4', 'demo-3', 'demo-2', 'demo-1', 'demo-0']);
    // A stale page number lands on the nearest page.
    expect(demoSitesPage(all, { page: '9' }).page).toBe(2);
    expect(demoSitesPage(all, { page: 'x' }).page).toBe(1);

    const bakeries = demoSitesPage(all, { query: '  BAKERY ' });
    expect(bakeries).toMatchObject({ matching: 15, total: 30, pages: 1, query: 'BAKERY' });
    expect(bakeries.items.every(site => site.name.startsWith('Bakery'))).toBe(true);
    expect(demoSitesPage(all, { query: 'bakery', showArchived: true }).items.map(site => site.id)).toContain('old-demo');
    expect(demoSitesPage(all, { query: 'demo-7' }).items.map(site => site.id)).toEqual(['demo-7']);

    expect(dashboardView('demos')).toBe('demos');
    expect(dashboardView(null)).toBe('sites');
    expect(dashboardView('other')).toBe('sites');
    expect(demoSitesUrl({})).toBe('/app?view=demos');
    expect(demoSitesUrl({ query: 'a b', showArchived: true, page: 2 })).toBe('/app?view=demos&q=a+b&archived=1&page=2');
  });
});

describe('the dashboard demo list', () => {
  it('takes demos shared in from another organization, marked with their share, and leaves ordinary shared sites on the main list', async () => {
    const { dashboardDemoEntries, demoSitesPage } = await import('../../lib/site-list');
    const share = { id: 'share-1', site_id: 'pitch', owner_org_id: OTHER_ORG, shared_with_org_id: ORG, permission: 'write' as const, created_at: 1, created_by: 'owner@customer.example' };
    const entries = dashboardDemoEntries(ORG, [
      { id: 'real', name: 'Real', created_at: '2026-01-01' },
      { id: 'pitch', name: 'Own pitch', kind: 'demo', created_at: '2026-02-01' },
    ] as never, [
      { site: { id: 'pitch', name: 'Their pitch', kind: 'demo', created_at: '2026-03-01' } as never, share },
      { site: { id: 'client', name: 'Client site', created_at: '2026-03-01' } as never, share: { ...share, id: 'share-2', site_id: 'client' } },
    ]);
    // The same id in two organizations stays two entries, told apart by owner.
    expect(entries.map(entry => [entry.owner, entry.id, entry.share?.permission ?? null])).toEqual([
      [ORG, 'pitch', null],
      [OTHER_ORG, 'pitch', 'write'],
    ]);
    expect(demoSitesPage(entries, {}).items.map(entry => `${entry.owner}/${entry.name}`)).toEqual([`${OTHER_ORG}/Their pitch`, `${ORG}/Own pitch`]);
  });
});

describe('promoting a demo site', () => {
  async function seedDemo(extra: Record<string, unknown> = {}, orgId = ORG) {
    await (await store()).setDoc(paths.site(orgId, 'pitch'), { name: 'Pitch', kind: 'demo', domain: 'pitch.example', domain_status: 'live', created_at: '2026-02-01T00:00:00Z', ...extra });
  }

  it('makes it an ordinary site, changes nothing else, and is idempotent', async () => {
    await seedDemo();
    const token = await makeKey(ORG, null);
    const first = await call(PROMOTE_ROUTE, 'POST', token, { path: '/api/v1/sites/pitch/promote', params: { siteId: 'pitch' } });
    expect(first).toEqual({ status: 200, json: { site: 'pitch', kind: 'site', promoted: true } });
    const doc = await (await store()).getDoc<Site>(paths.site(ORG, 'pitch'));
    expect(siteKind(doc)).toBe('site');
    expect(doc).toMatchObject({ name: 'Pitch', domain: 'pitch.example', domain_status: 'live', created_at: '2026-02-01T00:00:00Z' });

    const again = await call(PROMOTE_ROUTE, 'POST', token, { path: '/api/v1/sites/pitch/promote', params: { siteId: 'pitch' } });
    expect(again).toEqual({ status: 200, json: { site: 'pitch', kind: 'site', promoted: false } });
    const listed = await call(SITES_ROUTE, 'GET', token, { path: '/api/v1/sites?kind=demo' });
    expect(listed.json.sites).toEqual([]);
  });

  it('works with a site-scoped key of the owner organization', async () => {
    await seedDemo();
    const res = await call(PROMOTE_ROUTE, 'POST', await makeKey(ORG, 'pitch'), { path: '/api/v1/sites/pitch/promote', params: { siteId: 'pitch' } });
    expect(res.json.promoted).toBe(true);
  });

  it('refuses an archived demo until it is restored', async () => {
    await seedDemo({ lifecycle: { status: 'archived', archived_at: '2026-05-01T00:00:00Z', archived_by: 'u1' } });
    const res = await call(PROMOTE_ROUTE, 'POST', await makeKey(ORG, null), { path: '/api/v1/sites/pitch/promote', params: { siteId: 'pitch' } });
    expect(res.status).toBe(409);
    expect((await (await store()).getDoc<Site>(paths.site(ORG, 'pitch')))?.kind).toBe('demo');
    const { promoteDemoSite } = await import('../../lib/site-promotion');
    const site = { ...(await (await store()).getDoc<Site>(paths.site(ORG, 'pitch')))!, id: 'pitch' };
    expect(await promoteDemoSite({ ownerOrgId: ORG, site })).toMatchObject({ status: 409, body: { code: 'site_archived' } });
  });

  it('refuses a key that reaches the demo through a share, however privileged, like archiving', async () => {
    await seedDemo({}, OTHER_ORG);
    const { writeShare } = await import('../../lib/shares');
    await writeShare({ id: 'share-1', site_id: 'pitch', owner_org_id: OTHER_ORG, shared_with_org_id: ORG, permission: 'admin', created_at: Date.now(), created_by: 'owner@customer.example' } satisfies SiteShare);
    const res = await call(PROMOTE_ROUTE, 'POST', await makeKey(ORG, null), { path: '/api/v1/sites/pitch/promote', params: { siteId: 'pitch' } });
    expect(res.status).toBe(403);
    expect((await (await store()).getDoc<Site>(paths.site(OTHER_ORG, 'pitch')))?.kind).toBe('demo');
  });

  it('the portal route promotes from the overview script, and a plain form post returns to the overview', async () => {
    const { POST } = await import('../../pages/api/sites/[siteId]/promote');
    const post = (init: RequestInit) => POST({
      request: new Request('http://localhost/api/sites/pitch/promote', { method: 'POST', ...init }),
      params: { siteId: 'pitch' }, cookies: { get: () => undefined }, locals: {},
    } as never) as Promise<Response>;

    await seedDemo({}, DEV_ORG);
    const page = await post({ body: new FormData() });
    expect(page.status).toBe(303);
    expect(page.headers.get('location')).toBe('/app/sites/pitch?promoted=1');
    expect(siteKind(await (await store()).getDoc<Site>(paths.site(DEV_ORG, 'pitch')))).toBe('site');

    await seedDemo({}, DEV_ORG);
    const json = await post({ headers: { 'content-type': 'application/json', accept: 'application/json' }, body: '{}' });
    expect(await json.json()).toEqual({ site: 'pitch', kind: 'site', promoted: true });
  });

  it('explains a refusal in the overview', async () => {
    const { promotionFailureMessage, promotedOverviewUrl } = await import('../../lib/site-promotion-form');
    expect(promotionFailureMessage(403, {})).toContain('administrator');
    expect(promotionFailureMessage(409, { error: 'This site is archived.' })).toBe('The site could not be made a website: This site is archived.');
    expect(promotionFailureMessage(0, null)).toContain('network error');
    expect(promotedOverviewUrl('a b')).toBe('/app/sites/a%20b?promoted=1');
  });
});
