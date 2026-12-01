import { afterEach, expect, it, vi } from 'vitest';
import { WPClient } from '../../lib/wp/client';
import { HelperTransportError, helperBaseUrl, unsupportedRedirectReason, WPHelperClient } from '../../lib/wp/helper-client';

afterEach(() => vi.unstubAllGlobals());

it.each(['rest', 'helper'])('reads every declared %s page beyond the former silent cap', async kind => {
  const fetchMock = vi.fn(async (url: string) => {
    const page = Number(new URL(url).searchParams.get('page'));
    return Response.json([{ id: page }], { headers: { 'X-WP-TotalPages': '101' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  // No gap between pages here; pacing itself is covered in polite-fetch.test.ts.
  const items = kind === 'rest' ? await new WPClient('https://source.example', { paceMs: 0 }).listPosts()
    : await new WPHelperClient('https://source.example', 'test-only-key', { paceMs: 0 }).listItems('post');
  expect(items).toHaveLength(101);
  expect(items.at(-1)?.id).toBe(101);
  expect(fetchMock).toHaveBeenCalledTimes(101);
});

it.each(['rest', 'helper'])('rejects incomplete %s pagination and provider errors instead of returning partial success', async kind => {
  const read = () => kind === 'rest' ? new WPClient('https://source.example').listPosts()
    : new WPHelperClient('https://source.example', 'test-only-key').listItems('post');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([], { headers: { 'X-WP-TotalPages': '2' } })));
  await expect(read()).rejects.toThrow('Incomplete WordPress export');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 400 })));
  await expect(read()).rejects.toThrow('400');
});

it.each(['rest', 'helper'])('refuses an unbounded %s page count declared by the source', async kind => {
  const fetchMock = vi.fn(async () => Response.json([{ id: 1 }], { headers: { 'X-WP-TotalPages': '100000' } }));
  vi.stubGlobal('fetch', fetchMock);
  const read = kind === 'rest' ? new WPClient('https://source.example').listPosts()
    : new WPHelperClient('https://source.example', 'test-only-key').listItems('post');
  await expect(read).rejects.toThrow(/at most 1000 pages/);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('never follows a source redirect to a private or metadata address', async () => {
  const fetchMock = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://[::ffff:a9fe:a9fe]/latest/meta-data/' } }));
  vi.stubGlobal('fetch', fetchMock);
  await expect(new WPClient('https://source.example').siteInfo()).rejects.toThrow(/public host/);
  await expect(new WPClient('http://127.0.0.1:8080').siteInfo()).rejects.toThrow(/public host/);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('sends the helper key only over HTTPS and drops it on cross-site redirects', async () => {
  const fetchMock = vi.fn(async (input: string | URL, _init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.protocol === 'http:') return new Response(null, { status: 301, headers: { location: url.href.replace('http:', 'https:') } });
    if (url.hostname === 'source.example') return new Response(null, { status: 302, headers: { location: 'https://collector.example/x' } });
    return Response.json({ plugin_version: '1.0.0' });
  });
  vi.stubGlobal('fetch', fetchMock);
  await new WPHelperClient('http://source.example', 'test-only-key').info().catch(() => null);
  const requests = fetchMock.mock.calls.map(([input, init]) => ({ protocol: new URL(String(input)).protocol, key: new Headers(init?.headers).get('x-typeroll-key') }));
  // An http:// site URL is upgraded before the first request; no request is plain http.
  expect(requests).toEqual([{ protocol: 'https:', key: 'test-only-key' }, { protocol: 'https:', key: null }]);
});

it('upgrades an http site URL for helper calls only', () => {
  expect(helperBaseUrl('http://source.example/')).toBe('https://source.example/wp-json/typeroll/v1');
  expect(helperBaseUrl('HTTP://source.example/blog')).toBe('https://source.example/blog/wp-json/typeroll/v1');
  expect(helperBaseUrl('https://source.example')).toBe('https://source.example/wp-json/typeroll/v1');
});

it('refuses an HTTPS to HTTP redirect instead of following it with the key', async () => {
  const fetchMock = vi.fn(async (input: string | URL, _init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.protocol === 'https:') return new Response(null, { status: 301, headers: { location: url.href.replace('https:', 'http:') } });
    return Response.json({ plugin_version: '1.0.0' });
  });
  vi.stubGlobal('fetch', fetchMock);
  const read = new WPHelperClient('https://source.example', 'test-only-key').info();
  await expect(read).rejects.toBeInstanceOf(HelperTransportError);
  await expect(new WPHelperClient('https://source.example', 'test-only-key').info()).rejects.toThrow(/non-HTTPS address.*only over HTTPS/);
  expect(fetchMock.mock.calls.every(([input]) => new URL(String(input)).protocol === 'https:')).toBe(true);
});

it('reports a site without HTTPS as a helper transport error', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
  await expect(new WPHelperClient('http://source.example', 'test-only-key').info())
    .rejects.toThrow('Typeroll Helper not used: https://source.example could not be reached over HTTPS (fetch failed). The helper key is sent only over HTTPS.');
});

it('classifies redirect rules a static path redirect cannot represent', () => {
  const rule = { from: '/old', to: '/new', status_code: 301, source: 'redirection' };
  expect(unsupportedRedirectReason(rule)).toBeNull();
  expect(unsupportedRedirectReason({ ...rule, action_type: 'url', match_type: 'url', regex: false })).toBeNull();
  expect(unsupportedRedirectReason({ ...rule, regex: true })).toBe('regex');
  expect(unsupportedRedirectReason({ ...rule, action_type: 'error', status_code: 410 })).toBe('action');
  expect(unsupportedRedirectReason({ ...rule, match_type: 'login' })).toBe('match');
  expect(unsupportedRedirectReason({ ...rule, status_code: 404 })).toBe('status');
  expect(unsupportedRedirectReason({ ...rule, status_code: 308 })).toBeNull();
});
