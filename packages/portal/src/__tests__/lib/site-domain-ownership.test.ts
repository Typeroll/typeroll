// One hostname belongs to one site of an Organization: saving domain settings
// refuses a host another site holds, and preparing traffic refuses a record
// that points at another site's Pages project in the same Organization.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore, setRuntimeStore } from '../../lib/datastore';
import { SqlDocumentEngine } from '../../lib/store/sql-engine';
import { localTransport } from '../../lib/store/sql-store';
import { nodeSqliteDriver } from '../../lib/store/node-sqlite';
import { ShardedStore } from '../../lib/store/sharded-store';
import {
  domainHostClaimPath, getSiteDomains, HOST_CLAIM_PENDING_MS, saveSiteDomains, siteDomainConfigPath, type DomainHostClaim,
} from '../../lib/publishing/domain-config';
import { assertTrafficNotOwnedByOtherOrganization, claimCloudflareResource } from '../../lib/publishing/cloudflare-account-claims';
import { declareDomainAtCreation } from '../../lib/site-domain';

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

  it('removes the last redirect host, so another site can use it', async () => {
    await save('site-a', { website_host: 'shop.example.com', redirect_hosts: ['example.com'] });
    expect((await save('site-a', { website_host: 'shop.example.com', redirect_hosts: [] })).desired.redirect_hosts ?? []).toEqual([]);
    expect((await getSiteDomains('org', 'site-a')).desired.redirect_hosts ?? []).toEqual([]);
    expect((await save('site-b', { website_host: 'example.com' })).desired.website_host).toBe('example.com');
    // A site that never had one keeps its settings as they were.
    expect((await getSiteDomains('org', 'site-b')).desired).toEqual({ website_host: 'example.com', media_host: null, media_path_prefix: '' });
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

const claimOf = async (host: string, org = 'org') => getStore().getDoc<DomainHostClaim>(domainHostClaimPath(org, host));

describe('host claims make uniqueness atomic', () => {
  afterEach(() => { setRuntimeStore(null); vi.restoreAllMocks(); });

  const sharded = () => {
    const engines = new Map<string, SqlDocumentEngine>();
    let counter = 0;
    return new ShardedStore({ transport: name => {
      if (!engines.has(name)) engines.set(name, new SqlDocumentEngine(nodeSqliteDriver()));
      return localTransport(engines.get(name)!);
    } }, () => `id${++counter}`.padStart(8, '0'));
  };

  for (const backend of ['fixtures', 'sharded'] as const) {
    it(`lets exactly one of two concurrent saves of the same host succeed (${backend})`, async () => {
      if (backend === 'sharded') {
        const store = sharded();
        setRuntimeStore(() => store);
        for (const site of ['site-a', 'site-b']) await getStore().setDoc(paths.site('org', site), { name: site });
      }
      for (let round = 0; round < 5; round++) {
        const host = `www.round${round}.example`;
        const [a, b] = await Promise.all([getSiteDomains('org', 'site-a'), getSiteDomains('org', 'site-b')]);
        const results = await Promise.allSettled([
          saveSiteDomains('org', 'site-a', { revision: a.revision, dns_mode: 'automatic', website_host: host }),
          saveSiteDomains('org', 'site-b', { revision: b.revision, dns_mode: 'automatic', website_host: host }),
        ]);
        expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')!;
        expect(rejected.reason).toMatchObject({ status: 409, code: 'domain_host_in_use', details: { host, field: 'website_host' } });
        const holders = [(await getSiteDomains('org', 'site-a')).desired.website_host, (await getSiteDomains('org', 'site-b')).desired.website_host].filter(value => value === host);
        expect(holders).toHaveLength(1);
        const claim = await claimOf(host);
        expect(claim?.holders).toHaveLength(1);
        expect(claim?.holders[0]).toMatchObject({ confirmed: true, exclusive: true });
      }
    });
  }

  it('refuses a host while another site\'s claim is in flight, even before its settings are saved', async () => {
    await getStore().setDoc(domainHostClaimPath('org', 'www.example.com'), {
      host: 'www.example.com', holders: [{ site_id: 'site-a', claim_id: 'c1', exclusive: true, media_path_prefix: null, claimed_at: Date.now() }],
    });
    await expect(save('site-b', { website_host: 'www.example.com' })).rejects.toMatchObject({ code: 'domain_host_in_use' });
  });

  it('takes over a claim whose site no longer holds the host, or whose save never completed', async () => {
    await getStore().setDoc(domainHostClaimPath('org', 'www.example.com'), {
      host: 'www.example.com', holders: [
        { site_id: 'site-a', claim_id: 'c1', exclusive: true, media_path_prefix: null, claimed_at: Date.now() - HOST_CLAIM_PENDING_MS - 1 },
        { site_id: 'deleted-site', claim_id: 'c2', exclusive: true, media_path_prefix: null, claimed_at: Date.now(), confirmed: true },
      ],
    });
    expect((await save('site-b', { website_host: 'www.example.com' })).desired.website_host).toBe('www.example.com');
    expect((await claimOf('www.example.com'))?.holders.map(holder => holder.site_id)).toEqual(['site-b']);
  });

  it('keeps a claim while its site still holds the host in another field', async () => {
    await save('site-a', { website_host: 'www.example.com' });
    await getStore().updateDoc(siteDomainConfigPath('org', 'site-a'), { active: { website_host: 'www.example.com', media_host: null, media_path_prefix: '' } });
    await save('site-a', { website_host: 'shop.example.com' });
    expect((await claimOf('www.example.com'))?.holders.map(holder => holder.site_id)).toEqual(['site-a']);
    await expect(save('site-b', { website_host: 'www.example.com' })).rejects.toMatchObject({ code: 'domain_host_in_use' });
  });

  it('releases a host when the site stops using it', async () => {
    await save('site-a', { website_host: 'www.example.com' });
    await save('site-a', { website_host: 'shop.example.com' });
    expect((await claimOf('www.example.com'))?.holders).toEqual([]);
    expect((await save('site-b', { website_host: 'www.example.com' })).desired.website_host).toBe('www.example.com');
  });

  it('refuses a host saved before claims existed and leaves no claim behind', async () => {
    await getStore().setDoc(siteDomainConfigPath('org', 'site-a'), {
      revision: 'r1', desired: { website_host: 'www.legacy.example', media_host: null, media_path_prefix: '' },
      active: null, media_aliases: [], dns_mode: 'automatic', state: 'declared',
    });
    expect(await claimOf('www.legacy.example')).toBeNull();
    await expect(save('site-b', { website_host: 'www.legacy.example' })).rejects.toMatchObject({ code: 'domain_host_in_use', details: { host: 'www.legacy.example' } });
    expect((await claimOf('www.legacy.example'))?.holders).toEqual([]);
    // A failed save releases its claim, so another site's later save is judged on the saved settings alone.
    await getStore().updateDoc(siteDomainConfigPath('org', 'site-a'), { desired: { website_host: null, media_host: null, media_path_prefix: '' } });
    expect((await save('site-b', { website_host: 'www.legacy.example' })).desired.website_host).toBe('www.legacy.example');
  });

  it('shares a media host claim between separate path prefixes', async () => {
    await save('site-a', { website_host: 'a.example.org', media_host: 'media.shared.example', media_path_prefix: '/site-a' });
    await save('site-b', { website_host: 'b.example.org', media_host: 'media.shared.example', media_path_prefix: '/site-b' });
    expect((await claimOf('media.shared.example'))?.holders.map(holder => [holder.site_id, holder.media_path_prefix, holder.exclusive])).toEqual([
      ['site-a', '/site-a', false], ['site-b', '/site-b', false],
    ]);
    await getStore().setDoc(paths.site('org', 'site-d'), { name: 'site-d' });
    await expect(save('site-d', { website_host: 'media.shared.example' })).rejects.toMatchObject({ code: 'domain_host_in_use', details: { field: 'website_host' } });
  });
});

describe('declaring a domain while creating a site', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('drops a domain another site uses, or an invalid one, with a warning instead of failing the new site', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await save('site-a', { website_host: 'www.example.com' });
    await expect(declareDomainAtCreation('org', 'site-b', 'www.example.com')).resolves.toBeUndefined();
    await expect(declareDomainAtCreation('org', 'site-b', 'not a domain')).resolves.toBeUndefined();
    expect((await getSiteDomains('org', 'site-b')).desired.website_host).toBeNull();
    expect(warn.mock.calls.map(call => String(call[0]))).toEqual([
      expect.stringContaining('dropped domain "www.example.com" for site-b'),
      expect.stringContaining('dropped domain "not a domain" for site-b'),
    ]);
    await declareDomainAtCreation('org', 'site-b', 'shop.example.com');
    expect((await getSiteDomains('org', 'site-b')).desired.website_host).toBe('shop.example.com');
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
