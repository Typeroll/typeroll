// Provider-only sign-in around Better Auth (lib/identity/provider-only.ts):
// signed-out application pages go through /login (and so the provider) and
// come back, sign-out lands on "You are signed out" instead of signing in
// again at once, a credential needs neither a password nor a new sign-in, confirmation
// mail is closed, the development and E2E sessions are off, and /api/version
// tells a test harness which flow to use. Unchanged without a deciding provider.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('astro:middleware', () => ({ defineMiddleware: (handler: unknown) => handler }));
vi.mock('../../lib/data-schema', () => ({ requireCurrentDataSchema: vi.fn() }));
const auth = vi.hoisted(() => ({ identity: null as unknown }));
vi.mock('../../lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/auth')>(),
  getSessionIdentity: vi.fn(async () => auth.identity),
  revokeCurrentSession: vi.fn(async () => {}),
  clearSession: vi.fn(),
}));
import { onRequest } from '../../middleware';
import { POST as logout } from '../../pages/api/auth/logout';
import { POST as resendConfirmation } from '../../pages/api/auth/verification-email';
import { GET as version } from '../../pages/api/version';
import { confirmPassword, needsPassword } from '../../lib/password-confirmation';
import { isDevAuthEnabled } from '../../lib/auth';
import { isE2EAuthEnabled } from '../../lib/e2e-auth';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import type { AccessProviderMethods } from '../../lib/access-provider/contract';

const ORIGIN = 'https://portal.example.test';
let bound: boolean;

function baseEnv() {
  vi.unstubAllEnvs();
  vi.stubEnv('SERVICE_ROLE', 'portal');
  vi.stubEnv('DEPLOY_QUEUE', 'cloud_tasks');
}

function signInEnv(mode: 'provider_only' | 'link' | 'standard' | 'misconfigured') {
  baseEnv();
  vi.stubEnv('AUTH_SECRET', 'test-auth-secret-0123456789abcdef-0123456789');
  vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
  if (mode !== 'misconfigured') {
    vi.stubEnv('OIDC_SIGNIN_ISSUER', 'https://id.example.test');
    vi.stubEnv('OIDC_SIGNIN_CLIENT_ID', 'synthetic-client');
    vi.stubEnv('OIDC_SIGNIN_CLIENT_SECRET', 'synthetic-secret');
    vi.stubEnv('OIDC_SIGNIN_NAME', 'Example ID');
  }
  bound = mode !== 'standard';
  vi.stubEnv('ACCESS_PROVIDER_MODE', mode === 'link' ? 'link' : 'enforce');
}

async function middleware(pathname: string, method = 'GET', headers: Record<string, string> = { origin: ORIGIN }) {
  const url = new URL(pathname, ORIGIN);
  const redirect = vi.fn((location: string) => new Response(null, { status: 302, headers: { location } }));
  const next = vi.fn(async () => new Response('page', { headers: { 'Content-Type': 'text/plain' } }));
  const context = { url, request: new Request(url, { method, headers }), cookies: { get: () => undefined }, locals: {}, redirect };
  const response = await onRequest(context as never, next as never) as Response;
  return { response, next };
}

beforeEach(() => {
  baseEnv();
  auth.identity = null;
  bound = false;
  setAccessProviderRuntime(() => bound ? {} as AccessProviderMethods : null);
});
afterEach(() => {
  vi.unstubAllEnvs();
  setAccessProviderRuntime(null);
});

describe('signed-out application pages', () => {
  it('go to the sign-in page with the page as the return path, in every mode', async () => {
    for (const mode of ['provider_only', 'link', 'standard', 'misconfigured'] as const) {
      signInEnv(mode);
      const { response, next } = await middleware('/app/sites/s1/pages?tab=drafts');
      expect(response.headers.get('location'), mode).toBe(`/login?next=${encodeURIComponent('/app/sites/s1/pages?tab=drafts')}`);
      expect(next, mode).not.toHaveBeenCalled();
      expect((await middleware('/app')).response.headers.get('location'), mode).toBe('/login');
    }
  });

  it('are left to the page for a session and for other methods', async () => {
    signInEnv('provider_only');
    expect((await middleware('/app/sites/s1', 'POST')).next).toHaveBeenCalled();
    auth.identity = { userId: 'u1', email: 'ada@example.test', orgId: 'o1', emailVerified: true };
    expect((await middleware('/app/sites/s1')).next).toHaveBeenCalled();
  });
});

describe('back-channel logout', () => {
  it('reaches its route from the provider, without an Origin or a cookie, in every mode', async () => {
    for (const mode of ['provider_only', 'link', 'standard'] as const) {
      signInEnv(mode);
      const { response, next } = await middleware('/api/auth/backchannel-logout', 'POST', { 'content-type': 'application/x-www-form-urlencoded' });
      expect(next, mode).toHaveBeenCalled();
      expect(response.status, mode).toBe(200);
    }
    // Other auth routes still need the portal's Origin.
    const { response } = await middleware('/api/auth/sign-out', 'POST', {});
    expect(response.status).toBe(403);
  });
});

describe('sign-out', () => {
  const signOut = () => logout({ cookies: {}, url: new URL(`${ORIGIN}/api/auth/logout`), request: new Request(`${ORIGIN}/api/auth/logout`, { method: 'POST' }), redirect: (location: string) => new Response(null, { status: 302, headers: { location } }) } as never) as Promise<Response>;

  it('lands on "You are signed out" with provider-only sign-in, and on the start page otherwise', async () => {
    signInEnv('provider_only');
    expect((await signOut()).headers.get('location')).toBe('/login?signed_out=1');
    signInEnv('link');
    expect((await signOut()).headers.get('location')).toBe('/');
  });
});

describe('password confirmation before a credential', () => {
  const olderSignIn = { userId: 'u1', authSource: 'account' as const, signedInAtMs: Date.now() - 60 * 60_000 };

  it('asks neither for a password nor a new sign-in with provider-only sign-in', async () => {
    signInEnv('provider_only');
    expect(await needsPassword(olderSignIn)).toBe(false);
    expect(await confirmPassword(olderSignIn, undefined)).toBeNull();
  });

  it('still checks the password in link mode', async () => {
    signInEnv('link');
    // The accounts cannot be read in this test: refused, never skipped.
    vi.stubEnv('AUTH_SECRET', '');
    expect((await confirmPassword(olderSignIn, undefined))?.status).toBe(503);
  });
});

describe('confirmation mail and test sessions', () => {
  it('sends no confirmation link (it would sign in) with provider-only sign-in or a misconfiguration', async () => {
    const request = () => new Request(`${ORIGIN}/api/auth/verification-email`, { method: 'POST', headers: { origin: ORIGIN } });
    signInEnv('provider_only');
    const closed = await resendConfirmation({ request: request(), cookies: {}, clientAddress: '203.0.113.7' } as never) as Response;
    expect(closed.status).toBe(403);
    expect(await closed.json()).toMatchObject({ code: 'sign_in_managed_externally' });
    signInEnv('misconfigured');
    const unavailable = await resendConfirmation({ request: request(), cookies: {}, clientAddress: '203.0.113.7' } as never) as Response;
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ code: 'sign_in_not_configured' });
  });

  it('turns the development and local E2E sessions off while a provider decides access', () => {
    vi.stubEnv('AUTH_SECRET', '');
    vi.stubEnv('TYPEROLL_LOCAL_E2E', 'allow');
    vi.stubEnv('STORE_JURISDICTION', 'none');
    vi.stubEnv('PORTAL_PUBLIC_URL', 'http://127.0.0.1:4322');
    vi.stubEnv('TYPEROLL_E2E_AUTH_SECRET', 'local-e2e-auth-secret-at-least-32-characters');
    vi.stubEnv('NODE_ENV', 'production');
    expect(isDevAuthEnabled()).toBe(true);
    expect(isE2EAuthEnabled()).toBe(true);
    bound = true;
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'enforce');
    expect(isDevAuthEnabled()).toBe(false);
    expect(isE2EAuthEnabled()).toBe(false);
  });
});

describe('/api/version', () => {
  const signIn = async () => ((await (await version({ request: new Request('https://portal.test/api/version') } as never)).json()) as { sign_in: unknown }).sign_in;

  it('names the sign-in flow for test harnesses', async () => {
    signInEnv('standard');
    expect(await signIn()).toEqual({ mode: 'standard', provider_id: null, provider_name: null });
    signInEnv('link');
    expect(await signIn()).toEqual({ mode: 'standard', provider_id: null, provider_name: null });
    signInEnv('provider_only');
    expect(await signIn()).toEqual({ mode: 'provider_only', provider_id: 'oidc', provider_name: 'Example ID' });
    signInEnv('misconfigured');
    expect(await signIn()).toEqual({ mode: 'unavailable', provider_id: null, provider_name: null });
  });
});
