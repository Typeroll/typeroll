// What a person does with their own account from the Typeroll app (lib/mobile-account.ts, /api/v1/account):
// only a device of the app is accepted, for the person it belongs to. Offline: Better Auth over an in-memory store.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { setRuntimeStore, type ReadWriteStore } from '../../lib/datastore';
import { Browser, memoryStore } from '../helpers/identity';
import { getPortalAuth, _resetPortalAuthForTests, type PortalAuth } from '../../lib/identity/portal-auth';
import { _setAccountMailSenderForTests } from '../../lib/identity/account-mail';
import { activateMobileDevice, createMobileDevice, createPersonalConnection, listMobileDevices, revokePersonalConnection, verifyApiToken } from '../../lib/api-keys';
import { issueToken, signClientId } from '../../lib/mcp-tokens';
import { MOBILE_CLIENT_ID, deviceHash } from '../../lib/mobile-app';
import { APP_DEVICE_REQUIRED } from '../../lib/mobile-account';
import { createInvite } from '../../lib/invite';
import { createSiteInvite } from '../../lib/site-members';
import { enforceCsrf } from '../../lib/csrf';
import * as accountRoute from '../../pages/api/v1/account/index';
import { GET as devicesRoute } from '../../pages/api/v1/account/devices/index';
import { DELETE as deviceRoute } from '../../pages/api/v1/account/devices/[deviceId]';
import { GET as sessionsRoute } from '../../pages/api/v1/account/sessions/index';
import { DELETE as sessionRoute } from '../../pages/api/v1/account/sessions/[sessionId]';
import { POST as organizationsRoute } from '../../pages/api/v1/account/organizations';
import { POST as organizationInvitationsRoute } from '../../pages/api/v1/account/organization-invitations';
import { POST as siteInvitationsRoute } from '../../pages/api/v1/account/site-invitations';
import { POST as organizationKeys } from '../../pages/api/v1/organization/api-keys/index';

const ORIGIN = 'https://portal.example.test';
const AUDIENCE = `${ORIGIN}/api/v1`;
const PASSWORD = 'correct horse battery';

let store: ReadWriteStore;
let mail: string[];
let auth: PortalAuth;

async function sessionUser(browser: Browser) {
  const response = await browser.request('/api/auth/get-session');
  return ((await response.json()) as { user: { id: string; email: string } } | null)?.user ?? null;
}

async function person(email: string, name = 'Password Person') {
  const browser = new Browser(auth.handler, '198.51.100.9');
  await browser.post('/api/auth/sign-up/email', { email, password: PASSWORD, name });
  const link = mail.at(-1)!.match(/https?:\/\/\S+/)![0]!.replace(ORIGIN, '');
  const confirming = new Browser(auth.handler);
  confirming.cookies = new Map(browser.cookies);
  await confirming.request(link);
  expect((await browser.post('/api/auth/sign-in/email', { email, password: PASSWORD })).status).toBe(200);
  return { browser, userId: (await sessionUser(browser))!.id, email };
}

/** A signed-in device of the Typeroll app and its access token. */
async function device(userId: string, name = 'Phone') {
  const key = await createMobileDevice(userId, { hash: deviceHash(userId, `${name}-0123456789abcdef`), name, platform: 'ios' }, 600_000);
  await activateMobileDevice(userId, key.prefix, 20);
  return { id: key.prefix, key: key.token, token: issueToken({ apiKey: key.token, audience: AUDIENCE, kind: 'access', clientId: MOBILE_CLIENT_ID, scope: 'mobile' }).token };
}

type Route = (context: never) => Response | Promise<Response>;
function call(route: Route, path: string, token: string | null, init: { method?: string; body?: unknown; params?: Record<string, string>; headers?: Record<string, string> } = {}) {
  const url = new URL(`${ORIGIN}${path}`);
  const request = new Request(url, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.body === undefined ? {} : { 'content-type': 'application/json' }), ...init.headers },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  return route({ request, url, params: init.params ?? {}, cookies: {} } as never) as Promise<Response>;
}

async function join(orgId: string, userId: string, role: 'owner' | 'editor', email: string) {
  if (!await store.getDoc(paths.org(orgId))) await store.setDoc(paths.org(orgId), { name: orgId, slug: orgId, plan: 'free', roles_enforced: true });
  await store.setDoc(`${paths.members(orgId)}/${userId}`, { email, role, joined_at: '2026-01-01T00:00:00.000Z' });
  await store.setDoc(`user_organizations/${encodeURIComponent(userId)}/organizations/${orgId}`, { org_id: orgId });
}

beforeEach(() => {
  store = memoryStore();
  mail = [];
  _setAccountMailSenderForTests(async message => { mail.push(message.text); });
  setRuntimeStore(() => store);
  vi.stubEnv('AUTH_SECRET', 'test-auth-secret-0123456789abcdef-0123456789');
  vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
  vi.stubEnv('MCP_OAUTH_SIGNING_KEY', 'synthetic-mobile-app-signing-key-32-characters!!');
  vi.stubEnv('FORMS_HMAC_SECRET', 'synthetic-forms-secret-0123456789abcdef');
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  _resetPortalAuthForTests();
  auth = getPortalAuth()!;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setRuntimeStore(null);
  _setAccountMailSenderForTests(null);
  _resetPortalAuthForTests();
});

describe('who may use the account routes', () => {
  const routes: Array<[string, Route, string, { method?: string; body?: unknown; params?: Record<string, string> }]> = [
    ['read the account', accountRoute.GET as Route, '/api/v1/account', {}],
    ['change the name', accountRoute.PATCH as Route, '/api/v1/account', { method: 'PATCH', body: { name: 'Mallory' } }],
    ['list devices', devicesRoute as Route, '/api/v1/account/devices', {}],
    ['sign out a device', deviceRoute as Route, '/api/v1/account/devices/x', { method: 'DELETE', params: { deviceId: 'x' } }],
    ['list sessions', sessionsRoute as Route, '/api/v1/account/sessions', {}],
    ['end a session', sessionRoute as Route, '/api/v1/account/sessions/x', { method: 'DELETE', params: { sessionId: 'x' } }],
    ['create an Organization', organizationsRoute as Route, '/api/v1/account/organizations', { body: { name: 'Mallory Ltd' } }],
    ['accept an Organization invitation', organizationInvitationsRoute as Route, '/api/v1/account/organization-invitations', { body: { token: 'x' } }],
    ['accept a Site invitation', siteInvitationsRoute as Route, '/api/v1/account/site-invitations', { body: { token: 'x' } }],
  ];

  it('accepts only an access token of a signed-in device of the Typeroll app', async () => {
    const pat = await person('pat@example.test');
    await join('acme', pat.userId, 'owner', pat.email);
    const phone = await device(pat.userId);
    const signedOut = await device(pat.userId, 'Old phone');
    await revokePersonalConnection(pat.userId, signedOut.id);
    const personal = (await createPersonalConnection(pat.userId, 'Script', 'api_token')).token;
    const connection = (await createPersonalConnection(pat.userId, 'Assistant')).token;
    const refused: Array<[string, string | null, number]> = [
      ['no credential', null, 401],
      ['a personal API token', personal, 403],
      ['an AI connection’s key', connection, 403],
      ['the device’s own key', phone.key, 403],
      ['an MCP token of an AI connection', issueToken({ apiKey: connection, audience: `${ORIGIN}/api/mcp`, kind: 'access', clientId: signClientId(['https://client.test/callback']) }).token, 401],
      ['an app token for the MCP address', issueToken({ apiKey: phone.key, audience: `${ORIGIN}/api/mcp`, kind: 'access', clientId: MOBILE_CLIENT_ID, scope: 'mobile' }).token, 401],
      ['an app token of another server', issueToken({ apiKey: phone.key, audience: 'https://other.test/api/v1', kind: 'access', clientId: MOBILE_CLIENT_ID, scope: 'mobile' }).token, 401],
      ['an app-shaped token around a personal token', issueToken({ apiKey: personal, audience: AUDIENCE, kind: 'access', clientId: MOBILE_CLIENT_ID, scope: 'mobile' }).token, 401],
      ['a refresh token of the app', issueToken({ apiKey: phone.key, audience: AUDIENCE, kind: 'refresh', clientId: MOBILE_CLIENT_ID, scope: 'mobile' }).token, 401],
      ['a signed-out device', signedOut.token, 401],
      ['a forged token', 'trm1_not-a-token', 401],
    ];
    for (const [what, route, path, init] of routes) {
      for (const [who, token, status] of refused) {
        const response = await call(route, path, token, init);
        expect(response.status, `${what} with ${who}`).toBe(status);
        if (status === 403) expect((await response.json()).code).toBe(APP_DEVICE_REQUIRED);
      }
    }
    // Nothing happened.
    expect(await store.getDoc(paths.org('mallory-ltd'))).toBeNull();
    expect(await (await auth.$context).internalAdapter.findUserById(pat.userId)).toMatchObject({ name: 'Password Person' });
    // The device itself is let in.
    expect((await call(accountRoute.GET as Route, '/api/v1/account', phone.token)).status).toBe(200);
  });

  it('stops with the account: a changed password or a disabled account ends the device', async () => {
    const pat = await person('pat@example.test');
    const phone = await device(pat.userId);
    expect((await call(accountRoute.GET as Route, '/api/v1/account', phone.token)).status).toBe(200);
    await store.updateDoc(`auth_user/${pat.userId}`, { credentialsValidAfter: new Date(Date.now() + 1000).toISOString() });
    expect((await call(accountRoute.GET as Route, '/api/v1/account', phone.token)).status).toBe(401);
    const again = await device(pat.userId, 'New phone');
    await store.updateDoc(`auth_user/${pat.userId}`, { credentialsValidAfter: null, disabled: true });
    expect((await call(accountRoute.GET as Route, '/api/v1/account', again.token)).status).toBe(401);
  });

  it('is reached without an Origin only with the app’s token, and mints no credential', async () => {
    const pat = await person('pat@example.test');
    await join('acme', pat.userId, 'owner', pat.email);
    const phone = await device(pat.userId);
    const csrf = (headers: Record<string, string>) => enforceCsrf({ url: new URL(`${ORIGIN}/api/v1/account`), request: new Request(`${ORIGIN}/api/v1/account`, { method: 'PATCH', headers }) });
    expect(csrf({ authorization: `Bearer ${phone.token}` })).toBeNull();
    expect(csrf({})?.status).toBe(403);
    // Keys are created in the portal, also for the app.
    const refused = await call(organizationKeys as Route, '/api/v1/organization/api-keys', phone.token, { body: { name: 'From the app' }, headers: { 'Typeroll-Organization': 'acme' } });
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe('create_key_in_portal');
  });
});

describe('the person’s own account', () => {
  it('shows who is signed in and changes their name, also where Organizations show it', async () => {
    const pat = await person('pat@example.test');
    await join('acme', pat.userId, 'editor', pat.email);
    const phone = await device(pat.userId);
    const read = await call(accountRoute.GET as Route, '/api/v1/account', phone.token);
    expect(read.headers.get('cache-control')).toBe('no-store');
    expect(await read.json()).toEqual({
      account: { id: pat.userId, email: pat.email, name: 'Password Person', language: null, name_editable: true, can_create_organization: true, can_accept_invitations: true, account_deletion_url: `${ORIGIN}/account/delete` },
      device_id: phone.id,
    });
    for (const name of ['', '   ', 'x'.repeat(81), '<b>Pat</b>', 7]) {
      expect((await call(accountRoute.PATCH as Route, '/api/v1/account', phone.token, { method: 'PATCH', body: { name } })).status, String(name)).toBe(400);
    }
    const changed = await call(accountRoute.PATCH as Route, '/api/v1/account', phone.token, { method: 'PATCH', body: { name: '  Pat   Example ' } });
    expect(changed.status).toBe(200);
    expect((await changed.json()).account.name).toBe('Pat Example');
    expect((await (await call(accountRoute.GET as Route, '/api/v1/account', phone.token)).json()).account.name).toBe('Pat Example');
    expect(await store.getDoc(`${paths.members('acme')}/${pat.userId}`)).toMatchObject({ display_name: 'Pat Example', role: 'editor' });
  });

  it('lists the person’s devices and signs out one of their own, never another person’s', async () => {
    const pat = await person('pat@example.test');
    const other = await person('other@example.test');
    const phone = await device(pat.userId);
    const tablet = await device(pat.userId, 'Tablet');
    const theirs = await device(other.userId, 'Their phone');
    const token = await createPersonalConnection(pat.userId, 'Script', 'api_token');
    const listed = await (await call(devicesRoute as Route, '/api/v1/account/devices', phone.token)).json() as { devices: Array<Record<string, unknown>> };
    expect(listed.devices.map(entry => [entry.id, entry.name, entry.platform, entry.current]).sort()).toEqual([[phone.id, 'Phone', 'ios', true], [tablet.id, 'Tablet', 'ios', false]].sort());
    expect(JSON.stringify(listed)).not.toContain('typeroll_live_');
    expect(JSON.stringify(listed)).not.toContain('device_hash');
    const signOut = (id: string) => call(deviceRoute as Route, `/api/v1/account/devices/${id}`, phone.token, { method: 'DELETE', params: { deviceId: id } });
    // Another person's device, a token that is no device, and nonsense are not found.
    for (const id of [theirs.id, token.prefix, 'nope', '../x']) expect((await signOut(id)).status, id).toBe(404);
    expect(await verifyApiToken(theirs.key)).not.toBeNull();
    expect(await verifyApiToken(token.token)).not.toBeNull();
    expect((await signOut(tablet.id)).status).toBe(200);
    expect(await verifyApiToken(tablet.key)).toBeNull();
    expect((await call(accountRoute.GET as Route, '/api/v1/account', tablet.token)).status).toBe(401);
    expect((await signOut(tablet.id)).status).toBe(404);
    // The device signs itself out.
    expect((await signOut(phone.id)).status).toBe(200);
    expect((await call(devicesRoute as Route, '/api/v1/account/devices', phone.token)).status).toBe(401);
    expect(await listMobileDevices(pat.userId)).toEqual([]);
  });

  it('lists the person’s browsers and ends one of their own, without ever showing a session token', async () => {
    const pat = await person('pat@example.test');
    const other = await person('other@example.test');
    const phone = await device(pat.userId);
    const rows = await store.listDocs<{ id: string; userId: string; token: string }>('auth_session');
    const mine = rows.filter(row => row.userId === pat.userId);
    const theirs = rows.find(row => row.userId === other.userId)!;
    const listed = await call(sessionsRoute as Route, '/api/v1/account/sessions', phone.token);
    const text = await listed.text();
    expect((JSON.parse(text) as { sessions: Array<{ id: string }> }).sessions.map(session => session.id).sort()).toEqual(mine.map(row => row.id).sort());
    for (const row of rows) expect(text).not.toContain(row.token);
    const end = (id: string) => call(sessionRoute as Route, `/api/v1/account/sessions/${id}`, phone.token, { method: 'DELETE', params: { sessionId: id } });
    expect((await end(theirs.id)).status).toBe(404);
    expect((await end('../auth_user')).status).toBe(404);
    expect(await sessionUser(other.browser)).not.toBeNull();
    for (const row of mine) expect((await end(row.id)).status).toBe(200);
    expect(await sessionUser(pat.browser)).toBeNull();
    // The device stays signed in: a browser session is not the device.
    expect((await call(accountRoute.GET as Route, '/api/v1/account', phone.token)).status).toBe(200);
  });
});

describe('a person without an Organization', () => {
  it('creates one and owns it; a retry with the same key creates no second one', async () => {
    const pat = await person('pat@example.test');
    const phone = await device(pat.userId);
    const create = (name: unknown, key?: string) => call(organizationsRoute as Route, '/api/v1/account/organizations', phone.token, { body: { name }, headers: key ? { 'Idempotency-Key': key } : {} });
    expect((await create('')).status).toBe(400);
    expect((await create('x'.repeat(81))).status).toBe(400);
    const created = await create('Pat & Co', 'first');
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ organization: { id: 'pat-co', name: 'Pat & Co' } });
    expect(await store.getDoc(`${paths.members('pat-co')}/${pat.userId}`)).toMatchObject({ role: 'owner', email: pat.email });
    expect(await (await create('Pat & Co', 'first')).json()).toEqual({ organization: { id: 'pat-co', name: 'Pat & Co' }, reused: true });
    expect((await store.listDocs(`user_organizations/${pat.userId}/organizations`)).map(entry => entry.id)).toEqual(['pat-co']);
    // An installation by invitation refuses, as in the portal.
    vi.stubEnv('ORGANIZATION_CREATION', 'invited');
    const refused = await create('Another', 'second');
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe('organization_creation_by_invitation');
    expect((await (await call(accountRoute.GET as Route, '/api/v1/account', phone.token)).json()).account.can_create_organization).toBe(false);
  });

  it('accepts an invitation to an Organization, with the invitation’s own rules', async () => {
    const owner = await person('owner@example.test');
    await join('acme', owner.userId, 'owner', owner.email);
    const pat = await person('pat@example.test');
    const phone = await device(pat.userId);
    const accept = (token: unknown) => call(organizationInvitationsRoute as Route, '/api/v1/account/organization-invitations', phone.token, { body: { token } });
    expect((await accept('')).status).toBe(400);
    expect((await accept('not-an-invitation')).status).toBe(400);
    const forSomeoneElse = await createInvite({ orgId: 'acme', ttlDays: 7, createdBy: { id: owner.userId }, email: 'someone@example.test' });
    expect((await accept(forSomeoneElse.inviteUrl)).status).toBeGreaterThanOrEqual(400);
    expect(await store.getDoc(`${paths.members('acme')}/${pat.userId}`)).toBeNull();
    const invitation = await createInvite({ orgId: 'acme', ttlDays: 7, createdBy: { id: owner.userId }, email: pat.email, role: 'editor' });
    const accepted = await accept(invitation.inviteUrl);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ organization: { id: 'acme' } });
    expect(await store.getDoc(`${paths.members('acme')}/${pat.userId}`)).toMatchObject({ role: 'editor', email: pat.email });
  });

  it('accepts an invitation to a Site only as the invited person', async () => {
    const owner = await person('owner@example.test');
    await join('acme', owner.userId, 'owner', owner.email);
    await store.setDoc(paths.site('acme', 'main'), { name: 'Main', slug: 'main', created_at: '2026-01-01T00:00:00.000Z' });
    const pat = await person('pat@example.test');
    const other = await person('other@example.test');
    const phone = await device(pat.userId);
    const theirPhone = await device(other.userId);
    const created = await createSiteInvite({ ref: { orgId: 'acme', siteId: 'main' }, actor: { kind: 'org_member', userId: owner.userId, role: 'owner' } as never, via: 'portal', body: { email: pat.email }, send: false });
    const accept = (token: string, body: unknown) => call(siteInvitationsRoute as Route, '/api/v1/account/site-invitations', token, { body });
    expect((await accept(phone.token, {})).status).toBe(400);
    const wrongPerson = await accept(theirPhone.token, { token: created.invite_url });
    expect(wrongPerson.status).toBeGreaterThanOrEqual(400);
    expect(await store.getDoc(paths.siteMember('acme', 'main', other.userId))).toBeNull();
    const accepted = await accept(phone.token, { token: created.invite_url });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ site: { id: 'main', organization_id: 'acme' } });
    expect(await store.getDoc(paths.siteMember('acme', 'main', pat.userId))).not.toBeNull();
  });
});

describe('the record of what the app changed', () => {
  it('names the device like any other credential, in the Organization’s or Site’s audit log and the server log', async () => {
    const lines: Array<Record<string, unknown>> = [];
    const log = vi.spyOn(console, 'log').mockImplementation(line => { try { lines.push(JSON.parse(String(line))); } catch { /* another line */ } });
    const owner = await person('owner@example.test');
    await join('acme', owner.userId, 'owner', owner.email);
    await join('beta', owner.userId, 'owner', owner.email);
    await store.setDoc(paths.site('beta', 'main'), { name: 'Main', slug: 'main', created_at: '2026-01-01T00:00:00.000Z' });
    const pat = await person('pat@example.test');
    const phone = await device(pat.userId);
    const tablet = await device(pat.userId, 'Tablet');
    const post = (route: unknown, path: string, body: unknown) => call(route as Route, path, phone.token, { body, headers: { 'user-agent': 'TyperollApp/1' } });

    expect((await post(organizationsRoute, '/api/v1/account/organizations', { name: 'Pat & Co' })).status).toBe(201);
    const invitation = await createInvite({ orgId: 'acme', ttlDays: 7, createdBy: { id: owner.userId }, email: pat.email, role: 'editor' });
    expect((await post(organizationInvitationsRoute, '/api/v1/account/organization-invitations', { token: invitation.inviteUrl })).status).toBe(200);
    expect((await post(organizationInvitationsRoute, '/api/v1/account/organization-invitations', { token: 'not-an-invitation' })).status).toBe(400);
    const siteInvite = await createSiteInvite({ ref: { orgId: 'beta', siteId: 'main' }, actor: { kind: 'org_member', userId: owner.userId, role: 'owner' } as never, via: 'portal', body: { email: pat.email }, send: false });
    expect((await post(siteInvitationsRoute, '/api/v1/account/site-invitations', { token: siteInvite.invite_url })).status).toBe(200);
    expect((await call(accountRoute.PATCH as Route, '/api/v1/account', phone.token, { method: 'PATCH', body: { name: 'Pat Example' } })).status).toBe(200);
    expect((await call(deviceRoute as Route, `/api/v1/account/devices/${tablet.id}`, phone.token, { method: 'DELETE', params: { deviceId: tablet.id } })).status).toBe(200);
    const sessions = await (await call(sessionsRoute as Route, '/api/v1/account/sessions', phone.token)).json() as { sessions: Array<{ id: string }> };
    const sessionId = sessions.sessions[0]!.id;
    expect((await call(sessionRoute as Route, `/api/v1/account/sessions/${sessionId}`, phone.token, { method: 'DELETE', params: { sessionId } })).status).toBe(200);
    log.mockRestore();

    const entry = { key_prefix: phone.id, actor_user_id: pat.userId, user_agent: 'TyperollApp/1' };
    expect(await store.listDocs(`${paths.org('pat-co')}/api_audit`)).toMatchObject([{ ...entry, method: 'POST', path: '/api/v1/account/organizations', status: 201 }]);
    expect(await store.listDocs(`${paths.org('acme')}/api_audit`)).toMatchObject([{ ...entry, method: 'POST', path: '/api/v1/account/organization-invitations', status: 200 }]);
    expect(await store.listDocs(paths.apiAudit('beta', 'main'))).toMatchObject([{ key_prefix: phone.id, actor_user_id: pat.userId, method: 'POST', path: '/api/v1/account/site-invitations', status: 200 }]);

    const changes = lines.filter(line => line.event === 'app_account_change');
    expect(changes.map(line => [line.action, line.status])).toEqual([
      ['create_organization', 201], ['accept_organization_invitation', 200], ['accept_organization_invitation', 400],
      ['accept_site_invitation', 200], ['rename', 200], ['sign_out_device', 200], ['end_session', 200],
    ]);
    for (const line of changes) expect(line).toMatchObject({ user_id: pat.userId, device: phone.id });
    expect(changes[5]).toMatchObject({ target_device: tablet.id });
    // No token, key, invitation, session id or address reaches either record.
    const recorded = JSON.stringify([changes, await store.listDocs(`${paths.org('pat-co')}/api_audit`), await store.listDocs(`${paths.org('acme')}/api_audit`), await store.listDocs(paths.apiAudit('beta', 'main'))]);
    for (const secret of [phone.token, phone.key, tablet.key, invitation.inviteUrl, siteInvite.invite_url, sessionId, pat.email]) expect(recorded).not.toContain(secret);
  });
});
