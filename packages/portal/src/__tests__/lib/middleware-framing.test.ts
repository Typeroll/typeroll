import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('astro:middleware', () => ({ defineMiddleware: (handler: unknown) => handler }));
vi.mock('../../lib/data-schema', () => ({ requireCurrentDataSchema: vi.fn() }));
vi.mock('../../lib/auth', () => ({
  // Signed in: a signed-out visit to an application page goes to /login instead.
  getSessionIdentity: vi.fn(async () => ({ userId: 'u1', email: 'ada@example.test', orgId: 'o1', emailVerified: true })),
  sessionNeedsRefresh: vi.fn(() => false),
  refreshSessionForUser: vi.fn(),
}));
import { onRequest } from '../../middleware';

beforeEach(() => { vi.stubEnv('DEPLOY_QUEUE', 'cloud_tasks'); vi.stubEnv('SERVICE_ROLE', 'portal'); });

async function respond(pathname: string, response: Response): Promise<Response> {
  const url = new URL(pathname, 'https://cms.example.test');
  const context = { url, request: new Request(url), cookies: { get: () => undefined }, locals: {}, redirect: () => new Response(null, { status: 302 }) };
  return await onRequest(context as never, (async () => response) as never) as Response;
}

const html = (headers: Record<string, string> = {}) => new Response('<!doctype html><p>x</p>', { headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } });

describe('portal anti-framing headers', () => {
  it('denies framing of portal pages', async () => {
    for (const pathname of ['/app', '/app/sites/s1/pages/p1', '/login', '/onboarding', '/verify-email']) {
      const response = await respond(pathname, html());
      expect(response.headers.get('content-security-policy'), pathname).toBe("frame-ancestors 'none'");
      expect(response.headers.get('x-frame-options'), pathname).toBe('DENY');
    }
  });

  it('keeps portal-framed previews frameable by the portal only, beside their sandbox policy', async () => {
    for (const pathname of [
      '/api/sites/s1/preview/browse/about',
      '/api/sites/s1/preview/p1',
      '/api/sites/s1/pages/p1/revisions/r1/preview',
      '/preview/s1/about',
    ]) {
      const response = await respond(pathname, html({ 'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-popups' }));
      expect(response.headers.get('content-security-policy'), pathname)
        .toBe("sandbox allow-scripts allow-forms allow-popups, frame-ancestors 'self'");
      expect(response.headers.get('x-frame-options'), pathname).toBe('SAMEORIGIN');
    }
  });

  it('leaves an explicit framing policy, non-HTML responses and customer-site endpoints alone', async () => {
    const consent = await respond('/mcp/consent', html({ 'Content-Security-Policy': "frame-ancestors 'none'" }));
    expect(consent.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
    expect(consent.headers.get('x-frame-options')).toBe('DENY');

    const json = await respond('/api/sites/s1', new Response('{}', { headers: { 'Content-Type': 'application/json' } }));
    expect(json.headers.get('x-frame-options')).toBeNull();
    expect(json.headers.get('content-security-policy')).toBeNull();

    for (const pathname of ['/api/forms/submit', '/api/extensions/runtime/frame']) {
      const response = await respond(pathname, html());
      expect(response.headers.get('x-frame-options'), pathname).toBeNull();
      expect(response.headers.get('content-security-policy'), pathname).toBeNull();
    }
  });

  it('handles responses with immutable headers', async () => {
    const immutable = html();
    Object.defineProperty(immutable, 'headers', { value: new Proxy(immutable.headers, {
      get(target, key) {
        if (key === 'set' || key === 'append') return () => { throw new TypeError('immutable'); };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) });
    const response = await respond('/app', immutable);
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('portal content type sniffing', () => {
  it('sends nosniff on every response, HTML or not, and keeps a route\'s own value', async () => {
    for (const [pathname, response] of [
      ['/app', html()],
      ['/api/sites/s1', new Response('{}', { headers: { 'Content-Type': 'application/json' } })],
      ['/api/forms/submit', html()],
      ['/api/sites/s1/preview/p1', html({ 'Content-Security-Policy': 'sandbox' })],
    ] as const) {
      expect((await respond(pathname, response)).headers.get('x-content-type-options'), pathname).toBe('nosniff');
    }
    const redirect = await respond('/app', Response.redirect('https://cms.example.test/login', 302));
    expect(redirect.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('reserved preview host', () => {
  it('rejects authentication and write routes before handlers run', async () => {
    vi.stubEnv('PREVIEW_ORIGIN_TEMPLATE', 'https://{scope}.preview-example.net');
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.test');
    try {
      for (const path of ['/api/auth/get-session', '/api/account/api-tokens', '/app', '/api/internal-admin/sites']) {
        const next = vi.fn(() => html());
        const url = new URL('https://unknown.preview-example.net' + path);
        const response = await onRequest({ url, request: new Request(url), locals: {} } as never, next as never) as Response;
        expect(response.status).toBe(404);
        expect(next).not.toHaveBeenCalled();
      }
      const response = await respond('https://unknown.preview-example.net/preview/s1/', html({
        'Content-Security-Policy': "sandbox allow-scripts allow-same-origin; frame-ancestors https://cms.example.test",
        'Set-Cookie': 'unexpected=value',
      }));
      expect(response.headers.get('Set-Cookie')).toBeNull();
      expect(response.headers.get('X-Frame-Options')).toBeNull();
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      const expired = await respond('https://unknown.preview-example.net/preview/s1/', html({ 'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-popups' }));
      expect(expired.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'self' https://cms.example.test");
      expect(expired.headers.get('Content-Security-Policy')).not.toContain('allow-same-origin');
    } finally { vi.unstubAllEnvs(); }
  });
});

describe('HTTPS-only installations', () => {
  const visit = async (address: string, headers: Record<string, string> = {}) => {
    const url = new URL(address);
    const context = { url, request: new Request(url, { headers }), cookies: { get: () => undefined }, locals: {}, redirect: () => new Response(null, { status: 302 }) };
    return await onRequest(context as never, (async () => html()) as never) as Response;
  };

  it('sends a plain HTTP request to the same address over HTTPS', async () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.test');
    const response = await visit('http://cms.example.test/login?next=%2Fapp');
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe('https://cms.example.test/login?next=%2Fapp');
  });

  it('asks the browser to stay on HTTPS and to send only the origin to other sites', async () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.test');
    const response = await visit('https://cms.example.test/login');
    expect(response.status).toBe(200);
    expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000');
    expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  });

  it('trusts the scheme a TLS-terminating proxy reports', async () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.test');
    expect((await visit('http://cms.example.test/login', { 'x-forwarded-proto': 'https' })).status).toBe(200);
  });

  it('leaves an installation with a plain HTTP address alone', async () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', 'http://localhost:4321');
    const response = await visit('http://localhost:4321/login');
    expect(response.status).toBe(200);
    expect(response.headers.has('strict-transport-security')).toBe(false);
  });
});

describe('HTTPS-only installations and requests from the machine itself', () => {
  it('answers a loopback request, such as a container health check, without redirecting', async () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.test');
    const url = new URL('http://127.0.0.1:8080/api/healthz');
    const context = { url, request: new Request(url), cookies: { get: () => undefined }, locals: {}, redirect: () => new Response(null, { status: 302 }) };
    const response = await onRequest(context as never, (async () => new Response('ok')) as never) as Response;
    expect(response.status).toBe(200);
  });
});
