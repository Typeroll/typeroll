// The people pages while an external access provider decides access
// (lib/access-provider/managed-people.ts): read-only lists for owners and
// administrators, nothing for others, and a page that still works when the
// provider cannot answer.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import type { AccessCapability, AccessMember, AccessMembersQuery, AccessProviderMethods, AccessResult } from '../../lib/access-provider/contract';
import { managedOrganizationMembers, managedSiteAccess, managedSitePeople } from '../../lib/access-provider/managed-people';
import { getStore } from '../../lib/datastore';
import { PORTAL_AUTH_PREFIX } from '../../lib/identity/constants';

const ALL: AccessCapability[] = ['typeroll.site.read', 'typeroll.site.write', 'typeroll.site.design', 'typeroll.site.publish', 'typeroll.site.dns', 'typeroll.site.forms', 'typeroll.site.admin'];
const member = (user_id: string | null, role: AccessMember['role'], internal?: boolean, capabilities: AccessCapability[] = []): AccessMember =>
  ({ user_id, subject: `sub-${user_id}`, name: null, role, ...internal === undefined ? {} : { group: { internal, capabilities } } });

let queries: AccessMembersQuery[];
let answer: (query: AccessMembersQuery) => AccessResult<{ members: AccessMember[] }>;

const service = {
  access: async ({ user_id }: { user_id: string }) => ({ ok: true, value: { organizations: [{ id: 'acme', name: 'Acme', role: user_id === 'editor' ? 'editor' : 'owner',
    groups: [{ id: 'default', name: 'Default', default: true, internal: true, capabilities: ALL }, { id: 'client', name: 'Client', default: false, internal: true, capabilities: ALL }] }] } }),
  members: async (query: AccessMembersQuery) => { queries.push(query); return answer(query); },
} as unknown as AccessProviderMethods;

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  queries = [];
  const store = getStore();
  await store.setDoc(paths.org('acme'), { id: 'acme', name: 'Acme', slug: 'acme', plan: 'free' });
  await store.setDoc(paths.site('acme', 'main'), { name: 'Main', slug: 'main' });
  await store.setDoc(paths.site('acme', 'shop'), { name: 'Shop', slug: 'shop', access_group: 'client' });
  for (const [id, name] of [['owner', 'Olga'], ['editor', 'Edvin'], ['client', '']] as const) {
    await store.setDoc(`${PORTAL_AUTH_PREFIX}_user/${id}`, { id, email: `${id}@example.test`, name, emailVerified: true });
  }
  answer = query => ({ ok: true, value: { members: query.group_id === 'client'
    ? [member('client', null, false, ['typeroll.site.read', 'typeroll.site.write', 'typeroll.site.publish']), member('owner', 'owner', true, ALL)]
    : query.default_group ? [member('owner', 'owner', true, ALL), member('editor', 'editor', true, [])]
      : [member('editor', 'editor'), member('owner', 'owner'), member(null, 'admin')] } });
  _resetExternalAccessForTests();
  setAccessProviderRuntime(() => service);
});
afterEach(() => { setAccessProviderRuntime(null); vi.restoreAllMocks(); });

describe('people with an access provider', () => {
  it('lists the Organization’s members for an owner, asked on their behalf', async () => {
    const result = await managedOrganizationMembers('acme', 'owner');
    expect(result).toMatchObject({ state: 'listed', people: [
      { id: 'owner', name: 'Olga', email: 'owner@example.test', access: 'Owner' },
      { id: 'editor', name: 'Edvin', email: 'editor@example.test', access: 'Editor' },
    ] });
    expect(queries).toEqual([{ organization_id: 'acme', acting_user_id: 'owner' }]);
  });

  it('lists the people of a Site’s access group with what they may do there', async () => {
    expect(await managedSitePeople('acme', { id: 'shop', access_group: 'client' }, 'owner')).toEqual({ state: 'listed', people: [
      { id: 'client', name: 'client@example.test', email: null, access: 'Editor · Publish' },
      { id: 'owner', name: 'Olga', email: 'owner@example.test', access: 'Administrator · Publish · DNS · Form submissions' },
    ] });
    // Without capabilities in the group a person cannot open the Site.
    expect(await managedSitePeople('acme', { id: 'shop' }, 'owner')).toMatchObject({ people: [{ id: 'owner' }] });
    expect(queries.at(-1)).toMatchObject({ default_group: true });
  });

  it('lists external people with the Sites they reach, one question per access group', async () => {
    expect(await managedSiteAccess('acme', 'owner')).toEqual({ state: 'listed', people: [
      { id: 'client', name: 'client@example.test', email: null, access: '', sites: [{ id: 'shop', name: 'Shop', access: 'Editor · Publish' }] },
    ] });
    expect(queries).toHaveLength(2);
  });

  it('names nobody to others, and does not ask the provider', async () => {
    for (const result of await Promise.all([managedOrganizationMembers('acme', 'editor'), managedSitePeople('acme', { id: 'shop' }, 'editor'), managedSiteAccess('acme', 'editor')])) {
      expect(result).toEqual({ state: 'not_allowed' });
    }
    expect(queries).toEqual([]);
  });

  it('is unavailable, not an error, when the provider cannot answer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answer = () => ({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } });
    expect(await managedOrganizationMembers('acme', 'owner')).toEqual({ state: 'unavailable' });
    expect(await managedSiteAccess('acme', 'owner')).toEqual({ state: 'unavailable' });
  });
});

describe('the pages', () => {
  const read = (file: string) => fs.readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), 'utf8');

  it('render inside the portal shell with the provider’s list instead of Core’s controls', () => {
    for (const [file, list] of [
      ['pages/app/settings/members.astro', 'managedOrganizationMembers(orgId, session.userId, t)'],
      ['pages/app/settings/people.astro', 'managedSiteAccess(orgId, session.userId, t)'],
      ['pages/app/sites/[siteId]/settings/people.astro', 'managedSitePeople(orgId, site, ctx.session.userId, t)'],
    ]) {
      const page = read(file!);
      expect(page).toContain('<AppLayout');
      expect(page).toContain(list!);
      expect(page).toContain('<ManagedPeople');
    }
    const component = read('components/ManagedPeople.astro');
    expect(component).toContain("t('core.managed_people.managed_in', { provider: name })");
    expect(component).toContain("t('core.managed_people.manage_members', { provider: name })");
    expect(component).not.toMatch(/<(?:form|button|select|input)/);
  });

  it('say on an invitation link that the provider invites now, without reading the invitation', () => {
    for (const file of ['pages/join/organization.astro', 'pages/join/site.astro']) {
      expect(read(file)).toContain('token && !managed ?');
      expect(read(file)).toContain('{managed ? <ManagedInvitation signedIn={!!identity?.emailVerified} /> :');
    }
    const component = read('components/ManagedInvitation.astro');
    expect(component).toContain("t('core.join.managed.body', { provider: name })");
    expect(component).toContain("signedIn ? '/app' : '/login'");
  });

  it('offer no sharing between Organizations: the page points to the Site’s people, and nothing links to it', () => {
    const sharing = read('pages/app/sites/[siteId]/settings/sharing.astro');
    expect(sharing).toContain('const shares = managed ? [] :');
    const [managed, core] = sharing.slice(sharing.indexOf('{managed ? (')).split(') : <SharingManager');
    expect(core).toBeDefined();
    expect(managed).toContain("/settings/people`}>{t('site.sharing.see_people')}</a>");
    expect(managed).not.toMatch(/<(?:form|button|select|input)|client:/);
    const settings = read('pages/app/sites/[siteId]/settings.astro');
    const link = settings.indexOf('/settings/sharing`}');
    expect(settings.slice(settings.lastIndexOf('{!siteMember', link), link)).toContain('{!siteMember && !externalAccessActive() && ');
  });

  // Every control that calls a switched-off route (MEMBERSHIP_API_PATHS) and the pages that show it.
  it('show no control of Core’s own people management', () => {
    for (const [file, control] of [
      ['pages/app/settings/members.astro', /people \? \([\s\S]*\) : <OrganizationMembers/],
      ['pages/app/sites/[siteId]/settings/people.astro', /people \? \([\s\S]*\) : <div[\s\S]*<SiteMembersManager/],
      ['pages/app/sites/[siteId]/settings/sharing.astro', /managed \? \([\s\S]*\) : <SharingManager/],
      ['pages/onboarding.astro', /managed \? \([\s\S]*\) : \([\s\S]*<OnboardingForm/],
      ['pages/join/organization.astro', /managed \? <ManagedInvitation[\s\S]*<OrganizationInviteAccept/],
      ['pages/join/site.astro', /managed \? <ManagedInvitation[\s\S]*<SiteInviteAccept/],
    ] as const) expect(read(file), file).toMatch(control);
    const pages = Object.keys(import.meta.glob('../../{pages,layouts,components}/**/*.{astro,tsx}'));
    const using = pages.filter(file => /<(?:OrganizationMembers|SiteMembersManager|SharingManager|OnboardingForm|OrganizationInviteAccept|SiteInviteAccept)\b/.test(read(file.replace('../../', ''))));
    expect(using.map(file => file.replace('../../', '')).sort()).toEqual([
      'pages/app/settings/members.astro', 'pages/app/sites/[siteId]/settings/people.astro', 'pages/app/sites/[siteId]/settings/sharing.astro',
      'pages/join/organization.astro', 'pages/join/site.astro', 'pages/onboarding.astro',
    ]);
  });
});
