import { beforeEach, describe, expect, it } from 'vitest';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { createPersonalConnection } from '../../lib/api-keys';
import { rememberOrganization } from '../../lib/organization-session';
import { personalSites, resolvePersonalSite } from '../../lib/personal-site-access';
import { requireApiKey } from '../../lib/api-auth';
import { writeShare } from '../../lib/shares';

// A personal token limited to some organizations reaches a site only through
// those organizations: the owner's membership or a share to an allowed one.

const OWNER = 'owner-org';
const RECIPIENT = 'recipient-org';
const SITE = 'shared-site';
let token: string;
let prefix: string;

async function limitTo(orgIds: string[]): Promise<void> {
  await getStore().updateDoc(paths.apiKeyLookupEntry(prefix), { allowed_org_ids: orgIds });
}

function call(method = 'GET') {
  return requireApiKey(new Request(`https://portal.test/api/v1/sites/${SITE}/pages`, {
    method, headers: { authorization: `Bearer ${token}`, 'Typeroll-Organization': OWNER },
  }), SITE);
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  const store = getStore();
  for (const org of [OWNER, RECIPIENT]) await store.setDoc(paths.org(org), { name: org, roles_enforced: true });
  await store.setDoc(`${paths.members(RECIPIENT)}/person`, { role: 'admin' });
  await rememberOrganization('person', RECIPIENT);
  await store.setDoc(paths.site(OWNER, SITE), { name: 'Shared', created_at: new Date().toISOString() });
  await store.setDoc(paths.version(OWNER, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString() });
  await writeShare({
    id: 'share-1', site_id: SITE, owner_org_id: OWNER, shared_with_org_id: RECIPIENT,
    permission: 'admin', created_at: Date.now(), created_by: 'owner@example.test',
  });
  ({ token, prefix } = await createPersonalConnection('person', 'Test connector'));
});

describe('organization-restricted personal tokens', () => {
  it('reach a shared site when the recipient organization is allowed', async () => {
    await limitTo([OWNER, RECIPIENT]);
    const result = await call();
    expect(result.ok && result.value.permission).toBe('admin');
    expect(await resolvePersonalSite('person', OWNER, SITE, [OWNER, RECIPIENT])).toMatchObject({ accessOrgId: RECIPIENT });
  });

  it('do not reach a site through a share to an organization outside the limit', async () => {
    await limitTo([OWNER]);
    const result = await call();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(404);
    expect(await resolvePersonalSite('person', OWNER, SITE, [OWNER])).toBeNull();
    expect(await personalSites('person', [OWNER])).toEqual([]);
  });

  it('keep owner membership but ignore a higher share through a disallowed organization', async () => {
    await getStore().setDoc(`${paths.members(OWNER)}/person`, { role: 'editor' });
    await rememberOrganization('person', OWNER);
    await limitTo([OWNER]);
    const result = await call();
    expect(result.ok && result.value.permission).toBe('write');
    expect((await personalSites('person', [OWNER])).map(entry => [entry.ownerOrgId, entry.accessOrgId, entry.permission]))
      .toEqual([[OWNER, OWNER, 'write']]);
  });

  it('are unchanged without a limit', async () => {
    expect(await resolvePersonalSite('person', OWNER, SITE)).toMatchObject({ accessOrgId: RECIPIENT, permission: 'admin' });
    expect((await personalSites('person')).map(entry => entry.accessOrgId)).toEqual([RECIPIENT]);
  });
});
