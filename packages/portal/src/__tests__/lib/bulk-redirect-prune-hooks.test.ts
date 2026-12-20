// Deleting a Site or Version, or releasing a host, prunes Typeroll's own
// static redirect overflow from the Organization's managed list. The pruning
// itself, and the host release in saved domain settings, are covered in
// bulk-redirects.test.ts; these pin where deletions call it.

import { beforeEach, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const prune = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../lib/publishing/bulk-redirects', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/publishing/bulk-redirects')>(),
  pruneBulkRedirectsAfter: prune,
}));

const forget = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../lib/builds/render-cache', async importOriginal => ({ ...await importOriginal<typeof import('../../lib/builds/render-cache')>(), forgetRenderCaches: forget }));

const ORG = 'orgone';
const SITE = 'mysite';
async function store() { return (await import('../../lib/datastore')).getStore(); }

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); prune.mockClear(); forget.mockClear();
  const s = await store();
  await s.setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: '2026-01-01T00:00:00Z' });
  await s.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01' });
});

it('prunes after a Version is deleted through the public API', async () => {
  const s = await store();
  await s.setDoc(paths.version(ORG, SITE, 'feature'), { name: 'Feature', kind: 'branch', created_at: '2026-01-02' });
  const { createApiKey } = await import('../../lib/api-keys');
  const { token } = await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin@example.com' });
  const handler = (await import('../../pages/api/v1/sites/[siteId]/versions/[versionId]')).DELETE as APIRoute;
  const response = await handler({ request: new Request(`http://localhost/api/v1/sites/${SITE}/versions/feature`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } }),
    params: { siteId: SITE, versionId: 'feature' }, cookies: { get: () => undefined }, locals: {} } as any) as Response;
  expect(response.status).toBe(200);
  expect(prune).toHaveBeenCalledWith(ORG, 'version_deleted');
  expect(forget).toHaveBeenCalledWith(ORG, SITE, 'feature');
});

it('prunes once the Site document is deleted and discloses it in the inventory', async () => {
  const s = await store();
  await s.updateDoc(paths.site(ORG, SITE), { lifecycle: { status: 'archived', archived_at: '2026-11-01T00:00:00Z', archived_by: 'owner' } });
  await s.setDoc(`${paths.deploys(ORG, SITE)}/job1`, { status: 'succeeded' });
  const { deleteSite, siteDeletionInventory } = await import('../../lib/site-deletion');
  const site = { ...(await s.getDoc<any>(paths.site(ORG, SITE))), id: SITE };
  const inventory = await siteDeletionInventory(ORG, site, '/confirm');
  expect(inventory.also_removed).toContainEqual(expect.objectContaining({ kind: 'bulk_redirect_overflow' }));
  let outcome;
  for (let i = 0; i < 5; i++) {
    expect(prune).not.toHaveBeenCalled();
    outcome = await deleteSite({ orgId: ORG, site: { ...(await s.getDoc<any>(paths.site(ORG, SITE))), id: SITE },
      body: { confirm_site_id: SITE, confirm_digest: inventory.digest }, actor: { user_id: 'owner', key_prefix: 'k' }, confirmPath: '/confirm', operationBudget: 1 });
    if (outcome.status === 200) break;
  }
  expect(outcome!.status).toBe(200);
  expect(await s.getDoc(paths.site(ORG, SITE))).toBeNull();
  expect(prune).toHaveBeenCalledWith(ORG, 'site_deleted');
  expect(forget).toHaveBeenCalledWith(ORG, SITE);
});
