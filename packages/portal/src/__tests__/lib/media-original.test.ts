// `use_original` and `original_url` on a media file, over REST and in the portal's own route.
import { beforeEach, expect, it, vi } from 'vitest';
import { MAIN_VERSION_ID, paths, type Media } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { originalAddress } from '../../lib/media/presentation';

vi.mock('../../lib/access', async original => ({ ...await original<typeof import('../../lib/access')>(), requireSiteAccess: async () => ({ ok: true, value: { owner_org_id: 'orgone', site: { id: 'mysite' }, versionId: 'main', permission: 'admin', session: {} } }), requirePermission: () => ({ ok: true }) }));

const ORG = 'orgone', SITE = 'mysite', at = `${paths.media(ORG, SITE)}/photo`;
const storage = { provider: 'organization_r2' as const, account_id: 'a', bucket: 'b', key: 'k', generation: 'g', state: 'ready' as const, grant_expires_at: '' };
const photo = { filename: 'team.jpg', cdn_url: `https://cms.example.com/api/sites/${SITE}/media/photo/content`, mime_type: 'image/jpeg', created_at: '2026-01-01T00:00:00Z', storage };
let authorization = '';

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'Club', created_at: '2026-01-01T00:00:00Z' });
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01T00:00:00Z', robots_blocked: false });
  await getStore().setDoc(at, photo);
  const { createApiKey } = await import('../../lib/api-keys');
  authorization = `Bearer ${(await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin' })).token}`;
});
const call = async (method: 'GET' | 'PATCH', body?: unknown, mediaId: string | undefined = 'photo') => {
  const route = mediaId === 'list' ? await import('../../pages/api/v1/sites/[siteId]/media/index') : await import('../../pages/api/v1/sites/[siteId]/media/[mediaId]');
  const response = await (route as any)[method]({ params: { siteId: SITE, mediaId }, cookies: { get: () => undefined }, locals: {},
    request: new Request(`http://localhost/api/v1/sites/${SITE}/media`, { method, headers: { authorization, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }) }) as Response;
  return { status: response.status, body: await response.json() as any };
};
const put = async (body: unknown) => {
  const { PUT } = await import('../../pages/api/sites/[siteId]/media/[mediaId]');
  const response = await PUT({ params: { siteId: SITE, mediaId: 'photo' }, cookies: {}, locals: {}, request: new Request('http://localhost', { method: 'PUT', body: JSON.stringify(body) }) } as never) as Response;
  return { status: response.status, body: await response.json() as any };
};

it('stores and clears use_original through REST and the portal, and refuses anything else', async () => {
  expect((await call('PATCH', { use_original: true })).body.media.use_original).toBe(true);
  expect((await put({ use_original: false })).status).toBe(200);
  expect((await getStore().getDoc<Media>(at))!.use_original).toBe(false);
  for (const use_original of ['yes', 1, null]) {
    expect(await call('PATCH', { use_original })).toMatchObject({ status: 400, body: { code: 'media_use_original_invalid' } });
    expect(await put({ use_original })).toMatchObject({ status: 400, body: { code: 'media_use_original_invalid' } });
  }
  await getStore().updateDoc(at, { mime_type: 'application/pdf' });
  expect(await call('PATCH', { use_original: true })).toMatchObject({ status: 400, body: { error: expect.stringContaining('only for pictures') } });
  expect((await call('PATCH', { use_original: false })).status).toBe(200);
});

it('answers with the public address of the original as the latest publication serves it, or says why there is none', async () => {
  const both = async () => { const one = (await call('GET')).body.media, [listed] = (await call('GET', undefined, 'list')).body.media; expect(listed.original_url).toBe(one.original_url); expect(listed.original_url_note).toBe(one.original_url_note); return [one.original_url, one.original_url_note]; };
  expect(await both()).toEqual([null, expect.stringContaining('not published yet')]);
  await getStore().updateDoc(at, { published_url: 'https://media.example.com/team.jpg' });
  expect(await both()).toEqual(['https://media.example.com/team.jpg', undefined]);
  expect((await call('PATCH', { alt_text: 'Team' })).body.media.original_url).toBe('https://media.example.com/team.jpg');
  await getStore().updateDoc(at, { published_url: null });
  expect(await both()).toEqual([null, expect.stringContaining('does not use this file')]);
  // It is computed for each answer; the record holds no second copy.
  expect(await getStore().getDoc(at)).not.toHaveProperty('original_url');
});

it('follows a verified public copy of a document, and explains one that is not verified or uploaded', () => {
  const media = { ...photo, id: 'photo', sha256: 'x' } as Media;
  const copy = { url: 'https://media.example.com/team.pdf', key: 'k', sha256: 'x', verified_at: null };
  expect(originalAddress({ ...media, file_publication: { ...copy, state: 'public' } })).toEqual({ original_url: copy.url });
  expect(originalAddress({ ...media, file_publication: { ...copy, state: 'pending' } })).toMatchObject({ original_url: null, original_url_note: expect.stringContaining('verified') });
  expect(originalAddress({ ...media, storage: { ...storage, state: 'uploading' } })).toMatchObject({ original_url: null, original_url_note: expect.stringContaining('not finished') });
  // The private editor address is never given out as public.
  expect(originalAddress({ ...media, published_url: media.cdn_url })).toMatchObject({ original_url: null });
});
