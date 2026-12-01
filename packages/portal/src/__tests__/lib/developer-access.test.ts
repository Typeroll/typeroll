// Extension developer routes manage developer credentials. In the portal they
// need an organization owner or admin, also in organizations that have not
// opted into role enforcement. The cookie-less dev session is `dev-user` in
// organization `default`.
import { beforeEach, describe, expect, it } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { requireDeveloperAccess } from '../../lib/extensions/developer-access';

const ORG = 'default';
const cookies = { get: () => undefined, set: () => {}, delete: () => {} } as never;
const request = () => new Request('https://portal.test/api/developer/extensions', { method: 'POST' });

async function seedRole(role: string | null, enforced = false): Promise<void> {
  await getStore().setDoc(paths.org(ORG), { name: 'Default', roles_enforced: enforced });
  if (role) await getStore().setDoc(`${paths.members(ORG)}/dev-user`, { role });
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
});

describe('developer access in the portal', () => {
  it.each([['editor', false], ['editor', true], [null, false]] as const)('refuses role %s (roles enforced: %s)', async (role, enforced) => {
    await seedRole(role, enforced);
    const result = await requireDeveloperAccess(request(), cookies);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
  });

  it.each(['owner', 'admin'])('allows an organization %s', async (role) => {
    await seedRole(role);
    expect(await requireDeveloperAccess(request(), cookies)).toEqual({ ok: true, orgId: ORG, actorId: 'dev-user' });
  });
});
