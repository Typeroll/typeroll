import { describe, expect, it } from 'vitest';
import { SqlDocumentEngine } from '../../lib/store/sql-engine';
import { SqlStore, localTransport } from '../../lib/store/sql-store';
import { nodeSqliteDriver } from '../../lib/store/node-sqlite';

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

describe('SqlStore writes that expect absent documents', () => {
  it('creates an absent document in one commit, without reading it first', async () => {
    const { store, calls } = countingStore();
    expect(await store.compareAndReplaceDoc('things/a', null, { n: 1 })).toBe(true);
    expect(calls).toEqual(['commit']);
    expect(await store.getDoc('things/a')).toEqual({ id: 'a', n: 1 });
  });

  it('answers false for an existing document from the failed condition, and changes nothing', async () => {
    const { store, calls } = countingStore();
    await store.setDoc('things/a', { n: 1 });
    calls.length = 0;
    expect(await store.compareAndReplaceDoc('things/a', null, { n: 2 })).toBe(false);
    expect(calls).toEqual(['commit']);
    expect(await store.getDoc('things/a')).toEqual({ id: 'a', n: 1 });
  });

  it('still reads first to ensure a document exists, which it usually does', async () => {
    const { store, calls } = countingStore();
    await store.setDoc('things/a', { n: 1 });
    calls.length = 0;
    expect(await store.createDocIfMissing('things/a', { n: 3 })).toBe(false);
    expect(calls).toEqual(['getMany']);
    expect(await store.createDocIfMissing('things/b', { n: 2 })).toBe(true);
    expect(await store.getDoc('things/b')).toEqual({ id: 'b', n: 2 });
  });

  it('decides from what is stored when another document of the write exists', async () => {
    const { store } = countingStore();
    await store.setDoc('things/other', { kept: true, n: 1 });
    // A merge into an existing document must keep its fields: the guess that it is absent cannot commit.
    expect(await store.compareAndReplaceDoc('things/a', null, { n: 1 }, [{ path: 'things/other', data: { n: 2 } }])).toBe(true);
    expect(await store.getDoc('things/other')).toEqual({ id: 'other', kept: true, n: 2 });
    // A deletion of an existing document happens too.
    expect(await store.compareAndReplaceDoc('things/b', null, { n: 1 }, [{ path: 'things/other', data: {}, delete: true }])).toBe(true);
    expect(await store.getDoc('things/other')).toBeNull();
  });

  it('still refuses a write whose other condition fails, and still accepts one whose condition holds', async () => {
    const { store } = countingStore();
    await store.setDoc('things/guard', { v: 1 });
    expect(await store.compareAndReplaceDoc('things/a', null, { n: 1 }, [{ path: 'things/guard', data: {}, expected: { id: 'guard', v: 2 }, guardOnly: true }])).toBe(false);
    expect(await store.getDoc('things/a')).toBeNull();
    expect(await store.compareAndReplaceDoc('things/a', null, { n: 1 }, [{ path: 'things/guard', data: {}, expected: { id: 'guard', v: 1 }, guardOnly: true }])).toBe(true);
    expect(await store.getDoc('things/a')).toEqual({ id: 'a', n: 1 });
  });

  it('compares a non-null expectation by reading, as before', async () => {
    const { store, calls } = countingStore();
    await store.setDoc('things/a', { n: 1 });
    calls.length = 0;
    expect(await store.compareAndReplaceDoc('things/a', { id: 'a', n: 1 }, { n: 2 })).toBe(true);
    expect(calls).toEqual(['getMany', 'commit']);
    expect(await store.compareAndReplaceDoc('things/a', { id: 'a', n: 1 }, { n: 3 })).toBe(false);
    expect(await store.getDoc('things/a')).toEqual({ id: 'a', n: 2 });
  });
});
