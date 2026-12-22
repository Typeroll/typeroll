// Site records: storage, permissions, limits and history (shared
// site-records.ts declares the types and validates the data).
//
// A record is stored with its data fields at the top level, so the store can
// filter on them, beside its optional `page_id` and its metadata in `_meta`:
//
//   records/{namespace}                      the namespace index: count, size and
//                                            last change per type
//   records/{namespace}/{type}/{id}          a record
//   records/{namespace}/{type}/{id}/revisions/{rev}
//                                            one revision per write: time, actor,
//                                            action and the previous value
//
// Each write replaces the index with a compare-and-swap and writes the
// record and its revision in the same transaction, so counts, limits and
// history never drift from the records. Nothing here is ever published.
//
// Records are never deleted one by one. Types with `supersede` keep their
// records and mark the replaced one with `superseded_by`; `append_only`
// types refuse every change after the add. Only a whole app namespace is
// deleted, 30 days after the app was uninstalled (app-types.ts).
//
// Each record also holds `_seq`, its place in the order records of its type
// were added (the index counts them), so a list can start with the newest
// records a page at a time without reading the whole type.

import { ignoreError } from '../runtime/error-log';
import {
  NOTEBOOK_NAMESPACE, NOTEBOOK_RECORD_TYPES, SITE_RECORD_DOCUMENT_ID, SITE_RECORD_ID_PATTERN, SITE_RECORD_LIMITS,
  emptyNotebookDocument, readMarkdownSection, replaceMarkdownSection, siteRecordChars, siteRecordPermits, siteRecordSchemaProperties, validateSiteRecordData, normalizeSiteRecordDates,
  paths,
  type SharePermission, type SiteRecordError, type SiteRecordTypeDefinition,
} from '@typeroll/shared';
import { getStore, type ConditionalEffect } from '../datastore';
import { runMaintenance } from '../runtime/background-tasks';
import { siteRecordTypes, type SiteRecordScope } from './registry';

/** Revisions kept per record; the oldest are pruned, as for Pages. */
export const RECORD_REVISION_CAP = 100;
const MAX_ATTEMPTS = 5;

export class SiteRecordWriteError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly errors?: SiteRecordError[]) {
    super(message);
  }
}

/**
 * Who is asking: their permission on the Site and how writes name them.
 * `sensitive` overrides whether the caller sees sensitive fields (an app's
 * grants decide that, not a Site role).
 */
export interface SiteRecordCaller { permission: SharePermission; actor: string; sensitive?: boolean }

/**
 * How a reader reads: a Site permission, or a permission with an explicit
 * answer to whether sensitive fields are shown (apps and their grants).
 */
export type SiteRecordAccess = SharePermission | { permission: SharePermission; sensitive: boolean };

const accessPermission = (access: SiteRecordAccess): SharePermission => typeof access === 'string' ? access : access.permission;
function seesSensitive(access: SiteRecordAccess, definition: SiteRecordTypeDefinition): boolean {
  return typeof access === 'string' ? siteRecordPermits(access, definition.permissions.sensitive_read ?? 'admin') : access.sensitive;
}
const callerAccess = (caller: SiteRecordCaller): SiteRecordAccess => caller.sensitive === undefined ? caller.permission : { permission: caller.permission, sensitive: caller.sensitive };

interface RecordMeta { created_at: string; created_by: string; updated_at: string; updated_by: string }
type StoredRecord = Record<string, unknown> & { page_id?: string; _seq?: number; _meta: RecordMeta };
interface TypeIndex { count: number; chars: number; updated_at: string; updated_by: string; /** The last `_seq` given to a record of the type. */ seq?: number }
interface NamespaceIndex { types: Record<string, TypeIndex> }

export interface SiteRecordView {
  id: string;
  namespace: string;
  type: string;
  page_id: string | null;
  data: Record<string, unknown>;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
  /** Sensitive fields left out of this view. */
  hidden_fields?: string[];
}

export interface SiteRecordRevision {
  id: string;
  created_at: string;
  created_by: string;
  action: 'add' | 'update' | 'supersede' | 'restore';
  /** The record before this write; null when the write added it. */
  previous: StoredRecord | null;
  restored_from?: string;
}

const now = () => new Date().toISOString();
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const stripId = <T extends Record<string, unknown>>(doc: T): Omit<T, 'id'> => { const { id: _id, ...rest } = doc; return rest; };

function invalid(errors: SiteRecordError[], what = 'The record'): SiteRecordWriteError {
  return new SiteRecordWriteError(`${what} was not saved: ${errors.map(error => `${error.path || 'record'} ${error.message}`).join('; ')}`, 400, 'record_invalid', errors);
}

/** Writes to the types of a disabled or uninstalled app are refused; reads go on. */
function requireWritable(definition: SiteRecordTypeDefinition): void {
  if (!definition.read_only) return;
  const name = definition.app?.name ?? definition.namespace;
  throw new SiteRecordWriteError(definition.read_only.reason === 'app_uninstalled'
    ? `${name} was uninstalled: its records can be read and exported until ${definition.read_only.delete_after?.slice(0, 10) ?? 'they are deleted'}, but not changed.`
    : `${name} is disabled: its records can be read but not changed until it is enabled again.`, 409, 'record_type_read_only');
}

function requirePermission(held: SharePermission, needed: SharePermission, what: string): void {
  if (!siteRecordPermits(held, needed)) {
    const role = needed === 'read' ? 'access to the Site' : needed === 'write' ? 'the Editor role or higher' : 'administrator rights on the Site';
    throw new SiteRecordWriteError(`${what} needs ${role}.`, 403, 'record_permission_denied');
  }
}

function dataOf(doc: Record<string, unknown>): Record<string, unknown> {
  const { id: _id, page_id: _page, _meta: _m, _seq: _s, ...data } = doc;
  return data;
}

function view(definition: SiteRecordTypeDefinition, doc: StoredRecord & { id: string }, access: SiteRecordAccess, mode: 'list' | 'read'): SiteRecordView {
  const data = dataOf(doc);
  const hidden: string[] = [];
  const sensitive = definition.sensitive ?? [];
  if (sensitive.length && (mode === 'list' || !seesSensitive(access, definition))) {
    for (const key of sensitive) if (key in data) { delete data[key]; hidden.push(key); }
  }
  const meta = doc._meta ?? {} as RecordMeta;
  return {
    id: doc.id, namespace: definition.namespace, type: definition.type, page_id: typeof doc.page_id === 'string' ? doc.page_id : null, data,
    created_at: meta.created_at ?? '', created_by: meta.created_by ?? '', updated_at: meta.updated_at ?? '', updated_by: meta.updated_by ?? '',
    ...(hidden.length ? { hidden_fields: hidden } : {}),
  };
}

/** A record's data with sensitive fields left out: for audit logs and lists. */
export function redactSensitive(definition: SiteRecordTypeDefinition, data: unknown): unknown {
  if (!isRecord(data) || !definition.sensitive?.length) return data;
  const out = { ...data };
  for (const key of definition.sensitive) if (key in out) out[key] = '[sensitive]';
  return out;
}

function checkPageId(definition: SiteRecordTypeDefinition, pageId: unknown, required: boolean): string | null {
  if (pageId === undefined || pageId === null || pageId === '') {
    if (required && definition.page_link === 'required') throw invalid([{ path: 'page_id', message: 'is required: name the Page this record concerns' }]);
    return null;
  }
  if (definition.page_link === 'none') throw invalid([{ path: 'page_id', message: `is not used by ${definition.label.toLowerCase()} records` }]);
  if (typeof pageId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(pageId)) throw invalid([{ path: 'page_id', message: 'must be a Page id' }]);
  return pageId;
}

const recordPath = (scope: SiteRecordScope, definition: SiteRecordTypeDefinition, id: string) => paths.siteRecord(scope.orgId, scope.siteId, definition.namespace, definition.type, id);
const revisionsPath = (scope: SiteRecordScope, definition: SiteRecordTypeDefinition, id: string) => paths.siteRecordRevisions(scope.orgId, scope.siteId, definition.namespace, definition.type, id);
const indexPath = (scope: SiteRecordScope, namespace: string) => paths.siteRecordNamespace(scope.orgId, scope.siteId, namespace);

function revisionEffect(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, id: string, revision: Omit<SiteRecordRevision, 'id'>): ConditionalEffect {
  const revId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return { path: `${revisionsPath(scope, definition, id)}/${revId}`, data: stripUndefined(revision), expected: null, replace: true };
}

function stripUndefined<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

async function pruneRevisions(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, id: string): Promise<void> {
  const store = getStore(), collection = revisionsPath(scope, definition, id);
  await runMaintenance(async () => {
    const all = await store.listDocs<SiteRecordRevision>(collection);
    if (all.length <= RECORD_REVISION_CAP) return;
    all.sort((a, b) => b.id.localeCompare(a.id));
    for (const revision of all.slice(RECORD_REVISION_CAP)) await store.deleteDoc(`${collection}/${revision.id}`).catch(ignoreError('store/pruneRevisions/deleteDoc'));
  });
}

/** An app's own records are its settings: the files it has Core write follow them. Never fails the write. */
async function settingsChanged(scope: SiteRecordScope, definition: SiteRecordTypeDefinition): Promise<void> {
  if (definition.namespace === NOTEBOOK_NAMESPACE) return;
  try { await (await import('../app-files/service')).appFilesSiteChanged(scope.orgId, scope.siteId, { installation: true }); }
  catch (error) { ignoreError('store/settingsChanged')(error); }
}

/**
 * Write records of one namespace in a transaction guarded by its index.
 * `plan` reads what it needs and returns the effects and the index change;
 * a concurrent write to the namespace makes it run again.
 */
async function transact<T>(scope: SiteRecordScope, namespace: string, plan: (index: NamespaceIndex) => Promise<{ effects: ConditionalEffect[]; index: NamespaceIndex; result: T }>): Promise<T> {
  const store = getStore();
  const path = indexPath(scope, namespace);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const current = await store.getDoc<NamespaceIndex>(path);
    const index: NamespaceIndex = current ? { types: { ...(stripId(current as unknown as Record<string, unknown>) as unknown as NamespaceIndex).types } } : { types: {} };
    const planned = await plan(index);
    if (await store.compareAndReplaceDoc(path, current as Record<string, unknown> | null, planned.index as unknown as Record<string, unknown>, planned.effects)) return planned.result;
  }
  throw new SiteRecordWriteError('Someone else changed these records at the same time. Read them again and retry.', 409, 'record_conflict');
}

function touchIndex(index: NamespaceIndex, type: string, delta: { count: number; chars: number; seq?: number }, actor: string, at: string): NamespaceIndex {
  const previous = index.types[type] ?? { count: 0, chars: 0, updated_at: at, updated_by: actor };
  const seq = delta.seq ?? previous.seq;
  return { types: { ...index.types, [type]: { count: Math.max(0, previous.count + delta.count), chars: Math.max(0, previous.chars + delta.chars), updated_at: at, updated_by: actor, ...(seq !== undefined ? { seq } : {}) } } };
}

function applyDefaults(definition: SiteRecordTypeDefinition, data: Record<string, unknown>, actor: string, at: string): Record<string, unknown> {
  const out = { ...data };
  for (const [key, field] of Object.entries(definition.schema.properties)) {
    if (out[key] !== undefined && out[key] !== null) continue;
    if (field.server_default === 'now') out[key] = at;
    else if (field.server_default === 'today') out[key] = at.slice(0, 10);
    else if (field.server_default === 'actor') out[key] = actor;
    else if (field.default !== undefined) out[key] = field.default;
  }
  return out;
}

/** Drop nulls: a null in a patch clears the field. */
function compact(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== null && value !== undefined));
}

async function checkSupersededBy(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, id: string, target: unknown): Promise<void> {
  if (target === undefined || target === null) return;
  if (typeof target !== 'string' || target === id) throw invalid([{ path: 'superseded_by', message: 'must be the id of another record of the same type' }]);
  if (!await getStore().getDoc(recordPath(scope, definition, target))) throw invalid([{ path: 'superseded_by', message: `names ${target}, which is not a ${definition.label.toLowerCase()} of this Site` }]);
}

// ── Reading ────────────────────────────────────────────────────────────────

export interface SiteRecordTypeSummary {
  namespace: string;
  type: string;
  label: string;
  description: string;
  shape: 'document' | 'entry';
  schema: Record<string, unknown>;
  headings?: string[];
  filterable: string[];
  sensitive: string[];
  page_link: SiteRecordTypeDefinition['page_link'];
  history: SiteRecordTypeDefinition['history'];
  supersede: boolean;
  permissions: { read: SharePermission; write: SharePermission; sensitive_read: SharePermission; restore: 'admin' };
  /** Whether the caller may add and change records of this type. */
  writable: boolean;
  limits: { max_chars: number; max_records: number };
  /** App types: other apps may read them with `site:records:shared:read`. */
  shareable?: boolean;
  /** App types: sensitive fields the app's build derivation may publish. */
  publishable?: string[];
  /** The app is disabled or uninstalled: the records are read-only (and deleted at `delete_after`). */
  read_only?: SiteRecordTypeDefinition['read_only'];
  /** App types: the app and its guidance for agents. */
  app?: SiteRecordTypeDefinition['app'];
  count: number;
  chars: number;
  updated_at: string | null;
  updated_by: string | null;
}

export async function readNamespaceIndex(scope: SiteRecordScope, namespace: string): Promise<NamespaceIndex> {
  const doc = await getStore().getDoc<NamespaceIndex>(indexPath(scope, namespace));
  return { types: doc?.types ?? {} };
}

/**
 * The record types the caller may read, with their counts and last changes.
 * `access` replaces `permission` per type (an app's grants reach some
 * namespaces and not others); null leaves the type out.
 */
export async function listSiteRecordTypes(scope: SiteRecordScope, permission: SharePermission, filter: { namespace?: string; access?: (definition: SiteRecordTypeDefinition, mode: 'read' | 'write') => { permission: SharePermission } | null } = {}): Promise<SiteRecordTypeSummary[]> {
  const held = (definition: SiteRecordTypeDefinition, mode: 'read' | 'write'): SharePermission | null => filter.access ? filter.access(definition, mode)?.permission ?? null : permission;
  const can = (definition: SiteRecordTypeDefinition, mode: 'read' | 'write') => {
    const level = held(definition, mode);
    return level !== null && siteRecordPermits(level, definition.permissions[mode]);
  };
  const definitions = (await siteRecordTypes(scope)).filter(definition => (!filter.namespace || definition.namespace === filter.namespace) && can(definition, 'read'));
  const indexes = new Map<string, NamespaceIndex>();
  for (const namespace of new Set(definitions.map(definition => definition.namespace))) indexes.set(namespace, await readNamespaceIndex(scope, namespace));
  return definitions.map(definition => {
    const stats = indexes.get(definition.namespace)?.types[definition.type];
    return {
      namespace: definition.namespace, type: definition.type, label: definition.label, description: definition.description, shape: definition.shape,
      schema: { ...definition.schema, properties: siteRecordSchemaProperties(definition) },
      ...(definition.headings ? { headings: definition.headings } : {}),
      filterable: definition.filterable ?? [], sensitive: definition.sensitive ?? [], page_link: definition.page_link, history: definition.history, supersede: !!definition.supersede,
      permissions: { read: definition.permissions.read, write: definition.permissions.write, sensitive_read: definition.permissions.sensitive_read ?? 'admin', restore: 'admin' },
      writable: !definition.read_only && can(definition, 'write'),
      limits: { max_chars: definition.max_chars, max_records: definition.max_records },
      ...(definition.shareable ? { shareable: true } : {}),
      ...(definition.publishable?.length ? { publishable: definition.publishable } : {}),
      ...(definition.read_only ? { read_only: definition.read_only } : {}),
      ...(definition.app ? { app: definition.app } : {}),
      count: stats?.count ?? 0, chars: stats?.chars ?? 0, updated_at: stats?.updated_at ?? null, updated_by: stats?.updated_by ?? null,
    };
  });
}

export interface ListRecordsOptions {
  /** Equality filters on the type's filterable fields. */
  filters?: Record<string, string | number | boolean>;
  page_id?: string;
  /** Superseded records are left out unless asked for. */
  include_superseded?: boolean;
  cursor?: string;
  limit?: number;
  /** `oldest` first (by id, the default) or `newest` first (the order they were added). */
  order?: 'oldest' | 'newest';
}

/** Seqs read per round of a newest-first list: an `in` filter the SQL store answers itself. */
const SEQ_WINDOW = 30;
/** Rounds per newest-first page; a filter that matches little answers fewer records and a cursor. */
const SEQ_ROUNDS = 40;

/** One page of records, oldest first unless `order` is `newest`; `next_cursor` continues it. */
export async function listSiteRecords(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, access: SiteRecordAccess, options: ListRecordsOptions = {}): Promise<{ records: SiteRecordView[]; next_cursor: string | null; total: number }> {
  const permission = accessPermission(access);
  requirePermission(permission, definition.permissions.read, `Reading ${definition.label.toLowerCase()} records`);
  const filterable = new Set(definition.filterable ?? []);
  const storeFilters = Object.entries(options.filters ?? {}).map(([field, value]) => {
    if (!filterable.has(field)) throw invalid([{ path: `filter.${field}`, message: `is not a filterable field of ${definition.label.toLowerCase()} records (filterable: ${[...filterable].join(', ') || 'none'})` }], 'The list');
    return { field, op: '==' as const, value };
  });
  if (options.page_id !== undefined) {
    if (definition.page_link === 'none') throw invalid([{ path: 'page_id', message: `is not used by ${definition.label.toLowerCase()} records` }], 'The list');
    storeFilters.push({ field: 'page_id', op: '==' as const, value: options.page_id });
  }
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 50), 1), 200);
  const collection = paths.siteRecords(scope.orgId, scope.siteId, definition.namespace, definition.type);
  if (options.order === 'newest') return listNewestFirst(scope, definition, access, collection, storeFilters, limit, options);
  if (options.order !== undefined && options.order !== 'oldest') throw invalid([{ path: 'order', message: 'must be oldest or newest' }], 'The list');
  const records: SiteRecordView[] = [];
  let cursor = options.cursor ?? '';
  let exhausted = false;
  for (let round = 0; round < 10 && records.length < limit && !exhausted; round++) {
    const batch = await getStore().listDocs<StoredRecord>(collection, { filters: storeFilters, limit: limit + 1, startAfterId: cursor });
    exhausted = batch.length <= limit;
    for (const doc of batch.slice(0, limit)) {
      cursor = doc.id;
      if (definition.supersede && !options.include_superseded && doc.superseded_by) continue;
      records.push(view(definition, doc, access, 'list'));
      if (records.length >= limit) break;
    }
  }
  const total = (await readNamespaceIndex(scope, definition.namespace)).types[definition.type]?.count ?? 0;
  return { records, next_cursor: exhausted && records.length < limit ? null : cursor || null, total };
}

/**
 * Newest first: records are read by their `_seq`, a window at a time from
 * the last one added downwards. The cursor is the seq to continue below.
 */
async function listNewestFirst(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, access: SiteRecordAccess, collection: string, filters: Array<{ field: string; op: '=='; value: unknown }>, limit: number, options: ListRecordsOptions): Promise<{ records: SiteRecordView[]; next_cursor: string | null; total: number }> {
  const stats = (await readNamespaceIndex(scope, definition.namespace)).types[definition.type];
  let below = (stats?.seq ?? 0) + 1;
  if (options.cursor !== undefined) {
    if (!/^\d{1,9}$/.test(options.cursor)) throw invalid([{ path: 'cursor', message: 'is not a cursor of a newest-first list' }], 'The list');
    below = Math.min(below, Number(options.cursor));
  }
  const records: SiteRecordView[] = [];
  for (let round = 0; round < SEQ_ROUNDS && below > 1 && records.length < limit; round++) {
    const window = Array.from({ length: Math.min(SEQ_WINDOW, below - 1) }, (_, index) => below - 1 - index);
    const batch = await getStore().listDocs<StoredRecord>(collection, { filters: [...filters, { field: '_seq', op: 'in' as const, value: window }] });
    batch.sort((a, b) => (b._seq ?? 0) - (a._seq ?? 0));
    for (const doc of batch) {
      if (records.length >= limit) break;
      below = doc._seq ?? below;
      if (definition.supersede && !options.include_superseded && doc.superseded_by) continue;
      records.push(view(definition, doc, access, 'list'));
    }
    // A window used up continues below it; a full page continues below its last record.
    if (records.length < limit) below = window.at(-1)!;
  }
  return { records, next_cursor: below > 1 ? String(below) : null, total: stats?.count ?? 0 };
}

export async function readSiteRecord(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, access: SiteRecordAccess, id: string): Promise<SiteRecordView | null> {
  requirePermission(accessPermission(access), definition.permissions.read, `Reading ${definition.label.toLowerCase()} records`);
  if (!SITE_RECORD_ID_PATTERN.test(id)) return null;
  const doc = await getStore().getDoc<StoredRecord>(recordPath(scope, definition, id));
  return doc ? view(definition, doc, access, 'read') : null;
}

// ── Writing ────────────────────────────────────────────────────────────────

export interface AddRecordInput {
  id?: string;
  data: unknown;
  page_id?: unknown;
  /** For types with `supersede`: the record this one replaces. */
  supersedes?: string;
}

export async function addSiteRecord(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, caller: SiteRecordCaller, input: AddRecordInput): Promise<SiteRecordView> {
  requirePermission(caller.permission, definition.permissions.write, `Adding ${definition.label.toLowerCase()} records`);
  requireWritable(definition);
  if (!isRecord(input.data)) throw invalid([{ path: 'data', message: 'must be an object of the type\'s fields' }]);
  const id = definition.shape === 'document' ? SITE_RECORD_DOCUMENT_ID : input.id ?? newId();
  if (definition.shape === 'document' && input.id !== undefined && input.id !== SITE_RECORD_DOCUMENT_ID) throw invalid([{ path: 'id', message: `a document's id is "${SITE_RECORD_DOCUMENT_ID}"` }]);
  if (!SITE_RECORD_ID_PATTERN.test(id)) throw invalid([{ path: 'id', message: 'must be lowercase letters, digits, - and _, starting with a letter or digit, at most 64 characters' }]);
  if (input.supersedes !== undefined && !definition.supersede) throw invalid([{ path: 'supersedes', message: `${definition.label.toLowerCase()} records are not superseded` }]);
  if ((input.data as Record<string, unknown>).superseded_by !== undefined && (input.data as Record<string, unknown>).superseded_by !== null) throw invalid([{ path: 'superseded_by', message: 'is set on the record that is replaced, not on a new one' }]);
  const pageId = checkPageId(definition, input.page_id, true);
  const at = now();
  const provided = normalizeSiteRecordDates(definition, compact(input.data as Record<string, unknown>));
  const errors = validateSiteRecordData(definition, provided);
  if (errors.length) throw invalid(errors);
  const data = applyDefaults(definition, provided, caller.actor, at);
  const chars = siteRecordChars(data);
  const stored: StoredRecord = { ...data, ...(pageId ? { page_id: pageId } : {}), _meta: { created_at: at, created_by: caller.actor, updated_at: at, updated_by: caller.actor } };

  const result = await transact(scope, definition.namespace, async index => {
    const store = getStore();
    const stats = index.types[definition.type];
    if ((stats?.count ?? 0) >= definition.max_records) {
      throw new SiteRecordWriteError(definition.shape === 'document'
        ? `The ${definition.label.toLowerCase()} already exists; change it instead.`
        : `This Site has ${definition.max_records} ${definition.label.toLowerCase()} records, the most it can hold.`, 409, definition.shape === 'document' ? 'record_exists' : 'record_limit');
    }
    if (definition.namespace !== NOTEBOOK_NAMESPACE) {
      const total = Object.values(index.types).reduce((sum, item) => sum + item.count, 0);
      if (total >= SITE_RECORD_LIMITS.max_namespace_records) throw new SiteRecordWriteError(`The namespace ${definition.namespace} holds ${SITE_RECORD_LIMITS.max_namespace_records} records, the most a Site can hold.`, 409, 'record_limit');
    }
    if (await store.getDoc(recordPath(scope, definition, id))) throw new SiteRecordWriteError(`A ${definition.label.toLowerCase()} with the id ${id} exists already.`, 409, 'record_exists');
    const seq = (stats?.seq ?? stats?.count ?? 0) + 1;
    const effects: ConditionalEffect[] = [
      { path: recordPath(scope, definition, id), data: { ...stored, _seq: seq }, expected: null, replace: true },
      revisionEffect(scope, definition, id, { created_at: at, created_by: caller.actor, action: 'add', previous: null }),
    ];
    if (input.supersedes !== undefined) {
      const replaced = await store.getDoc<StoredRecord>(recordPath(scope, definition, input.supersedes));
      if (!replaced || input.supersedes === id) throw invalid([{ path: 'supersedes', message: `names ${input.supersedes}, which is not a ${definition.label.toLowerCase()} of this Site` }]);
      if (replaced.superseded_by) throw new SiteRecordWriteError(`${input.supersedes} is already superseded by ${String(replaced.superseded_by)}.`, 409, 'record_superseded');
      const previous = stripId(replaced as unknown as Record<string, unknown>) as StoredRecord;
      effects.push(
        { path: recordPath(scope, definition, input.supersedes), data: { ...previous, superseded_by: id, _meta: { ...previous._meta, updated_at: at, updated_by: caller.actor } }, expected: replaced, replace: true },
        revisionEffect(scope, definition, input.supersedes, { created_at: at, created_by: caller.actor, action: 'supersede', previous }),
      );
    }
    return { effects, index: touchIndex(index, definition.type, { count: 1, chars, seq }, caller.actor, at), result: { ...stored, id } };
  });
  await settingsChanged(scope, definition);
  return view(definition, result as StoredRecord & { id: string }, callerAccess(caller), 'read');
}

export interface UpdateRecordInput {
  /** Fields to change; a null clears a field. Other fields are kept. */
  data?: unknown;
  page_id?: unknown;
  /** The record's updated_at as read; a later write in between is refused. */
  expected_updated_at?: string;
}

async function replaceRecord(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, caller: SiteRecordCaller, id: string, next: (current: StoredRecord) => { stored: StoredRecord; action: SiteRecordRevision['action']; restored_from?: string }, expectedUpdatedAt?: string): Promise<SiteRecordView> {
  const store = getStore();
  const result = await transact(scope, definition.namespace, async index => {
    const current = await store.getDoc<StoredRecord>(recordPath(scope, definition, id));
    if (!current) throw new SiteRecordWriteError(`No ${definition.label.toLowerCase()} ${id} on this Site.`, 404, 'record_not_found');
    if (expectedUpdatedAt !== undefined && current._meta?.updated_at !== expectedUpdatedAt) {
      throw new SiteRecordWriteError(`The ${definition.label.toLowerCase()} was changed at ${current._meta?.updated_at ?? 'an unknown time'}, after you read it. Read it again and reapply your change.`, 409, 'record_changed');
    }
    const previous = stripId(current as unknown as Record<string, unknown>) as StoredRecord;
    const planned = next(previous);
    const at = now();
    planned.stored._meta = { ...previous._meta, updated_at: at, updated_by: caller.actor };
    if (typeof previous._seq === 'number') planned.stored._seq = previous._seq;
    else delete planned.stored._seq;
    const delta = siteRecordChars(dataOf(planned.stored)) - siteRecordChars(dataOf(previous));
    return {
      effects: [
        { path: recordPath(scope, definition, id), data: planned.stored, expected: current, replace: true },
        revisionEffect(scope, definition, id, { created_at: at, created_by: caller.actor, action: planned.action, previous, ...(planned.restored_from ? { restored_from: planned.restored_from } : {}) }),
      ],
      index: touchIndex(index, definition.type, { count: 0, chars: delta }, caller.actor, at),
      result: { ...planned.stored, id },
    };
  });
  await pruneRevisions(scope, definition, id);
  await settingsChanged(scope, definition);
  return view(definition, result as StoredRecord & { id: string }, callerAccess(caller), 'read');
}

export async function updateSiteRecord(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, caller: SiteRecordCaller, id: string, input: UpdateRecordInput): Promise<SiteRecordView> {
  requirePermission(caller.permission, definition.permissions.write, `Changing ${definition.label.toLowerCase()} records`);
  requireWritable(definition);
  if (definition.history === 'append_only') throw new SiteRecordWriteError(`${definition.label} records are append-only: add a new one instead.`, 409, 'record_append_only');
  if (input.data !== undefined && !isRecord(input.data)) throw invalid([{ path: 'data', message: 'must be an object of the fields to change' }]);
  const patch = normalizeSiteRecordDates(definition, (input.data ?? {}) as Record<string, unknown>);
  if (Object.hasOwn(patch, 'superseded_by')) await checkSupersededBy(scope, definition, id, patch.superseded_by);
  const pageChange = input.page_id !== undefined;
  const pageId = pageChange ? checkPageId(definition, input.page_id, true) : undefined;
  // Validated before the transaction, so a refusal names every problem at once.
  const prepare = (current: StoredRecord) => {
    const data = compact({ ...dataOf(current), ...patch });
    for (const [key, field] of Object.entries(definition.schema.properties)) if (field.readOnly && patch[key] !== undefined) throw invalid([{ path: key, message: 'is set by the server' }]);
    const errors = validateSiteRecordData(definition, data, { allowReadOnly: true });
    if (errors.length) throw invalid(errors);
    const link = pageChange ? pageId : (typeof current.page_id === 'string' ? current.page_id : null);
    return { stored: { ...data, ...(link ? { page_id: link } : {}), _meta: current._meta } as StoredRecord, action: 'update' as const };
  };
  return replaceRecord(scope, definition, caller, id, prepare, input.expected_updated_at);
}

// ── Documents ──────────────────────────────────────────────────────────────

export interface DocumentView extends Omit<SiteRecordView, 'data'> {
  kind: string;
  headings: string[];
  markdown: string;
  /** False when nothing was written yet: the markdown is the empty template. */
  exists: boolean;
  /** With `section`: that section's content. */
  section?: { heading: string; content: string };
}

/** A document, or its empty template; with `section`, also that section's content. */
export async function readSiteDocument(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, access: SiteRecordAccess, section?: string): Promise<DocumentView> {
  if (definition.shape !== 'document') throw invalid([{ path: 'type', message: `${definition.type} is not a document` }], 'The request');
  const record = await readSiteRecord(scope, definition, access, SITE_RECORD_DOCUMENT_ID);
  const markdown = typeof record?.data.markdown === 'string' ? record.data.markdown : emptyNotebookDocument(definition);
  const out: DocumentView = {
    id: SITE_RECORD_DOCUMENT_ID, namespace: definition.namespace, type: definition.type, kind: definition.type, page_id: null,
    created_at: record?.created_at ?? '', created_by: record?.created_by ?? '', updated_at: record?.updated_at ?? '', updated_by: record?.updated_by ?? '',
    headings: definition.headings ?? [], markdown, exists: !!record,
  };
  if (section !== undefined) {
    const content = readMarkdownSection(markdown, section);
    if (content === null) throw invalid([{ path: 'section', message: `must be one of ${(definition.headings ?? []).map(h => `"${h}"`).join(', ')}` }], 'The request');
    out.section = { heading: definition.headings!.find(h => h.toLowerCase() === section.trim().toLowerCase())!, content };
  }
  return out;
}

/** Replace a whole document (`markdown`) or one section of it (`section` and `content`), creating it on its first write. */
export async function writeSiteDocument(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, caller: SiteRecordCaller, input: { markdown?: unknown; section?: unknown; content?: unknown; expected_updated_at?: string }): Promise<DocumentView> {
  if (definition.shape !== 'document') throw invalid([{ path: 'type', message: `${definition.type} is not a document` }], 'The request');
  requirePermission(caller.permission, definition.permissions.write, `Changing the ${definition.label.toLowerCase()}`);
  requireWritable(definition);
  const whole = input.markdown !== undefined;
  if (whole === (input.section !== undefined)) throw invalid([{ path: '', message: 'send either markdown (the whole document) or section and content' }], 'The document');
  if (whole && typeof input.markdown !== 'string') throw invalid([{ path: 'markdown', message: 'must be a string' }], 'The document');
  if (!whole && (typeof input.section !== 'string' || typeof input.content !== 'string')) throw invalid([{ path: 'content', message: 'section and content must be strings' }], 'The document');
  const compose = (currentMarkdown: string): string => {
    if (whole) return input.markdown as string;
    const replaced = replaceMarkdownSection(definition, currentMarkdown, input.section as string, input.content as string);
    if ('error' in replaced) throw invalid([replaced.error], 'The document');
    return replaced.markdown;
  };
  const existing = await getStore().getDoc<StoredRecord>(recordPath(scope, definition, SITE_RECORD_DOCUMENT_ID));
  if (!existing) {
    if (input.expected_updated_at) throw new SiteRecordWriteError(`The ${definition.label.toLowerCase()} does not exist yet; leave out expected_updated_at.`, 409, 'record_changed');
    try {
      await addSiteRecord(scope, definition, caller, { data: { markdown: compose(emptyNotebookDocument(definition)) } });
    } catch (error) {
      // Created by someone else in between: apply the change to theirs.
      if (!(error instanceof SiteRecordWriteError && error.code === 'record_exists')) throw error;
      return writeSiteDocument(scope, definition, caller, input);
    }
  } else {
    await replaceRecord(scope, definition, caller, SITE_RECORD_DOCUMENT_ID, current => {
      const markdown = compose(typeof current.markdown === 'string' ? current.markdown : emptyNotebookDocument(definition));
      const errors = validateSiteRecordData(definition, { markdown });
      if (errors.length) throw invalid(errors, 'The document');
      return { stored: { markdown, _meta: current._meta } as StoredRecord, action: 'update' };
    }, input.expected_updated_at);
  }
  return readSiteDocument(scope, definition, callerAccess(caller));
}

// ── History ────────────────────────────────────────────────────────────────

function revisionView(definition: SiteRecordTypeDefinition, revision: SiteRecordRevision, access: SiteRecordAccess, full: boolean) {
  const previous = revision.previous ? view(definition, { ...revision.previous, id: '' } as StoredRecord & { id: string }, access, full ? 'read' : 'list') : null;
  return {
    id: revision.id, created_at: revision.created_at, created_by: revision.created_by, action: revision.action,
    ...(revision.restored_from ? { restored_from: revision.restored_from } : {}),
    ...(full
      ? { previous: previous ? { page_id: previous.page_id, data: previous.data, updated_at: previous.updated_at, updated_by: previous.updated_by, ...(previous.hidden_fields ? { hidden_fields: previous.hidden_fields } : {}) } : null }
      : { previous_updated_at: previous?.updated_at ?? null, previous_chars: previous ? siteRecordChars(previous.data) : 0 }),
  };
}

/** A record's revisions, newest first: each holds the value before that write. */
export async function listSiteRecordRevisions(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, access: SiteRecordAccess, id: string, limit = 50) {
  requirePermission(accessPermission(access), definition.permissions.read, `Reading ${definition.label.toLowerCase()} history`);
  if (!SITE_RECORD_ID_PATTERN.test(id)) return null;
  const store = getStore();
  const current = await store.getDoc(recordPath(scope, definition, id));
  if (!current) return null;
  const all = await store.listDocs<SiteRecordRevision>(revisionsPath(scope, definition, id));
  all.sort((a, b) => b.id.localeCompare(a.id));
  return { revisions: all.slice(0, Math.min(Math.max(limit, 1), RECORD_REVISION_CAP)).map(revision => revisionView(definition, revision, access, false)), total: all.length };
}

export async function readSiteRecordRevision(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, access: SiteRecordAccess, id: string, revId: string) {
  requirePermission(accessPermission(access), definition.permissions.read, `Reading ${definition.label.toLowerCase()} history`);
  if (!SITE_RECORD_ID_PATTERN.test(id) || !/^[0-9a-z-]{1,64}$/.test(revId)) return null;
  const revision = await getStore().getDoc<SiteRecordRevision>(`${revisionsPath(scope, definition, id)}/${revId}`);
  return revision ? revisionView(definition, revision, access, true) : null;
}

/**
 * Put a record back to the value it had before revision `revId`. The restore
 * is itself a write with a revision, so it can be undone. A revision that
 * added the record has no previous value and cannot be restored: records are
 * never deleted. Site administrators only.
 */
export async function restoreSiteRecordRevision(scope: SiteRecordScope, definition: SiteRecordTypeDefinition, caller: SiteRecordCaller, id: string, revId: string): Promise<SiteRecordView> {
  requirePermission(caller.permission, 'admin', 'Restoring a revision');
  requirePermission(caller.permission, definition.permissions.write, 'Restoring a revision');
  requireWritable(definition);
  if (definition.history === 'append_only') throw new SiteRecordWriteError(`${definition.label} records are append-only and are not restored.`, 409, 'record_append_only');
  if (!/^[0-9a-z-]{1,64}$/.test(revId)) throw new SiteRecordWriteError('Revision not found', 404, 'revision_not_found');
  const revision = await getStore().getDoc<SiteRecordRevision>(`${revisionsPath(scope, definition, id)}/${revId}`);
  if (!revision) throw new SiteRecordWriteError('Revision not found', 404, 'revision_not_found');
  if (!revision.previous) throw new SiteRecordWriteError('This revision added the record; there is no earlier value to restore. Records are never deleted.', 409, 'revision_without_previous');
  const target = revision.previous;
  if (definition.supersede && typeof target.superseded_by === 'string') await checkSupersededBy(scope, definition, id, target.superseded_by);
  return replaceRecord(scope, definition, caller, id, current => ({ stored: { ...stripId(target as Record<string, unknown>), _meta: current._meta } as StoredRecord, action: 'restore', restored_from: revId }));
}

// ── Notebook summary, export and copies ────────────────────────────────────

/**
 * Every stored record of the Site, by namespace and type: for the content
 * export. Reading the types first deletes the records of apps uninstalled
 * more than 30 days ago, so the export holds an uninstalled app's records
 * exactly until then.
 */
export async function allSiteRecords(scope: SiteRecordScope): Promise<Array<{ path: string; data: Record<string, unknown> }>> {
  await siteRecordTypes(scope);
  const store = getStore();
  const out: Array<{ path: string; data: Record<string, unknown> }> = [];
  const namespaces = await store.listDocs<NamespaceIndex>(`${paths.site(scope.orgId, scope.siteId)}/records`);
  for (const namespace of namespaces) {
    for (const type of Object.keys(namespace.types ?? {}).sort()) {
      const collection = paths.siteRecords(scope.orgId, scope.siteId, namespace.id, type);
      let cursor = '';
      for (;;) {
        const page = await store.listDocs<StoredRecord>(collection, { limit: 500, startAfterId: cursor });
        for (const doc of page) out.push({ path: `${collection}/${doc.id}`, data: stripId(doc as unknown as Record<string, unknown>) });
        if (page.length < 500) break;
        cursor = page[page.length - 1]!.id;
      }
    }
  }
  return out;
}

/**
 * What a new Site copies from the Site it starts from: the notebook's
 * documents and its active rules (`superseded_by` unset). Decisions, the
 * log, questions, sources and Page notes stay with the source.
 */
export async function notebookCopy(scope: SiteRecordScope): Promise<NotebookCopy> {
  const store = getStore();
  const documents: NotebookCopy['documents'] = [];
  for (const definition of NOTEBOOK_RECORD_TYPES.filter(item => item.shape === 'document')) {
    const doc = await store.getDoc<StoredRecord>(recordPath(scope, definition, SITE_RECORD_DOCUMENT_ID));
    if (typeof doc?.markdown === 'string') documents.push({ kind: definition.type, markdown: doc.markdown });
  }
  const rules: NotebookCopy['rules'] = [];
  const ruleType = NOTEBOOK_RECORD_TYPES.find(item => item.type === 'rule')!;
  let cursor = '';
  for (;;) {
    const page = await store.listDocs<StoredRecord>(paths.siteRecords(scope.orgId, scope.siteId, NOTEBOOK_NAMESPACE, ruleType.type), { limit: 500, startAfterId: cursor });
    for (const doc of page) if (!doc.superseded_by) rules.push(dataOf(doc));
    if (page.length < 500) break;
    cursor = page[page.length - 1]!.id;
  }
  return { documents, rules };
}

export interface NotebookCopy {
  documents: Array<{ kind: string; markdown: string }>;
  rules: Array<Record<string, unknown>>;
}

/** Write a copied notebook into a new Site, as the creator. */
export async function applyNotebookCopy(scope: SiteRecordScope, copy: NotebookCopy, actor: string): Promise<void> {
  const caller: SiteRecordCaller = { permission: 'admin', actor };
  for (const document of copy.documents) {
    const definition = NOTEBOOK_RECORD_TYPES.find(item => item.type === document.kind && item.shape === 'document');
    if (definition) await writeSiteDocument(scope, definition, caller, { markdown: document.markdown });
  }
  const ruleType = NOTEBOOK_RECORD_TYPES.find(item => item.type === 'rule')!;
  for (const rule of copy.rules) {
    const { superseded_by: _s, ...data } = rule;
    await addSiteRecord(scope, ruleType, caller, { data });
  }
}

// ── App namespaces ─────────────────────────────────────────────────────────

/**
 * The records of an app's types that its build derivation declared it reads,
 * by type: every record not superseded, oldest first, without the sensitive
 * fields the type does not list as `publishable`. Never the notebook.
 */
export async function derivationRecords(scope: SiteRecordScope, definitions: readonly SiteRecordTypeDefinition[]): Promise<Record<string, Array<{ id: string; page_id: string | null; data: Record<string, unknown>; updated_at: string }>>> {
  const store = getStore();
  const out: Record<string, Array<{ id: string; page_id: string | null; data: Record<string, unknown>; updated_at: string }>> = {};
  for (const definition of definitions) {
    if (definition.namespace === NOTEBOOK_NAMESPACE) continue;
    const withheld = (definition.sensitive ?? []).filter(field => !(definition.publishable ?? []).includes(field));
    const records: typeof out[string] = [];
    let cursor = '';
    for (;;) {
      const page = await store.listDocs<StoredRecord>(paths.siteRecords(scope.orgId, scope.siteId, definition.namespace, definition.type), { limit: 500, startAfterId: cursor });
      for (const doc of page) {
        if (definition.supersede && doc.superseded_by) continue;
        const data = dataOf(doc);
        for (const field of withheld) delete data[field];
        records.push({ id: doc.id, page_id: typeof doc.page_id === 'string' ? doc.page_id : null, data, updated_at: doc._meta?.updated_at ?? '' });
      }
      if (page.length < 500) break;
      cursor = page[page.length - 1]!.id;
    }
    out[definition.type] = records;
  }
  return out;
}

/** Delete every record of a namespace, with its revisions and its index. Only for an uninstalled app's namespace. */
export async function deleteSiteRecordNamespace(scope: SiteRecordScope, namespace: string): Promise<number> {
  if (namespace === NOTEBOOK_NAMESPACE) throw new Error('The notebook is never deleted');
  const store = getStore();
  const index = await readNamespaceIndex(scope, namespace);
  let deleted = 0;
  for (const type of Object.keys(index.types)) {
    const collection = paths.siteRecords(scope.orgId, scope.siteId, namespace, type);
    for (;;) {
      const page = await store.listDocs<StoredRecord>(collection, { limit: 500 });
      if (!page.length) break;
      for (const doc of page) {
        const revisions = `${collection}/${doc.id}/revisions`;
        for (const revision of await store.listDocs(revisions)) await store.deleteDoc(`${revisions}/${revision.id}`);
        await store.deleteDoc(`${collection}/${doc.id}`);
        deleted += 1;
      }
    }
  }
  await store.deleteDoc(indexPath(scope, namespace));
  return deleted;
}
