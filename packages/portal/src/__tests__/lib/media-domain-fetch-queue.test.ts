import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { shareCopyTarget } from '../../../../../scripts/fixtures/static-publication/media-recipe.mjs';
import { verifyPublicMediaDelivery } from '../../lib/publishing/media-domain';

// A model of a Worker's outbound connections: six at a time, the rest wait in
// the runtime's queue while their request deadline (safeFetch's timeout)
// already runs. Each answer takes four seconds of fake time; nothing leaves the test.
const CONNECTIONS = 6, ANSWER_MS = 4_000;
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('starts no request deadline before its request may connect, so queueing never reads as unreachable', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  // AbortSignal.timeout runs on the platform clock; give it the fake one.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
    return controller.signal;
  });
  const host = 'media.isolated-fixture.test', bytes = 'synthetic photo bytes', copy = new Uint8Array([1, 2, 3]);
  const entries = Array.from({ length: 20 }, (_, index) => ({ cdn_url: `https://${host}/${index}.svg`, sha256: hash(bytes), aliases: [],
    public_key: `media/site123/${index}.svg`, mime_type: 'image/svg+xml', share_source: true }));
  const manifest = { delivery: 'r2', account_id: 'acct', public_bucket: 'public', media_host: host, website_host: 'www.isolated-fixture.test',
    site_prefix: 'media/site123', share_background: '#102030', entries };
  const copies = new Set(entries.map(entry => shareCopyTarget(manifest, entry)!.url));
  let open = 0, peak = 0, queued = 0;
  const waiting: Array<() => void> = [];
  const release = () => { open--; waiting.shift()?.(); };
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const href = String(input), signal = init.signal!;
    if (open >= CONNECTIONS) { queued++; await new Promise<void>(resolve => waiting.push(resolve)); }
    open++; peak = Math.max(peak, open);
    try {
      if (signal.aborted) throw signal.reason;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ANSWER_MS);
        signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
      });
    } finally { release(); }
    if (href.endsWith('.receipt.json')) return new Response(JSON.stringify({ sha256: hash(copy) }));
    return new Response(copies.has(href) ? Buffer.from(copy) : bytes);
  }));

  const result = verifyPublicMediaDelivery(manifest);
  await vi.runAllTimersAsync();
  // Twenty originals, twenty share receipts and twenty share copies.
  expect(await result).toMatchObject({ ready: true, checked: 40 });
  expect(peak).toBe(CONNECTIONS);
  expect(queued).toBe(0);
});
