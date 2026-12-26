// The access group a person stands in (lib/access-provider/current-group.ts), the Sites written into the default
// group (lib/access-provider/site-group-naming.ts), what a provider calls the level (`describe().group_label`)
// and the link that selects a group (pages/app/switch.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type Site, type SiteMemberAuditEntry } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessGroup, type AccessProviderDescription, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from '../../lib/access-provider/contract';

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('../../lib/auth', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/auth')>(), getSession: mocks.session }));

import { getStore } from '../../lib/datastore';
import { accessDecisions, setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import {
  accessGroupWords, chooseCurrentGroup, currentAccessGroup, preferredAccessGroup, rememberAccessGroup, siteGroupId, sitesInCurrentGroup,
} from '../../lib/access-provider/current-group';
import { titled, withArticle } from '../../lib/access-provider/group-words';
import { navigationContext } from '../../lib/access-provider/navigation';
import { _resetSiteGroupNamingForTests, writeSiteGroups } from '../../lib/access-provider/site-group-naming';
import type { AccessGroupOption } from '../../lib/access-provider/site-groups';
import { GET as switchTo } from '../../pages/app/switch';

const READ_WRITE = ['typeroll.site.read', 'typeroll.site.write'] as const;
const group = (id: string, name: string, extra: Partial<AccessGroup> = {}): AccessGroup =>
  ({ id, name, default: false, internal: true, capabilities: [...READ_WRITE], ...extra });
const option = (id: string, extra: Partial<AccessGroupOption> = {}): AccessGroupOption =>
  ({ id, name: id, default: false, internal: true, can_create_sites: true, can_move_sites: true, ...extra });

let groups: AccessGroup[] = [];
let label: unknown;
const service: AccessProviderMethods = {
  describe: vi.fn(async (): Promise<AccessResult<AccessProviderDescription>> => ({ ok: true, value: {
    api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null,
    ...(label === undefined ? {} : { group_label: label as AccessProviderDescription['group_label'] }),
  } })),
  signedIn: vi.fn(async () => ({ ok: true as const, value: { stored: true } })),
  access: vi.fn(async (): Promise<AccessResult<PersonAccess>> => ({ ok: true, value: { organizations: [{ id: 'acme', name: 'Acme', role: 'builder', groups }] } })),
  members: vi.fn(async () => ({ ok: true as const, value: { members: [] } })),
  forget: vi.fn(async () => ({ ok: true as const, value: { forgotten: true } })),
};

function cookieJar(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get: (name: string) => values.has(name) ? { value: values.get(name)! } : undefined,
    set: vi.fn((name: string, value: string) => { values.set(name, value); }),
    delete: vi.fn((name: string) => { values.delete(name); }),
  };
}
type Jar = ReturnType<typeof cookieJar>;
const astro = (jar: Jar) => jar as never;

function bind(list: AccessGroup[], groupLabel?: unknown) {
  groups = list;
  label = groupLabel;
  _resetExternalAccessForTests();
  setAccessProviderRuntime(() => service);
}

const site = (id: string, extra: Partial<Site> = {}): Site => ({ name: id, created_at: '2026-01-01T00:00:00.000Z', ...extra } as Site);

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await getStore().setDoc(paths.org('acme'), { id: 'acme', name: 'Acme', slug: 'acme', plan: 'free' });
  _resetSiteGroupNamingForTests();
  mocks.session.mockResolvedValue({ userId: 'u1', orgId: 'acme', email: 'u1@example.com' });
});
afterEach(() => {
  _resetExternalAccessForTests();
  setAccessProviderRuntime(null);
});

describe('which group is current', () => {
  const list = [option('main', { default: true }), option('client'), option('other')];

  it('is the open Site’s group, then the chosen one, then the default, then the first', () => {
    expect(chooseCurrentGroup(list, { site: { access_group: 'client' }, preferred: 'other' })?.id).toBe('client');
    expect(chooseCurrentGroup(list, { site: {}, preferred: 'other' })?.id).toBe('main');
    expect(chooseCurrentGroup(list, { preferred: 'other' })?.id).toBe('other');
    expect(chooseCurrentGroup(list, { preferred: 'gone' })?.id).toBe('main');
    expect(chooseCurrentGroup([option('b'), option('a')], {})?.id).toBe('b');
    expect(chooseCurrentGroup([], { preferred: 'main' })).toBeNull();
  });

  it('puts a Site without a group in the default one, and in none when the person has no default', () => {
    expect(siteGroupId(list, {})).toBe('main');
    expect(siteGroupId(list, { access_group: 'client' })).toBe('client');
    expect(siteGroupId(list, { access_group: 'unknown' })).toBeNull();
    expect(siteGroupId([option('client')], {})).toBeNull();
  });

  it('lists only the Sites of the current group, and every Site without such a level', () => {
    const sites = [{ id: 'a' }, { id: 'b', access_group: 'client' }, { id: 'c', access_group: 'main' }];
    const current = { groups: list, current: list[1]!, words: { singular: 'workspace', plural: 'workspaces' } };
    expect(sitesInCurrentGroup(sites, current).map(entry => entry.id)).toEqual(['b']);
    expect(sitesInCurrentGroup(sites, { ...current, current: list[0]! }).map(entry => entry.id)).toEqual(['a', 'c']);
    expect(sitesInCurrentGroup(sites, null)).toHaveLength(3);
  });

  it('reads the choice only for the same person and Organization', () => {
    const jar = cookieJar();
    rememberAccessGroup(astro(jar), 'u1', 'acme', 'client');
    expect(preferredAccessGroup(astro(jar), 'u1', 'acme')).toBe('client');
    expect(preferredAccessGroup(astro(jar), 'u2', 'acme')).toBeNull();
    expect(preferredAccessGroup(astro(jar), 'u1', 'other')).toBeNull();
    expect(preferredAccessGroup(astro(cookieJar({ typeroll_access_group: '{"userId":"u1","orgId":"acme","groupId":"../x"}' })), 'u1', 'acme')).toBeNull();
    expect(preferredAccessGroup(astro(cookieJar({ typeroll_access_group: 'nonsense' })), 'u1', 'acme')).toBeNull();
  });

  it('has no such level without a provider deciding access', async () => {
    expect(await currentAccessGroup({ cookies: astro(cookieJar()), userId: 'u1', orgId: 'acme' })).toBeNull();
  });

  it('stands in the chosen group while it is the person’s, with one group too', async () => {
    bind([group('main', 'Acme', { default: true }), group('client', 'Client')], { singular: 'workspace', plural: 'workspaces' });
    const jar = cookieJar();
    expect((await currentAccessGroup({ cookies: astro(jar), userId: 'u1', orgId: 'acme' }))?.current.name).toBe('Acme');
    rememberAccessGroup(astro(jar), 'u1', 'acme', 'client');
    const chosen = await currentAccessGroup({ cookies: astro(jar), userId: 'u1', orgId: 'acme' });
    expect(chosen?.current.id).toBe('client');
    expect(chosen?.words).toEqual({ singular: 'workspace', plural: 'workspaces' });
    expect((await currentAccessGroup({ cookies: astro(jar), userId: 'u1', orgId: 'acme', site: { access_group: 'main' } }))?.current.id).toBe('main');

    bind([group('f3b0c0de-0000-4000-8000-000000000001', 'Acme')]);
    const single = await currentAccessGroup({ cookies: astro(jar), userId: 'u1', orgId: 'acme' });
    expect(single?.groups).toHaveLength(1);
    expect(single?.current.name).toBe('Acme');
  });

  it('names the group a page without a Site stands in for the shared navigation', async () => {
    bind([group('main', 'Acme', { default: true }), group('client', 'Client')]);
    expect(await navigationContext('u1', { orgId: 'acme', site: null })).toEqual({ organization_id: 'acme' });
    expect(await navigationContext('u1', { orgId: 'acme', site: null, preferredGroup: null })).toEqual({ organization_id: 'acme', group_id: 'main' });
    expect(await navigationContext('u1', { orgId: 'acme', site: null, preferredGroup: 'client' })).toEqual({ organization_id: 'acme', group_id: 'client' });
    expect(await navigationContext('u1', { orgId: 'acme', site: null, preferredGroup: 'gone' })).toEqual({ organization_id: 'acme', group_id: 'main' });
  });
});

describe('what the level is called', () => {
  it('is "access group" unless the provider names it', async () => {
    expect(await accessGroupWords()).toEqual({ singular: 'access group', plural: 'access groups' });
    bind([], { singular: ' workspace ', plural: 'workspaces' });
    expect(await accessGroupWords()).toEqual({ singular: 'workspace', plural: 'workspaces' });
  });

  it.each([
    [{ singular: 'workspace' }],
    [{ singular: '', plural: 'workspaces' }],
    [{ singular: '<b>', plural: 'x' }],
    [{ singular: 'w'.repeat(41), plural: 'x' }],
    ['workspace'],
  ])('ignores an unusable label %j', async given => {
    bind([], given);
    expect(await accessGroupWords()).toEqual({ singular: 'access group', plural: 'access groups' });
  });

  it('writes the word in a sentence', () => {
    expect(titled('workspace')).toBe('Workspace');
    expect(withArticle('access group')).toBe('an access group');
    expect(withArticle('workspace')).toBe('a workspace');
  });
});

describe('Sites that name no group', () => {
  const history = () => getStore().listDocs<SiteMemberAuditEntry>(paths.siteMemberAudit('acme', 'old'));

  it('get the default group written on them, with an entry in the access history', async () => {
    const store = getStore();
    await store.setDoc(paths.site('acme', 'old'), site('old'));
    await store.setDoc(paths.site('acme', 'placed'), site('placed', { access_group: 'client' }));
    expect(await writeSiteGroups('acme', 'main', ['old', 'placed', 'missing'])).toBe(1);
    expect((await store.getDoc<Site>(paths.site('acme', 'old')))?.access_group).toBe('main');
    expect((await store.getDoc<Site>(paths.site('acme', 'placed')))?.access_group).toBe('client');
    const [entry] = await history();
    expect(entry).toMatchObject({ action: 'access_group_moved', actor: { kind: 'system' }, from_group: null, to_group: 'main' });
    // Nothing is left to write a second time.
    expect(await writeSiteGroups('acme', 'main', ['old'])).toBe(0);
    expect(await history()).toHaveLength(1);
  });

  it('are written when a person with the default group lists the Organization’s Sites', async () => {
    bind([group('main', 'Acme', { default: true })]);
    await getStore().setDoc(paths.site('acme', 'old'), site('old'));
    const sites = await getStore().listDocs<Site>(paths.sites('acme'));
    expect((await accessDecisions().visibleOrganizationSites('u1', 'acme', sites)).map(entry => entry.id)).toEqual(['old']);
    expect((await getStore().getDoc<Site>(paths.site('acme', 'old')))?.access_group).toBe('main');
  });

  it('stay as they are when the person’s answer names no default group', async () => {
    bind([group('client', 'Client')]);
    await getStore().setDoc(paths.site('acme', 'old'), site('old'));
    const sites = await getStore().listDocs<Site>(paths.sites('acme'));
    expect(await accessDecisions().visibleOrganizationSites('u1', 'acme', sites)).toEqual([]);
    expect((await getStore().getDoc<Site>(paths.site('acme', 'old')))?.access_group).toBeUndefined();
    expect(await history()).toHaveLength(0);
  });

  it('refuses an id that is not a group id', async () => {
    await getStore().setDoc(paths.site('acme', 'old'), site('old'));
    expect(await writeSiteGroups('acme', '../x', ['old'])).toBe(0);
  });
});

describe('GET /app/switch with group_id', () => {
  const call = (jar: Jar, query: string, headers: Record<string, string> = {}) => {
    const url = new URL(`https://portal.example/app/switch?${query}`);
    return (switchTo as unknown as (context: unknown) => Promise<Response>)({ cookies: jar, url, request: new Request(url, { headers }) });
  };

  it('selects one of the person’s groups and ignores any other', async () => {
    bind([group('main', 'Acme', { default: true }), group('client', 'Client')]);
    const jar = cookieJar();
    const response = await call(jar, 'organization_id=acme&group_id=client');
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/app');
    expect(preferredAccessGroup(astro(jar), 'u1', 'acme')).toBe('client');

    await call(jar, 'organization_id=acme&group_id=someone-elses');
    expect(preferredAccessGroup(astro(jar), 'u1', 'acme')).toBe('client');
  });

  it('asks first for a link from another site', async () => {
    bind([group('main', 'Acme', { default: true }), group('client', 'Client')]);
    const jar = cookieJar();
    const response = await call(jar, 'organization_id=acme&group_id=client', { 'sec-fetch-site': 'cross-site' });
    expect(response.status).toBe(200);
    expect(preferredAccessGroup(astro(jar), 'u1', 'acme')).toBeNull();
  });
});
