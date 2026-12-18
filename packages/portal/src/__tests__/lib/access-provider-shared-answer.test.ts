// A person's access answer kept for every portal isolate (lib/access-provider/external.ts): at most 30 seconds
// from when it was asked for, never a failure, dropped on sign-out, forget and Organization creation, and never
// kept when it was asked for before such a drop. `fresh` decisions ask the provider whatever is kept.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessOrganization, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from '../../lib/access-provider/contract';
import { accessDecisions, setAccessProviderRuntime } from '../../lib/access-provider';
import {
  _newIsolateForTests, _resetExternalAccessForTests, _sharedAccessPathForTests,
  forgetCachedAccess, keepSignedInAccess, keptAccessBefore, providerOrganization,
} from '../../lib/access-provider/external';

const acme = (role: AccessOrganization['role'], capabilities: string[] = ['typeroll.site.read']): AccessOrganization => ({
  id: 'acme', name: 'Acme', role,
  groups: [{ id: 'default', name: 'Default', default: true, internal: true, capabilities: capabilities as never }],
});
const answerOf = (...organizations: AccessOrganization[]): AccessResult<PersonAccess> => ({ ok: true, value: { organizations } });

let answer: () => AccessResult<PersonAccess> | Promise<AccessResult<PersonAccess>>;
let calls: number;
const service: AccessProviderMethods = {
  describe: async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null } }),
  signedIn: async () => ({ ok: true, value: { stored: true } }),
  access: async () => { calls++; return answer(); },
  members: async () => ({ ok: true, value: { members: [] } }),
  forget: async () => ({ ok: true, value: { forgotten: true } }),
};

const roleNow = () => accessDecisions().organizationRole('u1', 'acme');
const shared = () => getStore().getDoc<Record<string, unknown>>(_sharedAccessPathForTests('u1'));
const T0 = new Date('2026-12-18T10:00:00Z').getTime();

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await getStore().setDoc(paths.org('acme'), { id: 'acme', name: 'Acme', slug: 'acme', plan: 'free' });
  calls = 0;
  answer = () => answerOf(acme('owner'));
  _resetExternalAccessForTests();
  setAccessProviderRuntime(() => service);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  _resetExternalAccessForTests();
  setAccessProviderRuntime(null);
});

describe('the access answer kept for every isolate', () => {
  it('answers another isolate without asking the provider again', async () => {
    expect(await roleNow()).toBe('owner');
    expect(await shared()).toMatchObject({ expires_at: T0 + 30_000, delete_at: T0 + 30_000 });
    _newIsolateForTests();
    expect(await roleNow()).toBe('owner');
    expect(calls).toBe(1);
  });

  it('is never used more than 30 seconds after it was asked for, in any isolate', async () => {
    await roleNow();
    vi.setSystemTime(T0 + 20_000);
    _newIsolateForTests();
    await roleNow();
    expect(calls).toBe(1);
    // That isolate read it at 20 s; it may not keep it until 50 s.
    vi.setSystemTime(T0 + 30_001);
    answer = () => answerOf(acme('builder'));
    expect(await roleNow()).toBe('builder');
    expect(calls).toBe(2);
  });

  it('never keeps a failure or a refusal', async () => {
    answer = () => ({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down', retryable: true } });
    await expect(roleNow()).rejects.toMatchObject({ code: 'access_provider_unavailable' });
    expect(await shared()).toBeNull();
    answer = () => ({ ok: false, error: { code: 'sign_in_required', status: 401, message: 'again' } });
    _newIsolateForTests();
    await expect(roleNow()).rejects.toMatchObject({ code: 'access_sign_in_required' });
    expect(await shared()).toBeNull();
    answer = () => answerOf(acme('editor'));
    _newIsolateForTests();
    expect(await roleNow()).toBe('editor');
    expect(calls).toBe(3);
  });

  it('is dropped for every isolate, so the next question asks the provider', async () => {
    await roleNow();
    _newIsolateForTests();
    await roleNow();
    await forgetCachedAccess('u1');
    expect(await shared()).toMatchObject({ dropped: expect.any(String) });
    answer = () => answerOf(acme('builder'));
    _newIsolateForTests();
    expect(await roleNow()).toBe('builder');
    expect(calls).toBe(2);
  });

  it('is dropped when Core forgets the person', async () => {
    await roleNow();
    await accessDecisions().forget('u1');
    _newIsolateForTests();
    await roleNow();
    expect(calls).toBe(2);
  });

  it('never keeps an answer asked for before a drop in another isolate', async () => {
    let release!: () => void;
    answer = () => new Promise(resolve => { release = () => resolve(answerOf(acme('owner'))); });
    const asking = roleNow();
    await vi.waitFor(() => expect(calls).toBe(1));
    // Another isolate drops the answer (e.g. the person signed out) while the provider answers this one.
    await getStore().setDoc(_sharedAccessPathForTests('u1'), { dropped: 'elsewhere', delete_at: T0 + 600_000 });
    release();
    expect(await asking).toBe('owner');
    expect(await shared()).toEqual({ id: 'u1', dropped: 'elsewhere', delete_at: T0 + 600_000 });
    // Not kept in this isolate either: the next question here asks the provider again.
    answer = () => answerOf(acme('builder'));
    expect(await roleNow()).toBe('builder');
    expect(calls).toBe(2);
    // That answer was asked for after the drop, so it is kept, here and for every isolate.
    expect(await roleNow()).toBe('builder');
    _newIsolateForTests();
    expect(await roleNow()).toBe('builder');
    expect(calls).toBe(2);
  });

  it('never mistakes an evicted person\'s drop for no drop', async () => {
    // With the store unreadable, this isolate's own record of drops is all that keeps the answer out.
    const store = getStore();
    const getDoc = store.getDoc.bind(store);
    vi.spyOn(store, 'getDoc').mockImplementation(async (path: string) => {
      if (path === _sharedAccessPathForTests('u1')) throw new Error('store down');
      return getDoc(path) as never;
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let release!: () => void;
    answer = () => new Promise(resolve => { release = () => resolve(answerOf(acme('owner'))); });
    const asking = roleNow();
    await vi.waitFor(() => expect(calls).toBe(1));
    // Dropped in this isolate (the store cannot record it either).
    await expect(forgetCachedAccess('u1')).rejects.toThrow('store down');
    // A thousand other people's drops push u1's out of this isolate's memory of drops.
    for (let i = 0; i < 1_001; i++) await forgetCachedAccess(`other-${i}`);
    release();
    expect(await asking).toBe('owner');
    answer = () => answerOf(acme('builder'));
    expect(await roleNow()).toBe('builder');
    expect(calls).toBe(2);
  });

  it('never keeps an answer asked for before a drop in the same isolate', async () => {
    let release!: () => void;
    answer = () => new Promise(resolve => { release = () => resolve(answerOf(acme('owner'))); });
    const asking = roleNow();
    await vi.waitFor(() => expect(calls).toBe(1));
    await forgetCachedAccess('u1');
    release();
    expect(await asking).toBe('owner');
    answer = () => answerOf(acme('builder'));
    expect(await roleNow()).toBe('builder');
    expect(await shared()).toMatchObject({ value: { organizations: [{ role: 'builder' }] } });
  });

  it('asks the provider for a fresh decision whatever is kept, and keeps the new answer', async () => {
    await roleNow();
    answer = () => answerOf(acme('builder'));
    expect((await providerOrganization(service, 'u1', 'acme', { fresh: true }))?.role).toBe('builder');
    expect(calls).toBe(2);
    expect(await roleNow()).toBe('builder');
    _newIsolateForTests();
    expect(await roleNow()).toBe('builder');
    expect(calls).toBe(2);
  });

  it('ignores a kept answer it did not write: too far in the future, or malformed', async () => {
    const path = _sharedAccessPathForTests('u1');
    await getStore().setDoc(path, { value: { organizations: [acme('owner')] }, expires_at: T0 + 3_600_000, delete_at: T0 + 3_600_000 });
    answer = () => answerOf(acme('builder'));
    expect(await roleNow()).toBe('builder');
    _newIsolateForTests();
    await getStore().setDoc(path, { value: { organizations: 'all' }, expires_at: T0 + 10_000, delete_at: T0 + 10_000 });
    expect(await roleNow()).toBe('builder');
    expect(calls).toBe(2);
  });

  it('still answers when the store cannot be read, from the provider', async () => {
    const store = getStore();
    const getDoc = store.getDoc.bind(store);
    vi.spyOn(store, 'getDoc').mockImplementation(async (path: string) => {
      if (path === _sharedAccessPathForTests('u1')) throw new Error('store down');
      return getDoc(path) as never;
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await roleNow()).toBe('owner');
    expect(calls).toBe(1);
  });
});

describe('the answer a sign-in brings', () => {
  it('is kept like an answer to access, from when the sign-in asked', async () => {
    const before = await keptAccessBefore('u1');
    vi.setSystemTime(T0 + 1_000);
    expect(await keepSignedInAccess('u1', { organizations: [acme('admin')] }, T0, before)).toBe(true);
    expect(await roleNow()).toBe('admin');
    _newIsolateForTests();
    expect(await roleNow()).toBe('admin');
    expect(calls).toBe(0);
    vi.setSystemTime(T0 + 30_001);
    expect(await roleNow()).toBe('owner');
    expect(calls).toBe(1);
  });

  it('is not kept over a drop written after the sign-in asked, even when that drop is what was read before keeping', async () => {
    vi.setSystemTime(T0 + 2_000);
    // Another isolate drops the answer (e.g. a sign-out) after the sign-in asked the provider at T0, before the
    // snapshot is read.
    await getStore().setDoc(_sharedAccessPathForTests('u1'), { dropped: 'elsewhere', dropped_at: T0 + 1_000, delete_at: T0 + 600_000 });
    const before = await keptAccessBefore('u1');
    expect(await keepSignedInAccess('u1', { organizations: [acme('admin')] }, T0, before)).toBe(false);
    expect(await shared()).toMatchObject({ dropped: 'elsewhere' });
    // A drop well before the sign-in asked is replaced.
    vi.setSystemTime(T0 + 60_000);
    expect(await keepSignedInAccess('u1', { organizations: [acme('admin')] }, T0 + 59_000, await keptAccessBefore('u1'))).toBe(true);
    expect(await roleNow()).toBe('admin');
  });

  it('is not kept when what was kept changed meanwhile, or when it cannot be read', async () => {
    const before = await keptAccessBefore('u1');
    await getStore().setDoc(_sharedAccessPathForTests('u1'), { dropped: 'elsewhere', delete_at: T0 + 600_000 });
    expect(await keepSignedInAccess('u1', { organizations: [acme('admin')] }, T0, before)).toBe(false);
    expect(await keepSignedInAccess('u1', { organizations: 'all' }, T0, await keptAccessBefore('u1'))).toBe(false);
    expect(await keepSignedInAccess('u1', null, T0, await keptAccessBefore('u1'))).toBe(false);
    expect(await roleNow()).toBe('owner');
    expect(calls).toBe(1);
  });

  it('is kept after a sign-out moments before the sign-in asked: a session that ended does not change access', async () => {
    await roleNow();
    vi.setSystemTime(T0 + 1_000);
    await forgetCachedAccess('u1', 'session_ended');
    expect(await shared()).toMatchObject({ dropped: expect.any(String), dropped_at: T0 + 1_000, reason: 'session_ended' });
    // The sign-in asks the provider 2 s after the sign-out, well within the room left for another isolate's clock.
    vi.setSystemTime(T0 + 3_000);
    const before = await keptAccessBefore('u1');
    vi.setSystemTime(T0 + 3_400);
    expect(await keepSignedInAccess('u1', { organizations: [acme('admin')] }, T0 + 3_000, before)).toBe(true);
    _newIsolateForTests();
    expect(await roleNow()).toBe('admin');
    expect(calls).toBe(1);
  });

  it('is still not kept over a sign-out written after the sign-in asked', async () => {
    vi.setSystemTime(T0 + 1_000);
    await forgetCachedAccess('u1', 'session_ended');
    const before = await keptAccessBefore('u1');
    expect(await keepSignedInAccess('u1', { organizations: [acme('admin')] }, T0 + 500, before)).toBe(false);
    expect(await shared()).toMatchObject({ reason: 'session_ended' });
  });

  it('is still not kept over a drop that may change access within the room for another isolate\'s clock', async () => {
    for (const reason of ['forget', 'organization_created'] as const) {
      _resetExternalAccessForTests();
      vi.setSystemTime(T0 + 1_000);
      await forgetCachedAccess('u1', reason);
      vi.setSystemTime(T0 + 3_000);
      const before = await keptAccessBefore('u1');
      expect(await keepSignedInAccess('u1', { organizations: [acme('admin')] }, T0 + 3_000, before)).toBe(false);
      expect(await shared()).toMatchObject({ reason });
    }
    // An older Core's marker names no reason: it may change access too.
    _resetExternalAccessForTests();
    await getStore().setDoc(_sharedAccessPathForTests('u1'), { dropped: 'older', dropped_at: T0 + 1_000, delete_at: T0 + 600_000 });
    expect(await keepSignedInAccess('u1', { organizations: [acme('admin')] }, T0 + 3_000, await keptAccessBefore('u1'))).toBe(false);
  });

  it('is not kept when a sign-out replaced a recent drop that may change access', async () => {
    vi.setSystemTime(T0 + 1_000);
    await forgetCachedAccess('u1', 'forget');
    vi.setSystemTime(T0 + 1_500);
    await forgetCachedAccess('u1', 'session_ended');
    expect(await shared()).toMatchObject({ reason: 'session_ended', dropped_at: T0 + 1_500, access_dropped_at: T0 + 1_000 });
    vi.setSystemTime(T0 + 3_000);
    expect(await keepSignedInAccess('u1', { organizations: [acme('admin')] }, T0 + 3_000, await keptAccessBefore('u1'))).toBe(false);
    // Once that drop is older than the room for another isolate's clock, a sign-in keeps its answer again.
    vi.setSystemTime(T0 + 9_000);
    expect(await keepSignedInAccess('u1', { organizations: [acme('admin')] }, T0 + 9_000, await keptAccessBefore('u1'))).toBe(true);
  });

  it('is not kept over a drop that may change access when a kept answer and then a sign-out replaced its marker', async () => {
    // The sign-in asks the provider at T0. Another isolate forgets the person at T0 + 1 s.
    vi.setSystemTime(T0 + 1_000);
    await forgetCachedAccess('u1', 'forget');
    // A third isolate asks `access` and keeps its answer over the forget marker: the answer carries the forget's time.
    _newIsolateForTests();
    vi.setSystemTime(T0 + 1_500);
    expect(await roleNow()).toBe('owner');
    expect(await shared()).toMatchObject({ value: { organizations: [{ role: 'owner' }] }, access_dropped_at: T0 + 1_000 });
    // A sign-out from an isolate whose clock is behind: its own time is before the sign-in asked.
    vi.setSystemTime(T0 - 1_000);
    await forgetCachedAccess('u1', 'session_ended');
    expect(await shared()).toMatchObject({ reason: 'session_ended', dropped_at: T0 - 1_000, access_dropped_at: T0 + 1_000 });
    vi.setSystemTime(T0 + 2_000);
    expect(await keepSignedInAccess('u1', { organizations: [acme('admin')] }, T0, await keptAccessBefore('u1'))).toBe(false);
    expect(await shared()).toMatchObject({ reason: 'session_ended' });
  });

  it('never lets an answer asked for before a sign-out be kept, also once a later sign-in replaced the marker', async () => {
    let release!: () => void;
    answer = () => new Promise(resolve => { release = () => resolve(answerOf(acme('owner'))); });
    const asking = roleNow();
    await vi.waitFor(() => expect(calls).toBe(1));
    // Another isolate: the person signs out, then signs in again, and that sign-in keeps its answer.
    vi.setSystemTime(T0 + 1_000);
    await getStore().setDoc(_sharedAccessPathForTests('u1'), { dropped: 'elsewhere', dropped_at: T0 + 1_000, reason: 'session_ended', delete_at: T0 + 600_000 });
    vi.setSystemTime(T0 + 2_000);
    expect(await keepSignedInAccess('u1', { organizations: [acme('admin')] }, T0 + 2_000, await keptAccessBefore('u1'))).toBe(true);
    release();
    expect(await asking).toBe('owner');
    expect(await shared()).toMatchObject({ value: { organizations: [{ role: 'admin' }] } });
    _newIsolateForTests();
    expect(await roleNow()).toBe('admin');
  });

  it('keeps only Organizations that exist here', async () => {
    const before = await keptAccessBefore('u1');
    expect(await keepSignedInAccess('u1', { organizations: [acme('admin'), { ...acme('owner'), id: 'elsewhere' }] }, T0, before)).toBe(true);
    expect((await accessDecisions().organizations({ userId: 'u1' })).map(organization => organization.id)).toEqual(['acme']);
  });
});
