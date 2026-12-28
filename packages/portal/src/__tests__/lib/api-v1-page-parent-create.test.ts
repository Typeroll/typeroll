// `parent` outside a move: the page list gives it for every page, a page
// created under another page gets it, and creating and batch-writing refuse
// a malformed parent and a cycle. A parent that is not a page yet is stored
// with a warning, as imports create pages in any order; only PATCH refuses it.

import { beforeEach, describe, expect, it } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths, type Page, type Site, type SiteVersion } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { createApiKey } from '../../lib/api-keys';
import { createPage } from '../../lib/page-create';
import { GET as LIST, POST as CREATE } from '../../pages/api/v1/sites/[siteId]/pages/index';
import { GET as READ, PATCH } from '../../pages/api/v1/sites/[siteId]/pages/[pageId]';
import { POST as BATCH } from '../../pages/api/v1/sites/[siteId]/pages/batch-write';

const ORG = 'orgone';
const SITE = 'mysite';
let token = '';

async function call(handler: APIRoute, method: string, path: string, body?: unknown, pageId?: string) {
  const request = new Request(`http://localhost/api/v1/sites/${SITE}/${path}`, {
    method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await handler({ request, params: { siteId: SITE, ...(pageId ? { pageId } : {}) }, cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: response.status, body: await response.json() as Record<string, any> };
}
const create = (body: unknown) => call(CREATE, 'POST', 'pages', body);
const batch = (body: unknown) => call(BATCH, 'POST', 'pages/batch-write', body);
const saved = (id: string) => getStore().getDoc<Page>(paths.page(ORG, SITE, id, MAIN_VERSION_ID));
const seed = (id: string, doc: Record<string, unknown> = {}) => getStore().setDoc(paths.page(ORG, SITE, id, MAIN_VERSION_ID), {
  title: id, slug: id, content_mode: 'html', status: 'published', html_content: `<p>${id}</p>`, ...doc,
});

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false } satisfies Partial<SiteVersion>);
  ({ token } = await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin@example.com' }));
  // our-menu > lunch, and about beside them.
  await seed('our-menu');
  await seed('lunch', { parent: 'our-menu', path: '/our-menu/lunch' });
  await seed('about');
});

describe('the page list', () => {
  it('gives every page its parent, null at the top level, as the page itself does', async () => {
    const listed = await call(LIST, 'GET', 'pages');
    expect(listed.status).toBe(200);
    const parents = Object.fromEntries(listed.body.pages.map((page: { id: string; parent: unknown }) => [page.id, page.parent]));
    expect(parents).toEqual({ about: null, lunch: 'our-menu', 'our-menu': null });
    for (const page of listed.body.pages) {
      expect(page).toHaveProperty('parent');
      expect((await call(READ, 'GET', `pages/${page.id}`, undefined, page.id)).body.page.parent, page.id).toBe(page.parent);
    }
  });

  it('gives the saved parent: a move that is only drafted shows on the page and not in the list', async () => {
    expect((await call(PATCH, 'PATCH', 'pages/lunch', { parent: 'about' }, 'lunch')).status).toBe(200);
    const listed = (await call(LIST, 'GET', 'pages')).body.pages.find((page: { id: string }) => page.id === 'lunch');
    expect(listed).toMatchObject({ parent: 'our-menu', has_unsaved_changes: true });
    expect((await call(READ, 'GET', 'pages/lunch', undefined, 'lunch')).body.page.parent).toBe('about');
  });
});

describe('creating a page under another page', () => {
  it('stores the parent it is given', async () => {
    const made = await create({ title: 'Catering', path: '/our-menu/catering', parent: 'our-menu' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.page).toMatchObject({ parent: 'our-menu', url: '/our-menu/catering' });
    expect(made.body.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'parent_inferred' }));
    expect((await saved(made.body.page.id))?.parent).toBe('our-menu');
  });

  it('places a page whose path is directly below an existing page under that page, and says so', async () => {
    const made = await create({ title: 'Catering', path: '/our-menu/catering' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.page).toMatchObject({ parent: 'our-menu', url: '/our-menu/catering' });
    expect(made.body.warnings).toContainEqual(expect.objectContaining({ code: 'parent_inferred', parent: 'our-menu', parent_path: '/our-menu' }));
    expect((await saved(made.body.page.id))?.parent).toBe('our-menu');
    // The page directly above, not one further up.
    const deeper = await create({ title: 'Soup', path: '/our-menu/lunch/soup' });
    expect(deeper.body.page.parent).toBe('lunch');
  });

  it('keeps a page at the top level when asked to, or when no page has the address above', async () => {
    const top = await create({ title: 'Catering', path: '/our-menu/catering', parent: null });
    expect(top.status, JSON.stringify(top.body)).toBe(201);
    expect(top.body.page.parent).toBeNull();
    expect((await saved(top.body.page.id))?.parent ?? null).toBeNull();
    const loose = await create({ title: 'Summer', path: '/offers/summer' });
    expect(loose.body.page.parent).toBeNull();
    expect(loose.body.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'parent_inferred' }));
    // A page without a nested path is never placed.
    expect((await create({ title: 'Contact' })).body.page.parent).toBeNull();
  });

  it('refuses a parent that is not a page id, and creates nothing', async () => {
    for (const parent of [7, true, ['our-menu'], { id: 'our-menu' }]) {
      expect(await create({ title: 'Catering', parent }), JSON.stringify(parent)).toMatchObject({ status: 400, body: { code: 'invalid_parent' } });
    }
    expect((await call(LIST, 'GET', 'pages')).body.pages).toHaveLength(3);
  });

  it('stores a parent that is not a page yet, as before, and says so with a warning', async () => {
    const child = await create({ title: 'Catering', path: '/events/catering', parent: 'events' });
    expect(child.status, JSON.stringify(child.body)).toBe(201);
    expect(child.body.page.parent).toBe('events');
    expect(child.body.warnings).toContainEqual(expect.objectContaining({ code: 'parent_not_found', parent: 'events' }));
    expect((await saved(child.body.page.id))?.parent).toBe('events');
    // The parent arrives later, in whatever order an import creates pages; an existing parent gives no warning.
    expect((await create({ title: 'Events', id: 'events' })).status).toBe(201);
    const next = await create({ title: 'Weddings', parent: 'events' });
    expect(next.body.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'parent_not_found' }));
  });

  it('refuses a new page as its own parent, by a chosen id and by the id its address gives it', async () => {
    expect(await create({ title: 'Catering', id: 'catering', parent: 'catering' })).toMatchObject({ status: 409, body: { code: 'parent_cycle' } });
    expect(await create({ title: 'Catering', parent: 'catering' })).toMatchObject({ status: 409, body: { code: 'parent_cycle' } });
    expect(await saved('catering')).toBeNull();
  });

  it('refuses to create a page on a site whose structure is locked for the writer, whatever parent it names', async () => {
    await getStore().setDoc(paths.settings(ORG, SITE), { handover: { lock_structure: true } });
    const ctx = { orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID };
    await expect(createPage({ ...ctx, canDesign: false } as never, { title: 'Catering', parent: 'our-menu' }, 'agent', 'test')).rejects.toMatchObject({ status: 403, code: 'structure_locked' });
  });

  it('keeps the parent of copied content without checking it', async () => {
    const ctx = { orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID };
    const copy = await createPage(ctx as never, { title: 'Copy', path: '/our-menu/copy', parent: 'comes-later' }, 'agent', 'test', {});
    expect(copy.page.parent).toBe('comes-later');
    const loose = await createPage(ctx as never, { title: 'Copy two', path: '/our-menu/copy-two' }, 'agent', 'test', {});
    expect(loose.page.parent ?? null).toBeNull();
  });
});

describe('batch-write with parent', () => {
  it('moves pages, refuses a cycle, and each entry answers for itself', async () => {
    const answer = await batch([
      { page_id: 'about', patch: { parent: 'our-menu' }, save: true },
      { page_id: 'our-menu', patch: { parent: 'lunch', title: 'Changed' }, save: true },
    ]);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const [moved, cycle] = answer.body.results;
    expect(moved).toMatchObject({ page_id: 'about', ok: true, saved: true });
    expect(moved.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'parent_not_found' }));
    expect(cycle).toMatchObject({ page_id: 'our-menu', ok: false, code: 'parent_cycle' });
    expect((await saved('about'))?.parent).toBe('our-menu');
    // A refused entry writes none of its fields.
    expect(await saved('our-menu')).toMatchObject({ title: 'our-menu' });
    expect((await saved('our-menu'))?.parent ?? null).toBeNull();
  });

  it('stores a parent that is not a page of the Site, as before, with a warning on that entry', async () => {
    const answer = await batch([
      { page_id: 'lunch', patch: { parent: 'nowhere' }, save: true },
      { page_id: 'about', patch: { title: 'About us' }, save: true },
    ]);
    expect(answer.body.results[0]).toMatchObject({ page_id: 'lunch', ok: true, saved: true });
    expect(answer.body.results[0].warnings).toContainEqual(expect.objectContaining({ code: 'parent_not_found', parent: 'nowhere' }));
    expect(answer.body.results[1].warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'parent_not_found' }));
    expect((await saved('lunch'))?.parent).toBe('nowhere');
    // PATCH keeps its strict answer for the same parent.
    expect(await call(PATCH, 'PATCH', 'pages/about', { parent: 'nowhere' }, 'about')).toMatchObject({ status: 400, body: { code: 'parent_not_found' } });
  });

  it('takes a parent from anywhere in the same batch, whatever the order', async () => {
    const answer = await batch([
      { page_id: 'lunch', patch: { parent: 'about' }, save: true },
      { page_id: 'about', patch: { parent: 'our-menu' }, save: true },
    ]);
    for (const row of answer.body.results) {
      expect(row).toMatchObject({ ok: true, saved: true });
      expect(row.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'parent_not_found' }));
    }
    expect((await saved('lunch'))?.parent).toBe('about');
    expect((await saved('about'))?.parent).toBe('our-menu');
  });

  it('refuses a parent that is not a page id, and moves to the top level with null', async () => {
    const answer = await batch([
      { page_id: 'about', patch: { parent: 7 } },
      { page_id: 'lunch', patch: { parent: null }, save: true },
    ]);
    expect(answer.body.results[0]).toMatchObject({ ok: false, code: 'invalid_parent' });
    expect(answer.body.results[1]).toMatchObject({ ok: true, saved: true });
    expect((await saved('lunch'))?.parent ?? null).toBeNull();
  });

  it('never lets two entries of one batch move a page below each other', async () => {
    const answer = await batch([
      { page_id: 'about', patch: { parent: 'our-menu' }, save: true },
      { page_id: 'our-menu', patch: { parent: 'about' }, save: true },
    ]);
    const ok = answer.body.results.filter((row: { ok: boolean }) => row.ok);
    expect(ok).toHaveLength(1);
    expect(answer.body.results.find((row: { ok: boolean }) => !row.ok)).toMatchObject({ code: 'parent_cycle' });
  });
});
