// PATCH /api/v1/sites/{siteId}/pages/{pageId} with `parent`: moving a page in
// the site tree. The parent is breadcrumb ancestry, not part of the address,
// so a move changes no URL and makes no redirect. It is drafted and saved like
// other content, and refused for a parent that does not exist, a cycle and a
// site whose structure is locked.

import { beforeEach, describe, expect, it } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths, type Page, type Site, type SiteVersion } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { createApiKey } from '../../lib/api-keys';
import { movedPageParent } from '../../lib/page-parent';
import { GET, PATCH, PUT } from '../../pages/api/v1/sites/[siteId]/pages/[pageId]';

const ORG = 'orgone';
const SITE = 'mysite';
const ctx = { orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID };
let token = '';

async function call(handler: APIRoute, method: string, pageId: string, body?: unknown) {
  const request = new Request(`http://localhost/api/v1/sites/${SITE}/pages/${pageId}`, {
    method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await handler({ request, params: { siteId: SITE, pageId }, cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: response.status, body: await response.json() as Record<string, any> };
}
const patch = (pageId: string, body: unknown) => call(PATCH, 'PATCH', pageId, body);
const saved = (id: string) => getStore().getDoc<Page>(paths.page(ORG, SITE, id, MAIN_VERSION_ID));
const seed = (id: string, doc: Record<string, unknown> = {}) => getStore().setDoc(paths.page(ORG, SITE, id, MAIN_VERSION_ID), {
  title: id, slug: id, content_mode: 'html', status: 'published', html_content: `<p>${id}</p>`, ...doc,
});
const redirects = () => getStore().listDocs(paths.redirects(ORG, SITE, MAIN_VERSION_ID));

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false } satisfies Partial<SiteVersion>);
  ({ token } = await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin@example.com' }));
  // services > moving > piano, and guides beside them.
  await seed('services');
  await seed('moving', { parent: 'services' });
  await seed('piano', { parent: 'moving' });
  await seed('guides');
});

describe('moving a page with PATCH parent', () => {
  it('drafts the move, saves it with save: true, and changes no address', async () => {
    const drafted = await patch('piano', { parent: 'guides' });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(200);
    expect(drafted.body).toMatchObject({ saved: false, staged_fields: ['parent'], page: { id: 'piano', parent: 'guides', url: '/piano', has_unsaved_changes: true } });
    // A draft: the saved page, which a publication reads, is where it was.
    expect((await saved('piano'))?.parent).toBe('moving');
    expect((await call(GET, 'GET', 'piano')).body.page.parent).toBe('guides');

    const done = await patch('piano', { parent: 'guides', save: true });
    expect(done.body).toMatchObject({ saved: true, auto_redirects: [], page: { parent: 'guides', url: '/piano', has_unsaved_changes: false } });
    expect((await saved('piano'))).toMatchObject({ parent: 'guides', slug: 'piano', status: 'published' });
    expect(await redirects()).toEqual([]);
  });

  it('moves a page with its descendants, which keep their own parent and address', async () => {
    expect((await patch('moving', { parent: 'guides', save: true })).status).toBe(200);
    expect((await saved('moving'))?.parent).toBe('guides');
    expect(await saved('piano')).toMatchObject({ parent: 'moving', slug: 'piano' });
  });

  it('moves to the top level with null, together with other fields', async () => {
    const moved = await patch('piano', { parent: null, title: 'Piano moving', save: true });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.page).toMatchObject({ parent: null, title: 'Piano moving' });
    expect((await saved('piano'))?.parent ?? null).toBeNull();
    expect((await saved('piano'))?.title).toBe('Piano moving');
    // An empty string means the same.
    expect((await patch('moving', { parent: '', save: true })).body.page.parent).toBeNull();
  });

  it('refuses a parent that is not a page of this version, and writes nothing', async () => {
    const refused = await patch('piano', { parent: 'nowhere', title: 'Changed', save: true });
    expect(refused).toMatchObject({ status: 400, body: { code: 'parent_not_found', details: { parent: 'nowhere' } } });
    for (const parent of [7, true, ['guides'], { id: 'guides' }]) {
      expect(await patch('piano', { parent }), JSON.stringify(parent)).toMatchObject({ status: 400, body: { code: 'invalid_parent' } });
    }
    expect(await saved('piano')).toMatchObject({ parent: 'moving', title: 'piano' });
    expect((await call(GET, 'GET', 'piano')).body.page).toMatchObject({ parent: 'moving', has_unsaved_changes: false });
  });

  it('refuses a cycle: the page itself, a child, and a page further below', async () => {
    expect(await patch('services', { parent: 'services' })).toMatchObject({ status: 409, body: { code: 'parent_cycle' } });
    expect(await patch('services', { parent: 'moving' })).toMatchObject({ status: 409, body: { code: 'parent_cycle', details: { page_id: 'services', parent: 'moving' } } });
    expect(await patch('services', { parent: 'piano', save: true })).toMatchObject({ status: 409, body: { code: 'parent_cycle' } });
    expect((await saved('services'))?.parent ?? null).toBeNull();
    // A move that is only drafted counts: guides is drafted under piano, so piano's ancestors cannot go under guides.
    expect((await patch('guides', { parent: 'piano' })).status).toBe(200);
    expect(await patch('moving', { parent: 'guides' })).toMatchObject({ status: 409, body: { code: 'parent_cycle' } });
    // Once the page below has moved away, the move is allowed.
    expect((await patch('guides', { parent: null })).status).toBe(200);
    expect((await patch('moving', { parent: 'guides', save: true })).status).toBe(200);
  });

  it('ends on a loop that was already among the ancestors, and accepts the current parent again', async () => {
    await seed('a', { parent: 'b' });
    await seed('b', { parent: 'a' });
    expect((await patch('piano', { parent: 'a', save: true })).status).toBe(200);
    expect((await patch('piano', { parent: 'a', save: true })).status).toBe(200);
  });

  it('refuses the move on a site whose structure is locked for the writer, and allows it for a designer', async () => {
    await getStore().setDoc(paths.settings(ORG, SITE), { handover: { lock_structure: true } });
    await expect(movedPageParent({ ...ctx, canDesign: false } as never, 'piano', 'guides')).rejects.toMatchObject({ status: 403, code: 'structure_locked' });
    // Naming the parent it already has is no change.
    expect(await movedPageParent({ ...ctx, canDesign: false } as never, 'piano', 'moving')).toBe('moving');
    expect(await movedPageParent({ ...ctx, canDesign: true } as never, 'piano', 'guides')).toBe('guides');
  });

  it('answers 404 for a page that does not exist', async () => {
    expect((await patch('missing', { parent: 'guides' })).status).toBe(404);
  });

  it('PUT keeps the place in the tree unless it names a parent', async () => {
    const kept = await call(PUT, 'PUT', 'piano', { title: 'Piano', html_content: '<p>piano</p>', save: true });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect((await saved('piano'))?.parent).toBe('moving');
    const moved = await call(PUT, 'PUT', 'piano', { title: 'Piano', html_content: '<p>piano</p>', parent: 'guides', save: true });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await saved('piano'))?.parent).toBe('guides');
    expect(await call(PUT, 'PUT', 'piano', { title: 'Piano', parent: 'piano' })).toMatchObject({ status: 409, body: { code: 'parent_cycle' } });
  });
});
