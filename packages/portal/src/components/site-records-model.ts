// The record list and record form, driven by a record type's declaration
// (shared site-records.ts): which fields a form shows and with which
// control, how a list names and summarises a record, and how form values
// become the data a write sends. Nothing here knows the notebook's kinds,
// so the types apps declare in their manifests get the same list and form
// without UI code of their own. The notebook's own copy is at the end.

import {
  contentTypeFieldFor, NOTEBOOK_NAMESPACE, siteRecordPermits, siteRecordSchemaProperties, validateSiteRecordData,
  type SharePermission, type SiteRecordError, type SiteRecordFieldSchema, type SiteRecordTypeDefinition,
} from '@typeroll/shared';

/** A record type as the person looking at it may use it. */
export interface RecordTypeView {
  definition: SiteRecordTypeDefinition;
  /** Adds and changes records. */
  writable: boolean;
  /** Sees sensitive fields when reading one record (never in lists). */
  sensitive_readable: boolean;
  /** Restores revisions: Site administrators. */
  restorable: boolean;
  /** The Site's content types, when a field of the type names one or a field of one. */
  contentTypes?: ContentTypeOption[];
}

export interface ContentTypeOption { id: string; label: string; fields: Array<{ name: string; label: string }> }
/** Whether the form of a type needs the Site's content types. */
export const namesContentTypes = (definition: SiteRecordTypeDefinition): boolean => Object.values(definition.schema.properties).some(field => field.format === 'content_type' || field.format === 'content_field');

/**
 * What a `content_type` or `content_field` select offers: the Site's own
 * names. A stored one the Site no longer has is kept in the list and says so.
 */
export function contentChoices(definition: SiteRecordTypeDefinition, contentTypes: readonly ContentTypeOption[], name: string, values: Readonly<Record<string, unknown>>): { options: Array<{ value: string; label: string }>; hint: string | null } {
  const schema = definition.schema.properties[name]!, stored = typeof values[name] === 'string' ? values[name] as string : '';
  const keep = (options: Array<{ value: string; label: string }>, missing: string) => stored && !options.some(option => option.value === stored) ? [...options, { value: stored, label: `${stored} (${missing})` }] : options;
  if (schema.format === 'content_type') return { options: keep(contentTypes.map(type => ({ value: type.id, label: type.label })), 'not on this site'), hint: null };
  const from = contentTypeFieldFor(definition.schema, schema), type = contentTypes.find(entry => entry.id === values[from ?? '']);
  if (!type) return { options: keep([], 'content type not chosen'), hint: from ? `Choose ${fieldLabel(from, definition.schema.properties[from])} first.` : null };
  return { options: keep(type.fields.map(field => ({ value: field.name, label: field.label === field.name ? field.name : `${field.label} (${field.name})` })), `not a field of ${type.label}`), hint: null };
}

export function recordTypeView(definition: SiteRecordTypeDefinition, permission: SharePermission): RecordTypeView {
  return {
    definition,
    // A disabled or uninstalled app's records are read-only for everyone.
    writable: !definition.read_only && siteRecordPermits(permission, definition.permissions.write),
    sensitive_readable: siteRecordPermits(permission, definition.permissions.sensitive_read ?? 'admin'),
    restorable: !definition.read_only && permission === 'admin' && siteRecordPermits(permission, definition.permissions.write) && definition.history !== 'append_only',
  };
}

/** A record as the session routes answer it. */
export interface RecordItem {
  id: string;
  page_id: string | null;
  data: Record<string, unknown>;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
  hidden_fields?: string[];
}

export interface PageOption { id: string; title: string; path?: string }

export const recordsApi = (siteId: string, definition: Pick<SiteRecordTypeDefinition, 'namespace' | 'type'>, ...rest: string[]) =>
  [`/api/sites/${encodeURIComponent(siteId)}/records/${encodeURIComponent(definition.namespace)}/${encodeURIComponent(definition.type)}`, ...rest.map(encodeURIComponent)].join('/');

// ── Labels and values ──────────────────────────────────────────────────────

const ACRONYMS: Record<string, string> = { id: 'ID', url: 'URL', uri: 'URI', seo: 'SEO', api: 'API' };

/** A field's label: its schema title, or its name in words ("approved_by" is "Approved by"). */
export function fieldLabel(name: string, schema?: Pick<SiteRecordFieldSchema, 'title'>): string {
  if (schema?.title?.trim()) return schema.title.trim();
  const words = name.split('_').filter(Boolean).map(word => ACRONYMS[word] ?? word);
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** An enum value in words: "answered" is "Answered". */
export function enumLabel(value: string): string {
  const text = value.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A date or time for people, in their locale; other values unchanged. */
export function formatWhen(value: string, locale?: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date);
  }
  const time = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(time)) return value;
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(time));
}

/** A field value as one line of text. */
export function displayValue(schema: SiteRecordFieldSchema | undefined, value: unknown, locale?: string): string {
  if (value === undefined || value === null || value === '') return '';
  if (schema?.enum && typeof value === 'string') return enumLabel(value);
  if (typeof value === 'string') return schema?.format === 'date' || schema?.format === 'date-time' ? formatWhen(value, locale) : value;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(item => displayValue(schema?.items, item, locale)).filter(Boolean).join(', ');
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).map(([key, item]) => displayValue(schema?.properties?.[key], item, locale)).filter(Boolean).join(' · ');
  }
  return String(value);
}

/** Every field of the type, with those the type adds itself (`superseded_by`). */
export function typeFields(definition: SiteRecordTypeDefinition): Record<string, SiteRecordFieldSchema> {
  return siteRecordSchemaProperties(definition);
}

export interface RecordSummary {
  title: string;
  /** Short facts for the list: the filterable fields and the first date. */
  facts: Array<{ field: string; label: string; value: string }>;
  superseded: boolean;
}

/**
 * How a list shows a record: its title field (or the first text field) and
 * the filterable fields and first date as facts. Sensitive fields never
 * appear in a list, even when the record holds them.
 */
export function recordSummary(definition: SiteRecordTypeDefinition, record: Pick<RecordItem, 'data'>, locale?: string): RecordSummary {
  const fields = typeFields(definition);
  const sensitive = new Set(definition.sensitive ?? []);
  const titleField = definition.title_field && !sensitive.has(definition.title_field) ? definition.title_field
    : Object.keys(fields).find(name => !sensitive.has(name) && fields[name]!.type === 'string' && !fields[name]!.enum && typeof record.data[name] === 'string');
  const title = titleField ? displayValue(fields[titleField], record.data[titleField], locale) : '';
  const factFields = [
    ...(definition.filterable ?? []),
    Object.keys(fields).find(name => fields[name]!.format === 'date' || fields[name]!.format === 'date-time'),
  ].filter((name, index, all): name is string => !!name && name !== titleField && !sensitive.has(name) && all.indexOf(name) === index);
  const facts = factFields
    .map(field => ({ field, label: fieldLabel(field, fields[field]), value: displayValue(fields[field], record.data[field], locale) }))
    .filter(fact => fact.value);
  return { title, facts, superseded: !!definition.supersede && typeof record.data.superseded_by === 'string' && !!record.data.superseded_by };
}

/** The fields to show in a record's details, in schema order: none of the sensitive ones the person may not see. */
export function detailFields(view: RecordTypeView, record: RecordItem): Array<{ field: string; label: string; schema: SiteRecordFieldSchema; value: unknown }> {
  const fields = typeFields(view.definition);
  const hidden = new Set(record.hidden_fields ?? []);
  return Object.entries(fields)
    .filter(([name]) => !hidden.has(name) && record.data[name] !== undefined && record.data[name] !== null && record.data[name] !== '')
    .map(([name, schema]) => ({ field: name, label: fieldLabel(name, schema), schema, value: record.data[name] }));
}

// ── Forms ──────────────────────────────────────────────────────────────────

export type FormControl = 'content' | 'text' | 'textarea' | 'select' | 'date' | 'datetime' | 'url' | 'number' | 'checkbox' | 'lines' | 'objects';

export interface FormField {
  name: string;
  label: string;
  hint: string;
  schema: SiteRecordFieldSchema;
  control: FormControl;
  required: boolean;
  /** Left empty, the server fills it in: "Today", "Now" or "You". */
  serverDefault?: string;
}

/** A form value: text for most controls, a boolean for a checkbox, rows for a list of objects. */
export type FormValue = string | boolean | Array<Record<string, string>>;

function controlFor(schema: SiteRecordFieldSchema): FormControl | null {
  switch (schema.type) {
    case 'string':
      if (schema.enum?.length) return 'select';
      if (schema.format === 'content_type' || schema.format === 'content_field') return 'content';
      if (schema.format === 'date') return 'date';
      if (schema.format === 'date-time') return 'datetime';
      if (schema.format === 'uri') return 'url';
      if (schema.format === 'markdown' || ((schema.format === 'text' || !schema.format) && (schema.maxLength ?? 0) > 500)) return 'textarea';
      return 'text';
    case 'number': case 'integer': return 'number';
    case 'boolean': return 'checkbox';
    case 'array':
      if (!schema.items || schema.items.type === 'string' || schema.items.type === 'number' || schema.items.type === 'integer') return 'lines';
      if (schema.items.type === 'object' && Object.values(schema.items.properties ?? {}).every(child => child.type !== 'object' && child.type !== 'array')) return 'objects';
      return null;
    default: return null;
  }
}

const SERVER_DEFAULT_TEXT = { now: 'Now', today: 'Today', actor: 'You' } as const;

/**
 * The fields a form shows: everything a person may set, in schema order.
 * Fields the server sets (readOnly) and `superseded_by` (set by
 * superseding) are left out, and so are sensitive fields the person may not
 * read on a record that holds them (`hidden`): an edit keeps them as they are.
 */
export function formFields(definition: SiteRecordTypeDefinition, hidden: readonly string[] = []): FormField[] {
  const required = new Set(definition.schema.required ?? []);
  const skip = new Set(hidden);
  const out: FormField[] = [];
  for (const [name, schema] of Object.entries(definition.schema.properties)) {
    if (schema.readOnly || skip.has(name)) continue;
    const control = controlFor(schema);
    if (!control) continue;
    // Fields of which one or another is needed ("a url or a media_id") say so in words.
    const groups = definition.schema.anyOf ?? [];
    const hint = groups.length > 1 && groups.some(group => group.required.includes(name))
      ? `Give ${groups.map(group => group.required.map(key => `a ${fieldLabel(key, definition.schema.properties[key]).replace(/^(\w)(?=[a-z])/, letter => letter.toLowerCase())}`).join(' and ')).join(' or ')}.`
      : (schema.enum ? '' : schema.description ?? '');
    out.push({
      name, label: fieldLabel(name, schema), hint, schema, control, required: required.has(name),
      ...(schema.server_default ? { serverDefault: SERVER_DEFAULT_TEXT[schema.server_default] } : {}),
    });
  }
  return out;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** An ISO time as the value of a datetime-local input, in the person's time zone. */
export function toLocalDateTime(iso: string): string {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return '';
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}T${pad(time.getHours())}:${pad(time.getMinutes())}`;
}

/** A datetime-local value as an ISO time; '' when it is not one. */
export function fromLocalDateTime(local: string): string {
  if (!local) return '';
  const time = new Date(local);
  return Number.isNaN(time.getTime()) ? '' : time.toISOString();
}

/** The form's starting values: the record's, or the type's defaults for a new one. */
export function formValues(fields: readonly FormField[], data: Record<string, unknown> = {}): Record<string, FormValue> {
  const values: Record<string, FormValue> = {};
  for (const field of fields) {
    const value = data[field.name] ?? (field.schema.default !== undefined ? field.schema.default : undefined);
    switch (field.control) {
      case 'checkbox': values[field.name] = value === true; break;
      case 'lines': values[field.name] = Array.isArray(value) ? value.map(String).join('\n') : ''; break;
      case 'objects': values[field.name] = Array.isArray(value)
        ? value.filter(item => item && typeof item === 'object').map(item => Object.fromEntries(Object.entries(item as Record<string, unknown>).map(([key, child]) => [key, child === undefined || child === null ? '' : String(child)])))
        : []; break;
      case 'datetime': values[field.name] = typeof value === 'string' ? toLocalDateTime(value) : ''; break;
      default: values[field.name] = value === undefined || value === null ? '' : String(value);
    }
  }
  return values;
}

function scalar(schema: SiteRecordFieldSchema | undefined, raw: string): unknown {
  const text = raw.trim();
  if (!text) return undefined;
  if (schema?.type === 'number' || schema?.type === 'integer') return Number.isFinite(Number(text)) ? Number(text) : text;
  if (schema?.type === 'boolean') return text === 'true';
  if (schema?.format === 'date-time') return fromLocalDateTime(text) || text;
  return text;
}

/** One field's form value as record data; undefined when it is empty. */
export function fieldData(field: FormField, value: FormValue | undefined): unknown {
  switch (field.control) {
    case 'checkbox': return value === true ? true : value === false && field.schema.default === true ? false : undefined;
    case 'lines': {
      const items = String(value ?? '').split('\n').map(line => scalar(field.schema.items, line)).filter(item => item !== undefined);
      return items.length ? items : undefined;
    }
    case 'objects': {
      const properties = field.schema.items?.properties ?? {};
      const rows = (Array.isArray(value) ? value : [])
        .map(row => Object.fromEntries(Object.keys(properties).map(key => [key, scalar(properties[key], row[key] ?? '')]).filter(([, item]) => item !== undefined)))
        .filter(row => Object.keys(row).length > 0);
      return rows.length ? rows : undefined;
    }
    case 'datetime': return value ? fromLocalDateTime(String(value)) || String(value) : undefined;
    default: return typeof value === 'string' ? scalar(field.schema, value) : undefined;
  }
}

/**
 * The data a write sends. Adding sends only the fields with a value. An
 * edit sends every field of the form: an emptied field as null, which
 * clears it; fields outside the form are kept by the server.
 */
export function formData(fields: readonly FormField[], values: Record<string, FormValue>, mode: 'add' | 'edit'): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const field of fields) {
    const value = fieldData(field, values[field.name]);
    if (value !== undefined) data[field.name] = value;
    else if (mode === 'edit') data[field.name] = null;
  }
  return data;
}

/**
 * The problems with a write before it is sent, by field: the same check
 * the server makes (shared validateSiteRecordData) on the record as it will
 * be. A problem with the whole record has the field ''.
 */
export function formErrors(definition: SiteRecordTypeDefinition, data: Record<string, unknown>, existing: Record<string, unknown> = {}): Record<string, string> {
  const merged = Object.fromEntries(Object.entries({ ...existing, ...data }).filter(([, value]) => value !== null && value !== undefined));
  const errors: SiteRecordError[] = validateSiteRecordData(definition, merged, { allowReadOnly: true });
  return errorsByField(errors);
}

/** Problems by their first path segment ('' for the record), joined per field. */
export function errorsByField(errors: readonly SiteRecordError[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const error of errors) {
    const field = error.path.split(/[.[]/)[0] ?? '';
    const text = `${error.message.charAt(0).toUpperCase()}${error.message.slice(1)}.`;
    out[field] = out[field] ? `${out[field]} ${text}` : text;
  }
  return out;
}

/** The filters a list offers: the filterable fields with a fixed set of values (choices) or free text. */
export function listFilters(definition: SiteRecordTypeDefinition): Array<{ field: string; label: string; options: string[] | null }> {
  const fields = definition.schema.properties;
  return (definition.filterable ?? [])
    .filter(name => fields[name] && !(definition.sensitive ?? []).includes(name))
    .map(name => ({ field: name, label: fieldLabel(name, fields[name]), options: fields[name]!.enum ?? (fields[name]!.type === 'boolean' ? ['true', 'false'] : null) }));
}

/** The query of a list request. */
export function listQuery(options: { filters?: Record<string, string>; pageId?: string | null; includeSuperseded?: boolean; cursor?: string | null; limit?: number; order?: 'oldest' | 'newest' }): string {
  const query = new URLSearchParams();
  for (const [field, value] of Object.entries(options.filters ?? {})) if (value !== '') query.set(`filter.${field}`, value);
  if (options.pageId) query.set('page_id', options.pageId);
  if (options.includeSuperseded) query.set('include_superseded', 'true');
  if (options.cursor) query.set('cursor', options.cursor);
  if (options.limit) query.set('limit', String(options.limit));
  if (options.order === 'newest') query.set('order', 'newest');
  const text = query.toString();
  return text ? `?${text}` : '';
}

// ── The notebook's copy ────────────────────────────────────────────────────

/** How the Notebook area names each kind and what it says about it. Types without copy use their label and description. */
export const NOTEBOOK_KIND_COPY: Record<string, { title: string; intro: string; empty: string }> = {
  brief: { title: 'Brief', intro: 'Who the Site is for, its languages and scope, the main journeys, which sources count and the editorial constraints.', empty: '' },
  voice: { title: 'Voice', intro: 'How the Site sounds: voice and tone, words to use and avoid, and examples.', empty: '' },
  seo: { title: 'SEO strategy', intro: 'Business goals and markets, search intent, Page roles and the URL plan, the indexing policy and how success is measured.', empty: '' },
  content_plan: { title: 'Content plan', intro: 'The Pages the Site needs, its Page types, taxonomy and navigation.', empty: '' },
  rule: { title: 'Rules', intro: 'Rules the owner confirmed, with who confirmed them. A rule is never deleted: when it changes, supersede it with a new one.', empty: 'No rules yet.' },
  decision: { title: 'Decisions', intro: 'What was decided and why. A decision is never deleted: when it changes, supersede it with a new one.', empty: 'No decisions yet.' },
  question: { title: 'Questions', intro: 'Questions for the owner or someone else, and their answers.', empty: 'No questions here.' },
  source: { title: 'Sources', intro: 'Where the facts come from: a web address or a media item, how authoritative it is and what it is used for.', empty: 'No sources yet.' },
  page_note: { title: 'Page notes', intro: 'Notes on single Pages: purpose, sources, open questions and dated lines. They also appear beside the Page in the editor.', empty: 'No Page notes yet.' },
  log: { title: 'Log', intro: 'What people and agents chose to record. Entries are only added, never changed. Page saves are not logged here; Pages keep their own history.', empty: 'Nothing logged yet.' },
};

/** How an app's types read in the Notebook area: who keeps them, and whether they are read-only. */
export function appRecordNote(definition: SiteRecordTypeDefinition, locale?: string): string | null {
  if (!definition.app) return null;
  const name = definition.app.name;
  if (definition.read_only?.reason === 'app_uninstalled') {
    const until = definition.read_only.delete_after ? formatWhen(definition.read_only.delete_after, locale) : null;
    return `${name} was uninstalled. Its records can be read and are in the Site's export${until ? ` until ${until}` : ''}, then they are deleted. Install it again before then to keep them.`;
  }
  if (definition.read_only?.reason === 'app_disabled') return `${name} is disabled. Its records can be read but not changed until it is enabled again.`;
  return `Kept by ${name}. Records are working data about the Site and are never published, except what the app itself publishes from them.`;
}

/** Whether a kind lists its newest records first: the log, and other append-only types. */
export function listsNewestFirst(definition: SiteRecordTypeDefinition): boolean {
  return definition.history === 'append_only';
}

/** The title and introduction of a kind. */
export function kindCopy(definition: SiteRecordTypeDefinition): { title: string; intro: string; empty: string } {
  return (definition.namespace === NOTEBOOK_NAMESPACE ? NOTEBOOK_KIND_COPY[definition.type] : undefined)
    ?? { title: definition.label, intro: definition.description, empty: 'Nothing here yet.' };
}

// ── Requests ───────────────────────────────────────────────────────────────

export interface RecordRequestResult<T> { ok: boolean; status: number; body: T & { error?: string; code?: string; errors?: SiteRecordError[] } }

/** A JSON request to the session routes; a network failure answers status 0 with its message. */
export async function recordRequest<T = Record<string, unknown>>(url: string, init: { method?: string; body?: unknown } = {}): Promise<RecordRequestResult<T>> {
  try {
    const response = await fetch(url, {
      method: init.method ?? 'GET',
      headers: { accept: 'application/json', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const body = await response.json().catch(() => ({})) as RecordRequestResult<T>['body'];
    if (!response.ok && !body.error) body.error = `The request failed (${response.status}).`;
    return { ok: response.ok, status: response.status, body };
  } catch (error) {
    return { ok: false, status: 0, body: { error: (error as Error).message || 'The request failed.' } as RecordRequestResult<T>['body'] };
  }
}
