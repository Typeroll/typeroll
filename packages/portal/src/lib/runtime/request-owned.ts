import { AsyncLocalStorage } from 'node:async_hooks';
import { currentRequestScope } from './error-log';

// Work in progress that only the request which started it may wait for.
//
// On Workers, what a request waits for (a fetch, a binding call, a store read) belongs to that
// request. When the request ends first, because its handler returned without waiting or its client
// went away, the wait is dropped and its promise never settles; another request that waits for the
// same promise fails with it. A module-level map of promises in progress hands exactly such a
// promise to other requests.
//
// So work in progress is kept per request here: a request joins what it started itself, and another
// request starts its own. A settled value is not bound to any request; callers keep it in an
// ordinary variable or map and share it as before.
//
// The owner is the request being served (currentRequestScope) or, for work that is not an HTTP
// request, the invocation named with asInvocation. Without either: on Node.js (tests, scripts)
// nothing ends under the work, so everything outside a request is one owner, as before; on Workers
// the invocation cannot be told from another, so nothing is kept and every caller starts its own.

const invocations = new AsyncLocalStorage<object>();
const OUTSIDE_A_REQUEST = {};
const onWorkers = () => (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent === 'Cloudflare-Workers';

/** Run `work` as one owner of what it starts: an RPC call, a scheduled run or other work that is not an HTTP request. */
export function asInvocation<T>(work: () => T): T {
  return invocations.run({}, work);
}

function currentOwner(): object | undefined {
  return currentRequestScope() ?? invocations.getStore() ?? (onWorkers() ? undefined : OUTSIDE_A_REQUEST);
}

/** Entries by key, each seen only by the request that set it. They go with their request; nothing has to remove them. */
export class RequestOwned<K, V> {
  private owners = new WeakMap<object, Map<K, V>>();

  /** This request's entry. */
  get(key: K): V | undefined {
    const owner = currentOwner();
    return owner ? this.owners.get(owner)?.get(key) : undefined;
  }

  /** Keep `value` for this request. Returns a function that removes it again unless it was replaced meanwhile. */
  set(key: K, value: V): () => void {
    const owner = currentOwner();
    if (!owner) return () => undefined;
    let entries = this.owners.get(owner);
    if (!entries) { entries = new Map(); this.owners.set(owner, entries); }
    entries.set(key, value);
    const own = entries;
    return () => { if (own.get(key) === value) own.delete(key); };
  }

  /** Remove this request's entry. */
  delete(key: K): void {
    const owner = currentOwner();
    if (owner) this.owners.get(owner)?.delete(key);
  }

  /** Forget every request's entries. */
  clear(): void {
    this.owners = new WeakMap();
  }
}

/**
 * The work this request already started for `key`, or `start()`, kept until it settles. Another request does not
 * get it: it starts its own.
 */
export function joinOwn<K, T>(inProgress: RequestOwned<K, Promise<T>>, key: K, start: () => Promise<T>): Promise<T> {
  const joined = inProgress.get(key);
  if (joined) return joined;
  let remove = (): void => undefined;
  const work = start().finally(() => remove());
  remove = inProgress.set(key, work);
  return work;
}
