// The store-backed fixed-window counter behind Better Auth's rate limit: a new window is one write, and an
// existing window is still counted from what is stored, whichever isolate wrote it.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { consumeRateLimit } from '../../lib/identity/store-adapter';
import { SqlDocumentEngine } from '../../lib/store/sql-engine';
import { SqlStore, localTransport } from '../../lib/store/sql-store';
import { nodeSqliteDriver } from '../../lib/store/node-sqlite';

const COLLECTION = 'auth_rate_limits';
const pathOf = (key: string) => `${COLLECTION}/${createHash('sha256').update(key).digest('hex')}`;
let unique = 0;
const key = (name: string) => `${name}:${++unique}:${Math.random()}`;

function countingStore() {
  const calls: string[] = [];
  const transport = localTransport(new SqlDocumentEngine(nodeSqliteDriver()));
  const store = new SqlStore({ ...transport,
    get: path => { calls.push('get'); return transport.get(path); },
    getMany: paths => { calls.push('getMany'); return transport.getMany(paths); },
    commit: (preconditions, writes) => { calls.push('commit'); return transport.commit(preconditions, writes); },
  }, () => 'generated');
  return { store, calls };
}

describe('consumeRateLimit', () => {
  it('opens a new window with a single commit', async () => {
    const { store, calls } = countingStore();
    const k = key('new');
    expect(await consumeRateLimit(store, COLLECTION, k, 3, 60_000)).toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(calls).toEqual(['commit']);
    expect(await store.getDoc(pathOf(k))).toMatchObject({ count: 1 });
  });

  it('counts a window another isolate opened and refuses at the limit', async () => {
    const { store } = countingStore();
    const k = key('elsewhere');
    const now = Date.now();
    // Written by "another isolate": this one has never seen the window.
    await store.setDoc(pathOf(k), { count: 2, reset_at: now + 60_000, delete_at: now + 60_000 });
    expect(await consumeRateLimit(store, COLLECTION, k, 3, 60_000, now)).toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(await store.getDoc(pathOf(k))).toMatchObject({ count: 3, reset_at: now + 60_000 });
    expect(await consumeRateLimit(store, COLLECTION, k, 3, 60_000, now)).toMatchObject({ allowed: false });
    expect(await store.getDoc(pathOf(k))).toMatchObject({ count: 3 });
  });

  it('refuses at once when the stored window is full, without resetting it', async () => {
    const { store } = countingStore();
    const k = key('full');
    const now = Date.now();
    await store.setDoc(pathOf(k), { count: 5, reset_at: now + 30_000, delete_at: now + 30_000 });
    expect(await consumeRateLimit(store, COLLECTION, k, 5, 60_000, now)).toEqual({ allowed: false, retryAfterSeconds: 30 });
    expect(await store.getDoc(pathOf(k))).toMatchObject({ count: 5, reset_at: now + 30_000 });
  });

  it('starts over when the stored window is over but not yet removed', async () => {
    const { store } = countingStore();
    const k = key('over');
    const now = Date.now();
    await store.setDoc(pathOf(k), { count: 9, reset_at: now - 1, delete_at: now - 1 });
    expect(await consumeRateLimit(store, COLLECTION, k, 5, 60_000, now)).toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(await store.getDoc(pathOf(k))).toMatchObject({ count: 1, reset_at: now + 60_000 });
  });

  it('shares one budget across concurrent requests', async () => {
    const { store } = countingStore();
    const k = key('concurrent');
    const results = await Promise.all(Array.from({ length: 12 }, () => consumeRateLimit(store, COLLECTION, k, 5, 60_000)));
    expect(results.filter(result => result.allowed)).toHaveLength(5);
    expect(await store.getDoc(pathOf(k))).toMatchObject({ count: 5 });
  });
});
