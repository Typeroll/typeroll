// MCP authorization for a person who signs in through the external OIDC
// provider, with password sign-in off as in a provider-only deployment:
// provider sign-in → /authorize → consent completion → token exchange.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute, AstroCookies } from 'astro';
import crypto from 'node:crypto';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { Browser, ORIGIN } from '../helpers/identity';
import { OIDC_CLIENT, OIDC_ISSUER, fakeOidcProvider, type FakeOidcProvider } from '../helpers/oidc-provider';
import { getPortalAuth, _resetPortalAuthForTests } from '../../lib/identity/portal-auth';
import { _setAccountMailSenderForTests, type AccountMail } from '../../lib/identity/account-mail';
import { getSession } from '../../lib/auth';
import { confirmPassword, needsPassword } from '../../lib/password-confirmation';
import { signClientId } from '../../lib/mcp-tokens';

const PROVIDER_ID = 'example-id';
const PASSWORD = 'correct horse battery';
const ENV = {
  AUTH_SECRET: 'test-auth-secret-0123456789abcdef-0123456789',
  PORTAL_PUBLIC_URL: ORIGIN,
  MCP_OAUTH_SIGNING_KEY: 'test-signing-key-at-least-32-characters-long!!',
  OIDC_SIGNIN_ISSUER: OIDC_ISSUER,
  OIDC_SIGNIN_CLIENT_ID: OIDC_CLIENT.clientId,
  OIDC_SIGNIN_CLIENT_SECRET: OIDC_CLIENT.clientSecret,
  OIDC_SIGNIN_PROVIDER_ID: PROVIDER_ID,
  AUTH_PASSWORD_SIGNIN: 'off',
};

let provider: FakeOidcProvider;
let mail: AccountMail[];

/** Astro's cookies for one request, backed by a browser's cookie jar. */
function requestCookies(jar: Map<string, string>) {
  return {
    get: (name: string, options?: { decode?: (v: string) => string }) => {
      const value = jar.get(name);
      return value === undefined ? undefined : { value: options?.decode ? options.decode(value) : decodeURIComponent(value) };
    },
    set: (name: string, value: string, options?: { encode?: (v: string) => string }) => { jar.set(name, options?.encode ? options.encode(value) : encodeURIComponent(value)); },
    delete: (name: string) => { jar.delete(name); },
    has: (name: string) => jar.has(name),
  } as unknown as AstroCookies;
}

async function providerSignIn(email: string): Promise<Browser> {
  provider.state.person = { sub: `sub-${email}`, email, email_verified: true, name: 'Provider Person' };
  const browser = new Browser(getPortalAuth()!.handler);
  const started = await browser.post('/api/auth/sign-in/social', { provider: PROVIDER_ID, callbackURL: '/app' });
  const state = provider.authorize((await started.json() as { url: string }).url).searchParams.get('state')!;
  const callback = await browser.request(`/api/auth/callback/${PROVIDER_ID}?code=synthetic-code&state=${encodeURIComponent(state)}`);
  expect(callback.headers.get('location')).toBe('/app');
  return browser;
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
  _resetPortalAuthForTests();
  mail = [];
  _setAccountMailSenderForTests(async message => { mail.push(message); });
  provider = fakeOidcProvider();
  vi.stubGlobal('fetch', provider.fetch);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  _resetPortalAuthForTests();
  _setAccountMailSenderForTests(null);
});

describe('MCP authorization after provider sign-in', () => {
  it('approves an MCP client and exchanges the code for tokens', async () => {
    const browser = await providerSignIn('mcp@example.test');
    const session = await getSession(requestCookies(browser.cookies));
    expect(session).toMatchObject({ email: 'mcp@example.test', authSource: 'account' });

    const redirectUri = 'https://client.example.test/callback';
    const verifier = `verifier-${crypto.randomBytes(24).toString('hex')}`;
    const params = new URLSearchParams({
      response_type: 'code', client_id: signClientId([redirectUri]), redirect_uri: redirectUri,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      state: 'client-state', resource: `${ORIGIN}/api/mcp`,
    });
    const authorize = await import('../../pages/api/mcp/oauth/authorize');
    const authorizeUrl = new URL(`${ORIGIN}/api/mcp/oauth/authorize?${params}`);
    const toConsent = await (authorize.GET as APIRoute)({ url: authorizeUrl, request: new Request(authorizeUrl) } as never) as Response;
    expect(toConsent.headers.get('location')).toMatch(/^\/mcp\/consent\?/);

    const form = new URLSearchParams(params);
    form.delete('response_type');
    form.set('decision', 'allow');
    const complete = await import('../../pages/api/mcp/oauth/complete');
    const approved = await (complete.POST as APIRoute)({
      request: new Request(`${ORIGIN}/api/mcp/oauth/complete`, {
        method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString(),
      }),
      cookies: requestCookies(browser.cookies),
    } as never) as Response;
    expect(approved.status).toBe(302);
    const back = new URL(approved.headers.get('location')!);
    expect(`${back.origin}${back.pathname}`).toBe(redirectUri);
    expect(back.searchParams.get('state')).toBe('client-state');
    const code = back.searchParams.get('code');
    expect(code).toBeTruthy();

    const token = await import('../../pages/api/mcp/oauth/token');
    const exchanged = await (token.POST as APIRoute)({
      request: new Request(`${ORIGIN}/api/mcp/oauth/token`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, client_id: params.get('client_id') }),
      }),
    } as never) as Response;
    expect(exchanged.status).toBe(200);
    expect(await exchanged.json()).toMatchObject({ token_type: 'Bearer', access_token: expect.any(String) });
  });

  it('asks a linked account for no password it can no longer use once password sign-in is off', async () => {
    // The account was created with a password before the deployment turned passwords off.
    vi.stubEnv('AUTH_PASSWORD_SIGNIN', '');
    _resetPortalAuthForTests();
    // The link opens in the browser that signed up, which keeps the password.
    const signedUp = new Browser(getPortalAuth()!.handler);
    await signedUp.post('/api/auth/sign-up/email', { email: 'linked@example.test', password: PASSWORD, name: 'Linked' });
    await signedUp.request(mail.at(-1)!.text.match(/https?:\/\/\S+/)![0]!.replace(ORIGIN, ''));
    const browser = await providerSignIn('linked@example.test');
    const session = (await getSession(requestCookies(browser.cookies)))!;
    const older = { ...session, signedInAtMs: Date.now() - 60 * 60 * 1000 };
    expect(await needsPassword(older)).toBe(true);
    expect(await (await confirmPassword(older, undefined))?.json()).toMatchObject({ code: 'password_required' });

    vi.stubEnv('AUTH_PASSWORD_SIGNIN', 'off');
    _resetPortalAuthForTests();
    expect(await needsPassword(older)).toBe(false);
    expect(await confirmPassword(older, undefined)).toBeNull();
  });
});
