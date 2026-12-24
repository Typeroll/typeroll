// The rendered-page fetcher: which failures of the plain fetch are retried through the scraper.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const guarded = vi.hoisted(() => ({ fetch: undefined as undefined | ((url: string) => Promise<Response>) }));
vi.mock('../../lib/net/safe-fetch', async importOriginal => {
  const actual = await importOriginal<typeof import('../../lib/net/safe-fetch')>();
  // The real guard unless a test supplies the host's answer.
  return { ...actual, safeFetch: (url: string, init?: RequestInit, policy?: import('../../lib/net/safe-fetch').OutboundPolicy) => guarded.fetch ? guarded.fetch(url) : actual.safeFetch(url, init, policy) };
});

import { fetchRendered } from '../../lib/wp/page-fetcher';
import { OutboundRequestError, PRIVATE_NETWORK_FETCH_ENV } from '../../lib/net/safe-fetch';

const SCRAPED = `<html><body><article>${'Rendered by the scraper. '.repeat(40)}</article></body></html>`;
let scraperCalls: string[] = [];

beforeEach(() => {
  guarded.fetch = undefined;
  scraperCalls = [];
  vi.stubEnv('SCRAPER_API_URL', 'https://scraper.example.com/render');
  vi.stubEnv(PRIVATE_NETWORK_FETCH_ENV, '');
  // Only the scraper is reached through the global fetch; the guard makes its own connections.
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    scraperCalls.push(String(input instanceof Request ? input.url : input));
    return new Response(SCRAPED, { status: 200, headers: { 'content-type': 'text/html' } });
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it.each([
  'http://127.0.0.1:8080/admin',
  'http://169.254.169.254/latest/meta-data/',
  'http://[::1]/',
  'http://10.0.0.5/page',
  'ftp://example.com/page',
  'not a url',
])('does not pass %s on to the scraper when the outbound guard refuses it', async address => {
  expect(await fetchRendered(address)).toBeNull();
  expect(scraperCalls).toEqual([]);
});

it.each(['blocked_destination', 'invalid_url', 'redirect_not_allowed'] as const)(
  'does not use the scraper after the guard reports %s (also for a redirect target)', async code => {
    guarded.fetch = async () => { throw new OutboundRequestError(code, 'refused'); };
    expect(await fetchRendered('https://source.example.com/page')).toBeNull();
    expect(scraperCalls).toEqual([]);
  });

it('uses the scraper when the host answers with an HTTP error', async () => {
  guarded.fetch = async () => new Response('Forbidden', { status: 403 });
  expect(await fetchRendered('https://source.example.com/page')).toEqual({ url: 'https://source.example.com/page', html: SCRAPED, source: 'scraper' });
  expect(scraperCalls).toHaveLength(1);
  expect(new URL(scraperCalls[0]!).searchParams.get('url')).toBe('https://source.example.com/page');
});

it('uses the scraper when the page looks bot-blocked, is too short, or the connection fails', async () => {
  guarded.fetch = async () => new Response(`<html><body>Just a moment...${' '.repeat(600)}</body></html>`, { status: 200 });
  expect((await fetchRendered('https://source.example.com/a'))?.source).toBe('scraper');
  guarded.fetch = async () => new Response('<html></html>', { status: 200 });
  expect((await fetchRendered('https://source.example.com/b'))?.source).toBe('scraper');
  guarded.fetch = async () => { throw new TypeError('fetch failed'); };
  expect((await fetchRendered('https://source.example.com/c'))?.source).toBe('scraper');
  expect(scraperCalls).toHaveLength(3);
});

it('returns the directly fetched page without the scraper', async () => {
  const html = `<html><body><article>${'Plain page text. '.repeat(60)}</article></body></html>`;
  guarded.fetch = async () => new Response(html, { status: 200 });
  expect(await fetchRendered('https://source.example.com/page')).toEqual({ url: 'https://source.example.com/page', html, source: 'fetch' });
  expect(scraperCalls).toEqual([]);
});
