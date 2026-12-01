// A deployed Worker has no NODE_ENV at runtime. Cookie security follows the
// portal's public origin; local relaxations key off a loopback origin.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isLoopbackUrl, isProductionRuntime, portalCookiesSecure } from '../../lib/local-e2e';
import { selectOrganization } from '../../lib/organization-session';

afterEach(() => { vi.unstubAllEnvs(); });

describe('loopback portal', () => {
  it('recognizes only loopback hosts', () => {
    for (const url of ['http://127.0.0.1:4322', 'http://localhost:8799/', 'https://localhost', 'http://[::1]:4322']) expect(isLoopbackUrl(url), url).toBe(true);
    for (const url of ['https://app.typeroll.com', 'http://127.0.0.1.example.test', 'http://localhost.example.test', 'file:///tmp', 'not a url', '', undefined]) expect(isLoopbackUrl(url), String(url)).toBe(false);
  });

  it('marks portal cookies Secure whenever the portal origin is https', () => {
    for (const env of [{ PORTAL_PUBLIC_URL: 'https://app.typeroll.com' }, { PORTAL_PUBLIC_URL: 'https://localhost:8443' },
      { PORTAL_PUBLIC_URL: 'https://app.typeroll.com', NODE_ENV: 'development' }, { PORTAL_PUBLIC_URL: 'not a url' }]) {
      expect(portalCookiesSecure(env), JSON.stringify(env)).toBe(true);
    }
    expect(portalCookiesSecure({ PORTAL_PUBLIC_URL: 'http://127.0.0.1:4322', TYPEROLL_RUNTIME: 'workers' })).toBe(false);
  });

  it('keeps cookies Secure without a portal origin unless the run is local', () => {
    expect(portalCookiesSecure({ TYPEROLL_RUNTIME: 'workers' })).toBe(true);
    expect(portalCookiesSecure({ NODE_ENV: 'production' })).toBe(true);
    expect(portalCookiesSecure({ NODE_ENV: 'development' })).toBe(false);
  });

  it('treats a Worker without NODE_ENV as production unless its portal is loopback', () => {
    expect(isProductionRuntime({ TYPEROLL_RUNTIME: 'workers', PORTAL_PUBLIC_URL: 'https://app.example.test' })).toBe(true);
    expect(isProductionRuntime({ TYPEROLL_RUNTIME: 'workers' })).toBe(true);
    expect(isProductionRuntime({ TYPEROLL_RUNTIME: 'workers', PORTAL_PUBLIC_URL: 'http://127.0.0.1:4322' })).toBe(false);
    expect(isProductionRuntime({ NODE_ENV: 'production', PORTAL_PUBLIC_URL: 'http://localhost:8799' })).toBe(true);
    expect(isProductionRuntime({ NODE_ENV: 'test' })).toBe(false);
  });

  it('sets the organization selection cookie so a local Worker\'s clients keep it', () => {
    const set = vi.fn();
    const cookies = { set, delete: vi.fn() } as never;
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('PORTAL_PUBLIC_URL', 'http://127.0.0.1:4322');
    selectOrganization(cookies, 'user', 'org');
    expect(set.mock.calls[0]?.[2]).toMatchObject({ secure: false, httpOnly: true });
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://app.typeroll.com');
    selectOrganization(cookies, 'user', 'org');
    expect(set.mock.calls[1]?.[2]).toMatchObject({ secure: true, httpOnly: true });
  });
});
