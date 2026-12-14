// Grants of trusted developers' private apps follow a transferred site
// (lib/site-transfer/app-grants.ts): only that site, never an Organization,
// within the 500-entry cap, idempotent, and refused by a concurrent change.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type Extension } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const DEV = 'typeroll-apps';
const APP = 'directory';
const trusted = { TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS: DEV };
const ids = { fromOrg: 'agency', fromSite: 'shop', toOrg: 'customer', toSite: 'shop' };
const installations = [{ extension_id: APP, developer_org_id: DEV }];

async function store() { return (await import('../../lib/datastore')).getStore(); }

async function seedApp(lists: { allowed_site_ids?: string[]; allowed_org_ids?: string[] }, distribution: 'private' | 'public' = 'private') {
  await (await store()).setDoc(paths.extension(DEV, APP), {
    developer_org_id: DEV, name: 'Directory', distribution, status: 'active', client_id: 'c', trusted_origins: [],
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...lists,
  });
}

async function readApp() { return (await store()).getDoc<Extension>(paths.extension(DEV, APP)); }

async function carry(runIds = ids, env: Record<string, string | undefined> = trusted) {
  const { carryTrustedAppGrants } = await import('../../lib/site-transfer/app-grants');
  const run = { ids: runIds, ops: 0 };
  return carryTrustedAppGrants(run, installations, env);
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('trusted app grants in a site transfer', () => {
  it('replaces the source entry with the target entry for a trusted developer', async () => {
    await seedApp({ allowed_site_ids: ['other/blog', 'agency/shop'] });
    expect(await carry()).toEqual([{ extension_id: APP, developer_org_id: DEV, result: 'moved' }]);
    const app = await readApp();
    expect(app?.allowed_site_ids).toEqual(['other/blog', 'customer/shop']);
    expect(app?.allowed_org_ids).toBeUndefined();
  });

  it('changes nothing for an untrusted developer or a public app', async () => {
    await seedApp({ allowed_site_ids: ['agency/shop'] });
    expect(await carry(ids, {})).toEqual([]);
    expect(await carry(ids, { TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS: 'someone-else' })).toEqual([]);
    expect((await readApp())?.allowed_site_ids).toEqual(['agency/shop']);
    await seedApp({ allowed_site_ids: ['agency/shop'] }, 'public');
    expect(await carry()).toEqual([]);
    expect((await readApp())?.allowed_site_ids).toEqual(['agency/shop']);
  });

  it('gives an Organization-wide grant only a site entry, never the target Organization', async () => {
    await seedApp({ allowed_org_ids: ['agency'] });
    expect(await carry()).toEqual([{ extension_id: APP, developer_org_id: DEV, result: 'added' }]);
    const app = await readApp();
    expect(app?.allowed_site_ids).toEqual(['customer/shop']);
    expect(app?.allowed_org_ids).toEqual(['agency']);
  });

  it('writes nothing when run again', async () => {
    await seedApp({ allowed_site_ids: ['agency/shop'], allowed_org_ids: ['agency'] });
    await carry();
    const first = await readApp();
    const s = await store();
    const write = vi.spyOn(s, 'compareAndUpdateDoc');
    expect(await carry()).toEqual([]);
    expect(write).not.toHaveBeenCalled();
    expect(await readApp()).toEqual(first);
    expect(first?.allowed_site_ids).toEqual(['customer/shop']);
  });

  it('uses a bare site id for the developer Organization\'s own sites', async () => {
    await seedApp({ allowed_site_ids: ['agency/shop'] });
    await carry({ ...ids, toOrg: DEV, toSite: 'shop-2' });
    expect((await readApp())?.allowed_site_ids).toEqual(['shop-2']);
    // And back out again: the bare entry names the developer's site and becomes `org/site`.
    await carry({ fromOrg: DEV, fromSite: 'shop-2', toOrg: 'customer', toSite: 'shop' });
    expect((await readApp())?.allowed_site_ids).toEqual(['customer/shop']);
  });

  it('keeps within the 500-entry cap: a replacement fits, an added entry does not', async () => {
    const full = Array.from({ length: 499 }, (_, i) => `org-${i}/site`);
    await seedApp({ allowed_site_ids: [...full, 'agency/shop'] });
    expect(await carry()).toEqual([{ extension_id: APP, developer_org_id: DEV, result: 'moved' }]);
    expect((await readApp())?.allowed_site_ids).toEqual([...full, 'customer/shop']);

    await seedApp({ allowed_site_ids: [...full, 'org-499/site'], allowed_org_ids: ['agency'] });
    expect(await carry()).toEqual([{ extension_id: APP, developer_org_id: DEV, result: 'list_full' }]);
    expect((await readApp())?.allowed_site_ids).toHaveLength(500);
    expect((await readApp())?.allowed_site_ids).not.toContain('customer/shop');
  });

  it('refuses the write when the developer changed the list meanwhile, and the retry carries it', async () => {
    await seedApp({ allowed_site_ids: ['agency/shop'] });
    const s = await store();
    const original = s.compareAndUpdateDoc.bind(s);
    vi.spyOn(s, 'compareAndUpdateDoc').mockImplementationOnce(async (path, check, data) => {
      await s.updateDoc(path, { allowed_site_ids: ['agency/shop', 'other/blog'] });
      return original(path, check, data);
    });
    await expect(carry()).rejects.toMatchObject({ status: 503, code: 'site_transfer_app_grant_conflict', details: { retryable: true } });
    expect((await readApp())?.allowed_site_ids).toEqual(['agency/shop', 'other/blog']);
    await carry();
    expect((await readApp())?.allowed_site_ids).toEqual(['other/blog', 'customer/shop']);
  });
});
