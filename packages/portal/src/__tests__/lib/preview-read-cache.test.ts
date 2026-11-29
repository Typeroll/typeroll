import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getDocuments, getStore, withPreviewReadCache } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); });
afterEach(() => vi.restoreAllMocks());

it('shares concurrent and nested preview reads without sharing mutable results or the next request', async () => {
  const store = getStore();
  await store.setDoc('content/a', { title: 'Saved' });
  const get = vi.spyOn(store, 'getDoc');
  const list = vi.spyOn(store, 'listDocs');
  await withPreviewReadCache(async () => {
    const [one, two] = await Promise.all([getStore().getDoc<any>('content/a'), getStore().getDoc<any>('content/a')]);
    one.title = 'Only this copy';
    expect(two.title).toBe('Saved');
    const first = await getStore().listDocs<any>('content');
    first[0]!.title = 'Only this array';
    await withPreviewReadCache(async () => {
      expect(await getStore().getDoc('content/a')).toEqual({ id: 'a', title: 'Saved' });
      expect(await getStore().listDocs('content')).toEqual([{ id: 'a', title: 'Saved' }]);
    });
  });
  expect(get).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(1);
  await store.updateDoc('content/a', { title: 'Changed externally' });
  get.mockClear();
  await withPreviewReadCache(async () => {
    expect(await getStore().getDoc('content/a')).toEqual({ id: 'a', title: 'Changed externally' });
    expect(await getStore().listDocs('content')).toEqual([{ id: 'a', title: 'Changed externally' }]);
  });
  expect(get).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(2);
});

it('does not confuse filtered queries or retain failed reads', async () => {
  const store = getStore();
  await store.setDoc('content/a', { title: 'A' });
  await store.setDoc('content/b', { title: 'B' });
  const get = vi.spyOn(store, 'getDoc').mockRejectedValueOnce(Error('Temporary read failure'));
  const list = vi.spyOn(store, 'listDocs').mockRejectedValueOnce(Error('Temporary list failure'));
  await withPreviewReadCache(async () => {
    await expect(getStore().getDoc('content/a')).rejects.toThrow('Temporary read failure');
    expect(await getStore().getDoc('content/a')).toEqual({ id: 'a', title: 'A' });
    await expect(getStore().listDocs('content')).rejects.toThrow('Temporary list failure');
    expect(await getStore().listDocs('content')).toHaveLength(2);
    expect(await getStore().listDocs('content', { filters: [{ field: 'title', op: '==', value: 'B' }] })).toEqual([{ id: 'b', title: 'B' }]);
  });
  expect(get).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenCalledTimes(3);
});

it('invalidates preview reads on local writes and keeps consistent snapshots outside the request cache', async () => {
  const store = getStore();
  await store.setDoc('content/a', { title: 'Before' });
  await withPreviewReadCache(async () => {
    await getStore().getDoc('content/a');
    await getStore().listDocs('content');
    await getStore().updateDoc('content/a', { title: 'After' });
    expect(await getStore().getDoc('content/a')).toEqual({ id: 'a', title: 'After' });
    expect(await getStore().listDocs('content')).toEqual([{ id: 'a', title: 'After' }]);
    await store.updateDoc('content/a', { title: 'Concurrent edit' });
    await getStore().readSnapshot!('content', async () => {
      expect(await getStore().getDoc('content/a')).toEqual({ id: 'a', title: 'Concurrent edit' });
      expect(await getDocuments(['content/a', 'content/missing'])).toEqual([{ id: 'a', title: 'Concurrent edit' }, null]);
      await expect(async () => getStore().deleteDoc('content/a')).rejects.toThrow('Writes are not allowed');
    });
    await getStore().deleteTree('content');
    expect(await getStore().getDoc('content/a')).toBeNull();
    expect(await getStore().listDocs('content')).toEqual([]);
  });
});
