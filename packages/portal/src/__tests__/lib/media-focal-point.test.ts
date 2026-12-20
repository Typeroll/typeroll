import { beforeEach, expect, it } from 'vitest';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { captureImpact, compareImpact } from '../../lib/publishing/impact';

const ORG = 'orgone', SITE = 'mysite';
const cdn_url = `/api/sites/${SITE}/media/photo/content`;
beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); });

async function setup() {
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'Club', created_at: '2026-01-01T00:00:00Z' });
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01T00:00:00Z', robots_blocked: false });
  await getStore().setDoc(`${paths.media(ORG, SITE)}/photo`, { filename: 'team.jpg', cdn_url, mime_type: 'image/jpeg', created_at: '2026-01-01T00:00:00Z' });
  const { createApiKey } = await import('../../lib/api-keys');
  const { token } = await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin' });
  const { PATCH } = await import('../../pages/api/v1/sites/[siteId]/media/[mediaId]');
  return (body: unknown) => PATCH({ params: { siteId: SITE, mediaId: 'photo' }, cookies: { get: () => undefined }, locals: {},
    request: new Request(`http://localhost/api/v1/sites/${SITE}/media/photo`, { method: 'PATCH', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }) } as never) as Promise<Response>;
}

it('stores, refuses and clears a focal point', async () => {
  const patch = await setup();
  const saved = await patch({ focal_point: { x: 33.33, y: 20 } });
  expect(saved.status).toBe(200);
  expect((await saved.json() as any).media.focal_point).toEqual({ x: 33.3, y: 20 });
  for (const focal_point of [{ x: 120, y: 5 }, { x: 5 }, 'top']) {
    const refused = await patch({ focal_point });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ code: 'media_focal_point_invalid' });
  }
  expect((await (await patch({ focal_point: null })).json() as any).media.focal_point ?? null).toBeNull();
});

it('counts as a change to publish, and leaves pictures without one unchanged', () => {
  const publication = { version_id: 'main', core_commit: 'c', pages: [{ id: 'p', title: 'P', fields: { image: cdn_url } }], extensions: null };
  const at = (focal_point?: unknown) => captureImpact(publication, ORG, SITE, [{ id: 'photo', cdn_url, filename: 'team.jpg', ...(focal_point === undefined ? {} : { focal_point }) }]);
  expect(at(null)).toEqual(at());
  expect(compareImpact(at(), at({ x: 10, y: 20 })).changes.map(change => `${change.kind}:${change.id}`)).toEqual(['media:photo']);
});
