// Before deleting a library file: where it is used, and showing another file in its place.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import type { Media } from '@typeroll/shared';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'orgone';
const SITE = 'mysite';
let permission = 'admin';

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.resetModules();
  permission = 'admin';
  vi.doMock('../../lib/access', async () => {
    const actual = await vi.importActual<typeof import('../../lib/access')>('../../lib/access');
    return {
      ...actual,
      requireSiteAccess: vi.fn(async (_cookies: unknown, siteId: string | undefined) => siteId === SITE
        ? { ok: true as const, value: { session: { orgId: ORG, userId: 'u1' }, site: { id: SITE }, owner_org_id: ORG, permission } }
        : { ok: false as const, response: actual.json({ error: 'Not found' }, 404) }),
    };
  });
});

const sha = 'a'.repeat(64);
async function seed() {
  const { getStore } = await import('../../lib/datastore');
  const store = getStore();
  const media = (id: string, extra: Partial<Media> = {}) => store.setDoc(`${paths.media(ORG, SITE)}/${id}`, {
    filename: `${id}.jpg`, mime_type: 'image/jpeg', cdn_url: `/api/sites/${SITE}/media/${id}/content`, sha256: sha, storage: { state: 'ready', key: id }, created_at: '2026-01-01T00:00:00Z', ...extra });
  await media('hallphoto01');
  await media('newphoto002');
  await media('oldphoto003', { replacement_media_id: 'newphoto002' });
  await store.setDoc(`${paths.pages(ORG, SITE)}/home`, { title: 'Home', blocks: [{ type: 'image', image: `/api/sites/${SITE}/media/hallphoto01/content` }] });
  await store.setDoc(`${paths.pages(ORG, SITE)}/about`, { title: 'About', blocks: [] });
  return store;
}
const call = async (file: string, method: 'GET' | 'POST', id: string, body?: unknown) => {
  const route = (await import(`../../pages/api/sites/[siteId]/media/[mediaId]/${file}`))[method] as APIRoute;
  const response = await route({ request: new Request(`http://localhost/x`, body ? { method, body: JSON.stringify(body) } : { method }), params: { siteId: SITE, mediaId: id }, cookies: {}, locals: {} } as never);
  return { status: response.status, body: await response.json() as Record<string, any> };
};

describe('where a library file is used', () => {
  it('names the pages that use it, and the files it stands in for', async () => {
    await seed();
    const used = await call('references', 'GET', 'hallphoto01');
    expect(used.status).toBe(200);
    expect(used.body.content_total).toBe(1);
    expect(used.body.content).toEqual([{ kind: 'page', id: 'home', title: 'Home' }]);
    expect(used.body.replaced_media).toEqual([]);
    const target = await call('references', 'GET', 'newphoto002');
    expect(target.body.replaced_media).toEqual([{ id: 'oldphoto003', filename: 'oldphoto003.jpg' }]);
    expect((await call('references', 'GET', 'missing0001')).status).toBe(404);
  });
});

describe('showing another file in place of one', () => {
  it('needs a site administrator, and keeps the replaced file out of the picker', async () => {
    const store = await seed();
    permission = 'write';
    const refused = await call('replace', 'POST', 'hallphoto01', { replacement_media_id: 'newphoto002' });
    expect(refused.status).toBe(403); expect(refused.body.code).toBe('admin_required');
    permission = 'admin';
    expect((await call('replace', 'POST', 'hallphoto01', { replacement_media_id: 'hallphoto01' })).status).toBe(400);
    const done = await call('replace', 'POST', 'hallphoto01', { replacement_media_id: 'newphoto002' });
    expect(done.status).toBe(200); expect(done.body).toMatchObject({ dry_run: false, resolved_media_id: 'newphoto002' });
    expect((await store.getDoc<Media>(`${paths.media(ORG, SITE)}/hallphoto01`))?.replacement_media_id).toBe('newphoto002');
    const route = (await import('../../pages/api/sites/[siteId]/media/search')).GET as APIRoute;
    const page = await (await route({ request: new Request(`http://localhost/api/sites/${SITE}/media/search`), params: { siteId: SITE }, cookies: {}, locals: {} } as never)).json() as { media: Media[] };
    expect(page.media.map(item => item.id)).toEqual(['newphoto002']);
  });
});
