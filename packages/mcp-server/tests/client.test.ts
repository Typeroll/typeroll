// REST client tests — mocked fetch, no real network.

import { describe, it, expect, vi } from 'vitest';
import { TyperollClient, ApiError } from '../src/client.js';

interface MockFetchCall {
  url: string;
  init?: RequestInit;
}

function mockFetch(handler: (call: MockFetchCall) => Response | Promise<Response>): { fetch: typeof fetch; calls: MockFetchCall[] } {
  const calls: MockFetchCall[] = [];
  const fn: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const call: MockFetchCall = { url, init };
    calls.push(call);
    return handler(call);
  };
  return { fetch: fn, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('TyperollClient', () => {
  it('sends an explicit DELETE batch body without putting ids in the URL', async () => {
    const { fetch, calls } = mockFetch(() => json({ complete: true, results: [] }));
    const c = new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'synthetic', fetchImpl: fetch });
    await c.del('site1', 'media', undefined, { media_ids: ['one', 'two'] });
    expect(calls[0]!.url).toBe('https://example.test/api/v1/sites/site1/media');
    expect(calls[0]!.init?.method).toBe('DELETE');
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ media_ids: ['one', 'two'] });
  });
  it('attaches the bearer token', async () => {
    const { fetch, calls } = mockFetch(() => json({ ok: true }));
    const c = new TyperollClient({
      baseUrl: 'https://example.test',
      apiKey: 'typeroll_live_aaaa_bbbb',
      fetchImpl: fetch,
    });
    await c.get<unknown>('site1', 'pages');
    expect(calls.length).toBe(1);
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer typeroll_live_aaaa_bbbb');
  });

  it('builds site-scoped URLs', async () => {
    const { fetch, calls } = mockFetch(() => json({ ok: true }));
    const c = new TyperollClient({ baseUrl: 'https://example.test/', apiKey: 'k', fetchImpl: fetch });
    await c.get('mysite', 'pages/home');
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/pages/home');
  });

  it('attaches query params', async () => {
    const { fetch, calls } = mockFetch(() => json({ ok: true }));
    const c = new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'k', fetchImpl: fetch });
    await c.get('site1', 'pages', { status: 'draft', limit: 10, ignored: undefined });
    expect(calls[0].url).toContain('status=draft');
    expect(calls[0].url).toContain('limit=10');
    expect(calls[0].url).not.toContain('ignored');
  });

  it('throws ApiError on non-2xx with the parsed body', async () => {
    const { fetch } = mockFetch(() => json({ error: 'Not found' }, 404));
    const c = new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'k', fetchImpl: fetch });
    await expect(c.get('site1', 'pages/nope')).rejects.toMatchObject({
      status: 404,
      message: 'Not found',
    });
    await expect(c.get('site1', 'pages/nope')).rejects.toBeInstanceOf(ApiError);
  });

  it('POST/PATCH/PUT serialize the body and set content-type', async () => {
    const { fetch, calls } = mockFetch(() => json({ ok: true }));
    const c = new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'k', fetchImpl: fetch });
    await c.post('site1', 'pages', { title: 'hi' });
    expect((calls[0].init?.headers as Record<string, string>)['content-type']).toBe('application/json');
    expect(calls[0].init?.body).toBe(JSON.stringify({ title: 'hi' }));
  });

  it('refuses dot segments in IDs before sending a request', () => {
    const { fetch, calls } = mockFetch(() => json({}));
    const c = new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'k', fetchImpl: fetch });
    for (const id of ['.', '..']) {
      expect(() => c.get('site1', `pages/${encodeURIComponent(id)}`), id).toThrow(/not allowed/);
      expect(() => c.get(id, 'pages'), id).toThrow(/not allowed/);
      expect(() => c.rootGet(`organization/${encodeURIComponent(id)}`), id).toThrow(/not allowed/);
      expect(() => c.developer('GET', `extensions/${encodeURIComponent(id)}`), id).toThrow(/not allowed/);
    }
    for (const path of ['pages/%2e%2e', 'pages/%2E', 'pages/..\\x', 'pages/../x?q=1']) {
      expect(() => c.post('site1', path), path).toThrow(/not allowed/);
    }
    expect(calls).toHaveLength(0);
  });

  it('keeps IDs that only contain dots alongside other characters', async () => {
    const { fetch, calls } = mockFetch(() => json({}));
    const c = new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'k', fetchImpl: fetch });
    await c.get('site1', `pages/${encodeURIComponent('...')}/a.b`, { q: '..' });
    expect(calls[0]!.url).toBe('https://example.test/api/v1/sites/site1/pages/.../a.b?q=..');
  });

  it('rootGet uses /v1 without a site prefix', async () => {
    const { fetch, calls } = mockFetch(() => json({ sites: [{ id: 's1', name: 'S1' }] }));
    const c = new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'k', fetchImpl: fetch });
    await c.rootGet<unknown>('sites');
    expect(calls[0].url).toBe('https://example.test/api/v1/sites');
  });
});

it('uses a workspace Version by default while preserving explicit tool overrides', async () => {
  const { fetch, calls } = mockFetch(() => json({ ok: true }));
  const client = new TyperollClient({ baseUrl: 'https://portal.test', apiKey: 'synthetic', defaultVersion: 'design', fetchImpl: fetch });
  await client.patch('site', 'pages/home', { title: 'Draft' });
  await client.get('site', 'pages/home', { version: 'review' });
  await client.rootGet('sites');
  expect(calls[0].url).toContain('version=design');
  expect(calls[1].url).toContain('version=review');
  expect(calls[2].url).not.toContain('version=');
});

it('keeps organization/site/version contexts immutable and separates export package version', async () => {
  const { fetch, calls } = mockFetch(() => json({ ok: true }));
  const base = new TyperollClient({ baseUrl: 'https://portal.test', apiKey: 'test', fetchImpl: fetch });
  const first = base.forOrganization('alpha', 'same-id', 'draft');
  const second = base.forOrganization('beta', 'same-id', 'main');
  await first.get('same-id', 'pages');
  await second.get('same-id', 'pages');
  expect((calls[0].init?.headers as Record<string, string>)['Typeroll-Organization']).toBe('alpha');
  expect((calls[1].init?.headers as Record<string, string>)['Typeroll-Organization']).toBe('beta');
  expect(calls[0].url).toContain('version=draft');
  expect(calls[1].url).toContain('version=main');
  expect(() => first.get('other', 'pages')).toThrow(/other site/);
  expect(() => first.get('same-id', 'pages', { version: 'main' })).toThrow(/different version/);
  await first.get('same-id', 'blocks/export', { version: '1.0.0' });
  expect(calls[2].url).toContain('version_branch=draft');
  expect(calls[2].url).toContain('version=1.0.0');
});
