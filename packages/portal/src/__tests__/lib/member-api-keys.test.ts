// Removing a member, or giving a manager a lower role, reports the active API keys that person created.
import { beforeEach, describe, expect, it } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'acme';
const owner = { userId: 'olga', role: 'owner' as const };

async function seed() {
  const { getStore } = await import('../../lib/datastore');
  const { createApiKey, revokeApiKey } = await import('../../lib/api-keys');
  const store = getStore();
  await store.setDoc(paths.org(ORG), { name: 'Acme' });
  await store.setDoc(paths.site(ORG, 'shop'), { name: 'Shop' });
  await store.setDoc(paths.site(ORG, 'blog'), { name: 'Blog' });
  await store.setDoc(`${paths.members(ORG)}/olga`, { role: 'owner', email: 'olga@acme.example' });
  await store.setDoc(`${paths.members(ORG)}/adam`, { role: 'admin', email: 'Adam@acme.example' });
  const organizationKey = await createApiKey({ orgId: ORG, siteId: null, name: 'Deploy', createdBy: 'adam@acme.example' });
  const siteKey = await createApiKey({ orgId: ORG, siteId: 'shop', name: 'Shop agent', createdBy: 'adam@acme.example' });
  const revoked = await createApiKey({ orgId: ORG, siteId: 'blog', name: 'Old', createdBy: 'adam@acme.example' });
  await revokeApiKey(ORG, 'blog', revoked.key.id);
  await createApiKey({ orgId: ORG, siteId: null, name: 'Olga\'s', createdBy: 'olga@acme.example' });
  const expected = [
    { id: organizationKey.key.id, name: 'Deploy', site_id: null },
    { id: siteKey.key.id, name: 'Shop agent', site_id: 'shop' },
  ];
  return { expected, tokens: [organizationKey.token, siteKey.token] };
}

describe('API keys a member created', () => {
  beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); });

  it('are listed when the member is removed, and keep working', async () => {
    const { expected, tokens } = await seed();
    const { removeMember } = await import('../../lib/members');
    const { verifyApiToken } = await import('../../lib/api-keys');
    const removed = await removeMember(ORG, owner, 'adam');
    expect(removed).toEqual({ removed: true, id: 'adam', active_api_keys: expected });
    expect(JSON.stringify(removed)).not.toMatch(/key_hash|typeroll_live_/);
    for (const token of tokens) expect(await verifyApiToken(token)).not.toBeNull();
  });

  it('are listed when a manager gets a role that cannot manage keys, and not for other role changes', async () => {
    const { expected } = await seed();
    const { updateMemberRole } = await import('../../lib/members');
    expect((await updateMemberRole(ORG, owner, 'adam', 'owner')).active_api_keys).toBeUndefined();
    expect((await updateMemberRole(ORG, owner, 'adam', 'admin')).active_api_keys).toBeUndefined();
    const lowered = await updateMemberRole(ORG, owner, 'adam', 'editor');
    expect(lowered).toMatchObject({ id: 'adam', role: 'editor', active_api_keys: expected });
    expect((await updateMemberRole(ORG, owner, 'adam', 'builder')).active_api_keys).toBeUndefined();
  });

  it('is an empty list for a member who created none', async () => {
    await seed();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.members(ORG)}/eve`, { role: 'editor', email: 'eve@acme.example' });
    const { removeMember } = await import('../../lib/members');
    expect(await removeMember(ORG, owner, 'eve')).toEqual({ removed: true, id: 'eve', active_api_keys: [] });
  });
});
