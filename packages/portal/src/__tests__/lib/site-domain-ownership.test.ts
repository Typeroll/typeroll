// One hostname belongs to one site of an Organization: saving domain settings
// refuses a host another site holds, and preparing traffic refuses a record
// that points at another site's Pages project in the same Organization.

import { beforeEach, describe, expect, it } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { getSiteDomains, saveSiteDomains, siteDomainConfigPath } from '../../lib/publishing/domain-config';
import { assertTrafficNotOwnedByOtherOrganization, claimCloudflareResource } from '../../lib/publishing/cloudflare-account-claims';

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  for (const [org, site] of [['org', 'site-a'], ['org', 'site-b'], ['other-org', 'site-c']]) {
    await getStore().setDoc(paths.site(org, site), { name: site });
  }
});

async function save(site: string, input: Record<string, unknown>, org = 'org') {
  const { revision } = await getSiteDomains(org, site);
  return saveSiteDomains(org, site, { revision, dns_mode: 'automatic', ...input });
}

describe('saving site domains within one Organization', () => {
  it('refuses a host another site has saved, with the conflicting host', async () => {
    await save('site-a', { website_host: 'www.example.com', media_host: 'media.example.com', redirect_hosts: ['example.com'] });
    for (const [input, host, field] of [
      [{ website_host: 'www.example.com' }, 'www.example.com', 'website_host'],
      [{ website_host: 'shop.example.com', redirect_hosts: ['example.com'] }, 'example.com', 'redirect_hosts'],
      [{ website_host: 'media.example.com' }, 'media.example.com', 'website_host'],
      [{ website_host: 'shop.example.com', media_host: 'www.example.com' }, 'www.example.com', 'media_host'],
      [{ website_host: 'shop.example.com', media_host: 'media.example.com' }, 'media.example.com', 'media_host'],
    ] as const) {
      await expect(save('site-b', input)).rejects.toMatchObject({ status: 409, code: 'domain_host_in_use', details: { host, field } });
    }
    expect((await getSiteDomains('org', 'site-b')).desired.website_host).toBeNull();
    // Another Organization's sites are separate.
    expect((await save('site-c', { website_host: 'www.example.com' }, 'other-org')).desired.website_host).toBe('www.example.com');
  });

  it('refuses a host another site still serves or retains after changing its saved settings', async () => {
    await getStore().updateDoc(siteDomainConfigPath('org', 'site-a'), {
      active: { website_host: 'live.example.com', media_host: null, media_path_prefix: '' },
      previous_hosts: [{ host: 'old.example.com', target_host: 'live.example.com', mode: 'redirect', status: 'verified', message: '' }],
    });
    await expect(save('site-b', { website_host: 'live.example.com' })).rejects.toMatchObject({ code: 'domain_host_in_use' });
    await expect(save('site-b', { website_host: 'old.example.com' })).rejects.toMatchObject({ code: 'domain_host_in_use' });
  });

  it('keeps same-site moves and separate media prefixes on a shared media host working', async () => {
    const first = await save('site-a', { website_host: 'example.com', redirect_hosts: ['www.example.com'] });
    const moved = await saveSiteDomains('org', 'site-a', { revision: first.revision, dns_mode: 'automatic', website_host: 'www.example.com', redirect_hosts: ['example.com'] });
    expect(moved.desired).toMatchObject({ website_host: 'www.example.com', redirect_hosts: ['example.com'] });

    await getStore().updateDoc(siteDomainConfigPath('org', 'site-a'), { media_aliases: [{ website_host: null, media_host: 'media.shared.example', media_path_prefix: '/site-a' }] });
    const shared = await save('site-b', { website_host: 'b.example.org', media_host: 'media.shared.example', media_path_prefix: '/site-b' });
    expect(shared.desired.media_host).toBe('media.shared.example');
    await expect(save('site-b', { website_host: 'b.example.org', media_host: 'media.shared.example', media_path_prefix: '/site-a/images' }))
      .rejects.toMatchObject({ code: 'domain_host_in_use', details: { host: 'media.shared.example', field: 'media_host' } });
  });
});

describe('switching traffic within one Organization', () => {
  const account = 'a'.repeat(32);
  const cname = (project: string) => [{ type: 'CNAME', content: `${project}.pages.dev` }];

  beforeEach(async () => {
    await claimCloudflareResource('org', account, 'pages_project', 'typeroll-site-a', { siteId: 'site-a' });
    await claimCloudflareResource('org', account, 'pages_project', 'typeroll-site-b', { siteId: 'site-b' });
    await claimCloudflareResource('org', account, 'pages_project', 'typeroll-legacy');
  });

  it('refuses a record that points at another site of the Organization', async () => {
    await expect(assertTrafficNotOwnedByOtherOrganization('org', account, cname('typeroll-site-b'), { project: 'typeroll-site-a' }))
      .rejects.toMatchObject({ status: 409, code: 'hostname_used_by_other_site' });
    await expect(assertTrafficNotOwnedByOtherOrganization('org', account, [{ type: 'CNAME', content: 'main.typeroll-site-b.pages.dev.' }], { siteId: 'site-a' }))
      .rejects.toMatchObject({ code: 'hostname_used_by_other_site' });
    await expect(assertTrafficNotOwnedByOtherOrganization('other-org', account, cname('typeroll-site-b'), { siteId: 'site-c' }))
      .rejects.toMatchObject({ code: 'hostname_used_by_other_organization' });
  });

  it('allows the same site, projects recorded without a site, and callers that name no site', async () => {
    await expect(assertTrafficNotOwnedByOtherOrganization('org', account, cname('typeroll-site-a'), { project: 'typeroll-site-a' })).resolves.toBeUndefined();
    await expect(assertTrafficNotOwnedByOtherOrganization('org', account, cname('typeroll-site-a'), { siteId: 'site-a' })).resolves.toBeUndefined();
    await expect(assertTrafficNotOwnedByOtherOrganization('org', account, cname('typeroll-legacy'), { siteId: 'site-a' })).resolves.toBeUndefined();
    await expect(assertTrafficNotOwnedByOtherOrganization('org', account, cname('typeroll-site-b'))).resolves.toBeUndefined();
  });
});
