// After a site transfer the source site's documents are gone, but the source's
// published deployment keeps serving its hosts until the target serves the
// site. The forwarding hold's serving snapshot keeps those hosts held in the
// source Organization until the transfer releases it.

import { beforeEach, describe, expect, it } from 'vitest';
import { paths, siteTransferPaths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { domainHostClaimPath, getSiteDomains, saveSiteDomains, siteDomainConfigPath, type DomainHostClaim } from '../../lib/publishing/domain-config';
import { retainedServing, retainedServingHolds } from '../../lib/site-transfer/forwarding';

const ORG = 'org';
const hold = siteTransferPaths.hold(ORG, 'moved');

async function save(site: string, input: Record<string, unknown>) {
  const { revision } = await getSiteDomains(ORG, site);
  return saveSiteDomains(ORG, site, { revision, dns_mode: 'automatic', ...input });
}

/** Move `moved` away the way a transfer does: snapshot what it serves, then delete it and everything beneath it. */
async function transferMoved(options: { keepClaims: boolean }) {
  const store = getStore();
  const domainConfig = await store.getDoc<Record<string, unknown>>(siteDomainConfigPath(ORG, 'moved'));
  if (!options.keepClaims) for (const host of ['www.moved.example', 'moved.example']) await store.deleteDoc(domainHostClaimPath(ORG, host));
  await store.deleteTree(paths.site(ORG, 'moved'));
  await store.setDoc(hold, { kind: 'forwarding', transfer_id: 't1', org_id: ORG, site_id: 'moved', to_org_id: 'target', to_site_id: 'moved',
    created_at: '2026-12-01T00:00:00.000Z', completed_at: '2026-12-01T00:00:00.000Z', retire_after: null,
    serving: { domain_config: domainConfig, version_ids: [], site_label: null }, serving_released_at: null });
}

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  for (const site of ['moved', 'stays']) await getStore().setDoc(paths.site(ORG, site), { name: site });
  await save('moved', { website_host: 'www.moved.example', redirect_hosts: ['moved.example'] });
});

describe('serving holds of a transferred site', () => {
  it('lists only forwarding holds of the Organization that still serve', async () => {
    await transferMoved({ keepClaims: true });
    await getStore().setDoc(siteTransferPaths.hold('elsewhere', 'moved'), { kind: 'forwarding', transfer_id: 't0', org_id: 'elsewhere', site_id: 'moved', created_at: 'x',
      serving: { domain_config: null, version_ids: [], site_label: null } });
    await getStore().setDoc(siteTransferPaths.hold(ORG, 'incoming'), { kind: 'incoming', transfer_id: 't2', org_id: ORG, site_id: 'incoming', created_at: 'x',
      serving: { domain_config: null, version_ids: [], site_label: null } });
    await getStore().setDoc(siteTransferPaths.hold(ORG, 'old'), { kind: 'forwarding', transfer_id: 't3', org_id: ORG, site_id: 'old', created_at: 'x' });
    expect((await retainedServingHolds(ORG)).map(item => item.site_id)).toEqual(['moved']);
    expect(await retainedServing(ORG, 'moved')).toMatchObject({ domain_config: { desired: { website_host: 'www.moved.example' } } });
    expect(await retainedServing(ORG, 'old')).toBeNull();
    await getStore().updateDoc(hold, { serving_released_at: '2026-12-02T00:00:00.000Z' });
    expect(await retainedServingHolds(ORG)).toEqual([]);
    expect(await retainedServing(ORG, 'moved')).toBeNull();
  });

  it('keeps a host claim of the moved site while its source deployment serves, and releases it afterwards', async () => {
    await transferMoved({ keepClaims: true });
    await expect(save('stays', { website_host: 'www.moved.example' })).rejects.toMatchObject({ status: 409, code: 'domain_host_in_use', details: { host: 'www.moved.example' } });
    await expect(save('stays', { website_host: 'shop.example', redirect_hosts: ['moved.example'] })).rejects.toMatchObject({ code: 'domain_host_in_use', details: { host: 'moved.example' } });
    // The claim still names the moved site: it was not treated as released.
    expect((await getStore().getDoc<DomainHostClaim>(domainHostClaimPath(ORG, 'www.moved.example')))!.holders.map(holder => holder.site_id)).toEqual(['moved']);
    expect((await getSiteDomains(ORG, 'stays')).desired.website_host).toBeNull();

    await getStore().updateDoc(hold, { serving_released_at: '2026-12-02T00:00:00.000Z' });
    expect((await save('stays', { website_host: 'www.moved.example' })).desired.website_host).toBe('www.moved.example');
    expect((await getStore().getDoc<DomainHostClaim>(domainHostClaimPath(ORG, 'www.moved.example')))!.holders.map(holder => holder.site_id)).toEqual(['stays']);
  });

  it('refuses a host the moved site held without a claim document while its source deployment serves', async () => {
    await transferMoved({ keepClaims: false });
    await expect(save('stays', { website_host: 'www.moved.example' })).rejects.toMatchObject({ code: 'domain_host_in_use', details: { host: 'www.moved.example' } });
    await getStore().updateDoc(hold, { serving_released_at: '2026-12-02T00:00:00.000Z' });
    expect((await save('stays', { website_host: 'www.moved.example' })).desired.website_host).toBe('www.moved.example');
  });
});
