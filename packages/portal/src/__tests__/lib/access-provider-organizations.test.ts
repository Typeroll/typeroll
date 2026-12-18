// Organizations an external access provider names at sign-in (lib/access-provider/organizations.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { setRuntimeStore, type ReadWriteStore } from '../../lib/datastore';
import { memoryStore } from '../helpers/identity';
import { MAX_PROVIDER_ORGANIZATIONS, checkProviderOrganizations, ensureProviderOrganizations } from '../../lib/access-provider/organizations';

let store: ReadWriteStore;
beforeEach(() => {
  store = memoryStore();
  setRuntimeStore(() => store);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  setRuntimeStore(null);
  vi.restoreAllMocks();
});

describe('checkProviderOrganizations', () => {
  it('accepts nothing named, and counts a value that is not a list as one invalid entry', () => {
    expect(checkProviderOrganizations(undefined)).toEqual({ valid: [], invalid: 0 });
    expect(checkProviderOrganizations(null)).toEqual({ valid: [], invalid: 0 });
    expect(checkProviderOrganizations({ id: 'a', name: 'A' })).toEqual({ valid: [], invalid: 1 });
  });

  it('trims names and refuses invalid ids and names', () => {
    expect(checkProviderOrganizations([
      { id: 'Org_1', name: ' One ' },
      { id: '-leading', name: 'x' }, { id: 'a b', name: 'x' }, { id: 'a/b', name: 'x' }, { id: 'x'.repeat(129), name: 'x' },
      { id: 'ANALYTICS-V2', name: 'x' }, { id: 'ok', name: '   ' }, { id: 'ok', name: 'line break' }, { id: 'ok', name: 42 },
      'ok', null, [],
    ])).toEqual({ valid: [{ id: 'Org_1', name: 'One' }], invalid: 11 });
  });

  it(`keeps at most ${MAX_PROVIDER_ORGANIZATIONS}`, () => {
    const many = Array.from({ length: MAX_PROVIDER_ORGANIZATIONS + 3 }, (_, index) => ({ id: `org-${index}`, name: `Org ${index}` }));
    const checked = checkProviderOrganizations(many);
    expect(checked.valid).toHaveLength(MAX_PROVIDER_ORGANIZATIONS);
    expect(checked.invalid).toBe(3);
  });
});

describe('ensureProviderOrganizations', () => {
  it('creates, then finds its own, and refuses one created for another sign-in provider', async () => {
    expect(await ensureProviderOrganizations('example-id', 'user-1', [{ id: 'fresh', name: 'Fresh' }]))
      .toEqual({ created: ['fresh'], existing: [], refused: [], invalid: 0 });
    expect(await ensureProviderOrganizations('example-id', 'user-1', [{ id: 'fresh', name: 'Fresh' }]))
      .toEqual({ created: [], existing: ['fresh'], refused: [], invalid: 0 });
    expect(await ensureProviderOrganizations('other-id', 'user-1', [{ id: 'fresh', name: 'Fresh' }]))
      .toEqual({ created: [], existing: [], refused: ['fresh'], invalid: 0 });
    expect(await store.listDocs(paths.members('fresh'))).toEqual([]);
  });

  it('finishes a creation that stopped before its hosting group', async () => {
    await store.setDoc(paths.org('half'), { name: 'Half', slug: 'half', plan: 'free', created_at: '2026-01-01T00:00:00.000Z', created_by_access_provider: true, access_provider_id: 'example-id' });
    expect((await ensureProviderOrganizations('example-id', 'user-1', [{ id: 'half', name: 'Half' }])).existing).toEqual(['half']);
    expect(await store.getDoc(`${paths.org('half')}/hosting_groups/default`)).not.toBeNull();
  });

  it('reads an Organization that exists once and writes nothing to it', async () => {
    await ensureProviderOrganizations('example-id', 'user-1', [{ id: 'known', name: 'Known' }]);
    const replace = vi.spyOn(store, 'compareAndReplaceDoc');
    const read = vi.spyOn(store, 'getDoc');
    expect((await ensureProviderOrganizations('example-id', 'user-1', [{ id: 'known', name: 'Known' }])).existing).toEqual(['known']);
    expect(replace).not.toHaveBeenCalled();
    expect(read.mock.calls.filter(([path]) => path === paths.org('known'))).toHaveLength(1);
  });

  it('decides several Organizations at once and reports them in the order of the answer', async () => {
    await store.setDoc(paths.org('taken'), { name: 'Taken', slug: 'taken', plan: 'free', created_at: '2026-01-01T00:00:00.000Z' });
    await ensureProviderOrganizations('example-id', 'user-1', [{ id: 'mine', name: 'Mine' }]);
    const getDoc = store.getDoc.bind(store);
    let active = 0, most = 0;
    vi.spyOn(store, 'getDoc').mockImplementation(async path => {
      most = Math.max(most, ++active);
      try { await new Promise(resolve => setTimeout(resolve, 1)); return await getDoc(path); } finally { active--; }
    });
    expect(await ensureProviderOrganizations('example-id', 'user-1', [
      { id: 'new-b', name: 'New B' }, { id: 'taken', name: 'Taken' }, { id: 'mine', name: 'Mine' }, { id: 'new-a', name: 'New A' },
    ])).toEqual({ created: ['new-b', 'new-a'], existing: ['mine'], refused: ['taken'], invalid: 0 });
    expect(most).toBeGreaterThan(1);
    expect(await store.getDoc(paths.org('taken'))).not.toHaveProperty('created_by_access_provider');
    expect(await store.getDoc(`${paths.org('new-a')}/hosting_groups/default`)).not.toBeNull();
  });

  it('decides on the Organization someone else created meanwhile', async () => {
    const original = store.compareAndReplaceDoc.bind(store);
    vi.spyOn(store, 'compareAndReplaceDoc').mockImplementationOnce(async (path, expected, data, effects) => {
      // Another sign-in for another provider wins the race between the read and the creation.
      await original(path, null, { name: 'Raced', slug: 'raced', plan: 'free', created_at: '2026-01-01T00:00:00.000Z', created_by_access_provider: true, access_provider_id: 'other-id' });
      return original(path, expected, data, effects);
    });
    expect(await ensureProviderOrganizations('example-id', 'user-1', [{ id: 'raced', name: 'Raced' }]))
      .toEqual({ created: [], existing: [], refused: ['raced'], invalid: 0 });
    expect(await store.getDoc(paths.org('raced'))).toMatchObject({ access_provider_id: 'other-id' });
  });

  it('throws when the store fails', async () => {
    vi.spyOn(store, 'compareAndReplaceDoc').mockRejectedValue(new Error('store down'));
    await expect(ensureProviderOrganizations('example-id', 'user-1', [{ id: 'later', name: 'Later' }])).rejects.toThrow('store down');
  });
});
