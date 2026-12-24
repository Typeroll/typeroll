import { beforeEach, expect, it, vi } from 'vitest';
import { getStore } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { TransferPool, durableTransfer, transferPath, retryDelay, fetchMedia } from '../../lib/media/transfer';
import { withErrorLog } from '../../lib/runtime/error-log';
import { asInvocation } from '../../lib/runtime/request-owned';

/** Run `work` as one request, as the middleware does. */
function inRequest<T>(work: () => T | Promise<T>): Promise<T> {
  let result!: T;
  return withErrorLog({ request: new Request('https://portal.example.test/app') }, async () => {
    result = await work();
    return new Response(null);
  }, () => undefined).then(() => result);
}
beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); });
it('bounds a thousand mixed transfers by host, bytes and active work', async () => {
  const pool = new TransferPool(4, 100, 2); let active = 0, bytes = 0, maximum = 0;
  const hosts = new Map<string, number>();
  await Promise.all(Array.from({ length: 1000 }, (_, i) => {
    const host = `source-${i % 3}`, size = i % 5 ? 10 : 40;
    return pool.run(host, size, async () => {
      active++; bytes += size; hosts.set(host, (hosts.get(host) ?? 0) + 1); maximum = Math.max(maximum, active);
      expect(active).toBeLessThanOrEqual(4); expect(bytes).toBeLessThanOrEqual(100); expect(hosts.get(host)).toBeLessThanOrEqual(2);
      await new Promise(resolve => setImmediate(resolve));
      active--; bytes -= size; hosts.set(host, hosts.get(host)! - 1);
    });
  }));
  expect(maximum).toBe(4); expect(active).toBe(0);
});
it('coalesces separate importers and resumes a failed file without repeating healthy work', async () => {
  const store = getStore(), copy = vi.fn(async () => ({ mediaId: 'image' }));
  const results = await Promise.all(Array.from({ length: 6 }, () => durableTransfer(store, 'sites/site', 'same-source', copy)));
  expect(copy).toHaveBeenCalledTimes(1); expect(results).toHaveLength(6);
  await expect(durableTransfer(store, 'sites/site', 'broken', async () => { throw Error('connection lost'); })).rejects.toThrow();
  expect(await store.getDoc(transferPath('sites/site', 'broken'))).toMatchObject({ state: 'failed', attempts: 1 });
  await durableTransfer(store, 'sites/site', 'broken', copy);
  await durableTransfer(store, 'sites/site', 'same-source', copy);
  expect(copy).toHaveBeenCalledTimes(2);
  expect(await store.getDoc(transferPath('sites/site', 'broken'))).toMatchObject({ state: 'complete', attempts: 2 });
});
it('honors Retry-After and retries throttling, but leaves permanent failures to the caller', async () => {
  expect(retryDelay('3', 0)).toBe(3000);
  expect(retryDelay(new Date(5000).toUTCString(), 0, 1000)).toBe(4000);
  expect(retryDelay('99999', 0)).toBe(30000);
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '0' } })).mockResolvedValueOnce(new Response('ok'));
  expect((await fetchMedia('https://example.com/image', {}, fetcher)).status).toBe(200);
  const forbidden = vi.fn(async () => new Response(null, { status: 403 }));
  expect((await fetchMedia('https://example.com/image', {}, forbidden)).status).toBe(403);
  expect(forbidden).toHaveBeenCalledTimes(1);
});

// On Workers a request that ends while it holds a slot never returns it: its `finally` does not run.
it('does not make a request wait for the slots of a request that ended while holding them', async () => {
  const pool = new TransferPool(2, 100, 2);
  const never = () => new Promise<void>(() => undefined);
  // Two transfers take every slot and never finish; a third of the same request waits behind them.
  await inRequest(() => { void pool.run('host', 10, never); void pool.run('host', 10, never); void pool.run('host', 10, never); });
  let ran = 0;
  await inRequest(() => Promise.all([pool.run('host', 10, async () => { ran++; }), pool.run('host', 10, async () => { ran++; })]));
  await asInvocation(() => pool.run('host', 10, async () => { ran++; }));
  await pool.run('host', 10, async () => { ran++; });
  expect(ran).toBe(4);
});
it('keeps the bounds within one request while another request runs its own transfers', async () => {
  const pool = new TransferPool(2, 100, 2);
  const one = async () => {
    let active = 0, maximum = 0;
    await Promise.all(Array.from({ length: 20 }, () => pool.run('host', 10, async () => {
      active++; maximum = Math.max(maximum, active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
    })));
    return maximum;
  };
  expect(await Promise.all([inRequest(one), inRequest(one), asInvocation(one)])).toEqual([2, 2, 2]);
});
it('gives an invocation that cannot be told from another no slots to hold', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
  try {
    const pool = new TransferPool(1, 100, 1);
    void pool.run('host', 10, () => new Promise<void>(() => undefined));
    let ran = false;
    await pool.run('host', 10, async () => { ran = true; });
    expect(ran).toBe(true);
    // Named, it is bounded like a request.
    let active = 0, maximum = 0;
    await asInvocation(() => Promise.all(Array.from({ length: 5 }, () => pool.run('host', 10, async () => { active++; maximum = Math.max(maximum, active); await new Promise(resolve => setImmediate(resolve)); active--; }))));
    expect(maximum).toBe(1);
  } finally { vi.unstubAllGlobals(); }
});
