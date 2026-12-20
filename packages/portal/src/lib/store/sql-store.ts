// ReadWriteStore on the revision-based SQL engine.
//
// The engine may live in another process (a Durable Object reached over RPC),
// so every method here is optimistic: read documents with their revisions,
// decide in this process, then commit on the condition that nothing it read
// has changed. A conflict means another writer won; the operation re-reads and
// decides again, as a Firestore transaction would retry.

import { runReadOnly, type ConditionalEffect, type ReadWriteStore } from '../datastore';
import { notifyScheduledWrites, scheduledIndexWrites, type IndexWrite } from '../scheduling/index';
import { deepEqual, deepMerge, clean, type CommitResult, type ListOptions, type Precondition, type StoredDoc, type Write } from './sql-engine';
import { StorageDocumentError } from '../firestore-codec';

/** The engine's operations as seen from the caller; in-process or a Durable Object stub. */
export interface StoreTransport {
  get(path: string): Promise<StoredDoc | null>;
  getMany(paths: string[]): Promise<Array<StoredDoc | null>>;
  list(collection: string, opts?: ListOptions): Promise<StoredDoc[]>;
  listVersioned?(collection: string, opts: Parameters<StoreTransport['list']>[1], known?: string): Promise<{ token: string; docs?: StoredDoc[] }>;
  commit(preconditions: Precondition[], writes: Write[]): Promise<CommitResult>;
  deleteTree(path: string): Promise<number>;
  sequence(): Promise<number>;
  changedSince(seq: number, root: string, except?: string): Promise<boolean>;
  /** Every document path after `after`, in path order (the engine's `paths`). Optional for test transports. */
  paths?(after?: string, limit?: number): Promise<string[]>;
}

/** Conflicts beyond this are a hot document, not ordinary contention. */
const MAX_ATTEMPTS = 25;
const SNAPSHOT_ATTEMPTS = 5;
/** Unsaved drafts, written while someone types. A snapshot never contains them, so they never repeat one. */
const DRAFTS = 'working_copies';

const asValue = (doc: StoredDoc | null) => doc ? { id: doc.id, ...doc.data } : null;
const condition = (path: string, doc: StoredDoc | null): Precondition => ({ path, revision: doc?.revision ?? null });

type Decide<T> = (docs: Array<StoredDoc | null>) => { writes: Write[]; index: IndexWrite[]; result: T } | { result: T; writes?: undefined };

function decideChecked<T>(paths: string[], docs: Array<StoredDoc | null>, decide: Decide<T>): ReturnType<Decide<T>> {
  try { return decide(docs); }
  catch (error) {
    // Circular input overflows the recursive clean-up before validation can name it.
    if (error instanceof RangeError) throw new StorageDocumentError('storage_document_invalid', 'The document contains circular or invalid data. No content was saved.', paths[0]);
    throw error;
  }
}

class ConflictError extends Error {
  constructor(path: string) { super(`Too many concurrent updates to ${path}; retry this operation`); this.name = 'StoreConflictError'; }
}

// Shared across store instances in one Worker isolate, not 16 MiB per Site.
const previewListBudget = new Map<object, { bytes: number; evict: () => void }>();
let previewListBytes = 0;
function forgetPreviewEntry(entry: object | undefined) {
  if (!entry) return;
  const retained = previewListBudget.get(entry);
  if (retained) { previewListBytes -= retained.bytes; previewListBudget.delete(entry); retained.evict(); }
}

export class SqlStore implements ReadWriteStore {
  private readonly previewLists = new Map<string, { token: string; docs: StoredDoc[]; bytes: number }>();
  private readonly previewSnapshots = new Map<string, { token: string; value: unknown; at: number }>();

  /** Cache pure version projections, validated on every request. The owner's
   * epoch in listVersioned also invalidates copies after object recreation.
   * Shares the raw-collection cache's isolate-wide memory budget. */
  async readSnapshotCached<T>(root: string, key: string, work: () => Promise<T>): Promise<T> {
    if (!this.transport.listVersioned) return this.readSnapshot(root, work);
    const cacheKey = JSON.stringify([root, key]);
    const previous = this.previewSnapshots.get(cacheKey);
    // The version collection contains small metadata, never Page bodies.
    const { token } = await this.transport.listVersioned(root, { limit: 1 }, previous?.token);
    if (previous?.token === token && Date.now() - previous.at < 15 * 60_000) return structuredClone(previous.value) as T;
    forgetPreviewEntry(previous);
    const value = await this.readSnapshot(root, work);
    // readSnapshot has proved the value coherent. The token covers the whole
    // object, so any write to the Site changes it: then the value is only not
    // kept. Reading again would fail the preview of a Site that is being edited.
    if ((await this.transport.listVersioned(root, { limit: 1 }, token)).token !== token) return value;
    const bytes = JSON.stringify(value).length * 2;
    if (bytes <= 8 * 1024 * 1024) {
      while (this.previewSnapshots.size >= 16) forgetPreviewEntry(this.previewSnapshots.values().next().value);
      while (previewListBudget.size && (previewListBudget.size >= 64 || previewListBytes + bytes > 16 * 1024 * 1024)) forgetPreviewEntry(previewListBudget.keys().next().value);
      forgetPreviewEntry(this.previewSnapshots.get(cacheKey));
      const entry = { token, value: structuredClone(value), at: Date.now() };
      this.previewSnapshots.set(cacheKey, entry);
      previewListBytes += bytes;
      previewListBudget.set(entry, { bytes, evict: () => { if (this.previewSnapshots.get(cacheKey) === entry) this.previewSnapshots.delete(cacheKey); } });
    }
    return value;
  }
  /** Bounded per-store cache of raw collections, not HTML or authorization.
   * Every hit is validated by the storage owner, never a time-based stale hit. */
  async listDocsCached<T = unknown>(collection: string, opts?: Parameters<StoreTransport['list']>[1]): Promise<Array<T & { id: string }>> {
    if (!this.transport.listVersioned) return this.listDocs<T>(collection, opts);
    const key = JSON.stringify([collection, opts ?? null]);
    const previous = this.previewLists.get(key);
    const response = await this.transport.listVersioned(collection, opts, previous?.token);
    const docs = response.docs ?? previous?.docs;
    if (!docs) throw new Error('Collection validation omitted its initial data');
    if (response.docs) {
      const bytes = JSON.stringify(response.docs).length * 2;
      forgetPreviewEntry(this.previewLists.get(key));
      if (bytes <= 8 * 1024 * 1024) {
        while (this.previewLists.size >= 32) forgetPreviewEntry(this.previewLists.values().next().value);
        while (previewListBudget.size && (previewListBudget.size >= 64 || previewListBytes + bytes > 16 * 1024 * 1024)) forgetPreviewEntry(previewListBudget.keys().next().value);
        const entry = { token: response.token, docs: structuredClone(docs), bytes };
        this.previewLists.set(key, entry);
        previewListBytes += bytes;
        previewListBudget.set(entry, { bytes, evict: () => { if (this.previewLists.get(key) === entry) this.previewLists.delete(key); } });
      }
    }
    return structuredClone(docs.map(asValue)) as Array<T & { id: string }>;
  }

  constructor(private readonly transport: StoreTransport, private readonly newId: () => string) {}

  /** Index writes for the scheduled-work outbox, committed with their source. */
  private indexFor(path: string, before: any, after: any): { writes: Write[]; index: IndexWrite[] } {
    const index = scheduledIndexWrites(path, before, after);
    return { index, writes: index.map(item => item.data ? { path: item.path, op: 'set' as const, data: item.data } : { path: item.path, op: 'delete' as const }) };
  }

  /** Read, decide, commit; repeat on conflict. `decide` returns null to commit nothing. */
  private async optimistic<T>(paths: string[], decide: Decide<T>): Promise<T> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const docs = await this.transport.getMany(paths);
      const decision = decideChecked(paths, docs, decide);
      if (!decision.writes) return decision.result;
      for (const write of decision.writes) if (write.op !== 'delete') assertStorableDocument(write.path, write.data);
      const committed = await this.transport.commit(paths.map((path, i) => condition(path, docs[i])), decision.writes);
      if (committed.ok) {
        if (decision.index.length) await notifyScheduledWrites(decision.index);
        return decision.result;
      }
    }
    throw new ConflictError(paths[0]!);
  }

  /**
   * One round trip for a write that expects every document in `paths` to be absent (a new session, a new
   * rate-limit window, an unclaimed unique value): decide as if none existed and commit on exactly that
   * condition. A successful commit is the decision a read would have led to, because the condition held. When
   * `paths[0]` exists, `existing` is the answer if given; any other failed condition, or a guess that commits
   * nothing, returns undefined and the caller reads and decides as usual.
   */
  private async whenAbsent<T>(paths: string[], decide: Decide<T>, existing?: T): Promise<T | undefined> {
    const decision = decideChecked(paths, paths.map(() => null), decide);
    if (!decision.writes) return undefined;
    for (const write of decision.writes) if (write.op !== 'delete') assertStorableDocument(write.path, write.data);
    const committed = await this.transport.commit(paths.map(path => condition(path, null)), decision.writes);
    if (committed.ok) {
      if (decision.index.length) await notifyScheduledWrites(decision.index);
      return decision.result;
    }
    return committed.conflict === paths[0] ? existing : undefined;
  }

  /**
   * Replace one document with what `decide` returns from its current value (null deletes it),
   * committing `extra` documents in the same transaction. `skip` commits nothing.
   */
  async mutate<T>(path: string, decide: (before: (Record<string, any> & { id: string }) | null) => { after: Record<string, any> | null; result: T } | { skip: true; result: T },
    extra: (after: Record<string, any> | null) => Array<{ path: string; data: Record<string, any> }> = () => []): Promise<T> {
    return this.optimistic([path], ([before]) => {
      const decision = decide(asValue(before) as (Record<string, any> & { id: string }) | null);
      if ('skip' in decision) return { result: decision.result };
      const after = decision.after === null ? null : (({ id: _id, ...rest }) => rest)(clean(decision.after) as Record<string, any>);
      const { writes, index } = this.indexFor(path, before?.data ?? null, after);
      const own: Write = after === null ? { path, op: 'delete' } : { path, op: 'set', data: after };
      return { writes: [own, ...writes, ...extra(after).map(item => ({ path: item.path, op: 'set' as const, data: item.data }))], index, result: decision.result };
    });
  }

  async getDoc<T = unknown>(path: string): Promise<(T & { id: string }) | null> {
    return asValue(await this.transport.get(path)) as (T & { id: string }) | null;
  }

  async getDocs<T = unknown>(paths: string[]): Promise<Array<(T & { id: string }) | null>> {
    const values: Array<(T & { id: string }) | null> = [];
    for (let offset = 0; offset < paths.length; offset += 64) {
      const docs = await this.transport.getMany(paths.slice(offset, offset + 64));
      values.push(...docs.map(asValue) as Array<(T & { id: string }) | null>);
    }
    return values;
  }

  async setDoc(path: string, data: Record<string, any>): Promise<void> {
    await this.optimistic([path], ([before]) => {
      const after = clean(data);
      const { writes, index } = this.indexFor(path, before?.data ?? null, after);
      return { writes: [{ path, op: 'set', data: after }, ...writes], index, result: undefined };
    });
  }

  async createDocIfMissing(path: string, data: Record<string, any>): Promise<boolean> {
    const decide: Decide<boolean> = ([before]) => {
      if (before) return { result: false };
      const after = clean(data);
      const { writes, index } = this.indexFor(path, null, after);
      return { writes: [{ path, op: 'set', data: after }, ...writes], index, result: true };
    };
    // Usually an "ensure it exists" of a document that does: read first, as before.
    return this.optimistic([path], decide);
  }

  async updateDoc(path: string, data: Record<string, any>): Promise<void> {
    await this.optimistic([path], ([before]) => {
      const after = deepMerge(before?.data ?? {}, clean(data));
      const { writes, index } = this.indexFor(path, before?.data ?? null, after);
      return { writes: [{ path, op: 'merge', data }, ...writes], index, result: undefined };
    });
  }

  async deleteDoc(path: string): Promise<void> {
    await this.optimistic([path], ([before]) => {
      if (!before) return { result: undefined };
      const { writes, index } = this.indexFor(path, before.data, null);
      return { writes: [{ path, op: 'delete' }, ...writes], index, result: undefined };
    });
  }

  async listTree(root: string, opts: { after?: string; limit?: number } = {}): Promise<string[]> {
    if (!this.transport.paths) throw new Error('This store cannot list a document tree');
    // Paths beneath `root` are exactly those starting with `root/`, and they
    // are contiguous in path order: start just after the prefix and stop at
    // the first path outside it.
    const prefix = `${root}/`;
    const limit = Math.max(1, Math.min(5000, Math.floor(opts.limit ?? 1000)));
    const after = opts.after && opts.after > prefix ? opts.after : prefix;
    const out: string[] = [];
    for (const item of await this.transport.paths(after, limit)) {
      if (!item.startsWith(prefix)) break;
      out.push(item);
    }
    return out;
  }

  async deleteTree(path: string): Promise<void> {
    await this.transport.deleteTree(path);
  }

  async listDocs<T = unknown>(collection: string, opts?: ListOptions): Promise<Array<T & { id: string }>> {
    return (await this.transport.list(collection, opts)).map(asValue) as Array<T & { id: string }>;
  }

  async addDoc(collection: string, data: Record<string, any>): Promise<string> {
    const id = this.newId();
    await this.setDoc(`${collection}/${id}`, data);
    return id;
  }

  async compareAndReplaceDoc(path: string, expected: Record<string, any> | null, data: Record<string, any>, effects: ConditionalEffect[] = []): Promise<boolean> {
    const paths = [...new Set([path, ...effects.map(effect => effect.path)])];
    const decide: Decide<boolean> = docs => {
      const byPath = new Map(paths.map((item, i) => [item, docs[i]!]));
      if (!deepEqual(asValue(byPath.get(path) ?? null), clean(expected))) return { result: false };
      if (effects.some(effect => Object.hasOwn(effect, 'expected') && !deepEqual(asValue(byPath.get(effect.path) ?? null), clean(effect.expected)))) return { result: false };
      const after = clean(data);
      const writes: Write[] = [{ path, op: 'set', data: after }];
      const index = [...this.indexFor(path, byPath.get(path)?.data ?? null, after).index];
      for (const effect of effects) {
        if (effect.guardOnly) continue;
        const before = byPath.get(effect.path)?.data ?? null;
        if (effect.delete) {
          if (before) { writes.push({ path: effect.path, op: 'delete' }); index.push(...this.indexFor(effect.path, before, null).index); }
          continue;
        }
        const result = effect.replace ? clean(effect.data) : deepMerge(before ?? {}, clean(effect.data));
        writes.push({ path: effect.path, op: 'set', data: result });
        index.push(...this.indexFor(effect.path, before, result).index);
      }
      // One outbox write per index path; a later effect supersedes an earlier one.
      const indexWrites = new Map(index.map(item => [item.path, item]));
      writes.push(...[...indexWrites.values()].map(item => item.data ? { path: item.path, op: 'set' as const, data: item.data } : { path: item.path, op: 'delete' as const }));
      return { writes, index: [...indexWrites.values()], result: true };
    };
    // Expecting no document: an existing one is the answer (false) without reading it.
    if (expected === null) {
      const created = await this.whenAbsent(paths, decide, false);
      if (created !== undefined) return created;
    }
    return this.optimistic(paths, decide);
  }

  async compareAndUpdateDoc<T = unknown>(path: string, check: (current: T & { id: string }) => boolean, data: Record<string, any>): Promise<(T & { id: string }) | null> {
    return this.optimistic([path], ([before]) => {
      const current = asValue(before) as (T & { id: string }) | null;
      if (!current || !check(structuredClone(current))) return { result: null };
      const after = deepMerge(before!.data, clean(data));
      const { writes, index } = this.indexFor(path, before!.data, after);
      return { writes: [{ path, op: 'merge', data }, ...writes], index, result: current };
    });
  }

  /**
   * Coherent reads under `root`: run the work, then confirm nothing under the
   * root changed since it started; otherwise run it again. Writes are refused,
   * and so are reads of drafts, whose changes do not repeat the work.
   */
  async readSnapshot<T>(root: string, work: () => Promise<T>): Promise<T> {
    const assertRoot = (path: string) => { if (path !== root && !path.startsWith(`${root}/`)) throw new Error('Read outside publication snapshot'); if (path.slice(root.length).split('/').includes(DRAFTS)) throw new Error('Drafts are not part of a publication snapshot'); };
    for (let attempt = 0; attempt < SNAPSHOT_ATTEMPTS; attempt++) {
      const seq = await this.transport.sequence();
      const result = await runReadOnly({
        getDoc: async <D>(path: string) => { assertRoot(path); return this.getDoc<D>(path); },
        listDocs: async <D>(path: string, opts?: ListOptions) => { assertRoot(path); return this.listDocs<D>(path, opts); },
      }, work);
      if (!await this.transport.changedSince(seq, root, DRAFTS)) return result;
    }
    throw new ConflictError(root);
  }
}

/** An engine in this process, for local development and offline tests. */
export function localTransport(engine: import('./sql-engine').SqlDocumentEngine): StoreTransport {
  return {
    get: async path => engine.get(path),
    getMany: async paths => engine.getMany(paths),
    list: async (collection, opts) => engine.list(collection, opts),
    listVersioned: async (collection, opts, known) => engine.listVersioned(collection, opts, known),
    commit: async (preconditions, writes) => engine.commit(preconditions, writes),
    deleteTree: async path => engine.deleteTree(path),
    sequence: async () => engine.sequence(),
    changedSince: async (seq, root, except) => engine.changedSince(seq, root, except),
    paths: async (after, limit) => engine.paths(after, limit),
  };
}

/** A Durable Object SQLite value is at most 2 MB; keep a margin for the row. */
export const MAX_DOCUMENT_BYTES = 1_900_000;
const MAX_DOCUMENT_DEPTH = 100;

/**
 * Refuse a document the store cannot keep before anything is written, with the
 * same named 422 errors the editor and API already report.
 */
export function assertStorableDocument(path: string, data: Record<string, unknown>): void {
  let text: string;
  try { text = JSON.stringify(data); }
  catch { throw new StorageDocumentError('storage_document_invalid', 'The document contains circular or invalid data. No content was saved.', path); }
  if (new TextEncoder().encode(text).length > MAX_DOCUMENT_BYTES) {
    throw new StorageDocumentError('storage_document_too_large', 'This document is too large to store. Split the content or remove large inline data before saving again.', path);
  }
  const stack: Array<[unknown, number]> = [[data, 1]];
  while (stack.length) {
    const [value, depth] = stack.pop()!;
    if (depth > MAX_DOCUMENT_DEPTH) throw new StorageDocumentError('storage_document_too_deep', 'This document contains too many nested fields for storage. Reduce nesting before saving again.', path);
    if (value && typeof value === 'object') for (const child of Object.values(value)) if (child && typeof child === 'object') stack.push([child, depth + 1]);
  }
}
