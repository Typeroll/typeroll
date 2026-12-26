// Tests for the hand-rolled CSRF protection. Calls enforceCsrf directly
// — pure function, no Astro runtime needed.

import { afterEach, describe, it, expect, vi } from 'vitest';
import { enforceCsrf } from '../../lib/csrf';

async function callMiddleware(opts: {
  method: string;
  pathname?: string;
  origin?: string | null;
  authorization?: string;
  contentType?: string;
}): Promise<Response> {
  const url = new URL(`http://localhost:4321${opts.pathname ?? '/api/sites/x'}`);
  const headers: Record<string, string> = {};
  if (opts.origin) headers['origin'] = opts.origin;
  if (opts.authorization) headers['authorization'] = opts.authorization;
  if (opts.contentType) headers['content-type'] = opts.contentType;
  const request = new Request(url, { method: opts.method, headers });
  return enforceCsrf({ request, url }) ?? new Response('ok', { status: 200 });
}

describe('middleware CSRF — safe methods', () => {
  it('GET passes without Origin', async () => {
    const res = await callMiddleware({ method: 'GET' });
    expect(res.status).toBe(200);
  });

  it('HEAD passes without Origin', async () => {
    const res = await callMiddleware({ method: 'HEAD' });
    expect(res.status).toBe(200);
  });
});

describe('middleware CSRF — bearer auth exemption', () => {
  it('DELETE with API key bearer token passes', async () => {
    const res = await callMiddleware({
      method: 'DELETE',
      authorization: 'Bearer typeroll_live_abcdef1234567890',
    });
    expect(res.status).toBe(200);
  });

  it('POST with API key bearer token passes (no Origin)', async () => {
    const res = await callMiddleware({
      method: 'POST',
      authorization: 'Bearer typeroll_live_xyz',
      contentType: 'application/json',
    });
    expect(res.status).toBe(200);
  });

  it('lowercase bearer prefix still matches', async () => {
    const res = await callMiddleware({
      method: 'DELETE',
      authorization: 'bearer typeroll_live_xyz',
    });
    expect(res.status).toBe(200);
  });

  it.each(['PUT', 'POST', 'DELETE'])('permits installation bearer %s on the site API without Origin', async (method) => {
    const res = await callMiddleware({ method, pathname: '/api/v1/sites/site/pages/page/owner-fields', authorization: 'Bearer tri_test_credential' });
    expect(res.status).toBe(200);
  });

  it.each(['/api/sites/site/extensions', '/api/internal-admin/builds', '/api/v1/sites-other/site'])('does not exempt cookie routes for an installation-shaped bearer: %s', async (pathname) => {
    const res = await callMiddleware({ method: 'POST', pathname, authorization: 'Bearer tri_test_credential' });
    expect(res.status).toBe(403);
  });

  // The built-in assistant's own calls (lib/chat/turn-token.ts) carry a sealed token, never a cookie.
  it.each([
    ['POST', '/api/v1/sites/s/pages'],
    ['PATCH', '/api/v1/sites/s/pages/home/blocks/b1'],
    ['DELETE', '/api/v1/sites/s/redirects/r1'],
  ])('permits the assistant\'s turn token %s on the site API without Origin: %s', async (method, pathname) => {
    const res = await callMiddleware({ method, pathname, authorization: 'Bearer typeroll_chat_x' });
    expect(res.status).toBe(200);
  });

  it.each([
    '/api/sites/s/pages', '/api/sites/s/chat/conversations', '/api/sites/s/deploy',
    '/api/v1/organization/ai', '/api/v1/organization/api-keys', '/api/v1/organization/members',
    '/api/v1/sites', '/api/v1/sites-other/s', '/api/orgs/o/members', '/api/internal-admin/builds',
  ])('does not exempt a turn-token-shaped bearer outside the site API: %s', async (pathname) => {
    const res = await callMiddleware({ method: 'POST', pathname, authorization: 'Bearer typeroll_chat_x' });
    expect(res.status).toBe(403);
  });

  it.each(['Bearer typeroll_chat_', 'Bearer typeroll_chat_a b', 'typeroll_chat_x', 'Basic typeroll_chat_x'])('does not exempt a malformed turn token header on the site API: %s', async (authorization) => {
    const res = await callMiddleware({ method: 'POST', pathname: '/api/v1/sites/s/pages', authorization });
    expect(res.status).toBe(403);
  });

  it('keeps site API mutations without bearer subject to CSRF', async () => {
    const res = await callMiddleware({ method: 'PUT', pathname: '/api/v1/sites/site/pages/page/owner-fields' });
    expect(res.status).toBe(403);
  });

  it('NON-typeroll bearer token does NOT bypass (must still pass Origin check)', async () => {
    const res = await callMiddleware({
      method: 'DELETE',
      authorization: 'Bearer some_other_token',
    });
    expect(res.status).toBe(403);
  });
});

describe('middleware CSRF — exempt paths', () => {
  it('/api/forms/submit passes without Origin (HMAC-protected)', async () => {
    const res = await callMiddleware({
      method: 'POST',
      pathname: '/api/forms/submit',
      contentType: 'application/json',
    });
    expect(res.status).toBe(200);
  });

  it('/api/forms/options reaches its form token check from a customer site', async () => {
    // A published form on the customer's own domain loads its live choices here.
    const res = await callMiddleware({
      method: 'POST',
      pathname: '/api/forms/options',
      origin: 'https://www.customer.example',
      contentType: 'application/json',
    });
    expect(res.status).toBe(200);
  });

  it('/api/analytics/events reaches its own HMAC and origin checks', async () => {
    const res = await callMiddleware({
      method: 'POST',
      pathname: '/api/analytics/events',
      origin: 'https://customer.example',
      contentType: 'text/plain',
    });
    expect(res.status).toBe(200);
  });

  it('/api/extensions/public-token reaches its own site-origin check', async () => {
    const res = await callMiddleware({
      method: 'POST',
      pathname: '/api/extensions/public-token/org/site/installation',
      origin: 'https://customer.example',
      contentType: 'application/json',
    });
    expect(res.status).toBe(200);
  });

  it('/api/extensions/token permits server-to-server launch-code exchange without Origin', async () => {
    const res = await callMiddleware({
      method: 'POST',
      pathname: '/api/extensions/token',
      contentType: 'application/json',
    });
    expect(res.status).toBe(200);
  });

  it('/api/auth/session rejects without Origin', async () => {
    const res = await callMiddleware({
      method: 'POST',
      pathname: '/api/auth/session',
      contentType: 'application/json',
    });
    expect(res.status).toBe(403);
  });

  it('no /api/internal/ route is exempt: scheduled work never arrives over HTTP', async () => {
    const res = await callMiddleware({
      method: 'POST',
      pathname: '/api/internal/deploy-worker',
      authorization: 'Bearer eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.dummy.signature',
      contentType: 'application/json',
    });
    expect(res.status).toBe(403);
  });

  it('/api/internal-admin/ is NOT exempted by the internal prefix', async () => {
    // The cross-tenant operator console is cookie-authed and browser-driven
    // and needs its CSRF check.
    const res = await callMiddleware({
      method: 'POST',
      pathname: '/api/internal-admin/builds',
      contentType: 'application/json',
    });
    expect(res.status).toBe(403);
  });
});

describe('middleware CSRF — cookie-authed origin check', () => {
  it('POST without Origin from non-bearer client is blocked', async () => {
    const res = await callMiddleware({ method: 'POST' });
    expect(res.status).toBe(403);
    const body = await res.json() as { error: string; detail: string };
    expect(body.error).toMatch(/CSRF/);
    expect(body.detail).toMatch(/Origin|API key/);
  });

  it('POST with matching Origin passes', async () => {
    const res = await callMiddleware({
      method: 'POST',
      origin: 'http://localhost:4321',
    });
    expect(res.status).toBe(200);
  });

  it('POST with mismatched Origin is blocked', async () => {
    const res = await callMiddleware({
      method: 'POST',
      origin: 'http://evil.example.com',
    });
    expect(res.status).toBe(403);
    const body = await res.json() as { detail: string };
    expect(body.detail).toContain('http://evil.example.com');
  });

  it('DELETE without Origin from non-bearer client is blocked', async () => {
    const res = await callMiddleware({ method: 'DELETE' });
    expect(res.status).toBe(403);
    const body = await res.json() as { method: string };
    expect(body.method).toBe('DELETE');
  });
});

describe('middleware CSRF — configured portal origin', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('accepts only the exact PORTAL_PUBLIC_URL origin', async () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://customer.example.com/');
    expect((await callMiddleware({ method: 'POST', origin: 'https://customer.example.com' })).status).toBe(200);
    for (const origin of ['http://customer.example.com', 'https://customer.example.com:8443', 'https://other.customer.example.com', 'http://localhost:4321', 'null']) {
      expect((await callMiddleware({ method: 'POST', origin })).status, origin).toBe(403);
    }
  });

  it('accepts no built-in hosting hostnames', async () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://customer.example.com');
    for (const origin of ['https://app.typeroll.com', 'https://app.internal-test.typeroll.com', 'https://portal.run.app', 'http://127.0.0.1:4321', 'http://[::1]:4321']) {
      expect((await callMiddleware({ method: 'POST', origin })).status, origin).toBe(403);
    }
  });

  it('accepts a loopback origin only when the portal itself is that loopback origin', async () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', 'http://127.0.0.1:4322');
    expect((await callMiddleware({ method: 'POST', origin: 'http://127.0.0.1:4322' })).status).toBe(200);
    expect((await callMiddleware({ method: 'POST', origin: 'http://127.0.0.1:9999' })).status).toBe(403);
    expect((await callMiddleware({ method: 'POST', origin: 'http://localhost:4322' })).status).toBe(403);
  });

  it('without PORTAL_PUBLIC_URL, accepts the loopback request origin only in a local run', async () => {
    vi.stubEnv('PORTAL_PUBLIC_URL', '');
    expect((await callMiddleware({ method: 'POST', origin: 'http://localhost:4321' })).status).toBe(200);
    expect((await callMiddleware({ method: 'POST', origin: 'http://localhost:9999' })).status).toBe(403);
    vi.stubEnv('TYPEROLL_RUNTIME', 'workers');
    expect((await callMiddleware({ method: 'POST', origin: 'http://localhost:4321' })).status).toBe(403);
    vi.stubEnv('TYPEROLL_RUNTIME', '');
    vi.stubEnv('NODE_ENV', 'production');
    expect((await callMiddleware({ method: 'POST', origin: 'http://localhost:4321' })).status).toBe(403);
  });
});
