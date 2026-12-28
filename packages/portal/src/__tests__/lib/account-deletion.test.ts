// Deleting an account: by the person on /account/delete (lib/account-deletion.ts, POST /api/account/delete), and
// with provider-only sign-in by a signed event of the identity provider (lib/access-provider/access-events.ts),
// which also reports changed access.
// Offline: Better Auth over an in-memory store and the fake OpenID Connect provider.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AstroCookies } from 'astro';
import { paths } from '@typeroll/shared';
import { setRuntimeStore, type ReadWriteStore } from '../../lib/datastore';
import { Browser, ORIGIN, memoryStore } from '../helpers/identity';
import { OIDC_CLIENT, OIDC_ISSUER, fakeOidcProvider, type FakeOidcProvider, type OidcPerson } from '../helpers/oidc-provider';
import { getPortalAuth, _resetPortalAuthForTests, type PortalAuth } from '../../lib/identity/portal-auth';
import { _setAccountMailSenderForTests } from '../../lib/identity/account-mail';
import { enforceCsrf } from '../../lib/csrf';
import { safeReturnPath } from '../../lib/return-path';
import { organizationsLeftBehind, partlyDoneMessage, removeAccount } from '../../lib/account-deletion';
import { POST as organizationInvites } from '../../pages/api/v1/organization/invites';
import { activateMobileDevice, createApiKey, createMobileDevice, createPersonalConnection, verifyApiToken } from '../../lib/api-keys';
import { deviceHash } from '../../lib/mobile-app';
import { accessEventNames } from '../../lib/access-provider/access-events';
import { ORGANIZATION_SITES_EVENT } from '../../lib/access-provider/organization-sites';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import { ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION, type AccessProviderMethods } from '../../lib/access-provider/contract';
import { POST as deleteRoute } from '../../pages/api/account/delete';
import { POST as eventRoute } from '../../pages/api/access-provider/access-events';
import { accessDecisions } from '../../lib/access-provider';
import { _newIsolateForTests, _sharedAccessPathForTests } from '../../lib/access-provider/external';
import { MemberError, listMembers, memberRole, removeMember } from '../../lib/members';
import { GET as switchRoute } from '../../pages/app/switch';

const organizationRole = (userId: string, orgId: string) => memberRole(orgId, userId);
import { createInvite, listInvites } from '../../lib/invite';
import { joinOrganization } from '../../lib/organization-onboarding';
import { SiteMemberError, acceptSiteInvite, createSiteInvite, siteInviteTokenFromInput } from '../../lib/site-members';

const SECRET = 'test-auth-secret-0123456789abcdef-0123456789';
const PROVIDER_ID = 'example-id';
const PASSWORD = 'correct horse battery';
const ADA = { sub: 'person-ada', email: 'ada@example.test', email_verified: true };
const GRACE = { sub: 'person-grace', email: 'grace@example.test', email_verified: true };

let store: ReadWriteStore;
let provider: FakeOidcProvider;
let mail: string[];
let forget: AccessProviderMethods['forget'];
let organizations: Array<Record<string, unknown>>;
let accessCalls: string[];
/** What the provider's `access` refuses with, per user id. */
const refusals = new Map<string, string>();
const service: AccessProviderMethods = {
  describe: async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null } }),
  members: async () => ({ ok: true, value: { members: [] } }),
  forget: input => forget(input),
  signedIn: async () => ({ ok: true, value: { stored: true } }),
  access: async person => { accessCalls.push(person.user_id); return (refusals.get(person.user_id) ? { ok: false, error: { code: refusals.get(person.user_id), status: 401, message: 'refused' } } : { ok: true, value: { organizations } }) as never; },
  organizationFor: async ({ provider_organization_id }) => ({ ok: true, value: { organization: provider_organization_id === 'provider-acme' ? { id: 'acme', default_group_id: 'team' } : null } }),
};
const ACCESS_CHANGED = 'urn:example:event:access-changed';
const ACCOUNT_DELETED = 'urn:example:event:account-deleted';

function configure(mode: 'standard' | 'provider_only') {
  vi.stubEnv('AUTH_SECRET', SECRET);
  vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
  if (mode === 'provider_only') {
    vi.stubEnv('OIDC_SIGNIN_ISSUER', OIDC_ISSUER);
    vi.stubEnv('OIDC_SIGNIN_CLIENT_ID', OIDC_CLIENT.clientId);
    vi.stubEnv('OIDC_SIGNIN_CLIENT_SECRET', OIDC_CLIENT.clientSecret);
    vi.stubEnv('OIDC_SIGNIN_PROVIDER_ID', PROVIDER_ID);
    vi.stubEnv('OIDC_SIGNIN_NAME', 'Example ID');
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'enforce');
    vi.stubEnv('ACCESS_PROVIDER_EVENT_ACCESS_CHANGED', ACCESS_CHANGED);
    vi.stubEnv('ACCESS_PROVIDER_EVENT_ACCOUNT_DELETED', ACCOUNT_DELETED);
    setAccessProviderRuntime(() => service);
  }
  _resetExternalAccessForTests();
  _resetPortalAuthForTests();
  return getPortalAuth()!;
}

function requestCookies(jar: Map<string, string>) {
  return {
    get: (name: string) => { const value = jar.get(name); return value === undefined ? undefined : { value: decodeURIComponent(value) }; },
    set: (name: string, value: string) => { jar.set(name, encodeURIComponent(value)); },
    delete: (name: string) => { jar.delete(name); },
    has: (name: string) => jar.has(name),
  } as unknown as AstroCookies;
}

async function sessionUser(browser: Browser) {
  const response = await browser.request('/api/auth/get-session');
  return ((await response.json()) as { user: { id: string; email: string } } | null)?.user ?? null;
}

async function passwordSession(auth: PortalAuth, email: string) {
  const browser = new Browser(auth.handler, '198.51.100.9');
  await browser.post('/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Password Person' });
  const link = mail.at(-1)!.match(/https?:\/\/\S+/)![0]!.replace(ORIGIN, '');
  const confirming = new Browser(auth.handler);
  confirming.cookies = new Map(browser.cookies);
  await confirming.request(link);
  expect((await browser.post('/api/auth/sign-in/email', { email, password: PASSWORD })).status).toBe(200);
  return { browser, userId: (await sessionUser(browser))!.id };
}

async function providerSignIn(auth: PortalAuth, person: OidcPerson) {
  const browser = new Browser(auth.handler, '198.51.100.30');
  provider.state.person = person;
  const started = await browser.post('/api/auth/sign-in/social', { provider: PROVIDER_ID, callbackURL: '/app' });
  const authorization = provider.authorize((await started.json() as { url: string }).url);
  const callback = await browser.request(`/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=${encodeURIComponent(authorization.searchParams.get('state')!)}`);
  expect(callback.status).toBe(302);
  return { browser, userId: (await sessionUser(browser))!.id };
}

async function join(orgId: string, userId: string, role: 'owner' | 'editor' | 'admin', email = `${userId}@example.test`) {
  if (!await store.getDoc(paths.org(orgId))) await store.setDoc(paths.org(orgId), { name: orgId === 'acme' ? 'Acme' : orgId, slug: orgId, plan: 'free' });
  await store.setDoc(`${paths.members(orgId)}/${userId}`, { email, role, joined_at: '2026-01-01T00:00:00.000Z' });
  await store.setDoc(`user_organizations/${encodeURIComponent(userId)}/organizations/${orgId}`, { org_id: orgId });
}

async function device(userId: string) {
  const key = await createMobileDevice(userId, { hash: deviceHash(userId, 'phone-0123456789abcdef'), name: 'Phone' }, 600_000);
  await activateMobileDevice(userId, key.prefix, 20);
  return key.token;
}

const submit = (browser: Browser, fields: Record<string, string>, headers: Record<string, string> = { origin: ORIGIN }) => deleteRoute({
  cookies: requestCookies(browser.cookies),
  request: new Request(`${ORIGIN}/api/account/delete`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields).toString() }),
} as never) as Promise<Response>;
const result = (response: Response) => new URL(response.headers.get('location')!, ORIGIN).searchParams.get('result');
const csrf = (path: string, headers: Record<string, string>, body: string) => enforceCsrf({
  url: new URL(`${ORIGIN}${path}`),
  request: new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body }),
});
const users = () => store.listDocs<{ id: string; email: string }>('auth_user');

beforeEach(() => {
  store = memoryStore();
  mail = [];
  forget = async () => ({ ok: true, value: { forgotten: true } });
  organizations = [];
  accessCalls = [];
  refusals.clear();
  _setAccountMailSenderForTests(async message => { mail.push(message.text); });
  provider = fakeOidcProvider();
  vi.stubGlobal('fetch', provider.fetch);
  setRuntimeStore(() => store);
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setRuntimeStore(null);
  setAccessProviderRuntime(null);
  _setAccountMailSenderForTests(null);
  _resetExternalAccessForTests();
  _resetPortalAuthForTests();
});

describe('a person deletes their own account', () => {
  it('ends every session, token and device, leaves the Organizations, and removes the account', async () => {
    const auth = configure('standard');
    const { browser, userId } = await passwordSession(auth, 'pat@example.test');
    const other = await passwordSession(auth, 'other@example.test');
    await join('acme', userId, 'owner');
    await join('acme', other.userId, 'owner');
    await join('beta', userId, 'editor');
    const token = (await createPersonalConnection(userId, 'Script', 'api_token')).token;
    const phone = await device(userId);
    const theirs = await device(other.userId);
    expect(await verifyApiToken(token)).not.toBeNull();

    const response = await submit(browser, { confirm_email: 'Pat@Example.test' });
    expect(response.status).toBe(303);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(result(response)).toBe('deleted');

    expect(await sessionUser(browser)).toBeNull();
    expect(await verifyApiToken(token)).toBeNull();
    expect(await verifyApiToken(phone)).toBeNull();
    expect((await users()).map(user => user.email)).toEqual(['other@example.test']);
    expect((await store.listDocs('auth_session')).every(session => (session as { userId?: string }).userId === other.userId)).toBe(true);
    expect((await store.listDocs('auth_account')).every(account => (account as { userId?: string }).userId === other.userId)).toBe(true);
    expect(await store.getDoc(`${paths.members('acme')}/${userId}`)).toBeNull();
    expect(await store.getDoc(`${paths.members('beta')}/${userId}`)).toBeNull();
    expect(await store.listDocs(`user_organizations/${userId}/organizations`)).toEqual([]);
    expect(await store.listDocs(`personal_connections/${userId}/connections`)).toEqual([]);
    // Nothing of anyone else.
    expect(await store.getDoc(`${paths.members('acme')}/${other.userId}`)).not.toBeNull();
    expect(await verifyApiToken(theirs)).not.toBeNull();
    expect(await sessionUser(other.browser)).toMatchObject({ email: 'other@example.test' });
    // The address is free again.
    expect((await passwordSession(auth, 'pat@example.test')).userId).not.toBe(userId);
  });

  it('lets the only owner go: the members who remain keep their own roles and access, and nobody is promoted', async () => {
    const auth = configure('standard');
    const { browser, userId } = await passwordSession(auth, 'pat@example.test');
    const admin = await passwordSession(auth, 'admin@example.test');
    const editor = await passwordSession(auth, 'editor@example.test');
    await join('acme', userId, 'owner');
    await join('acme', admin.userId, 'admin', 'admin@example.test');
    await join('acme', editor.userId, 'editor', 'editor@example.test');
    await join('beta', userId, 'editor');
    await join('beta', admin.userId, 'owner');
    const pending = await createInvite({ orgId: 'acme', ttlDays: 7, createdBy: { id: userId }, email: 'new@example.test', role: 'editor' });
    const phone = await device(userId);
    expect(await organizationsLeftBehind({ userId })).toEqual({ withoutMembers: [], withoutOwner: [{ id: 'acme', name: 'Acme', members: 2, membersUrl: '/app/switch?organization_id=acme&to=members' }] });
    // The page recommends making someone else an owner first, and links to that Organization's Members page.
    const opened = await switchRoute({ cookies: requestCookies(browser.cookies), url: new URL(`${ORIGIN}/app/switch?organization_id=acme&to=members`), request: new Request(`${ORIGIN}/app/switch?organization_id=acme&to=members`) } as never) as Response;
    expect(opened.headers.get('location')).toBe('/app/settings/members');
    const elsewhere = await switchRoute({ cookies: requestCookies(browser.cookies), url: new URL(`${ORIGIN}/app/switch?organization_id=not-theirs&to=members`), request: new Request(`${ORIGIN}/app/switch`) } as never) as Response;
    expect(elsewhere.headers.get('location')).toBe('/app');
    const before = JSON.stringify([await store.getDoc(`${paths.members('acme')}/${admin.userId}`), await store.getDoc(`${paths.members('acme')}/${editor.userId}`)]);

    expect(result(await submit(browser, { confirm_email: 'pat@example.test' }))).toBe('deleted');
    expect(await store.getDoc(`auth_user/${userId}`)).toBeNull();
    expect(await verifyApiToken(phone)).toBeNull();
    for (const org of ['acme', 'beta']) expect(await store.getDoc(`${paths.members(org)}/${userId}`), org).toBeNull();
    expect(JSON.stringify([await store.getDoc(`${paths.members('acme')}/${admin.userId}`), await store.getDoc(`${paths.members('acme')}/${editor.userId}`)])).toBe(before);
    expect(await organizationRole(admin.userId, 'acme')).toBe('admin');
    expect(await organizationRole(editor.userId, 'acme')).toBe('editor');
    expect((await listMembers('acme')).map(member => member.role).sort()).toEqual(['admin', 'editor']);
    // The administrator who remains still manages people; an invitation there stays theirs to revoke.
    expect((await listInvites('acme')).find(invite => invite.id === pending.inviteId)?.revoked_at ?? null).toBeNull();
    await removeMember('acme', { userId: admin.userId, role: 'admin' }, editor.userId);
    expect(await store.getDoc('organizations/acme')).not.toBeNull();
  });

  it('lets the only member go: the Organization and its Sites stay, and its pending invitations are revoked', async () => {
    const auth = configure('standard');
    const { browser, userId } = await passwordSession(auth, 'pat@example.test');
    const other = await passwordSession(auth, 'other@example.test');
    await join('acme', userId, 'owner', 'pat@example.test');
    await store.setDoc(paths.site('acme', 'shop'), { name: 'Shop', slug: 'shop', created_at: '2026-01-01T00:00:00.000Z' });
    await store.setDoc(paths.site('acme', 'blog'), { name: 'Blog', slug: 'blog', created_at: '2026-01-01T00:00:00.000Z' });
    const invitation = await createInvite({ orgId: 'acme', ttlDays: 7, createdBy: { id: userId }, role: 'admin' });
    const orgKey = await createApiKey({ orgId: 'acme', siteId: null, name: 'Automation', createdBy: userId });
    const siteInvitation = await createSiteInvite({ ref: { orgId: 'acme', siteId: 'shop' }, actor: { kind: 'org_member', userId, role: 'owner' } as never, via: 'portal', body: { email: 'other@example.test' }, send: false });
    expect(await organizationsLeftBehind({ userId })).toEqual({ withoutMembers: [{ id: 'acme', name: 'Acme', sites: ['Blog', 'Shop'], apiKeys: 1 }], withoutOwner: [] });

    expect(result(await submit(browser, { confirm_email: 'pat@example.test' }))).toBe('deleted');
    expect(await store.getDoc(`auth_user/${userId}`)).toBeNull();
    expect(await listMembers('acme')).toEqual([]);
    expect(await store.getDoc('organizations/acme')).toMatchObject({ name: 'Acme' });
    expect(await store.getDoc(paths.site('acme', 'shop'))).toMatchObject({ name: 'Shop' });
    expect(await store.getDoc(paths.site('acme', 'blog'))).toMatchObject({ name: 'Blog' });
    // Nobody walks into an Organization without members through an invitation its last member left open.
    const joined = await joinOrganization({ userId: other.userId, email: 'other@example.test', displayName: null }, invitation.inviteUrl);
    expect(joined.orgId).toBeUndefined();
    await expect(acceptSiteInvite(siteInviteTokenFromInput(siteInvitation.invite_url), { userId: other.userId, email: 'other@example.test' })).rejects.toBeInstanceOf(SiteMemberError);
    expect(await listMembers('acme')).toEqual([]);
    // The Organization's API key keeps working, but cannot open the Organization again for whoever holds it.
    vi.stubEnv('FORMS_HMAC_SECRET', 'synthetic-forms-secret-with-32-characters!!');
    const byKey = (path: string, body: unknown) => new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { authorization: `Bearer ${orgKey.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(await verifyApiToken(orgKey.token)).not.toBeNull();
    const minted = await (organizationInvites as (context: never) => Promise<Response>)({ request: byKey('/api/v1/organization/invites', { role: 'admin' }) } as never);
    expect(minted.status).toBe(409);
    expect((await minted.json()).code).toBe('organization_without_members');
    await expect(createSiteInvite({ ref: { orgId: 'acme', siteId: 'shop' }, actor: { kind: 'org_key', id: orgKey.key.id }, via: 'api', body: { email: 'new@example.test' }, send: false })).rejects.toMatchObject({ code: 'organization_without_members' });
    expect((await listInvites('acme')).filter(invite => !invite.revoked_at)).toEqual([]);
    // An operator restores an owner with a member document; that person then has the Organization, and the key invites again.
    await join('acme', other.userId, 'owner', 'other@example.test');
    expect((await (organizationInvites as (context: never) => Promise<Response>)({ request: byKey('/api/v1/organization/invites', { role: 'editor' }) } as never)).status).toBe(201);
    expect(await organizationRole(other.userId, 'acme')).toBe('owner');
  });

  it('revokes the invitations nobody could take back: a sole member of any role, and when no owner or administrator stays', async () => {
    const auth = configure('standard');
    const { browser, userId } = await passwordSession(auth, 'pat@example.test');
    const owner = await passwordSession(auth, 'owner@example.test');
    const editor = await passwordSession(auth, 'editor@example.test');
    // solo: Pat is the only member, as an editor (its owner was removed by an operator). The invitations there were an earlier owner's.
    await join('solo', owner.userId, 'owner', 'owner@example.test');
    await store.setDoc(paths.site('solo', 'main'), { name: 'Main', slug: 'main', created_at: '2026-01-01T00:00:00.000Z' });
    const soloSite = await createSiteInvite({ ref: { orgId: 'solo', siteId: 'main' }, actor: { kind: 'org_member', userId: owner.userId, role: 'owner' } as never, via: 'portal', body: { email: 'new@example.test' }, send: false });
    const soloOrg = await createInvite({ orgId: 'solo', ttlDays: 7, createdBy: { id: owner.userId }, role: 'admin' });
    await store.deleteDoc(`${paths.members('solo')}/${owner.userId}`);
    await join('solo', userId, 'editor', 'pat@example.test');
    // team: Pat is the only owner and only an editor stays.
    await join('team', userId, 'owner', 'pat@example.test');
    await join('team', editor.userId, 'editor', 'editor@example.test');
    const teamOrg = await createInvite({ orgId: 'team', ttlDays: 7, createdBy: { id: userId }, role: 'admin' });
    // kept: an administrator stays, so its invitation stays theirs.
    await join('kept', userId, 'owner', 'pat@example.test');
    await join('kept', editor.userId, 'admin', 'editor@example.test');
    const keptOrg = await createInvite({ orgId: 'kept', ttlDays: 7, createdBy: { id: userId }, role: 'editor' });

    expect(result(await submit(browser, { confirm_email: 'pat@example.test' }))).toBe('deleted');
    const open = async (orgId: string, id: string) => !(await listInvites(orgId)).find(invite => invite.id === id)?.revoked_at;
    expect(await open('solo', soloOrg.inviteId)).toBe(false);
    expect(await open('team', teamOrg.inviteId)).toBe(false);
    expect(await open('kept', keptOrg.inviteId)).toBe(true);
    await expect(acceptSiteInvite(siteInviteTokenFromInput(soloSite.invite_url), { userId: owner.userId, email: 'new@example.test' })).rejects.toBeInstanceOf(SiteMemberError);
    expect(await organizationRole(editor.userId, 'team')).toBe('editor');
  });

  it('handles several Organizations at once, and leaving one any other way keeps the last-owner rule', async () => {
    const auth = configure('standard');
    const { browser, userId } = await passwordSession(auth, 'pat@example.test');
    const other = await passwordSession(auth, 'other@example.test');
    await join('aaa', userId, 'editor');
    await join('aaa', other.userId, 'owner');
    await join('bbb', userId, 'owner');
    await join('bbb', other.userId, 'owner');
    await join('ccc', userId, 'owner');
    await join('ccc', other.userId, 'editor');
    await join('zzz', userId, 'owner');
    expect(await organizationsLeftBehind({ userId })).toEqual({
      withoutMembers: [{ id: 'zzz', name: 'zzz', sites: [], apiKeys: 0 }], withoutOwner: [{ id: 'ccc', name: 'ccc', members: 1, membersUrl: '/app/switch?organization_id=ccc&to=members' }],
    });
    // The members routes still refuse the last owner.
    await expect(removeMember('ccc', { userId, role: 'owner' }, userId)).rejects.toMatchObject({ code: 'last_owner' });
    await expect(removeMember('zzz', { userId, role: 'owner' }, userId)).rejects.toMatchObject({ code: 'last_owner' });
    // The exception is for the person's own deletion only: nobody removes another last owner with it.
    await expect(removeMember('ccc', { userId: other.userId, role: 'editor' }, userId, { accountDeleted: true })).rejects.toBeInstanceOf(MemberError);
    expect(result(await submit(browser, { confirm_email: 'pat@example.test' }))).toBe('deleted');
    for (const org of ['aaa', 'bbb', 'ccc', 'zzz']) expect(await store.getDoc(`${paths.members(org)}/${userId}`), org).toBeNull();
    expect(await organizationRole(other.userId, 'ccc')).toBe('editor');
    expect(await organizationRole(other.userId, 'bbb')).toBe('owner');
  });

  it('says what happened when the members change while the deletion runs', async () => {
    const auth = configure('standard');
    const { browser, userId } = await passwordSession(auth, 'pat@example.test');
    await join('acme', userId, 'owner');
    const phone = await device(userId);
    const real = store.compareAndReplaceDoc.bind(store);
    vi.spyOn(store, 'compareAndReplaceDoc').mockImplementation(async (path, ...rest) => path === `${paths.members('acme')}/${userId}` ? false as never : (real as (...args: unknown[]) => never)(path, ...rest));
    // An Organization left and an invitation revoked before the one that fails: the page says all of it.
    await join('aaa', userId, 'owner');
    await createInvite({ orgId: 'aaa', ttlDays: 7, createdBy: { id: userId }, role: 'editor' });
    const stopped = await submit(browser, { confirm_email: 'pat@example.test' });
    expect(result(stopped)).toBe('try_again_signed_out');
    const said = new URL(stopped.headers.get('location')!, ORIGIN).searchParams;
    expect([said.get('left'), said.get('invitations')]).toEqual(['1', 'revoked']);
    expect(partlyDoneMessage(said)).toBe('Your account could not be deleted right now. Your devices, API tokens and AI connections were signed out, you left 1 Organization and pending invitations were revoked. Try again.');
    expect(partlyDoneMessage(new URLSearchParams())).toBe('Your account could not be deleted right now. Your devices, API tokens and AI connections were signed out. Try again.');
    expect(partlyDoneMessage(new URLSearchParams({ left: '3<script>' }))).not.toContain('script');
    expect(await store.getDoc(`${paths.members('aaa')}/${userId}`)).toBeNull();
    expect(await store.getDoc(`auth_user/${userId}`)).not.toBeNull();
    expect(await verifyApiToken(phone)).toBeNull();
    vi.mocked(store.compareAndReplaceDoc).mockRestore();
    expect(result(await submit(browser, { confirm_email: 'pat@example.test' }))).toBe('deleted');
  });

  it('asks for the address, and for the password once the sign-in is older than ten minutes', async () => {
    const auth = configure('standard');
    const { browser } = await passwordSession(auth, 'pat@example.test');
    expect(result(await submit(browser, {}))).toBe('email_mismatch');
    expect(result(await submit(browser, { confirm_email: 'other@example.test' }))).toBe('email_mismatch');
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] });
    expect(result(await submit(browser, { confirm_email: 'pat@example.test' }))).toBe('password_required');
    expect(result(await submit(browser, { confirm_email: 'pat@example.test', password: 'not the password' }))).toBe('password_incorrect');
    expect(await users()).toHaveLength(1);
    expect(result(await submit(browser, { confirm_email: 'pat@example.test', password: PASSWORD }))).toBe('deleted');
    expect(await users()).toHaveLength(0);
  });

  it('needs the portal page and a browser session: no other origin, no credential', async () => {
    const auth = configure('standard');
    const { browser, userId } = await passwordSession(auth, 'pat@example.test');
    const token = (await createPersonalConnection(userId, 'Script', 'api_token')).token;
    const phone = await device(userId);
    expect((await submit(browser, { confirm_email: 'pat@example.test' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await submit(browser, { confirm_email: 'pat@example.test' }, {})).status).toBe(403);
    const nobody = new Browser(auth.handler);
    expect((await submit(nobody, { confirm_email: 'pat@example.test' })).status).toBe(401);
    for (const credential of [token, phone]) {
      expect((await submit(nobody, { confirm_email: 'pat@example.test' }, { origin: ORIGIN, authorization: `Bearer ${credential}` })).status).toBe(401);
    }
    // A form on another site is stopped before the route too.
    const crossSite = csrf('/api/account/delete', { origin: 'https://evil.example' }, 'confirm_email=pat%40example.test');
    expect(crossSite?.status).toBe(403);
    expect(await users()).toHaveLength(1);
    expect(safeReturnPath('/account/delete')).toBe('/account/delete');
  });

  it('is closed with provider-only sign-in: the account is the provider’s', async () => {
    const auth = configure('provider_only');
    const { browser } = await providerSignIn(auth, ADA);
    const response = await submit(browser, { confirm_email: ADA.email });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'account_managed_externally' });
    expect(await sessionUser(browser)).toMatchObject({ email: ADA.email });
  });

  it('keeps an account the access provider cannot let go of, and names no unknown person', async () => {
    const auth = configure('provider_only');
    const { browser, userId } = await providerSignIn(auth, ADA);
    forget = async () => ({ ok: false, error: { code: 'unavailable', message: 'down' } } as never);
    expect(await removeAccount({ userId }, 'provider')).toEqual({ ok: false, code: 'try_again' });
    expect(await sessionUser(browser)).toMatchObject({ email: ADA.email });
    expect(await removeAccount({ userId: 'nobody' }, 'provider')).toEqual({ ok: false, code: 'not_found' });
    expect(await removeAccount({ userId: '../auth_user/x' }, 'provider')).toEqual({ ok: false, code: 'not_found' });
  });
});

describe('events from the identity provider', () => {
  const token = (events: Record<string, unknown>, claims: Record<string, unknown> = {}, options: Parameters<FakeOidcProvider['logoutToken']>[1] = {}) =>
    provider.logoutToken({ exp: Math.floor(Date.now() / 1000) + 120, events, ...claims }, { typ: 'access-event+jwt', ...options });
  const deleted = (accountId: unknown, claims: Record<string, unknown> = {}, options: Parameters<FakeOidcProvider['logoutToken']>[1] = {}) => token({ [ACCOUNT_DELETED]: { account_id: accountId } }, claims, options);
  const changed = (event: Record<string, unknown>) => token({ [ACCESS_CHANGED]: event });
  const report = (value: string, field = 'event_token') => eventRoute({
    request: new Request(`${ORIGIN}/api/access-provider/access-events`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ [field]: value }).toString(),
    }),
  } as never) as Promise<Response>;
  const acme = (role: string) => ({ id: 'acme', name: 'Acme', role, groups: [{ id: 'team', name: 'Team', default: true, internal: true, capabilities: ['typeroll.site.read'] }] });
  const roleIn = (userId: string) => accessDecisions().organizationRole(userId, 'acme');

  it('account deleted: removes that person’s account, sessions, tokens and devices, and nobody else’s', async () => {
    const auth = configure('provider_only');
    const ada = await providerSignIn(auth, ADA);
    const grace = await providerSignIn(auth, GRACE);
    await join('acme', ada.userId, 'owner');
    const phone = await device(ada.userId);
    const connection = (await createPersonalConnection(ada.userId, 'Assistant')).token;
    const theirs = await device(grace.userId);

    const response = await report(deleted(ADA.sub));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ accepted: true, deleted: true });
    expect(await sessionUser(ada.browser)).toBeNull();
    expect(await verifyApiToken(phone)).toBeNull();
    expect(await verifyApiToken(connection)).toBeNull();
    expect((await users()).map(user => user.email)).toEqual([GRACE.email]);
    expect(await store.listDocs(`personal_connections/${ada.userId}/devices`)).toEqual([]);
    // The only owner is not refused: the provider decides who belongs to an Organization.
    expect(await store.getDoc(`${paths.members('acme')}/${ada.userId}`)).toBeNull();
    expect(await sessionUser(grace.browser)).toMatchObject({ email: GRACE.email });
    expect(await verifyApiToken(theirs)).not.toBeNull();
    // Reported again, or for someone unknown here: accepted, nothing to delete.
    expect(await (await report(deleted(ADA.sub))).json()).toEqual({ accepted: true, deleted: false });
    expect(await (await report(deleted('someone-unknown'))).json()).toEqual({ accepted: true, deleted: false });
    expect(await users()).toHaveLength(1);
  });

  it('account deleted: a provider that no longer knows the link does not keep the account here', async () => {
    const auth = configure('provider_only');
    const ada = await providerSignIn(auth, ADA);
    const phone = await device(ada.userId);
    // The account is gone at the provider: its unlink answers an error, or nothing at all.
    for (const answer of [async () => ({ ok: false, error: { code: 'provider_unavailable', message: 'not linked' } } as never), async () => { throw new Error('unreachable'); }] as Array<AccessProviderMethods['forget']>) {
      forget = answer;
      const again = (await users()).length ? ada : await providerSignIn(auth, ADA);
      const response = await report(deleted(ADA.sub));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ accepted: true, deleted: true });
      expect(await sessionUser(again.browser)).toBeNull();
      expect(await users()).toHaveLength(0);
    }
    expect(await verifyApiToken(phone)).toBeNull();
    // The same answer still stops a removal the provider did not ask for.
    const grace = await providerSignIn(auth, GRACE);
    expect(await removeAccount({ userId: grace.userId }, 'provider')).toEqual({ ok: false, code: 'try_again' });
    expect(await sessionUser(grace.browser)).toMatchObject({ email: GRACE.email });
  });

  it('access changed: the next request asks the provider again, for that person or for everyone in the Organization', async () => {
    const auth = configure('provider_only');
    organizations = [acme('editor')];
    await store.setDoc(paths.org('acme'), { name: 'Acme', slug: 'acme', plan: 'free' });
    const ada = await providerSignIn(auth, ADA);
    const grace = await providerSignIn(auth, GRACE);
    expect(await roleIn(ada.userId)).toBe('editor');
    expect(await roleIn(grace.userId)).toBe('editor');
    // Kept: the provider is not asked again, so a change there is not seen.
    organizations = [acme('admin')];
    accessCalls = [];
    expect(await roleIn(ada.userId)).toBe('editor');
    expect(accessCalls).toEqual([]);

    const one = await report(changed({ organization_id: 'provider-acme', account_id: ADA.sub, kind: 'grant' }));
    expect(one.status).toBe(200);
    expect(await one.json()).toEqual({ accepted: true, dropped: 1 });
    expect(await roleIn(ada.userId)).toBe('admin');
    expect(await roleIn(grace.userId)).toBe('editor');
    // Another isolate goes by the store, where the answer was dropped too.
    organizations = [acme('owner')];
    expect((await report(changed({ organization_id: 'provider-acme', account_id: ADA.sub, kind: 'membership' }))).status).toBe(200);
    expect(await store.getDoc(_sharedAccessPathForTests(ada.userId))).toMatchObject({ reason: 'access_changed' });
    _newIsolateForTests();
    expect(await roleIn(ada.userId)).toBe('owner');

    // Without account_id: everyone whose kept answer names the Organization.
    organizations = [acme('admin')];
    expect(await roleIn(grace.userId)).toBe('editor');
    const all = await report(changed({ organization_id: 'provider-acme', kind: 'subscription' }));
    expect(await all.json()).toEqual({ accepted: true, dropped: 2 });
    expect(await roleIn(grace.userId)).toBe('admin');
    expect(await roleIn(ada.userId)).toBe('admin');
    // An Organization or a person unknown here: accepted, nothing to drop. Nobody is signed out by any of it.
    expect(await (await report(changed({ organization_id: 'provider-other' }))).json()).toEqual({ accepted: true, dropped: 0 });
    expect(await (await report(changed({ organization_id: 'provider-acme', account_id: 'someone-unknown' }))).json()).toEqual({ accepted: true, dropped: 0 });
    expect(await sessionUser(ada.browser)).toMatchObject({ email: ADA.email });
    expect(await users()).toHaveLength(2);
  });

  it('refuses everything that is not a fresh event token of the provider for one configured event', async () => {
    const auth = configure('provider_only');
    const ada = await providerSignIn(auth, ADA);
    const now = Math.floor(Date.now() / 1000);
    const refused: Array<[string, Promise<Response>]> = [
      ['a logout token', report(provider.logoutToken({ sub: ADA.sub }))],
      ['a logout token naming the event', report(provider.logoutToken({ exp: now + 120, events: { [ACCOUNT_DELETED]: { account_id: ADA.sub } } }))],
      ['a request token naming the event', report(deleted(ADA.sub, {}, { typ: 'provider-request+jwt' }))],
      ['another key', report(deleted(ADA.sub, {}, { key: provider.otherKey() }))],
      ['another audience', report(deleted(ADA.sub, { aud: 'another-client' }))],
      ['another issuer', report(deleted(ADA.sub, { iss: 'https://elsewhere.example.test' }))],
      ['an event this installation does not know', report(token({ [ORGANIZATION_SITES_EVENT]: { account_id: ADA.sub } }))],
      ['two events', report(token({ [ACCOUNT_DELETED]: { account_id: ADA.sub }, [ACCESS_CHANGED]: { organization_id: 'provider-acme' } }))],
      ['a known event beside an unknown one', report(token({ [ACCOUNT_DELETED]: { account_id: ADA.sub }, 'urn:example:event:other': {} }))],
      ['the account outside the event', report(token({ [ACCOUNT_DELETED]: {} }, { account_id: ADA.sub, sub: ADA.sub }))],
      ['sub instead of account_id', report(token({ [ACCOUNT_DELETED]: { sub: ADA.sub } }))],
      ['an empty account', report(deleted(''))],
      ['an account that is not text', report(deleted(7))],
      ['access changed without an Organization', report(changed({ account_id: ADA.sub }))],
      ['access changed with an account that is not text', report(changed({ organization_id: 'provider-acme', account_id: 7 }))],
      ['no jti', report(deleted(ADA.sub, { jti: undefined }))],
      ['no exp', report(deleted(ADA.sub, { exp: undefined }))],
      ['expired', report(deleted(ADA.sub, { iat: now - 400, exp: now - 280 }))],
      ['too old', report(deleted(ADA.sub, { iat: now - 600, exp: now + 120 }))],
      ['the earlier field name', report(deleted(ADA.sub), 'request_token')],
      ['not a token', report('nonsense')],
    ];
    for (const [what, response] of refused) expect((await response).status, what).toBe(400);
    expect(await sessionUser(ada.browser)).toMatchObject({ email: ADA.email });
    expect(await users()).toHaveLength(1);
  });

  it('acts once per token', async () => {
    const auth = configure('provider_only');
    await providerSignIn(auth, ADA);
    const once = deleted(ADA.sub);
    expect((await report(once)).status).toBe(200);
    // The same person signs up again at the provider; the old report must not delete the new account.
    const again = await providerSignIn(auth, ADA);
    const replay = await report(once);
    expect(replay.status).toBe(400);
    expect(await sessionUser(again.browser)).toMatchObject({ email: ADA.email });
  });

  it('answers 503 and accepts the same token again when the event could not be carried out', async () => {
    const auth = configure('provider_only');
    const ada = await providerSignIn(auth, ADA);
    const same = deleted(ADA.sub);
    const real = store.deleteDoc.bind(store);
    // The store fails while the account is removed; the record of the token itself can still be released.
    const broken = vi.spyOn(store, 'deleteDoc').mockImplementation(async path => { if (path.includes('logout_token')) return real(path); throw new Error('store unavailable'); });
    await join('acme', ada.userId, 'owner');
    const failed = await report(same);
    expect(failed.status).toBe(503);
    expect(failed.headers.get('retry-after')).toBe('2');
    expect(await failed.json()).toMatchObject({ code: 'access_event_unavailable' });
    expect(await users()).toHaveLength(1);
    broken.mockImplementation(real);
    expect(await (await report(same)).json()).toEqual({ accepted: true, deleted: true });
    expect(await users()).toHaveLength(0);
  });

  it('exists only with provider-only sign-in and configured event names, and needs no Origin', async () => {
    configure('standard');
    expect((await report('anything')).status).toBe(404);
    expect(csrf('/api/access-provider/access-events', {}, 'event_token=x')).toBeNull();
    expect(csrf('/api/access-provider/account-events', {}, 'request_token=x')?.status).toBe(403);
    const auth = configure('provider_only');
    await providerSignIn(auth, ADA);
    vi.stubEnv('ACCESS_PROVIDER_EVENT_ACCESS_CHANGED', '');
    vi.stubEnv('ACCESS_PROVIDER_EVENT_ACCOUNT_DELETED', '');
    expect((await report(deleted(ADA.sub))).status).toBe(404);
    // One configured: the other event is not known here.
    vi.stubEnv('ACCESS_PROVIDER_EVENT_ACCESS_CHANGED', ACCESS_CHANGED);
    expect((await report(deleted(ADA.sub))).status).toBe(400);
    expect((await report(changed({ organization_id: 'provider-acme' }))).status).toBe(200);
    // A name that cannot be one closes the address instead of guessing.
    vi.stubEnv('ACCESS_PROVIDER_EVENT_ACCOUNT_DELETED', 'not a uri');
    expect((await report(changed({ organization_id: 'provider-acme' }))).status).toBe(404);
    expect(await users()).toHaveLength(1);
  });

  it('reads the event names from the environment, and names no provider itself', () => {
    expect(accessEventNames({})).toEqual({ accessChanged: null, accountDeleted: null });
    expect(accessEventNames({ ACCESS_PROVIDER_EVENT_ACCESS_CHANGED: ' urn:example:event:tool-access-changed ', ACCESS_PROVIDER_EVENT_ACCOUNT_DELETED: 'https://id.example.test/events/account-deleted' }))
      .toEqual({ accessChanged: 'urn:example:event:tool-access-changed', accountDeleted: 'https://id.example.test/events/account-deleted' });
    for (const value of ['account-deleted', 'urn:', 'urn:a b', `urn:${'x'.repeat(200)}`, 'urn:x"y']) expect(() => accessEventNames({ ACCESS_PROVIDER_EVENT_ACCOUNT_DELETED: value }), value).toThrow();
    expect(() => accessEventNames({ ACCESS_PROVIDER_EVENT_ACCESS_CHANGED: 'urn:example:event:x', ACCESS_PROVIDER_EVENT_ACCOUNT_DELETED: 'urn:example:event:x' })).toThrow();
  });
});

describe('when the provider no longer knows a person (on access, never on a schedule)', () => {
  const acme = { id: 'acme', name: 'Acme', role: 'editor', groups: [{ id: 'team', name: 'Team', default: true, internal: true, capabilities: ['typeroll.site.read'] }] };
  const ask = (userId: string) => accessDecisions().organizationRole(userId, 'acme');
  const setUp = async () => {
    const auth = configure('provider_only');
    organizations = [acme];
    await store.setDoc(paths.org('acme'), { name: 'Acme', slug: 'acme', plan: 'free' });
    const ada = await providerSignIn(auth, ADA);
    const grace = await providerSignIn(auth, GRACE);
    return { auth, ada, grace, phone: await device(ada.userId), connection: (await createPersonalConnection(ada.userId, 'Assistant')).token, theirs: await device(grace.userId) };
  };
  /** Another server, and no answer kept for anyone: the next question reaches the provider. */
  const fresh = async (...userIds: string[]) => { _newIsolateForTests(); for (const userId of userIds) await store.deleteDoc(_sharedAccessPathForTests(userId)); };

  it('an ended link signs out the person’s devices and deletes nothing: they may sign in again', async () => {
    const { auth, ada, grace, phone, connection, theirs } = await setUp();
    await fresh(ada.userId);
    refusals.set(ada.userId, 'sign_in_required');
    await expect(ask(ada.userId)).rejects.toMatchObject({ code: 'access_sign_in_required' });
    expect(await verifyApiToken(phone)).toBeNull();
    // The account, its session and its other connections stay: the same answer is given to someone who only removed the link.
    expect(await store.getDoc(`auth_user/${ada.userId}`)).not.toBeNull();
    expect(await sessionUser(ada.browser)).toMatchObject({ email: ADA.email });
    expect(await verifyApiToken(connection)).not.toBeNull();
    expect(await verifyApiToken(theirs)).not.toBeNull();
    expect(await sessionUser(grace.browser)).toMatchObject({ email: GRACE.email });
    // Signing in again is the same account; the device stays signed out until the person signs it in again.
    refusals.clear();
    expect((await providerSignIn(auth, ADA)).userId).toBe(ada.userId);
    expect(await verifyApiToken(phone)).toBeNull();
  });

  it('a provider that says the account is gone has it removed here, as its lost event would have', async () => {
    const { ada, grace, phone, connection, theirs } = await setUp();
    await fresh(ada.userId);
    forget = async () => ({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'already gone' } });
    refusals.set(ada.userId, 'account_deleted');
    await expect(ask(ada.userId)).rejects.toMatchObject({ code: 'access_sign_in_required' });
    expect(await store.getDoc(`auth_user/${ada.userId}`)).toBeNull();
    expect(await sessionUser(ada.browser)).toBeNull();
    expect(await verifyApiToken(phone)).toBeNull();
    expect(await verifyApiToken(connection)).toBeNull();
    expect((await users()).map(user => user.id)).toEqual([grace.userId]);
    expect(await verifyApiToken(theirs)).not.toBeNull();
  });

  it('a provider that cannot answer, or answers anything else, changes nothing', async () => {
    const { ada, phone } = await setUp();
    for (const code of ['provider_unavailable', 'invalid_request', 'deleted', 'ACCOUNT_DELETED', 'not_found']) {
      await fresh(ada.userId);
      refusals.set(ada.userId, code);
      await expect(ask(ada.userId), code).rejects.toMatchObject({ code: 'access_provider_unavailable' });
      expect(await store.getDoc(`auth_user/${ada.userId}`), code).not.toBeNull();
      expect(await verifyApiToken(phone), code).not.toBeNull();
    }
  });

  it('does nothing without provider-only sign-in', async () => {
    configure('standard');
    const { providerNoLongerKnows } = await import('../../lib/access-provider/unlinked');
    const auth = getPortalAuth()!;
    const { userId } = await passwordSession(auth, 'pat@example.test');
    const phone = await device(userId);
    await providerNoLongerKnows(userId, 'account_deleted');
    await providerNoLongerKnows(userId, 'sign_in_required');
    expect(await store.getDoc(`auth_user/${userId}`)).not.toBeNull();
    expect(await verifyApiToken(phone)).not.toBeNull();
  });
});
