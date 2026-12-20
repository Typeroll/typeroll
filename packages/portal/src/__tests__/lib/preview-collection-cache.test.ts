import { expect, it } from 'vitest';
import { SqlDocumentEngine } from '../../lib/store/sql-engine';
import { nodeSqliteDriver } from '../../lib/store/node-sqlite';
import { localTransport, SqlStore } from '../../lib/store/sql-store';

it('transfers no unchanged collection bytes, but sees updates, deletions, filters and expiry', async () => {
  const engine = new SqlDocumentEngine(nodeSqliteDriver());
  const transport = localTransport(engine);
  const responses: Array<{ token: string; docs?: unknown[] }> = [];
  const original = transport.listVersioned!;
  transport.listVersioned = async (...args) => { const result = await original(...args); responses.push(result); return result; };
  const store = new SqlStore(transport, () => 'unused');
  for (let i = 0; i < 50; i++) await store.setDoc(`pages/p${i}`, { title: `Page ${i}`, html: 'x'.repeat(10000), status: 'published' });
  expect(await store.listDocsCached('pages')).toHaveLength(50);
  const firstBytes = JSON.stringify(responses.at(-1)).length;
  const second = await store.listDocsCached<{ title: string }>('pages');
  expect(responses.at(-1)?.docs).toBeUndefined();
  expect(JSON.stringify(responses.at(-1)).length).toBeLessThan(100);
  second[0]!.title = 'Mutated caller';
  expect((await store.listDocsCached<{ title: string }>('pages'))[0]!.title).toBe('Page 0');
  await store.updateDoc('pages/p0', { title: 'Changed' });
  expect((await store.listDocsCached<{ title: string }>('pages'))[0]!.title).toBe('Changed');
  await store.deleteDoc('pages/p1');
  expect(await store.listDocsCached('pages')).toHaveLength(49);
  expect(await store.listDocsCached('pages', { filters: [{ field: 'status', op: '==', value: 'draft' }] })).toEqual([]);
  await store.setDoc('pages/expired', { delete_at: 1 });
  expect(await store.listDocsCached('pages')).toHaveLength(50);
  const beforeExpiry = engine.sequence();
  engine.removeExpired(Date.now());
  expect(engine.changedSince(beforeExpiry, 'pages')).toBe(true);
  expect(await store.listDocsCached('pages')).toHaveLength(49);
  console.log(JSON.stringify({ benchmark: 'preview-collection-transfer', pages: 50, cold_bytes: firstBytes, unchanged_bytes: JSON.stringify(responses[1]).length }));
});

it('does not share cache entries between independent stores, and revalidates after object recreation', async () => {
  const driver = nodeSqliteDriver();
  let engine = new SqlDocumentEngine(driver);
  const transport = localTransport(engine);
  transport.listVersioned = async (...args) => engine.listVersioned(...args);
  const a = new SqlStore(transport, () => 'id');
  const b = new SqlStore(localTransport(new SqlDocumentEngine(nodeSqliteDriver())), () => 'id');
  await a.setDoc('pages/p', { title: 'Private' });
  expect(await a.listDocsCached('pages')).toHaveLength(1);
  expect(await b.listDocsCached('pages')).toEqual([]);
  engine = new SqlDocumentEngine(driver);
  await a.updateDoc('pages/p', { title: 'Current' });
  expect(await a.listDocsCached('pages')).toMatchObject([{ title: 'Current' }]);
});

it('evicts collection copies across Sites instead of growing isolate memory without bound', async () => {
  const stores = Array.from({ length: 3 }, () => {
    const engine = new SqlDocumentEngine(nodeSqliteDriver()), transport = localTransport(engine);
    const read = transport.listVersioned!; const reused: boolean[] = [];
    transport.listVersioned = async (...args) => { const result = await read(...args); reused.push(!result.docs); return result; };
    return { store: new SqlStore(transport, () => 'id'), reused };
  });
  for (const { store } of stores) {
    for (let i = 0; i < 4; i++) await store.setDoc(`pages/p${i}`, { body: 'x'.repeat(800 * 1024) });
    await store.listDocsCached('pages');
  }
  await stores[0]!.store.listDocsCached('pages');
  expect(stores[0]!.reused).toEqual([false, false]);
});

it('reuses a pure snapshot projection only while its owner validates the same epoch and content', async () => {
  const driver = nodeSqliteDriver();
  let engine = new SqlDocumentEngine(driver);
  const transport = localTransport(engine);
  transport.listVersioned = async (...args) => engine.listVersioned(...args);
  const store = new SqlStore(transport, () => 'id');
  let projections = 0;
  const read = (key = 'main') => store.readSnapshotCached('versions', key, async () => {
    projections++;
    return store.listDocs<{ title: string }>('versions/main/pages');
  });
  await store.setDoc('versions/main/pages/a', { title: 'Original' });
  const first = await read();
  first[0]!.title = 'Caller mutation';
  expect(await read()).toMatchObject([{ title: 'Original' }]);
  expect(projections).toBe(1);
  await store.updateDoc('versions/main/pages/a', { title: 'Changed' });
  expect(await read()).toMatchObject([{ title: 'Changed' }]);
  expect(projections).toBe(2);
  await read('different external configuration');
  expect(projections).toBe(3);
  engine = new SqlDocumentEngine(driver);
  await read();
  expect(projections).toBe(4);
  await store.deleteDoc('versions/main/pages/a');
  expect(await read()).toEqual([]);
  expect(projections).toBe(5);
  transport.listVersioned = async () => { throw new Error('Owner unavailable'); };
  await expect(read()).rejects.toThrow('Owner unavailable');
});

it('retries concurrent snapshot changes and never caches a failed projection', async () => {
  const engine = new SqlDocumentEngine(nodeSqliteDriver());
  const transport = localTransport(engine);
  const store = new SqlStore(transport, () => 'id');
  await store.setDoc('versions/main/pages/a', { title: 'Before' });
  let attempts = 0;
  const result = await store.readSnapshotCached('versions', 'key', async () => {
    const docs = await store.listDocs<{ title: string }>('versions/main/pages');
    if (++attempts === 1) await transport.commit([], [{ path: 'versions/main/pages/a', op: 'set', data: { title: 'After' } }]);
    return docs;
  });
  expect(result).toMatchObject([{ title: 'After' }]);
  expect(attempts).toBeGreaterThan(1);
  await expect(store.readSnapshotCached('versions', 'failure', async () => { throw new Error('Projection failed'); })).rejects.toThrow('Projection failed');
  expect(await store.readSnapshotCached('versions', 'failure', async () => 'Retried')).toBe('Retried');
});

it('answers while the rest of the Site is written to, without keeping the result', async () => {
  const transport = localTransport(new SqlDocumentEngine(nodeSqliteDriver()));
  const store = new SqlStore(transport, () => 'id');
  await store.setDoc('versions/main/pages/a', { title: 'Saved' });
  let projections = 0;
  const read = (path: string) => store.readSnapshotCached('versions', 'key', async () => {
    const docs = await store.listDocs('versions/main/pages');
    await transport.commit([], [{ path, op: 'set', data: { n: ++projections } }]);
    return docs;
  });
  expect(await read('deploys/job')).toEqual([{ id: 'a', title: 'Saved' }]);
  expect(await read('versions/main/working_copies/page_a')).toEqual([{ id: 'a', title: 'Saved' }]);
  expect(projections).toBe(2);
  // Saved content that never stops changing has no coherent state to show.
  await expect(read('versions/main/pages/b')).rejects.toThrow('Too many concurrent updates');
});

it('refuses drafts in a snapshot, and sees a removed page although drafts are skipped', async () => {
  const { getStore, setRuntimeStore } = await import('../../lib/datastore');
  const engine = new SqlDocumentEngine(nodeSqliteDriver());
  const store = new SqlStore(localTransport(engine), () => 'id');
  setRuntimeStore(() => store);
  try {
    await expect(store.readSnapshot('versions', () => getStore().listDocs('versions/main/working_copies'))).rejects.toThrow('Drafts are not part');
  } finally { setRuntimeStore(null); }
  await store.setDoc('versions/main/pages/a', {}); await store.setDoc('versions/main/working_copies/page_a', {});
  let seq = engine.sequence();
  await store.deleteDoc('versions/main/working_copies/page_a');
  expect([engine.changedSince(seq, 'versions'), engine.changedSince(seq, 'versions', 'working_copies')]).toEqual([true, false]);
  seq = engine.sequence();
  await store.deleteDoc('versions/main/pages/a');
  expect(engine.changedSince(seq, 'versions', 'working_copies')).toBe(true);
});

it('keeps snapshot projections read-only and within their root', async () => {
  const { getStore, setRuntimeStore } = await import('../../lib/datastore');
  const store = new SqlStore(localTransport(new SqlDocumentEngine(nodeSqliteDriver())), () => 'id');
  setRuntimeStore(() => store);
  try {
    await expect(store.readSnapshotCached('versions', 'write', () => getStore().setDoc('versions/main/pages/a', { title: 'Forbidden' })))
      .rejects.toThrow('Writes are not allowed');
    await expect(store.readSnapshotCached('versions', 'outside', () => getStore().getDoc('members/private')))
      .rejects.toThrow('Read outside publication snapshot');
    expect(await store.getDoc('versions/main/pages/a')).toBeNull();
  } finally { setRuntimeStore(null); }
});
