import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
const access = vi.hoisted(() => vi.fn());
vi.mock('../../lib/access', () => ({ requireSiteAccess: access, json: (body: unknown) => Response.json(body), requirePermission: vi.fn() }));
vi.mock('../../lib/deploy/availability', () => ({ refreshDeploymentAvailability: async (_org: string, _site: string, job: unknown) => job }));
import { GET } from '../../pages/api/sites/[siteId]/deploy';
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks();
  access.mockResolvedValue({ ok: true, value: { owner_org_id: 'org', site: { id: 'site' }, versionId: 'design' } });
});
afterEach(() => vi.restoreAllMocks());
it('returns the latest job for the selected version without substituting another version failure', async () => {
  const store = getStore();
  await store.setDoc(paths.deploy('org', 'site', 'main-failure'), { version_id: 'main', status: 'failed', started_at: '2026-09-09T09:00:00Z', error: 'Main failure' });
  await store.setDoc(paths.deploy('org', 'site', 'design-failure'), { version_id: 'design', status: 'failed', started_at: '2026-09-09T08:00:00Z', error: 'Design failure' });
  for (let i = 0; i < 25; i++) await store.setDoc(paths.deploy('org', 'site', `other-${i}`), { version_id: 'other', status: 'succeeded', started_at: '2026-09-09T10:00:00Z' });
  const response = await GET({ cookies: {}, params: { siteId: 'site' }, locals: {} } as any);
  const body = await response.json();
  expect(body.active_job).toBeNull();
  expect(body.latest_job).toMatchObject({ id: 'design-failure', error: 'Design failure' });
});
it('keeps deployment observations behind the existing site authorization boundary', async () => {
  access.mockResolvedValue({ ok: false, response: new Response(null, { status: 404 }) });
  const response = await GET({ cookies: {}, params: { siteId: 'site' }, locals: {} } as any);
  expect(response.status).toBe(404);
});
it('shows the latest publications and the running one without reading the whole history', async () => {
  const store = getStore();
  for (let i = 0; i < 40; i++) await store.setDoc(paths.deploy('org', 'site', `m${String(i).padStart(3, '0')}`), { version_id: 'design', status: i === 5 ? 'running' : 'succeeded', started_at: new Date(Date.parse('2026-09-09T10:00:00Z') + i * 60_000).toISOString() });
  const read: number[] = [];
  const list = store.listDocs.bind(store);
  vi.spyOn(store, 'listDocs').mockImplementation(async (path, options) => { const found = await list(path, options); read.push(found.length); return found as never; });
  const body = await (await GET({ cookies: {}, params: { siteId: 'site' }, locals: {} } as any)).json();
  expect(body.jobs.map((job: { id: string }) => job.id)).toEqual(Array.from({ length: 20 }, (_, i) => `m${String(39 - i).padStart(3, '0')}`));
  expect(body.latest_job.id).toBe('m039');
  expect(body.active_job.id).toBe('m005');
  expect(read.reduce((sum, count) => sum + count, 0)).toBe(21);
});
