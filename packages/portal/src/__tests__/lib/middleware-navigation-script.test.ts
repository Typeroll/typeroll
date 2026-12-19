// The middleware lets signed-in portal pages load an external access
// provider's shared navigation script (lib/access-provider/navigation.ts):
// its origin joins script-src, beside the anti-framing policy, and only there.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('astro:middleware', () => ({ defineMiddleware: (handler: unknown) => handler }));
vi.mock('../../lib/data-schema', () => ({ requireCurrentDataSchema: vi.fn() }));
vi.mock('../../lib/auth', () => ({
  // Signed in: a signed-out visit to an application page goes to /login instead.
  getSessionIdentity: vi.fn(async () => ({ userId: 'u1', email: 'ada@example.test', orgId: 'o1', emailVerified: true })),
  sessionNeedsRefresh: vi.fn(() => false),
  refreshSessionForUser: vi.fn(),
}));
import { onRequest } from '../../middleware';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import { _resetNavigationForTests } from '../../lib/access-provider/navigation';
import { ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION, type AccessProviderMethods } from '../../lib/access-provider/contract';

const service: AccessProviderMethods = {
  describe: async () => ({ ok: true, value: {
    api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null,
    navigation: { script_url: 'https://accounts.example.test/nav/1.js', integrity: `sha384-${'A'.repeat(64)}`, element: 'acme-nav' },
  } }),
  signedIn: async () => ({ ok: true, value: { stored: true } }),
  access: async () => ({ ok: true, value: { organizations: [] } }),
  members: async () => ({ ok: true, value: { members: [] } }),
  forget: async () => ({ ok: true, value: { forgotten: true } }),
};

async function respond(pathname: string, response: Response): Promise<Response> {
  const url = new URL(pathname, 'https://cms.example.test');
  const context = { url, request: new Request(url), cookies: { get: () => undefined }, locals: {}, redirect: () => new Response(null, { status: 302 }) };
  return await onRequest(context as never, (async () => response) as never) as Response;
}

const page = () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; script-src 'self' blob:" } });

beforeEach(() => {
  vi.stubEnv('DEPLOY_QUEUE', 'cloud_tasks');
  vi.stubEnv('SERVICE_ROLE', 'portal');
  _resetExternalAccessForTests();
  _resetNavigationForTests();
});
afterEach(() => setAccessProviderRuntime(null));

describe('the shared navigation script in the portal policy', () => {
  it('joins script-src on signed-in pages while the provider describes it', async () => {
    setAccessProviderRuntime(() => service);
    const response = await respond('/app/sites/s1', page());
    expect(response.headers.get('content-security-policy'))
      .toBe("default-src 'self'; script-src 'self' blob: https://accounts.example.test, frame-ancestors 'none'");
    const login = await respond('/login', page());
    expect(login.headers.get('content-security-policy')).toBe("default-src 'self'; script-src 'self' blob:, frame-ancestors 'none'");
  });

  it('changes nothing without a provider', async () => {
    const response = await respond('/app', page());
    expect(response.headers.get('content-security-policy')).toBe("default-src 'self'; script-src 'self' blob:, frame-ancestors 'none'");
  });
});
