// A chain delivery holds a short lease that a heartbeat renews while it runs;
// a delivery that died is redelivered once its lease expires, never dropped.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setRuntimeStore, type ReadWriteStore } from '../../lib/datastore';
import { CHAIN_LEASE_MS, CHAIN_LEASE_RENEW_MS, runChainDelivery, requestChain } from '../../lib/scheduling/chain';
import { memoryStore } from '../helpers/identity';

const T0 = Date.parse('2026-11-05T12:00:00.000Z');
let store: ReadWriteStore;
const record = async () => (await store.listDocs<Record<string, any>>('scheduling_chains'))[0]!;
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(T0);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  store = memoryStore();
  setRuntimeStore(() => store);
});
afterEach(() => { setRuntimeStore(null); vi.useRealTimers(); vi.restoreAllMocks(); });

it('keeps the chain lease of a running delivery through renewals', async () => {
  const sent: number[] = [];
  const enqueue = async (generation: number) => { sent.push(generation); };
  await requestChain('media:o', 0, enqueue);
  let finish!: (delay: null) => void;
  const running = runChainDelivery('media:o', sent[0]!, () => new Promise(resolve => { finish = resolve; }), enqueue);
  await settle();
  expect((await record()).lease_until).toBe(T0 + CHAIN_LEASE_MS);
  for (let beat = 1; beat <= 6; beat++) {
    await vi.advanceTimersByTimeAsync(CHAIN_LEASE_RENEW_MS);
    await settle();
    expect((await record()).lease_until).toBe(T0 + beat * CHAIN_LEASE_RENEW_MS + CHAIN_LEASE_MS);
  }
  // A repeat of the running delivery is handed back for a retry, not run twice and not dropped.
  await expect(runChainDelivery('media:o', sent[0]!, async () => null, enqueue)).rejects.toThrow(/still running/);
  finish(null);
  expect(await running).toBe('ran');
  expect(await record()).toMatchObject({ lease_until: 0, due_at: null });
  // Once it finished, a repeat is superseded, and the heartbeat has stopped.
  expect(await runChainDelivery('media:o', sent[0]!, async () => null, enqueue)).toBe('superseded');
  await vi.advanceTimersByTimeAsync(5 * CHAIN_LEASE_RENEW_MS);
  await settle();
  expect((await record()).lease_until).toBe(0);
});

it('runs a delivery that died again once its lease expired, and only then', async () => {
  const sent: number[] = [];
  const enqueue = async (generation: number) => { sent.push(generation); };
  await requestChain('media:o', 0, enqueue);
  // The delivery dies after claiming the chain: no renewal, no release.
  void runChainDelivery('media:o', sent[0]!, () => new Promise(() => {}), enqueue);
  await settle();
  vi.setSystemTime(T0 + CHAIN_LEASE_MS - 1);
  await expect(runChainDelivery('media:o', sent[0]!, async () => null, enqueue)).rejects.toThrow(/still running/);
  vi.setSystemTime(T0 + CHAIN_LEASE_MS);
  const work = vi.fn(async () => null);
  expect(await runChainDelivery('media:o', sent[0]!, work, enqueue)).toBe('ran');
  expect(work).toHaveBeenCalledOnce();
  expect(await record()).toMatchObject({ lease_until: 0, due_at: null, deliveries: 2 });
});
