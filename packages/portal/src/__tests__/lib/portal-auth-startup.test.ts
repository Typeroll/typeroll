// The shared sign-in instance (getPortalAuth): on Workers, what a request waits for ends with that
// request. An instance whose startup waits for the provider's discovery document is therefore used by
// the request that began it only, and shared once it has started.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPortalAuth, _resetPortalAuthForTests } from '../../lib/identity/portal-auth';
import { withErrorLog } from '../../lib/runtime/error-log';

const ENV = {
  AUTH_SECRET: 'test-auth-secret-0123456789abcdef-0123456789',
  PORTAL_PUBLIC_URL: 'https://portal.example.test',
  OIDC_SIGNIN_ISSUER: 'https://id.example.test',
  OIDC_SIGNIN_CLIENT_ID: 'client',
  OIDC_SIGNIN_CLIENT_SECRET: 'client-secret-0123456789',
};

/** Run `work` as one request, as the middleware does. */
function inRequest<T>(work: () => T | Promise<T>): Promise<T> {
  let result!: T;
  return withErrorLog({ request: new Request('https://portal.example.test/login') }, async () => {
    result = await work();
    return new Response(null);
  }, () => undefined).then(() => result);
}

describe('the shared sign-in instance', () => {
  let discoveries: number;

  beforeEach(() => {
    _resetPortalAuthForTests();
    discoveries = 0;
    // The first discovery never answers, as when its request has ended; later ones fail at once.
    vi.stubGlobal('fetch', vi.fn(() => (discoveries++ === 0 ? new Promise<Response>(() => undefined) : Promise.reject(new Error('unreachable')))));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    _resetPortalAuthForTests();
  });

  it('is one instance within a request', async () => {
    await inRequest(() => {
      const auth = getPortalAuth(ENV);
      expect(auth).not.toBeNull();
      expect(getPortalAuth(ENV)).toBe(auth);
    });
  });

  it('is not handed to another request before it has started', async () => {
    const first = await inRequest(() => getPortalAuth(ENV)!);
    const second = await inRequest(async () => {
      const auth = getPortalAuth(ENV)!;
      expect(auth).not.toBe(first);
      // This request's own startup settles although the first one's never does.
      await auth.$context;
      return auth;
    });
    expect(discoveries).toBe(2);
    // Once started it is the instance of every later request.
    expect(await inRequest(() => getPortalAuth(ENV))).toBe(second);
    expect(await inRequest(() => getPortalAuth(ENV))).toBe(second);
    expect(discoveries).toBe(2);
  });

  it('stays one instance outside a request', () => {
    const auth = getPortalAuth(ENV);
    expect(getPortalAuth(ENV)).toBe(auth);
  });
});
