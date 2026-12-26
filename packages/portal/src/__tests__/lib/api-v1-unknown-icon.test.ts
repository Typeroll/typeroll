import { describe, it, expect } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
const ORG = 'orgone', SITE = 'mysite';
async function call(mod: any, method: string, url: string, params: Record<string, string>, token: string, body?: unknown) {
  const req = new Request(url, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  return (await mod)[method]({ request: req, params, url: new URL(url), cookies: { get: () => undefined }, locals: {} });
}
// An icon name the core set does not have shows nothing. Every write that
// can carry one says so, also for an icon in an item of a list.
describe('unknown_icon on page and block writes', () => {
  it('is reported when a page is created, a block is added and a block is updated', async () => {
    makeTmpFixtures(); await resetDatastore();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() });
    await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
    const { createApiKey } = await import('../../lib/api-keys');
    const { token } = await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin' });
    const base = `http://localhost/api/v1/sites/${SITE}`;
    const grid = { type: 'core/feature_grid', data: { cols: 3, items: [{ icon: 'wheat', heading: 'Bread', text: '<p>a</p>' }] } };
    const created = await call(import('../../pages/api/v1/sites/[siteId]/pages/index'), 'POST', `${base}/pages`, { siteId: SITE }, token, { title: 'Home', slug: 'home', status: 'draft', blocks: [grid] });
    const cj = await created.json();
    const icons = (warnings: Array<{ code: string; path: string }> | undefined) => (warnings ?? []).filter(item => item.code === 'unknown_icon').map(item => item.path);
    expect(created.status).toBe(201);
    expect(icons(cj.warnings)).toEqual(['blocks[0].data.items[0].icon']);
    const id = cj.page.id;
    const added = await call(import('../../pages/api/v1/sites/[siteId]/pages/[pageId]/blocks/index'), 'POST', `${base}/pages/${id}/blocks`, { siteId: SITE, pageId: id }, token, { block: grid });
    const aj = await added.json();
    expect(icons(aj.warnings)).toEqual([`${aj.block.id}.data.items[0].icon`]);
    const patched = await call(import('../../pages/api/v1/sites/[siteId]/pages/[pageId]/blocks/index'), 'PATCH', `${base}/pages/${id}/blocks`, { siteId: SITE, pageId: id }, token, { block_id: aj.block.id, data: { items: [{ icon: 'cookie', heading: 'x' }] } });
    expect(icons((await patched.json()).warnings)).toEqual([`${aj.block.id}.data.items[0].icon`]);
    // A name of the set, and an emoji, are left alone.
    const fine = await call(import('../../pages/api/v1/sites/[siteId]/pages/[pageId]/blocks/index'), 'PATCH', `${base}/pages/${id}/blocks`, { siteId: SITE, pageId: id }, token, { block_id: aj.block.id, data: { items: [{ icon: 'truck', heading: 'x' }, { icon: '🥐', heading: 'y' }] } });
    expect(icons((await fine.json()).warnings)).toEqual([]);
  });
});
