// One auth request reuses the verification and account rows it read itself, and nothing else; a reused row
// never lets a write replace a newer stored one.
import { beforeEach, describe, expect, it } from 'vitest';
import { storeAdapter, withRequestReads } from '../../lib/identity/store-adapter';
import { SqlDocumentEngine } from '../../lib/store/sql-engine';
import { SqlStore, localTransport } from '../../lib/store/sql-store';
import { nodeSqliteDriver } from '../../lib/store/node-sqlite';

let store: SqlStore;
let calls: string[];
const adapter = () => storeAdapter({ store: () => store, prefix: 'auth' })({} as never);
const now = () => new Date();
const later = () => new Date(Date.now() + 60_000);

beforeEach(() => {
  calls = [];
  const transport = localTransport(new SqlDocumentEngine(nodeSqliteDriver()));
  store = new SqlStore({ ...transport,
    get: path => { calls.push(`get ${path.split('/')[0]}`); return transport.get(path); },
    getMany: paths => { calls.push(`getMany ${paths[0]!.split('/')[0]}`); return transport.getMany(paths); },
    list: (collection, opts) => { calls.push(`list ${collection}`); return transport.list(collection, opts); },
    commit: (preconditions, writes) => { calls.push('commit'); return transport.commit(preconditions, writes); },
  }, () => `id${Math.random().toString(36).slice(2, 10)}`);
});

const byIdentifier = [{ field: 'identifier', value: 'auth-state:s1' }];

describe('reads reused within one auth request', () => {
  it('looks a sign-in state up once, deletes it, and reads it again after the deletion', async () => {
    const db = adapter();
    await db.create({ model: 'verification', data: { identifier: 'auth-state:s1', value: 'v', expiresAt: later(), createdAt: now(), updatedAt: now() } });
    await withRequestReads(async () => {
      calls.length = 0;
      expect(await db.findMany({ model: 'verification', where: byIdentifier, limit: 1 })).toHaveLength(1);
      expect(await db.findMany({ model: 'verification', where: byIdentifier, limit: 1 })).toHaveLength(1);
      await db.delete({ model: 'verification', where: byIdentifier });
      expect(calls.filter(call => call.startsWith('list'))).toEqual(['list auth_verification']);
      // The deletion forgot the reused rows: the next lookup reads the store and finds nothing.
      expect(await db.findMany({ model: 'verification', where: byIdentifier, limit: 1 })).toEqual([]);
      expect(calls.filter(call => call.startsWith('list'))).toEqual(['list auth_verification', 'list auth_verification']);
    });
  });

  it('reads again outside a request, and in every new request', async () => {
    const db = adapter();
    await db.create({ model: 'verification', data: { identifier: 'auth-state:s1', value: 'v', expiresAt: later(), createdAt: now(), updatedAt: now() } });
    calls.length = 0;
    await db.findMany({ model: 'verification', where: byIdentifier });
    await db.findMany({ model: 'verification', where: byIdentifier });
    await withRequestReads(() => db.findMany({ model: 'verification', where: byIdentifier }));
    await withRequestReads(() => db.findMany({ model: 'verification', where: byIdentifier }));
    expect(calls.filter(call => call.startsWith('list'))).toHaveLength(4);
  });

  it('does not reuse users or sessions', async () => {
    const db = adapter();
    const user = await db.create<Record<string, unknown>, { id: string }>({ model: 'user', data: { email: 'a@example.test', name: 'A', emailVerified: true, createdAt: now(), updatedAt: now() } });
    calls.length = 0;
    await withRequestReads(async () => {
      await db.findOne({ model: 'user', where: [{ field: 'id', value: user.id }] });
      await db.findOne({ model: 'user', where: [{ field: 'id', value: user.id }] });
    });
    expect(calls).toEqual(['get auth_user', 'get auth_user']);
  });

  it('never writes over a newer account: a reused row only costs a retry', async () => {
    const db = adapter();
    const account = await db.create<Record<string, unknown>, { id: string }>({ model: 'account', data: { providerId: 'p', accountId: 'sub1', userId: 'u1', scope: 'a', createdAt: now(), updatedAt: now() } });
    await withRequestReads(async () => {
      const key = [{ field: 'providerId', value: 'p' }, { field: 'accountId', value: 'sub1' }];
      expect(await db.findOne({ model: 'account', where: key })).toMatchObject({ id: account.id, scope: 'a' });
      // Another request changes the account meanwhile.
      await store.updateDoc(`auth_account/${account.id}`, { scope: 'b', refreshed: true });
      // The same lookup still answers from this request's read …
      expect(await db.findOne({ model: 'account', where: key })).toMatchObject({ scope: 'a' });
      // … but an update commits only on the stored row, so the other request's change is kept.
      expect(await db.update({ model: 'account', where: [{ field: 'id', value: account.id }], update: { idToken: 't' } })).toMatchObject({ scope: 'b', idToken: 't' });
      expect(await store.getDoc(`auth_account/${account.id}`)).toMatchObject({ scope: 'b', refreshed: true, idToken: 't' });
      // After the write the lookup reads the store again.
      expect(await db.findOne({ model: 'account', where: key })).toMatchObject({ scope: 'b', idToken: 't' });
    });
  });

  it('consumes a reused single-use row at most once', async () => {
    const db = adapter();
    await db.create({ model: 'verification', data: { identifier: 'auth-state:s1', value: 'v', expiresAt: later(), createdAt: now(), updatedAt: now() } });
    await withRequestReads(async () => {
      expect(await db.findMany({ model: 'verification', where: byIdentifier })).toHaveLength(1);
      // Another request consumes it meanwhile.
      expect(await withRequestReads(() => db.consumeOne({ model: 'verification', where: byIdentifier }))).not.toBeNull();
      expect(await db.consumeOne({ model: 'verification', where: byIdentifier })).toBeNull();
    });
  });
});
