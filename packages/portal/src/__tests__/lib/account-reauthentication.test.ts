// Personal API tokens and MCP connections outlive the session that creates
// them: creating one after an older sign-in needs the person's password, and a
// password reset or any password change ends those already granted.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import { paths } from '@typeroll/shared';
import { setRuntimeStore, type ReadWriteStore } from '../../lib/datastore';
import { Browser, ORIGIN, memoryStore } from '../helpers/identity';
import { createPortalAuth, getPortalAuth, _resetPortalAuthForTests, type PortalAuth } from '../../lib/identity/portal-auth';
import { _setAccountMailSenderForTests, type AccountMail } from '../../lib/identity/account-mail';
import { createPersonalConnection, verifyApiToken } from '../../lib/api-keys';
import { hasRecentSignIn, RECENT_SIGN_IN_MS } from '../../lib/recent-sign-in';
import { signClientId } from '../../lib/mcp-tokens';
import { POST as createToken } from '../../pages/api/account/api-tokens';
import { POST as complete } from '../../pages/api/mcp/oauth/complete';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION, type AccessProviderMethods } from '../../lib/access-provider/contract';

const { session } = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('../../lib/auth', () => ({ getSession: session }));

const SECRET = 'test-auth-secret-0123456789abcdef-0123456789';
const PASSWORD = 'correct horse battery';
let store: ReadWriteStore;
let auth: PortalAuth;
let mail: AccountMail[];

beforeEach(() => {
  store = memoryStore();
  setRuntimeStore(() => store);
  auth = createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store });
  mail = [];
  _setAccountMailSenderForTests(async message => { mail.push(message); });
  vi.stubEnv('AUTH_SECRET', SECRET);
  vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
  vi.stubEnv('MCP_OAUTH_SIGNING_KEY', 'synthetic-reauthentication-signing-key-32-characters');
});

afterEach(() => {
  setRuntimeStore(null);
  vi.unstubAllEnvs();
  _resetPortalAuthForTests();
  setAccessProviderRuntime(null);
});

const tick = () => new Promise(resolve => setTimeout(resolve, 5));

async function signedUp(email: string): Promise<{ browser: Browser; userId: string }> {
  const browser = new Browser(auth.handler);
  expect((await browser.post('/api/auth/sign-up/email', { email, password: PASSWORD, name: 'Person' })).status).toBe(200);
  // Sign-up starts no session (it does not reveal existing accounts); sign in.
  expect((await browser.post('/api/auth/sign-in/email', { email, password: PASSWORD })).status).toBe(200);
  const current = await (await browser.request('/api/auth/get-session')).json() as { user: { id: string } };
  await store.updateDoc(`auth_user/${current.user.id}`, { emailVerified: true });
  return { browser, userId: current.user.id };
}

describe('recent sign-in', () => {
  it('requires an account sign-in from the last ten minutes', () => {
    const now = Date.now();
    expect(hasRecentSignIn({ authSource: 'account', signedInAtMs: now - 60_000 }, now)).toBe(true);
    expect(hasRecentSignIn({ authSource: 'account', signedInAtMs: now - RECENT_SIGN_IN_MS }, now)).toBe(false);
    expect(hasRecentSignIn({ authSource: 'account', signedInAtMs: now + 120_000 }, now)).toBe(false);
    expect(hasRecentSignIn({ authSource: 'account' }, now)).toBe(false);
    expect(hasRecentSignIn({}, now)).toBe(false);
    expect(hasRecentSignIn({ authSource: 'dev' }, now)).toBe(true);
    expect(hasRecentSignIn({ authSource: 'e2e' }, now)).toBe(true);
  });

});

describe('confirming the password', () => {
  const stale = (userId: string) => ({ userId, email: 'person@example.test', orgId: 'org', authSource: 'account', signedInAtMs: Date.now() - RECENT_SIGN_IN_MS - 1000 });
  const token = (password?: string) => createToken({ request: new Request(`${ORIGIN}/api/account/api-tokens`, { method: 'POST', headers: { Origin: ORIGIN },
    body: JSON.stringify({ name: 'Script', ...(password !== undefined ? { password } : {}) }) }), cookies: {} } as never) as Promise<Response>;
  const callback = 'https://client.test/callback', loopback = 'http://127.0.0.1:5555/callback';
  const approve = (decision: string, password?: string) => complete({ request: new Request(`${ORIGIN}/api/mcp/oauth/complete`, { method: 'POST', headers: { Origin: ORIGIN },
    body: new URLSearchParams({ decision, client_id: signClientId([callback]), redirect_uri: callback, state: 'opaque', code_challenge_method: 'S256',
      code_challenge: crypto.createHash('sha256').update('v'.repeat(43)).digest('base64url'), ...(password !== undefined ? { password } : {}) }) }) } as never) as Promise<Response>;

  it('creates a personal API token after an older sign-in only with the right password', async () => {
    const { userId } = await signedUp('token@example.test');
    session.mockResolvedValue(stale(userId));
    const missing = await token();
    expect(missing.status).toBe(403);
    expect(await missing.json()).toMatchObject({ code: 'password_required' });
    const wrong = await token('not the password at all');
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toMatchObject({ code: 'password_incorrect' });
    expect((await token(PASSWORD)).status).toBe(201);
    // Right after signing in nothing is asked.
    session.mockResolvedValue({ ...stale(userId), signedInAtMs: Date.now() });
    expect((await token()).status).toBe(201);
  });

  it('limits password attempts, also for the right password', async () => {
    const { userId } = await signedUp('guess@example.test');
    session.mockResolvedValue(stale(userId));
    for (let attempt = 0; attempt < 5; attempt++) expect((await token(`wrong password ${attempt}`)).status).toBe(403);
    expect((await token(PASSWORD)).status).toBe(429);
  });

  it('does not count right passwords', async () => {
    const { userId } = await signedUp('often@example.test');
    session.mockResolvedValue(stale(userId));
    for (let attempt = 0; attempt < 7; attempt++) expect((await token(PASSWORD)).status).toBe(201);
  });

  it('counts wrong passwords together with those of a password change', async () => {
    const { browser, userId } = await signedUp('both@example.test');
    session.mockResolvedValue(stale(userId));
    const change = (currentPassword: string) => browser.post('/api/auth/change-password', { currentPassword, newPassword: 'another long password', revokeOtherSessions: false });
    for (let attempt = 0; attempt < 2; attempt++) expect((await change(`wrong password ${attempt}`)).status).toBe(400);
    for (let attempt = 0; attempt < 3; attempt++) expect((await token(`wrong password ${attempt}`)).status).toBe(403);
    // A new address, so Better Auth's own limit per address cannot be what refuses.
    browser.ip = '198.51.100.77';
    expect((await change(PASSWORD)).status).toBe(429);
    expect((await token(PASSWORD)).status).toBe(429);
  });

  it('checks a password nowhere outside that budget', async () => {
    const { browser } = await signedUp('closed@example.test');
    for (const path of ['/api/auth/verify-password', '/api/auth/verify-password/', '/api/auth/verify-password?x=1']) expect((await browser.post(path, { password: PASSWORD })).status).toBe(404);
    expect((await browser.post('/api/auth/delete-user', { password: PASSWORD })).status).toBe(404);
    expect((await new Browser(auth.handler, '198.51.100.41').post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'another long password' })).status).toBe(401);
  });

  it('keeps the chosen build agent target when the password is asked for', async () => {
    const { userId } = await signedUp('target@example.test');
    session.mockResolvedValue(stale(userId));
    const ask = async (target: string) => {
      const response = await complete({ request: new Request(`${ORIGIN}/api/mcp/oauth/complete`, { method: 'POST', headers: { Origin: ORIGIN },
        body: new URLSearchParams({ decision: 'allow', client_id: signClientId([loopback]), redirect_uri: loopback, state: 'opaque', code_challenge_method: 'S256', scope: 'build_agent',
          code_challenge: crypto.createHash('sha256').update('v'.repeat(43)).digest('base64url'), password: 'not the password at all', build_agent_target: target }) }) } as never) as Response;
      expect(response.status).toBe(303);
      return new URL(response.headers.get('location')!, ORIGIN).searchParams.get('build_agent_target');
    };
    expect(await ask('site:org:one-site')).toBe('site:org:one-site');
    expect(await ask('site:org:"><script>')).toBeNull();
  });

  it('never asks an account without a password, nor makes it sign in again', async () => {
    const { userId } = await signedUp('github@example.test');
    const context = await auth.$context;
    for (const account of await context.internalAdapter.findAccounts(userId)) await context.internalAdapter.deleteAccount(account.id);
    await context.internalAdapter.linkAccount({ userId, providerId: 'github', accountId: '1234' });
    session.mockResolvedValue(stale(userId));
    expect((await token()).status).toBe(201);
    expect(new URL((await approve('allow')).headers.get('location')!).searchParams.get('code')).toBeTruthy();
  });

  it('refuses when accounts cannot be read', async () => {
    session.mockResolvedValue(stale('person'));
    vi.stubEnv('AUTH_SECRET', '');
    expect((await token(PASSWORD)).status).toBe(503);
  });

  it('approves an MCP connection on the consent page with the password, without signing in again', async () => {
    const { userId } = await signedUp('mcp@example.test');
    session.mockResolvedValue(stale(userId));
    for (const [password, code] of [[undefined, 'password_required'], ['not the password at all', 'password_incorrect']] as const) {
      const refused = await approve('allow', password);
      expect(refused.status).toBe(303);
      const location = new URL(refused.headers.get('location')!, ORIGIN);
      expect(location.pathname).toBe('/mcp/consent');
      expect(location.searchParams.get('confirm')).toBe(code);
      expect(location.searchParams.get('state')).toBe('opaque');
      expect(location.search).not.toContain('not+the+password');
      expect(location.searchParams.has('password')).toBe(false);
    }
    expect(new URL((await approve('allow', PASSWORD)).headers.get('location')!).searchParams.get('code')).toBeTruthy();
    // Cancelling never needs a password.
    expect(new URL((await approve('deny')).headers.get('location')!).searchParams.get('error')).toBe('access_denied');
  });
});

describe('provider-only sign-in (an access provider in enforce)', () => {
  const stale = (userId: string) => ({ userId, email: 'person@example.test', orgId: 'org', authSource: 'account', signedInAtMs: Date.now() - RECENT_SIGN_IN_MS - 1000 });
  const callback = 'https://client.test/callback';
  let bound: boolean;
  const consent = () => new URLSearchParams({ client_id: signClientId([callback]), redirect_uri: callback, state: 'opaque', code_challenge_method: 'S256',
    code_challenge: crypto.createHash('sha256').update('v'.repeat(43)).digest('base64url') });
  const token = (password?: string) => createToken({ request: new Request(`${ORIGIN}/api/account/api-tokens`, { method: 'POST', headers: { Origin: ORIGIN },
    body: JSON.stringify({ name: 'Script', ...(password !== undefined ? { password } : {}) }) }), cookies: {} } as never) as Promise<Response>;
  const approve = (password?: string) => complete({ request: new Request(`${ORIGIN}/api/mcp/oauth/complete`, { method: 'POST', headers: { Origin: ORIGIN },
    body: new URLSearchParams({ decision: 'allow', ...Object.fromEntries(consent()), ...(password !== undefined ? { password } : {}) }) }) } as never) as Promise<Response>;

  beforeEach(() => {
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'enforce');
    vi.stubEnv('OIDC_SIGNIN_ISSUER', 'https://id.example.test');
    vi.stubEnv('OIDC_SIGNIN_CLIENT_ID', 'synthetic-client');
    vi.stubEnv('OIDC_SIGNIN_CLIENT_SECRET', 'synthetic-secret');
    vi.stubEnv('OIDC_SIGNIN_NAME', 'Example ID');
    bound = false;
    // The provider knows the person's organization (personal connections need one).
    const service: AccessProviderMethods = {
      describe: async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null } }),
      members: async () => ({ ok: true, value: { members: [] } }),
      forget: async () => ({ ok: true, value: { forgotten: true } }),
      signedIn: async () => ({ ok: true, value: { stored: true } }),
      access: async () => ({ ok: true, value: { organizations: [{ id: 'org', name: 'Org', role: 'editor', groups: [] }] } }),
    };
    setAccessProviderRuntime(() => bound ? service : null);
  });

  it('signs in again at the provider after an older sign-in, never with a password, before a token or a connection', async () => {
    // A password account from before the provider decided access: its password opens nothing.
    const { userId } = await signedUp('provider-only@example.test');
    await store.setDoc(paths.org('org'), { id: 'org', name: 'Org', slug: 'org', plan: 'free' });
    bound = true;
    session.mockResolvedValue(stale(userId));
    for (const password of [undefined, PASSWORD]) {
      const refused = await token(password);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: 'sign_in_again_required', error: expect.stringContaining('Example ID') });
      const consentRefused = await approve(password);
      expect(consentRefused.status).toBe(303);
      const location = new URL(consentRefused.headers.get('location')!, ORIGIN);
      expect(location.pathname).toBe('/login');
      expect(location.searchParams.get('reauthenticate')).toBe('1');
      // Back to the same consent page, without the password.
      const next = new URL(location.searchParams.get('next')!, ORIGIN);
      expect(next.pathname).toBe('/mcp/consent');
      expect(Object.fromEntries(next.searchParams)).toEqual(Object.fromEntries(consent()));
    }
    // Right after signing in again nothing is asked.
    session.mockResolvedValue({ ...stale(userId), signedInAtMs: Date.now() });
    expect((await token()).status).toBe(201);
    expect(new URL((await approve()).headers.get('location')!).searchParams.get('code')).toBeTruthy();
  });
});

describe('ending delegated credentials', () => {
  it('a password reset ends personal tokens and MCP connections granted before it', async () => {
    const { userId } = await signedUp('reset@example.test');
    const before = await createPersonalConnection(userId, 'Script', 'api_token');
    const connection = await createPersonalConnection(userId, 'MCP: client.test');
    expect(await verifyApiToken(before.token)).toMatchObject({ personalUserId: userId });
    await tick();
    mail = [];
    expect((await new Browser(auth.handler).post('/api/auth/request-password-reset', { email: 'reset@example.test', redirectTo: '/reset-password' })).status).toBe(200);
    const link = new URL(mail[0]!.text.match(/https?:\/\/\S+/)![0]);
    const token = link.pathname.split('/').pop()!;
    expect((await new Browser(auth.handler).post('/api/auth/reset-password', { token, newPassword: 'a whole new password' })).status).toBe(200);
    expect(await verifyApiToken(before.token)).toBeNull();
    expect(await verifyApiToken(connection.token)).toBeNull();
    await tick();
    const after = await createPersonalConnection(userId, 'New script', 'api_token');
    expect(await verifyApiToken(after.token)).toMatchObject({ personalUserId: userId });
  });

  it('a password change ends personal tokens and MCP connections even when other sessions stay signed in', async () => {
    const { browser, userId } = await signedUp('change@example.test');
    const other = new Browser(auth.handler, '198.51.100.40');
    expect((await other.post('/api/auth/sign-in/email', { email: 'change@example.test', password: PASSWORD })).status).toBe(200);
    const token = await createPersonalConnection(userId, 'Script', 'api_token');
    const connection = await createPersonalConnection(userId, 'MCP: client.test');
    await tick();
    expect((await browser.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'another long password', revokeOtherSessions: false })).status).toBe(200);
    expect(await verifyApiToken(token.token)).toBeNull();
    expect(await verifyApiToken(connection.token)).toBeNull();
    // Other browser sessions follow revokeOtherSessions.
    expect(await (await other.request('/api/auth/get-session')).json()).toMatchObject({ user: { id: userId } });
    expect(await (await browser.request('/api/auth/get-session')).json()).toMatchObject({ user: { id: userId } });
  });

  it('a password change that signs out other sessions ends them too and keeps this session', async () => {
    const { browser, userId } = await signedUp('change-all@example.test');
    const other = new Browser(auth.handler, '198.51.100.41');
    expect((await other.post('/api/auth/sign-in/email', { email: 'change-all@example.test', password: PASSWORD })).status).toBe(200);
    const token = await createPersonalConnection(userId, 'Script', 'api_token');
    await tick();
    expect((await browser.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'another long password', revokeOtherSessions: true })).status).toBe(200);
    expect(await verifyApiToken(token.token)).toBeNull();
    expect(await (await other.request('/api/auth/get-session')).json()).toBeNull();
    expect(await (await browser.request('/api/auth/get-session')).json()).toMatchObject({ user: { id: userId } });
  });

  it('a refused password change ends nothing', async () => {
    const { browser, userId } = await signedUp('wrong@example.test');
    const token = await createPersonalConnection(userId, 'Script', 'api_token');
    await tick();
    expect((await browser.post('/api/auth/change-password', { currentPassword: 'not the password at all', newPassword: 'another long password' })).status).toBe(400);
    expect(await verifyApiToken(token.token)).toMatchObject({ personalUserId: userId });
  });
});

describe('portal origin', () => {
  it('falls back to the development origin only in a local run', () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', '');
    expect(getPortalAuth()).not.toBeNull();
    _resetPortalAuthForTests();
    vi.stubEnv('TYPEROLL_RUNTIME', 'workers');
    expect(() => getPortalAuth()).toThrow(/PORTAL_PUBLIC_URL is required/);
  });
});
