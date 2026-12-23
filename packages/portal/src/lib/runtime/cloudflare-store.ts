// The document store on Cloudflare: a ShardedStore whose objects are Durable
// Objects of one class (`DocumentStore`, binding `STORE`). Every stub is
// created in the installation's jurisdiction (STORE_JURISDICTION):
//   eu      the EU jurisdiction; the default, and what Typeroll Cloud runs
//   global  no jurisdiction, for a self-hosted installation outside the EU
//   none    no jurisdiction, for local development only (workerd has none);
//           it is also one of the conditions of local E2E mode (local-e2e.ts)
// Objects of one jurisdiction are invisible from another, so an installation
// keeps the value it was created with.

import { ShardedStore } from '../store/sharded-store';
import { durableObjectTransport, type DocumentStoreRpc } from '../store/durable-object';
import { generateDocId } from '../datastore';
import { timedStoreTransport } from './request-timing';

export interface DurableObjectNamespaceLike {
  jurisdiction(name: 'eu'): DurableObjectNamespaceLike;
  idFromName(name: string): unknown;
  get(id: unknown): unknown;
}

export interface StoreEnv { STORE: DurableObjectNamespaceLike; STORE_JURISDICTION?: string }

export type StoreJurisdiction = 'eu' | 'global' | 'none';

/** The configured jurisdiction; null for a value this release does not know. Unset means eu. */
export function storeJurisdiction(env: { STORE_JURISDICTION?: string }): StoreJurisdiction | null {
  const value = env.STORE_JURISDICTION?.trim() || 'eu';
  return value === 'eu' || value === 'global' || value === 'none' ? value : null;
}

/** The stub of one store object. An unknown setting stays in the EU, where readiness reports it. */
export function storeObject(env: StoreEnv, name: string): DocumentStoreRpc {
  const jurisdiction = storeJurisdiction(env);
  const namespace = jurisdiction === 'global' || jurisdiction === 'none' ? env.STORE : env.STORE.jurisdiction('eu');
  return namespace.get(namespace.idFromName(name)) as DocumentStoreRpc;
}

/**
 * Stubs are I/O objects bound to the request that created them, while the
 * store (and its per-object SqlStores) lives for the whole isolate. Every call
 * therefore resolves a fresh stub.
 */
export function lazyObject(env: StoreEnv, name: string): DocumentStoreRpc {
  return new Proxy({} as DocumentStoreRpc, {
    get: (_target, method: string) => (...args: unknown[]) =>
      (storeObject(env, name) as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!(...args),
  });
}

export function cloudflareStore(env: StoreEnv): ShardedStore {
  return new ShardedStore({ transport: name => timedStoreTransport(durableObjectTransport(lazyObject(env, name) as never)) }, generateDocId);
}

/** The store and its object transports, as the cutover import addresses objects directly. */
export function cloudflareMigrationTarget(env: StoreEnv) {
  const transport = (name: string) => durableObjectTransport(lazyObject(env, name) as never);
  return { store: new ShardedStore({ transport }, generateDocId), transport };
}
