// How many store round trips the targets of a publication take (lib/publishing/publication-targets.ts):
// the dashboard asks for every Site without a domain, so each sequential read adds to the page.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { paths } from '@typeroll/shared';
import { setRuntimeStore } from '../../lib/datastore';
import { ShardedStore, ownerPath } from '../../lib/store/sharded-store';
import { SqlDocumentEngine } from '../../lib/store/sql-engine';
import { localTransport, type StoreTransport } from '../../lib/store/sql-store';
import { nodeSqliteDriver } from '../../lib/store/node-sqlite';
import { getOrganizationDomains, getSiteDomains, organizationDomainConfigPath, siteDomainConfigPath } from '../../lib/publishing/domain-config';
import { generatedCloudflareNames } from '../../lib/publishing/cloudflare-account-claims';
import { publicationTargets } from '../../lib/publishing/publication-targets';

const calls: Array<{ shard: string; method: string; paths: string[]; at: number }> = [];
let active = 0, most = 0;
let store: ShardedStore;

function counted(shard: string, transport: StoreTransport): StoreTransport {
  const wrap = <A extends unknown[], R>(method: string, work: (...args: A) => Promise<R>, pathsOf: (...args: A) => string[]) =>
    async (...args: A): Promise<R> => {
      calls.push({ shard, method, paths: pathsOf(...args), at: calls.length });
      most = Math.max(most, ++active);
      try { await new Promise(resolve => setTimeout(resolve, 1)); return await work(...args); } finally { active--; }
    };
  return {
    ...transport,
    get: wrap('get', transport.get, path => [path]),
    getMany: wrap('getMany', transport.getMany, many => many),
    list: wrap('list', transport.list, collection => [collection]),
    commit: wrap('commit', transport.commit, (_conditions, writes) => writes.map(write => write.path)),
  };
}

beforeEach(async () => {
  const engines = new Map<string, SqlDocumentEngine>();
  let id = 0;
  store = new ShardedStore({ transport: name => {
    if (!engines.has(name)) engines.set(name, new SqlDocumentEngine(nodeSqliteDriver()));
    return counted(name, localTransport(engines.get(name)!));
  } }, () => `doc${++id}`);
  setRuntimeStore(() => store);
  await store.setDoc(ownerPath('org', 'site'), { uid: 'uid-site', org: 'org', site: 'site' });
  await store.setDoc(paths.site('org', 'site'), { name: 'Site', publishing_mode: 'customer_git' });
  await store.setDoc(`${paths.org('org')}/hosting_groups/default`, { name: 'Default', revision: 'group', sites_domain: null, dns_mode: 'automatic' });
  await store.setDoc(organizationDomainConfigPath('org'), { revision: 'org', default_domain: null, sites_domain: 'sites.example.test', media_host: null, dns_mode: 'automatic', verified_at: null });
  const temporary = { website_host: `${generatedCloudflareNames('org', 'site').site_label}.sites.example.test`, media_host: null, media_path_prefix: '' };
  await store.setDoc(siteDomainConfigPath('org', 'site'), { revision: 'r', desired: temporary, active: temporary, media_aliases: [], dns_mode: 'automatic', state: 'live' });
  calls.length = 0; most = 0;
});
afterEach(() => setRuntimeStore(null));

it('reads the site once and its Hosting Group and domains together, writing nothing', async () => {
  const temporary = `https://${generatedCloudflareNames('org', 'site').site_label}.sites.example.test`;
  expect(await publicationTargets('org', 'site')).toEqual({ production: false, live_domains: [], targets: [temporary] });
  expect(calls.filter(call => call.paths.includes(paths.site('org', 'site')))).toHaveLength(1);
  expect(calls.filter(call => call.method === 'commit')).toEqual([]);
  // The site (its object already known), then the group's ensure check, the organization's and the site's
  // domains, all at once: two round trips where there were seven.
  expect(calls.map(call => call.method)).toEqual(['get', 'getMany', 'get', 'get']);
  expect(most).toBe(3);
});

it('still creates a missing domain configuration, once', async () => {
  await store.deleteDoc(organizationDomainConfigPath('org'));
  await store.deleteDoc(siteDomainConfigPath('org', 'site'));
  const organization = await getOrganizationDomains('org');
  expect(organization).toMatchObject({ sites_domain: null, dns_mode: 'automatic' });
  expect(await getOrganizationDomains('org')).toEqual(organization);
  const site = await getSiteDomains('org', 'site');
  expect(site).toMatchObject({ active: null, state: 'unconfigured' });
  expect(await getSiteDomains('org', 'site')).toEqual(site);
  calls.length = 0;
  await getOrganizationDomains('org');
  await getSiteDomains('org', 'site');
  expect(calls.map(call => call.method)).toEqual(['get', 'get']);
});
