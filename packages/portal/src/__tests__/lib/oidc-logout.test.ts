// Signing out with the OpenID Connect sign-in provider (lib/identity/oidc-logout.ts), offline against the
// fake provider: RP-Initiated Logout 1.0 sends a session that began at the provider on to its
// end_session_endpoint; Back-Channel Logout 1.0 lets the provider end Typeroll sessions with a signed
// logout token. Everything else about sign-out is unchanged.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AstroCookies } from 'astro';
import { setRuntimeStore, type ReadWriteStore } from '../../lib/datastore';
import { Browser, ORIGIN, memoryStore } from '../helpers/identity';
import { OIDC_CLIENT, OIDC_ISSUER, fakeOidcProvider, type FakeOidcProvider, type OidcPerson } from '../helpers/oidc-provider';
import { createPortalAuth, getPortalAuth, _resetPortalAuthForTests, type PortalAuth, type PortalAuthConfig } from '../../lib/identity/portal-auth';
import { _setAccountMailSenderForTests } from '../../lib/identity/account-mail';
import { providerSignOutUrl, receiveBackchannelLogout, sealIdToken, signedFormField, LOGOUT_TOKEN_MAX_AGE_S, MAX_ID_TOKEN_HINT_LENGTH } from '../../lib/identity/oidc-logout';
import { enforceCsrf } from '../../lib/csrf';
import { activateMobileDevice, createMobileDevice, createPersonalConnection, revokeMobileDevices, verifyApiToken } from '../../lib/api-keys';
import { deviceHash } from '../../lib/mobile-app';
import * as logoutRoute from '../../pages/api/auth/logout';
import { POST as backchannel } from '../../pages/api/auth/backchannel-logout';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION, type AccessProviderMethods } from '../../lib/access-provider/contract';

const service: AccessProviderMethods = {
  describe: async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null } }),
  members: async () => ({ ok: true, value: { members: [] } }),
  forget: async () => ({ ok: true, value: { forgotten: true } }),
  signedIn: async () => ({ ok: true, value: { stored: true } }),
  access: async () => ({ ok: true, value: { organizations: [] } }),
};

const SECRET = 'test-auth-secret-0123456789abcdef-0123456789';
const PROVIDER_ID = 'example-id';
const OIDC = {
  providerId: PROVIDER_ID, name: 'Example ID', issuer: OIDC_ISSUER,
  discoveryUrl: `${OIDC_ISSUER}/.well-known/openid-configuration`, ...OIDC_CLIENT,
};
const END_SESSION = `${OIDC_ISSUER}/oauth2/end-session`;
const PASSWORD = 'correct horse battery';

let store: ReadWriteStore;
let provider: FakeOidcProvider;
let mail: string[];

function portalAuth(config: Partial<PortalAuthConfig> = {}): PortalAuth {
  return createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store, oidc: OIDC, ...config });
}

async function sessionUser(browser: Browser) {
  const response = await browser.request('/api/auth/get-session');
  return ((await response.json()) as { user: { id: string; email: string } } | null)?.user ?? null;
}

async function providerSignIn(auth: PortalAuth, person: OidcPerson, sid?: string) {
  const browser = new Browser(auth.handler, `198.51.100.${Math.floor(Math.random() * 200) + 20}`);
  provider.state.person = person;
  provider.state.idTokenClaims = sid ? { sid } : {};
  const started = await browser.post('/api/auth/sign-in/social', { provider: PROVIDER_ID, callbackURL: '/app' });
  const authorization = provider.authorize((await started.json() as { url: string }).url);
  const callback = await browser.request(`/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=${encodeURIComponent(authorization.searchParams.get('state')!)}`);
  expect(callback.status).toBe(302);
  expect(await sessionUser(browser)).toMatchObject({ email: person.email });
  return browser;
}

async function passwordSession(auth: PortalAuth, email: string) {
  const browser = new Browser(auth.handler, '198.51.100.9');
  await browser.post('/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Password Person' });
  const link = mail.at(-1)!.match(/https?:\/\/\S+/)![0]!.replace(ORIGIN, '');
  // The link opens in the browser that signed up, which keeps the password.
  const confirming = new Browser(auth.handler);
  confirming.cookies = new Map(browser.cookies);
  await confirming.request(link);
  expect((await browser.post('/api/auth/sign-in/email', { email, password: PASSWORD })).status).toBe(200);
  return browser;
}

const sessions = () => store.listDocs<{ userId: string; token: string; signInProvider?: string | null; oidcSid?: string | null; oidcIdToken?: string | null }>('auth_session');

function post(body: string, contentType = 'application/x-www-form-urlencoded') {
  return new Request(`${ORIGIN}/api/auth/backchannel-logout`, { method: 'POST', headers: { 'content-type': contentType }, body });
}
const form = (token: string) => post(new URLSearchParams({ logout_token: token }).toString());

async function receive(auth: PortalAuth, request: Request) {
  return receiveBackchannelLogout(request, { auth, oidc: OIDC, store: () => store, revokeDevices: revokeMobileDevices });
}

/** A signed-in device of the Typeroll app; `oidcSid`: the provider session of the browser that approved it. */
async function device(userId: string, name: string, oidcSid?: string) {
  const key = await createMobileDevice(userId, { hash: deviceHash(userId, `${name}-0123456789abcdef`), name, oidcSid }, 600_000);
  await activateMobileDevice(userId, key.prefix, 20);
  return key.token;
}
const signedIn = async (key: string) => (await verifyApiToken(key)) !== null;

const ADA = { sub: 'person-ada', email: 'ada@example.test', email_verified: true };
const GRACE = { sub: 'person-grace', email: 'grace@example.test', email_verified: true };

beforeEach(() => {
  store = memoryStore();
  mail = [];
  _setAccountMailSenderForTests(async message => { mail.push(message.text); });
  provider = fakeOidcProvider();
  vi.stubGlobal('fetch', provider.fetch);
  setRuntimeStore(() => store);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setRuntimeStore(null);
  setAccessProviderRuntime(null);
  _setAccountMailSenderForTests(null);
  _resetPortalAuthForTests();
});

describe('sessions that begin at the provider', () => {
  it('record the provider and its session id (sid); a password session records neither', async () => {
    const auth = portalAuth();
    await providerSignIn(auth, ADA, 'op-session-1');
    await providerSignIn(auth, GRACE);
    await passwordSession(auth, 'pat@example.test');
    const rows = (await sessions()).map(row => [row.signInProvider ?? null, row.oidcSid ?? null]);
    expect(rows.filter(([provider]) => provider)).toEqual(expect.arrayContaining([[PROVIDER_ID, 'op-session-1'], [PROVIDER_ID, null]]));
    expect(rows.filter(([provider]) => provider)).toHaveLength(2);
    // The password sessions (confirming the address signs in too).
    expect(rows.filter(([provider]) => !provider).every(([, sid]) => sid === null)).toBe(true);
    expect(rows.length).toBeGreaterThan(2);
    // The provider's session id is not handed to the browser.
    const browser = await providerSignIn(auth, ADA, 'op-session-2');
    const answer = await (await browser.request('/api/auth/get-session')).json() as { session: Record<string, unknown> };
    expect(answer.session.signInProvider).toBe(PROVIDER_ID);
    expect(answer.session).not.toHaveProperty('oidcSid');
  });

  it('keep the ID token encrypted with the session, and never hand it to the browser', async () => {
    const auth = portalAuth();
    const browser = await providerSignIn(auth, ADA, 'op-session-1');
    const idToken = provider.state.issuedIdTokens.at(-1)!;
    const row = (await sessions()).find(session => session.signInProvider === PROVIDER_ID)!;
    expect(row.oidcIdToken).toEqual(expect.any(String));
    expect(row.oidcIdToken).not.toContain(idToken.split('.')[1]);
    // The account keeps no provider token.
    expect(JSON.stringify(await store.listDocs('auth_account'))).not.toContain(idToken.split('.')[1]);
    for (const path of ['/api/auth/get-session', '/api/auth/list-sessions']) {
      const text = await (await browser.request(path)).text();
      expect(text, path).toContain(PROVIDER_ID);
      expect(text, path).not.toContain('oidcIdToken');
      expect(text, path).not.toContain(row.oidcIdToken!);
      expect(text, path).not.toContain(idToken.split('.')[1]);
    }
    // A password session keeps none.
    await passwordSession(auth, 'pat@example.test');
    expect((await sessions()).filter(session => !session.signInProvider).every(session => !session.oidcIdToken)).toBe(true);
  });
});

describe('back-channel logout', () => {
  it('ends every session of the person a token names by sub, and nothing of anyone else', async () => {
    const auth = portalAuth();
    const first = await providerSignIn(auth, ADA, 'op-1');
    const second = await providerSignIn(auth, ADA, 'op-2');
    const other = await providerSignIn(auth, GRACE, 'op-3');
    const response = await receive(auth, form(provider.logoutToken({ sub: ADA.sub })));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await sessionUser(first)).toBeNull();
    expect(await sessionUser(second)).toBeNull();
    expect(await sessionUser(other)).toMatchObject({ email: GRACE.email });
  });

  it('ends only the sessions of the provider session a token names by sid', async () => {
    const auth = portalAuth();
    const here = await providerSignIn(auth, ADA, 'op-here');
    const elsewhere = await providerSignIn(auth, ADA, 'op-elsewhere');
    expect((await receive(auth, form(provider.logoutToken({ sid: 'op-here' })))).status).toBe(200);
    expect(await sessionUser(here)).toBeNull();
    expect(await sessionUser(elsewhere)).toMatchObject({ email: ADA.email });
    // sid and sub together: that provider session of that person.
    expect((await receive(auth, form(provider.logoutToken({ sub: GRACE.sub, sid: 'op-elsewhere' })))).status).toBe(200);
    expect(await sessionUser(elsewhere)).toMatchObject({ email: ADA.email });
    expect((await receive(auth, form(provider.logoutToken({ sub: ADA.sub, sid: 'op-elsewhere' })))).status).toBe(200);
    expect(await sessionUser(elsewhere)).toBeNull();
  });

  it('ends all of the person\'s sessions when no session recorded the sid, and answers 200 for nobody', async () => {
    const auth = portalAuth();
    const browser = await providerSignIn(auth, ADA);
    expect((await receive(auth, form(provider.logoutToken({ sub: 'someone-unknown' })))).status).toBe(200);
    expect((await receive(auth, form(provider.logoutToken({ sid: 'op-unknown' })))).status).toBe(200);
    expect(await sessionUser(browser)).toMatchObject({ email: ADA.email });
    expect((await receive(auth, form(provider.logoutToken({ sub: ADA.sub, sid: 'op-unknown' })))).status).toBe(200);
    expect(await sessionUser(browser)).toBeNull();
  });

  it('keeps the person\'s other provider sessions when the session a sid names already signed out here', async () => {
    const auth = portalAuth();
    const leaving = await providerSignIn(auth, ADA, 'op-leaving');
    const staying = await providerSignIn(auth, ADA, 'op-staying');
    // Signing out at Typeroll deletes this browser's session first; the provider then names its sid.
    const ended = (await sessions()).find(session => session.oidcSid === 'op-leaving')!;
    await store.deleteDoc(`auth_session/${ended.id}`);
    expect(await sessionUser(leaving)).toBeNull();
    expect((await receive(auth, form(provider.logoutToken({ sub: ADA.sub, sid: 'op-leaving' })))).status).toBe(200);
    expect(await sessionUser(staying)).toMatchObject({ email: ADA.email });
  });

  it('refuses a token that is not a valid logout token from the provider, and ends nothing', async () => {
    const auth = portalAuth();
    const browser = await providerSignIn(auth, ADA, 'op-1');
    const now = Math.floor(Date.now() / 1000);
    const refused: Array<[string, Request]> = [
      ['another key', form(provider.logoutToken({ sub: ADA.sub }, { key: provider.otherKey() }))],
      ['another audience', form(provider.logoutToken({ sub: ADA.sub, aud: 'another-client' }))],
      ['another issuer', form(provider.logoutToken({ sub: ADA.sub, iss: 'https://elsewhere.example.test' }))],
      ['no events claim', form(provider.logoutToken({ sub: ADA.sub, events: undefined }))],
      ['another event', form(provider.logoutToken({ sub: ADA.sub, events: { 'https://example.test/other': {} } }))],
      ['a nonce (an ID token)', form(provider.logoutToken({ sub: ADA.sub, nonce: 'n' }))],
      ['neither sub nor sid', form(provider.logoutToken({}))],
      ['no jti', form(provider.logoutToken({ sub: ADA.sub, jti: undefined }))],
      ['no iat', form(provider.logoutToken({ sub: ADA.sub, iat: undefined }))],
      ['too old', form(provider.logoutToken({ sub: ADA.sub, iat: now - LOGOUT_TOKEN_MAX_AGE_S - 120 }))],
      ['from the future', form(provider.logoutToken({ sub: ADA.sub, iat: now + 600 }))],
      ['expired', form(provider.logoutToken({ sub: ADA.sub, exp: now - 120 }))],
      ['another token type', form(provider.logoutToken({ sub: ADA.sub }, { typ: 'at+jwt' }))],
      ['no logout_token', post('')],
      ['two logout_tokens', post(`logout_token=${provider.logoutToken({ sub: ADA.sub })}&logout_token=x`)],
      ['JSON', post(JSON.stringify({ logout_token: provider.logoutToken({ sub: ADA.sub }) }), 'application/json')],
      ['not a JWT', form('not-a-jwt')],
    ];
    for (const [reason, request] of refused) {
      const response = await receive(auth, request);
      expect(response.status, reason).toBe(400);
      expect(await response.json(), reason).toMatchObject({ error: 'invalid_request' });
    }
    expect(await sessionUser(browser)).toMatchObject({ email: ADA.email });
  });

  it('stops reading a body that is too large, also when no Content-Length says so', async () => {
    const auth = portalAuth();
    const browser = await providerSignIn(auth, ADA, 'op-1');
    let pulled = 0;
    const endless = () => new Request(`${ORIGIN}/api/auth/backchannel-logout`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, duplex: 'half',
      body: new ReadableStream<Uint8Array>({ pull(controller) { pulled += 1; controller.enqueue(new TextEncoder().encode(`${pulled === 1 ? 'logout_token=' : ''}${'a'.repeat(4096)}`)); } }),
    } as RequestInit);
    const refused = await receive(auth, endless());
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain('too large');
    // The read ended at the limit; the stream itself never ends.
    expect(pulled).toBeLessThan(40);
    // The same reader serves the provider's other signed requests.
    expect(await signedFormField(endless(), 'event_token')).toEqual({ error: 'The request is too large.' });
    expect(await signedFormField(endless(), 'request_token')).toEqual({ error: 'The request is too large.' });
    // A small body without Content-Length is read as before.
    const small = new Request(`${ORIGIN}/api/auth/backchannel-logout`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, duplex: 'half',
      body: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('event_token=one.two.three')); controller.close(); } }),
    } as RequestInit);
    expect(await signedFormField(small, 'event_token')).toEqual({ value: 'one.two.three' });
    expect(browser).toBeTruthy();
  });

  it('refuses a replayed token, so it cannot end a session that began after it', async () => {
    const auth = portalAuth();
    await providerSignIn(auth, ADA);
    const token = provider.logoutToken({ sub: ADA.sub });
    expect((await receive(auth, form(token))).status).toBe(200);
    const again = await providerSignIn(auth, ADA);
    const replay = await receive(auth, form(token));
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error_description: expect.stringContaining('used before') });
    expect(await sessionUser(again)).toMatchObject({ email: ADA.email });
  });

  it('signs out every device of the Typeroll app for a token that names the person alone, and nobody else\'s', async () => {
    const auth = portalAuth();
    const ada = (await sessionUser(await providerSignIn(auth, ADA, 'op-1')))!;
    const grace = (await sessionUser(await providerSignIn(auth, GRACE, 'op-2')))!;
    const phone = await device(ada.id, 'phone');
    const tablet = await device(ada.id, 'tablet');
    const theirs = await device(grace.id, 'phone');
    const connection = await createPersonalConnection(ada.id, 'MCP: client');
    expect((await receive(auth, form(provider.logoutToken({ sub: ADA.sub })))).status).toBe(200);
    expect(await signedIn(phone)).toBe(false);
    expect(await signedIn(tablet)).toBe(false);
    expect(await signedIn(theirs)).toBe(true);
    // An AI connection is not a sign-in at the provider: it stays, as before.
    expect(await signedIn(connection.token)).toBe(true);
  });

  it('leaves devices alone for a token that names a provider session: one browser signing out', async () => {
    const auth = portalAuth();
    const browser = await providerSignIn(auth, ADA, 'op-here');
    const ada = (await sessionUser(browser))!;
    const elsewhere = await providerSignIn(auth, ADA, 'op-elsewhere');
    const phone = await device(ada.id, 'phone');
    for (const claims of [{ sid: 'op-here' }, { sub: ADA.sub, sid: 'op-elsewhere' }, { sub: ADA.sub, sid: 'op-unknown' }]) {
      expect((await receive(auth, form(provider.logoutToken(claims)))).status).toBe(200);
      expect(await signedIn(phone), JSON.stringify(claims)).toBe(true);
    }
    // The browser sessions those tokens name did end.
    expect(await sessionUser(browser)).toBeNull();
    expect(await sessionUser(elsewhere)).toBeNull();
  });

  describe('a provider session ended as the app’s (OIDC_SIGNIN_APP_PARAM as a claim of the logout token)', () => {
    const APP = { ...OIDC, appParam: { name: 'surface', value: 'app' } };
    const receiveApp = (auth: PortalAuth, request: Request, oidc: typeof OIDC = APP) => receiveBackchannelLogout(request, { auth, oidc, store: () => store, revokeDevices: revokeMobileDevices });
    const setUp = async () => {
      const auth = portalAuth();
      const browser = await providerSignIn(auth, ADA, 'op-app');
      const other = await providerSignIn(auth, ADA, 'op-other');
      const ada = (await sessionUser(browser))!;
      const theirBrowser = await providerSignIn(auth, GRACE, 'op-app');
      const grace = (await sessionUser(theirBrowser))!;
      return {
        auth, browser, other, theirBrowser,
        phone: await device(ada.id, 'phone', 'op-app'), tablet: await device(ada.id, 'tablet', 'op-other'), old: await device(ada.id, 'old'),
        theirs: await device(grace.id, 'phone', 'op-app'),
      };
    };

    it('signs out the devices approved in that session, and its browser session, and nothing else', async () => {
      const { auth, browser, other, theirBrowser, phone, tablet, old, theirs } = await setUp();
      expect((await receiveApp(auth, form(provider.logoutToken({ sub: ADA.sub, sid: 'op-app', surface: 'app' })))).status).toBe(200);
      expect(await signedIn(phone)).toBe(false);
      expect(await sessionUser(browser)).toBeNull();
      // Another provider session's device, a device that recorded none, and another person's device with the same sid stay.
      expect(await signedIn(tablet)).toBe(true);
      expect(await signedIn(old)).toBe(true);
      expect(await signedIn(theirs)).toBe(true);
      expect(await sessionUser(other)).not.toBeNull();
      expect(await sessionUser(theirBrowser)).not.toBeNull();
    });

    it('finds the devices when the browser session that approved them is already gone', async () => {
      const { auth, phone, tablet, old } = await setUp();
      for (const row of await sessions()) await store.deleteDoc(`auth_session/${row.id}`);
      expect((await receiveApp(auth, form(provider.logoutToken({ sub: ADA.sub, sid: 'op-app', surface: 'app' })))).status).toBe(200);
      expect(await signedIn(phone)).toBe(false);
      expect(await signedIn(tablet)).toBe(true);
      expect(await signedIn(old)).toBe(true);
    });

    it('leaves devices alone without the claim, with another value, without sub, or from anywhere but the token', async () => {
      const { auth, phone } = await setUp();
      const tokens = [
        provider.logoutToken({ sub: ADA.sub, sid: 'op-app' }),
        provider.logoutToken({ sub: ADA.sub, sid: 'op-app', surface: 'web' }),
        provider.logoutToken({ sub: ADA.sub, sid: 'op-app', surface: ['app'] }),
        provider.logoutToken({ sub: ADA.sub, sid: 'op-app', surface: true }),
        provider.logoutToken({ sub: ADA.sub, sid: 'op-app', Surface: 'app' }),
        provider.logoutToken({ sub: ADA.sub, sid: 'op-app', events: { 'http://schemas.openid.net/event/backchannel-logout': { surface: 'app' } } }),
        // The provider always sends sub; a token without it names no person whose devices could end.
        provider.logoutToken({ sid: 'op-app', surface: 'app' }),
      ];
      for (const [index, token] of tokens.entries()) {
        expect((await receiveApp(auth, form(token))).status, `token ${index}`).toBe(200);
        expect(await signedIn(phone), `token ${index}`).toBe(true);
      }
      // A form field or a query parameter beside the token is not a claim.
      const beside = new Request(`${ORIGIN}/api/auth/backchannel-logout?surface=app`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ logout_token: provider.logoutToken({ sub: ADA.sub, sid: 'op-app' }), surface: 'app' }).toString() });
      expect((await receiveApp(auth, beside)).status).toBe(200);
      expect(await signedIn(phone)).toBe(true);
      // A token that is not the provider's is refused whatever it claims.
      expect((await receiveApp(auth, form(provider.logoutToken({ sub: ADA.sub, sid: 'op-app', surface: 'app' }, { key: provider.otherKey() })))).status).toBe(400);
      expect(await signedIn(phone)).toBe(true);
    });

    it('never ends a device by sid without the setting, whatever the token claims', async () => {
      const { auth, phone } = await setUp();
      expect((await receive(auth, form(provider.logoutToken({ sub: ADA.sub, sid: 'op-app', surface: 'app' })))).status).toBe(200);
      expect(await signedIn(phone)).toBe(true);
      // Without sid every device still goes, with or without the setting.
      expect((await receiveApp(auth, form(provider.logoutToken({ sub: ADA.sub, surface: 'app' })))).status).toBe(200);
      expect(await signedIn(phone)).toBe(false);
    });
  });

  it('leaves a device alone when the browser that approved it already signed out here and the provider names its session', async () => {
    const auth = portalAuth();
    const browser = await providerSignIn(auth, ADA, 'op-1');
    const phone = await device((await sessionUser(browser))!.id, 'phone');
    for (const row of await sessions()) await store.deleteDoc(`auth_session/${row.id}`);
    expect((await receive(auth, form(provider.logoutToken({ sid: 'op-1' })))).status).toBe(200);
    expect((await receive(auth, form(provider.logoutToken({ sub: ADA.sub, sid: 'op-1' })))).status).toBe(200);
    expect(await signedIn(phone)).toBe(true);
    // Signed out everywhere at the provider: the device goes.
    expect((await receive(auth, form(provider.logoutToken({ sub: ADA.sub })))).status).toBe(200);
    expect(await signedIn(phone)).toBe(false);
  });

  it('ends sessions only: API keys and connections stay', async () => {
    const auth = portalAuth();
    const browser = await providerSignIn(auth, ADA);
    const user = (await sessionUser(browser))!;
    await store.setDoc('auth_marker/credential', { userId: user.id });
    const before = (await store.listDocs('auth_account')).length;
    expect((await receive(auth, form(provider.logoutToken({ sub: ADA.sub })))).status).toBe(200);
    expect((await store.listDocs('auth_account')).length).toBe(before);
    expect(await store.getDoc('auth_marker/credential')).not.toBeNull();
    expect((await store.listDocs('auth_user')).length).toBe(1);
  });

  it('is served at /api/auth/backchannel-logout without an Origin, and only with OpenID Connect sign-in configured', async () => {
    const url = new URL(`${ORIGIN}/api/auth/backchannel-logout`);
    expect(enforceCsrf({ request: new Request(url, { method: 'POST' }), url })).toBeNull();
    const signIn = new URL(`${ORIGIN}/api/auth/sign-in/email`);
    expect(enforceCsrf({ request: new Request(signIn, { method: 'POST' }), url: signIn })?.status).toBe(403);

    vi.stubEnv('AUTH_SECRET', SECRET);
    vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
    expect((await backchannel({ request: form('x') } as never) as Response).status).toBe(404);
    vi.stubEnv('OIDC_SIGNIN_ISSUER', OIDC_ISSUER);
    vi.stubEnv('OIDC_SIGNIN_CLIENT_ID', OIDC_CLIENT.clientId);
    vi.stubEnv('OIDC_SIGNIN_CLIENT_SECRET', OIDC_CLIENT.clientSecret);
    vi.stubEnv('OIDC_SIGNIN_PROVIDER_ID', PROVIDER_ID);
    const browser = await providerSignIn(getPortalAuth()!, ADA);
    const phone = await device((await sessionUser(browser))!.id, 'phone');
    expect(await signedIn(phone)).toBe(true);
    expect((await backchannel({ request: form(provider.logoutToken({ sub: ADA.sub })) } as never) as Response).status).toBe(200);
    expect(await sessionUser(browser)).toBeNull();
    // The route signs out the person's devices of the Typeroll app too.
    expect(await signedIn(phone)).toBe(false);
  });
});

describe('signing out at the provider (RP-initiated logout)', () => {
  it('continues a provider session to the end_session_endpoint with client_id, the return address and a state', async () => {
    provider.state.discoveryOverrides = { end_session_endpoint: `${END_SESSION}?ui=compact` };
    const auth = portalAuth();
    const ended = { signInProvider: PROVIDER_ID };
    const url = new URL((await providerSignOutUrl(ended, { auth, oidc: OIDC, state: 'opaque-state' }))!);
    expect(url.origin + url.pathname).toBe(END_SESSION);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      ui: 'compact', client_id: OIDC_CLIENT.clientId, post_logout_redirect_uri: `${ORIGIN}/login?signed_out=1`, state: 'opaque-state',
    });
    expect(new URL((await providerSignOutUrl(ended, { auth, oidc: OIDC }))!).searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{22}$/);
    // Not for a password session, another provider, or without OpenID Connect sign-in.
    expect(await providerSignOutUrl(null, { auth, oidc: OIDC })).toBeNull();
    expect(await providerSignOutUrl({ signInProvider: null }, { auth, oidc: OIDC })).toBeNull();
    expect(await providerSignOutUrl({ signInProvider: 'github' }, { auth, oidc: OIDC })).toBeNull();
    expect(await providerSignOutUrl(ended, { auth, oidc: null })).toBeNull();
  });

  it('sends the session\'s ID token as id_token_hint, only when the provider issued it to this client', async () => {
    provider.state.discoveryOverrides = { end_session_endpoint: END_SESSION };
    const auth = portalAuth();
    const secret = (await auth.$context).secretConfig;
    const idToken = (claims: Record<string, unknown>) => provider.logoutToken({ events: undefined, jti: undefined, ...claims }, { typ: 'JWT' });
    const hint = async (token: string | null) =>
      new URL((await providerSignOutUrl({ signInProvider: PROVIDER_ID, oidcIdToken: token }, { auth, oidc: OIDC, state: 's' }))!).searchParams;

    const issued = idToken({ sub: ADA.sub });
    const params = await hint(await sealIdToken(secret, issued));
    expect(params.get('id_token_hint')).toBe(issued);
    expect([...params.keys()]).toEqual(['id_token_hint', 'client_id', 'post_logout_redirect_uri', 'state']);
    expect((await hint(await sealIdToken(secret, idToken({ sub: ADA.sub, aud: ['other', OIDC_CLIENT.clientId] })))).get('id_token_hint')).not.toBeNull();
    // Another issuer or audience, a token sealed with another secret, a token in the clear, or none: client_id only.
    for (const token of [
      await sealIdToken(secret, idToken({ sub: ADA.sub, iss: 'https://elsewhere.example.test' })),
      await sealIdToken(secret, idToken({ sub: ADA.sub, aud: 'another-client' })),
      await sealIdToken('another-secret-0123456789abcdef-0123456789', issued),
      issued,
      null,
    ]) {
      const refused = await hint(token);
      expect(refused.get('id_token_hint')).toBeNull();
      expect(refused.get('client_id')).toBe(OIDC_CLIENT.clientId);
    }
    // An ID token too long to keep is not sealed.
    expect(await sealIdToken(secret, 'x'.repeat(MAX_ID_TOKEN_HINT_LENGTH + 1))).toBeNull();
    expect(await sealIdToken(secret, undefined)).toBeNull();
  });

  it('stays local without an end_session_endpoint, or with one that is not https', async () => {
    expect(await providerSignOutUrl({ signInProvider: PROVIDER_ID }, { auth: portalAuth(), oidc: OIDC })).toBeNull();
    provider.state.discoveryOverrides = { end_session_endpoint: 'http://id.example.test/end-session' };
    expect(await providerSignOutUrl({ signInProvider: PROVIDER_ID }, { auth: portalAuth(), oidc: OIDC })).toBeNull();
  });
});

describe('POST /api/auth/logout', () => {
  /** Astro's cookies for one request, backed by a browser's cookie jar. */
  function requestCookies(jar: Map<string, string>) {
    return {
      get: (name: string) => { const value = jar.get(name); return value === undefined ? undefined : { value: decodeURIComponent(value) }; },
      set: (name: string, value: string) => { jar.set(name, encodeURIComponent(value)); },
      delete: (name: string) => { jar.delete(name); },
      has: (name: string) => jar.has(name),
    } as unknown as AstroCookies;
  }
  const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });
  const signOut = async (browser: Browser, next?: string) => await logoutRoute.POST({
    cookies: requestCookies(browser.cookies), redirect, url: new URL(`${ORIGIN}/api/auth/logout`),
    request: new Request(`${ORIGIN}/api/auth/logout`, { method: 'POST', ...next ? { body: new URLSearchParams({ next }) } : {} }),
  } as never) as Response;

  function configure({ oidc = true, mode = null as 'enforce' | 'link' | null } = {}) {
    vi.stubEnv('AUTH_SECRET', SECRET);
    vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
    if (oidc) {
      vi.stubEnv('OIDC_SIGNIN_ISSUER', OIDC_ISSUER);
      vi.stubEnv('OIDC_SIGNIN_CLIENT_ID', OIDC_CLIENT.clientId);
      vi.stubEnv('OIDC_SIGNIN_CLIENT_SECRET', OIDC_CLIENT.clientSecret);
      vi.stubEnv('OIDC_SIGNIN_PROVIDER_ID', PROVIDER_ID);
      vi.stubEnv('OIDC_SIGNIN_NAME', 'Example ID');
    }
    if (mode) vi.stubEnv('ACCESS_PROVIDER_MODE', mode);
    setAccessProviderRuntime(() => mode ? service : null);
  }

  for (const mode of ['enforce', 'link', null] as const) {
    it(`ends the session here, then at the provider (${mode ?? 'no access provider'})`, async () => {
      configure({ mode });
      provider.state.discoveryOverrides = { end_session_endpoint: END_SESSION };
      const browser = await providerSignIn(getPortalAuth()!, ADA);
      const copy = new Browser(getPortalAuth()!.handler);
      copy.cookies = new Map(browser.cookies);
      const response = await signOut(browser);
      expect(response.status).toBe(303);
      const location = new URL(response.headers.get('location')!);
      expect(location.origin + location.pathname).toBe(END_SESSION);
      expect(location.searchParams.get('id_token_hint')).toBe(provider.state.issuedIdTokens.at(-1));
      expect(location.searchParams.get('post_logout_redirect_uri')).toBe(`${ORIGIN}/login?signed_out=1`);
      expect(location.searchParams.get('client_id')).toBe(OIDC_CLIENT.clientId);
      expect(await sessionUser(copy)).toBeNull();
      // The row, and the ID token with it, is gone.
      expect((await sessions()).some(session => session.oidcIdToken)).toBe(false);
    });
  }

  it('remembers the page to come back to across the provider’s sign-out, and only a portal page', async () => {
    configure({ mode: 'enforce' });
    provider.state.discoveryOverrides = { end_session_endpoint: END_SESSION };
    for (const [next, kept] of [['/mcp/consent?client_id=abc', '/mcp/consent?client_id=abc'], ['https://evil.example/', undefined]] as const) {
      const browser = await providerSignIn(getPortalAuth()!, ADA);
      const response = await signOut(browser, next);
      expect(response.headers.get('location')).toContain(END_SESSION);
      const cookie = browser.cookies.get('typeroll_after_sign_out');
      expect(cookie && decodeURIComponent(cookie)).toBe(kept);
    }
  });

  it('signs out at the provider without id_token_hint for a session that kept no ID token', async () => {
    configure({ mode: 'enforce' });
    provider.state.discoveryOverrides = { end_session_endpoint: END_SESSION };
    const browser = await providerSignIn(getPortalAuth()!, ADA);
    // A session that began before ID tokens were kept.
    for (const session of await sessions()) await store.updateDoc(`auth_session/${session.id}`, { oidcIdToken: null });
    const location = new URL((await signOut(browser)).headers.get('location')!);
    expect(location.origin + location.pathname).toBe(END_SESSION);
    expect(location.searchParams.has('id_token_hint')).toBe(false);
    expect(location.searchParams.get('client_id')).toBe(OIDC_CLIENT.clientId);
    expect(await sessionUser(browser)).toBeNull();
  });

  it('the account page lists a person’s browsers and ends the others, and their new name reaches their organizations', async () => {
    configure({ oidc: false });
    const auth = getPortalAuth()!;
    const here = await passwordSession(auth, 'pat@example.test');
    const elsewhere = new Browser(auth.handler, '198.51.100.10');
    expect((await elsewhere.post('/api/auth/sign-in/email', { email: 'pat@example.test', password: PASSWORD })).status).toBe(200);
    const stranger = await passwordSession(auth, 'other@example.test');
    const cookies = requestCookies(here.cookies);
    const { getSession } = await import('../../lib/auth');
    const { accountSecurity, changeDisplayName, endAccountSessions } = await import('../../lib/account-security');
    const session = (await getSession(cookies))!;

    const listed = await accountSecurity(cookies, session);
    expect(listed.password).toBe(true);
    expect(listed.sessions.filter(entry => entry.current)).toHaveLength(1);
    expect(listed.sessions.length).toBeGreaterThan(1);
    expect(JSON.stringify(listed)).not.toContain('token');
    for (const row of await sessions()) expect(JSON.stringify(listed)).not.toContain(row.token);

    // Another person's session cannot be named, and the current one is ended with Sign out only.
    const theirs = (await store.listDocs<{ userId: string }>('auth_session')).find(row => row.userId !== session.userId)!;
    expect(await endAccountSessions(cookies, session, { id: theirs.id })).toBe(0);
    expect(await endAccountSessions(cookies, session, { id: listed.sessions[0]!.id })).toBe(0);
    expect(await endAccountSessions(cookies, session, 'others')).toBe(listed.sessions.length - 1);
    expect(await sessionUser(elsewhere)).toBeNull();
    expect(await sessionUser(here)).not.toBeNull();
    expect(await sessionUser(stranger)).not.toBeNull();

    await changeDisplayName(session, 'Pat Example');
    expect(await getSession(requestCookies(here.cookies))).toMatchObject({ displayName: 'Pat Example' });
  });

  it('answers POST only, and only from the portal itself: another site cannot sign anyone out', async () => {
    // Astro answers a method without a handler with 404, so a link, an image or a navigation does nothing.
    expect(Object.keys(logoutRoute)).toEqual(['POST']);
    vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
    const url = new URL(`${ORIGIN}/api/auth/logout`);
    const check = (init: RequestInit) => enforceCsrf({ request: new Request(url, init), url });
    expect(check({ method: 'GET' })).toBeNull();
    expect(check({ method: 'POST', headers: { origin: ORIGIN } })).toBeNull();
    for (const headers of [{}, { origin: 'https://evil.example' }, { origin: 'null' }, { origin: 'http://portal.example.test' }, { origin: 'https://portal.example.test.evil.example' }] as Array<Record<string, string>>) {
      expect(check({ method: 'POST', headers })?.status, JSON.stringify(headers)).toBe(403);
    }
  });

  it('signs out as before without an end_session_endpoint, for a password session, and without a provider', async () => {
    configure({ mode: 'enforce' });
    const providerOnly = await providerSignIn(getPortalAuth()!, ADA);
    expect((await signOut(providerOnly)).headers.get('location')).toBe('/login?signed_out=1');

    vi.unstubAllEnvs();
    _resetPortalAuthForTests();
    configure({ mode: 'link' });
    provider.state.discoveryOverrides = { end_session_endpoint: END_SESSION };
    const password = await passwordSession(getPortalAuth()!, 'pat@example.test');
    const response = await signOut(password);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/');
    expect(await sessionUser(password)).toBeNull();

    vi.unstubAllEnvs();
    _resetPortalAuthForTests();
    configure({ oidc: false });
    const plain = await passwordSession(getPortalAuth()!, 'plain@example.test');
    expect((await signOut(plain)).headers.get('location')).toBe('/');
  });
});
