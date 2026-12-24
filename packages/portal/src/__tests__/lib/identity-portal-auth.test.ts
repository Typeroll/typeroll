// The portal's Better Auth instance end to end over the SQL document store:
// sign-up, confirmation, sign-in, sign-out, reset, rate limit, disabled users
// and the store adapter's atomic guarantees.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadWriteStore } from '../../lib/datastore';
import { Browser, ORIGIN, memoryStore } from '../helpers/identity';
import { createPortalAuth, type PortalAuth } from '../../lib/identity/portal-auth';
import { _setAccountMailSenderForTests, type AccountMail } from '../../lib/identity/account-mail';

const SECRET = 'test-auth-secret-0123456789abcdef-0123456789';
let store: ReadWriteStore;
let auth: PortalAuth;
let mail: AccountMail[];

async function session(browser: Browser) {
  const response = await browser.request('/api/auth/get-session');
  return response.json() as Promise<{ user: { id: string; email: string; emailVerified: boolean }; session: { id: string } } | null>;
}

function linkFrom(message: AccountMail): string {
  const url = message.text.match(/https?:\/\/\S+/)?.[0];
  if (!url) throw new Error('no link in mail');
  return url.replace(ORIGIN, '');
}

beforeEach(() => {
  store = memoryStore();
  auth = createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store });
  mail = [];
  _setAccountMailSenderForTests(async message => { mail.push(message); });
});

describe('portal sign-in', () => {
  it('signs up, sends a confirmation link and marks the address confirmed', async () => {
    const browser = new Browser(auth.handler);
    const signUp = await browser.post('/api/auth/sign-up/email', { email: 'Ada@Example.test', password: 'correct horse battery', name: 'Ada' });
    expect(signUp.status).toBe(200);
    // No session until the address is confirmed: the answer must not differ
    // from the one for an address that already has an account.
    expect(await session(browser)).toBeNull();
    expect(mail).toHaveLength(1);
    expect(mail[0]!.to).toBe('ada@example.test');

    const confirm = await browser.request(linkFrom(mail[0]!));
    expect([200, 302]).toContain(confirm.status);
    expect((await session(browser))?.user).toMatchObject({ email: 'ada@example.test', emailVerified: true });
  });

  it('keeps the sign-up password when the link opens in the browser that signed up, and replaces its earlier session', async () => {
    const browser = new Browser(auth.handler);
    await browser.post('/api/auth/sign-up/email', { email: 'same@example.test', password: 'correct horse battery', name: 'Same' });
    await browser.post('/api/auth/sign-in/email', { email: 'same@example.test', password: 'correct horse battery' });
    const before = (await session(browser))!;
    expect(before.user.emailVerified).toBe(false);
    const copy = new Browser(auth.handler);
    copy.cookies = new Map(browser.cookies);

    await browser.request(linkFrom(mail[0]!));
    const after = (await session(browser))!;
    expect(after.user).toMatchObject({ email: 'same@example.test', emailVerified: true });
    expect(after.session.id).not.toBe(before.session.id);
    expect(await session(copy)).toBeNull();
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'same@example.test', password: 'correct horse battery' })).status).toBe(200);
  });

  it('ends earlier sessions and the sign-up password when the link opens in another browser', async () => {
    const first = new Browser(auth.handler, '198.51.100.40');
    await first.post('/api/auth/sign-up/email', { email: 'other@example.test', password: 'earlier horse battery', name: 'First' });
    await first.post('/api/auth/sign-in/email', { email: 'other@example.test', password: 'earlier horse battery' });
    const userId = (await session(first))!.user.id;
    const started = Date.now();

    const owner = new Browser(auth.handler);
    await owner.request(linkFrom(mail[0]!));
    expect((await session(owner))?.user).toMatchObject({ email: 'other@example.test', emailVerified: true });

    expect(await session(first)).toBeNull();
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'other@example.test', password: 'earlier horse battery' })).status).toBe(401);
    expect(await store.listDocs('auth_account')).toEqual([]);
    expect(await store.listDocs('auth_session')).toHaveLength(1);
    const user = await store.getDoc<{ credentialsValidAfter?: string; emailVerified?: boolean }>(`auth_user/${userId}`);
    expect(user?.emailVerified).toBe(true);
    expect(Date.parse(user!.credentialsValidAfter!)).toBeGreaterThanOrEqual(started);

    // The person sets a password of their own through a reset.
    mail = [];
    await owner.post('/api/auth/request-password-reset', { email: 'other@example.test', redirectTo: '/reset-password' });
    const token = new URL(linkFrom(mail[0]!), ORIGIN).pathname.split('/').pop()!;
    expect((await owner.post('/api/auth/reset-password', { token, newPassword: 'a password of my own' })).status).toBe(200);
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'other@example.test', password: 'a password of my own' })).status).toBe(200);
  });

  it('keeps the password when the same browser signed up again for the address before confirming', async () => {
    const browser = new Browser(auth.handler);
    await browser.post('/api/auth/sign-up/email', { email: 'again@example.test', password: 'correct horse battery', name: 'Again' });
    await browser.post('/api/auth/sign-up/email', { email: 'again@example.test', password: 'correct horse battery', name: 'Again' });
    await browser.request(linkFrom(mail[0]!));
    expect((await session(browser))?.user.emailVerified).toBe(true);
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'again@example.test', password: 'correct horse battery' })).status).toBe(200);
  });

  it('removes a provider login an unconfirmed account already had when the link confirms the address', async () => {
    const browser = new Browser(auth.handler);
    await browser.post('/api/auth/sign-up/email', { email: 'legacy@example.test', password: 'correct horse battery', name: 'Legacy' });
    const [user] = await store.listDocs<{ id: string }>('auth_user');
    await store.setDoc('auth_account/earlier-login', { userId: user!.id, providerId: 'github', accountId: '4242', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    await browser.request(linkFrom(mail[0]!));
    expect((await session(browser))?.user.emailVerified).toBe(true);
    expect((await store.listDocs<{ providerId: string }>('auth_account')).map(account => account.providerId)).toEqual(['credential']);
  });

  it('does not keep a password for a browser whose sign-up created no account', async () => {
    await new Browser(auth.handler, '198.51.100.41').post('/api/auth/sign-up/email', { email: 'twice@example.test', password: 'earlier horse battery', name: 'First' });
    const second = new Browser(auth.handler, '198.51.100.42');
    await second.post('/api/auth/sign-up/email', { email: 'twice@example.test', password: 'second horse battery', name: 'Second' });
    await second.request(linkFrom(mail[0]!));
    expect((await session(second))?.user.emailVerified).toBe(true);
    for (const password of ['earlier horse battery', 'second horse battery']) {
      expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'twice@example.test', password })).status).toBe(401);
    }
  });

  it('answers a sign-up for an existing address like a new one and mails the owner instead', async () => {
    await new Browser(auth.handler).post('/api/auth/sign-up/email', { email: 'taken@example.test', password: 'correct horse battery', name: 'Owner' });
    mail = [];
    const existing = await new Browser(auth.handler, '198.51.100.20').post('/api/auth/sign-up/email', { email: 'Taken@Example.test', password: 'another horse battery', name: 'Someone' });
    const fresh = await new Browser(auth.handler, '198.51.100.21').post('/api/auth/sign-up/email', { email: 'fresh@example.test', password: 'another horse battery', name: 'Someone' });
    expect(existing.status).toBe(200);
    expect(fresh.status).toBe(200);
    const shape = (body: { token: unknown; user: Record<string, unknown> }) => ({
      token: body.token,
      user: Object.fromEntries(Object.entries(body.user).map(([key, value]) => [key, key === 'id' || key.endsWith('At') ? typeof value : value])),
    });
    const [existingBody, freshBody] = await Promise.all([existing.json(), fresh.json()]);
    expect(shape(existingBody)).toEqual({ ...shape(freshBody), user: { ...shape(freshBody).user, email: 'taken@example.test' } });
    // Neither starts a session; both remember the browser the same way.
    const cookieShape = (response: Response) => response.headers.getSetCookie().map(line => line.replace(/=[^;]*/, '=<value>'));
    expect(cookieShape(existing)).toEqual(cookieShape(fresh));
    expect(cookieShape(fresh)).toHaveLength(1);
    expect(cookieShape(fresh)[0]).toMatch(/signup_browser=<value>;.*HttpOnly/i);
    const cookieValue = (response: Response) => response.headers.getSetCookie()[0]!.split(';')[0]!.split('=')[1]!;
    expect(cookieValue(existing)).toHaveLength(cookieValue(fresh).length);

    expect(mail.map(message => [message.to, message.subject])).toEqual([
      ['taken@example.test', 'Someone tried to create a Typeroll account with your email address'],
      ['fresh@example.test', 'Confirm your email address for Typeroll'],
    ]);
    expect(mail[0]!.text).toContain(`${ORIGIN}/login`);
    // The owner's password is unchanged and the attempt's is not accepted.
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'taken@example.test', password: 'correct horse battery' })).status).toBe(200);
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'taken@example.test', password: 'another horse battery' })).status).toBe(401);
  });

  it('mails the owner of an existing address at most once an hour, with an unchanged answer', async () => {
    await new Browser(auth.handler).post('/api/auth/sign-up/email', { email: 'busy@example.test', password: 'correct horse battery', name: 'Owner' });
    mail = [];
    const first = await new Browser(auth.handler, '198.51.100.30').post('/api/auth/sign-up/email', { email: 'busy@example.test', password: 'another horse battery', name: 'Someone' });
    const second = await new Browser(auth.handler, '198.51.100.31').post('/api/auth/sign-up/email', { email: 'BUSY@Example.TEST', password: 'another horse battery', name: 'Someone' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const shape = (body: { token: unknown; user: Record<string, unknown> }) => ({
      token: body.token,
      user: Object.fromEntries(Object.entries(body.user).map(([key, value]) => [key, key === 'id' || key.endsWith('At') ? typeof value : value])),
    });
    expect(shape(await second.json())).toEqual(shape(await first.json()));
    expect(second.headers.getSetCookie().map(line => line.replace(/=[^;]*/, '=<value>'))).toEqual(first.headers.getSetCookie().map(line => line.replace(/=[^;]*/, '=<value>')));
    expect(mail.map(message => message.to)).toEqual(['busy@example.test']);
  });

  it('refuses passwords shorter than 12 characters', async () => {
    const response = await new Browser(auth.handler).post('/api/auth/sign-up/email', { email: 'a@example.test', password: 'short pass', name: 'A' });
    expect(response.status).toBe(400);
  });

  it('allows one account per address under concurrent sign-ups', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, (_, i) =>
      new Browser(auth.handler, `198.51.100.${i}`).post('/api/auth/sign-up/email', { email: 'race@example.test', password: 'correct horse battery', name: 'R' })));
    expect(results.filter(r => r.status === 200)).toHaveLength(1);
    const users = await store.listDocs('auth_user');
    expect(users).toHaveLength(1);
  });

  it('signs in, and sign-out ends the session for every copy of the cookie', async () => {
    await new Browser(auth.handler).post('/api/auth/sign-up/email', { email: 'b@example.test', password: 'correct horse battery', name: 'B' });
    const browser = new Browser(auth.handler);
    expect((await browser.post('/api/auth/sign-in/email', { email: 'b@example.test', password: 'correct horse battery' })).status).toBe(200);
    const copy = new Browser(auth.handler);
    copy.cookies = new Map(browser.cookies);
    expect(await session(copy)).not.toBeNull();
    expect((await browser.post('/api/auth/sign-out')).status).toBe(200);
    expect(await session(copy)).toBeNull();
  });

  it('rejects a wrong password without revealing whether the account exists', async () => {
    await new Browser(auth.handler).post('/api/auth/sign-up/email', { email: 'c@example.test', password: 'correct horse battery', name: 'C' });
    const wrong = await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'c@example.test', password: 'wrong horse battery' });
    const missing = await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'nobody@example.test', password: 'wrong horse battery' });
    expect(wrong.status).toBe(401);
    expect(missing.status).toBe(401);
    expect(await wrong.json()).toEqual(await missing.json());
  });

  it('resets a password with a single-use link and signs out every session', async () => {
    const first = new Browser(auth.handler);
    await first.post('/api/auth/sign-up/email', { email: 'd@example.test', password: 'correct horse battery', name: 'D' });
    mail = [];
    expect((await new Browser(auth.handler).post('/api/auth/request-password-reset', { email: 'd@example.test', redirectTo: '/reset-password' })).status).toBe(200);
    const link = new URL(linkFrom(mail[0]!), ORIGIN);
    const redirect = await new Browser(auth.handler).request(`${link.pathname}${link.search}`);
    const token = new URL(redirect.headers.get('location')!, ORIGIN).searchParams.get('token')
      ?? link.pathname.split('/').pop()!;
    const results = await Promise.all([1, 2].map(() => new Browser(auth.handler).post('/api/auth/reset-password', { token, newPassword: 'a whole new password' })));
    expect(results.map(r => r.status).sort()).toEqual([200, 400]);
    expect(await session(first)).toBeNull();
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'd@example.test', password: 'a whole new password' })).status).toBe(200);
  });

  it('leaves expired verification rows to the store expiry, and still refuses an expired reset link', async () => {
    await new Browser(auth.handler).post('/api/auth/sign-up/email', { email: 'e@example.test', password: 'correct horse battery', name: 'E' });
    mail = [];
    expect((await new Browser(auth.handler).post('/api/auth/request-password-reset', { email: 'e@example.test', redirectTo: '/reset-password' })).status).toBe(200);
    const link = new URL(linkFrom(mail[0]!), ORIGIN);
    const token = link.pathname.split('/').pop()!;
    const [row] = await store.listDocs<{ identifier: string; expiresAt: string }>('auth_verification', { filters: [{ field: 'identifier', op: '==', value: `reset-password:${token}` }] });
    const expired = new Date(Date.now() - 60_000);
    await store.updateDoc(`auth_verification/${row!.id}`, { expiresAt: expired.toISOString() });

    // A lookup (any verification, here a sign-in's state) no longer lists and deletes the expired rows one by one.
    const context = await auth.$context;
    expect(await context.internalAdapter.findVerificationValue('unrelated')).toBeNull();
    expect(await store.getDoc(`auth_verification/${row!.id}`)).not.toBeNull();

    // The expired link is refused all the same.
    const redirect = await new Browser(auth.handler).request(`${link.pathname}${link.search}`);
    expect(redirect.headers.get('location')).toContain('INVALID_TOKEN');
    const reset = await new Browser(auth.handler).post('/api/auth/reset-password', { token, newPassword: 'a whole new password' });
    expect(reset.status).toBe(400);
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'e@example.test', password: 'correct horse battery' })).status).toBe(200);
  });

  it('limits sign-in attempts per client address', async () => {
    const browser = new Browser(auth.handler, '192.0.2.99');
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await browser.post('/api/auth/sign-in/email', { email: 'e@example.test', password: 'wrong horse battery' })).status);
    expect(statuses.slice(0, 10).every(s => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    // Another address keeps its own budget.
    expect((await new Browser(auth.handler, '192.0.2.100').post('/api/auth/sign-in/email', { email: 'e@example.test', password: 'wrong horse battery' })).status).toBe(401);
  });

  it('refuses requests from another origin', async () => {
    const response = await auth.handler(new Request(`${ORIGIN}/api/auth/sign-in/email`, {
      method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json', cookie: 'x=y' },
      body: JSON.stringify({ email: 'f@example.test', password: 'correct horse battery' }),
    }));
    expect(response.status).toBe(403);
  });

  it('keeps a disabled person signed out', async () => {
    const browser = new Browser(auth.handler);
    await browser.post('/api/auth/sign-up/email', { email: 'g@example.test', password: 'correct horse battery', name: 'G' });
    await browser.post('/api/auth/sign-in/email', { email: 'g@example.test', password: 'correct horse battery' });
    const user = (await session(browser))!.user;
    await store.updateDoc(`auth_user/${user.id}`, { disabled: true });
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'g@example.test', password: 'correct horse battery' })).status).not.toBe(200);
  });
});

describe('GitHub sign-in and an unconfirmed password account', () => {
  const GITHUB = { clientId: 'synthetic-client', clientSecret: 'synthetic-secret' };

  function stubGitHub(email: string, verified: boolean) {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.startsWith('https://github.com/login/oauth/access_token')) return json({ access_token: 'synthetic-token', token_type: 'bearer', scope: 'read:user,user:email' });
      if (url === 'https://api.github.com/user') return json({ id: 4242, login: 'owner', name: 'Address Owner', email, avatar_url: 'https://avatars.example.test/4242' });
      if (url === 'https://api.github.com/user/emails') return json([{ email, primary: true, verified }]);
      throw new Error(`unexpected fetch ${url}`);
    }));
  }

  async function githubSignIn(browser: Browser): Promise<Response> {
    const started = await browser.post('/api/auth/sign-in/social', { provider: 'github', callbackURL: '/app', errorCallbackURL: '/login' });
    const state = new URL((await started.json() as { url: string }).url).searchParams.get('state')!;
    return browser.request(`/api/auth/callback/github?code=synthetic-code&state=${encodeURIComponent(state)}`);
  }

  afterEach(() => { vi.unstubAllGlobals(); });

  it('lets the verified owner of the address take over an account nobody confirmed', async () => {
    auth = createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store, github: GITHUB });
    // Someone else signs up with the owner's address and signs in.
    const squatter = new Browser(auth.handler, '198.51.100.30');
    await squatter.post('/api/auth/sign-up/email', { email: 'owner@example.test', password: 'squatter horse battery', name: 'Squatter' });
    await squatter.post('/api/auth/sign-in/email', { email: 'owner@example.test', password: 'squatter horse battery' });
    expect(await session(squatter)).not.toBeNull();

    stubGitHub('owner@example.test', true);
    const owner = new Browser(auth.handler);
    const callback = await githubSignIn(owner);
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/app');
    expect((await session(owner))?.user).toMatchObject({ email: 'owner@example.test', emailVerified: true });

    // The password chosen without confirming the address no longer works,
    // and the squatter's session has ended.
    expect(await session(squatter)).toBeNull();
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'owner@example.test', password: 'squatter horse battery' })).status).toBe(401);
    expect((await store.listDocs<{ providerId: string }>('auth_account')).map(account => account.providerId)).toEqual(['github']);
  });

  it('keeps the password of a confirmed account when GitHub is linked', async () => {
    auth = createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store, github: GITHUB });
    const signedUp = new Browser(auth.handler);
    await signedUp.post('/api/auth/sign-up/email', { email: 'kept@example.test', password: 'correct horse battery', name: 'Kept' });
    await signedUp.request(linkFrom(mail[0]!));
    stubGitHub('kept@example.test', true);
    expect((await githubSignIn(new Browser(auth.handler))).headers.get('location')).toBe('/app');
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'kept@example.test', password: 'correct horse battery' })).status).toBe(200);
  });

  it('creates no account from a GitHub address GitHub has not verified', async () => {
    auth = createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store, github: GITHUB });
    stubGitHub('unverified-new@example.test', false);
    const browser = new Browser(auth.handler);
    const callback = await githubSignIn(browser);
    expect(callback.headers.get('location')).toContain('error=email_not_verified');
    expect(await session(browser)).toBeNull();
    expect(await store.listDocs('auth_user')).toHaveLength(0);
  });

  it('does not take over an account when GitHub has not verified the address', async () => {
    auth = createPortalAuth({ secret: SECRET, baseURL: ORIGIN, store: () => store, github: GITHUB });
    await new Browser(auth.handler).post('/api/auth/sign-up/email', { email: 'unverified@example.test', password: 'correct horse battery', name: 'U' });
    stubGitHub('unverified@example.test', false);
    const owner = new Browser(auth.handler);
    const callback = await githubSignIn(owner);
    expect(callback.headers.get('location')).toContain('error=account_not_linked');
    expect(await session(owner)).toBeNull();
    expect((await new Browser(auth.handler).post('/api/auth/sign-in/email', { email: 'unverified@example.test', password: 'correct horse battery' })).status).toBe(200);
  });
});
