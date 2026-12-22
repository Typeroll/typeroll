// Site records: working data about a Site that is never published.
//
// A record belongs to a namespace (Core's `notebook`, or later an app's id)
// and a record type declared with a small JSON Schema: its fields, labels,
// which fields can be filtered, which are sensitive, who reads and writes it
// and its limits. Records live per Site, not per version, at
// `organizations/{org}/sites/{site}/records/{namespace}/{type}/{id}`, and
// every write keeps a revision with the previous value.
//
// Records are never part of build input, publication or public output. They
// are included in the Site's content export and move with the Site.
//
// This module holds the declarations and the pure validation; the portal's
// lib/site-records stores them and applies the permissions.

import type { SharePermission } from './types.js';

/** A namespace: `notebook`, or an app id such as `com.example.seo`. */
export const SITE_RECORD_NAMESPACE_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9][a-z0-9-]*)*$/;
/** A record type within its namespace. */
export const SITE_RECORD_TYPE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
/** A record id: generated, or chosen by the caller. */
export const SITE_RECORD_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** A field name in a record type's schema. */
export const SITE_RECORD_FIELD_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
/** Field names a schema may not declare: they are the record's own metadata. */
export const SITE_RECORD_RESERVED_FIELDS: readonly string[] = ['id', 'page_id', 'namespace', 'type', 'data', 'created_at', 'created_by', 'updated_at', 'updated_by'];

/** Core's namespace. */
export const NOTEBOOK_NAMESPACE = 'notebook';
/** The id of a document record: a document type holds exactly one record. */
export const SITE_RECORD_DOCUMENT_ID = 'default';

/**
 * Limits for namespaces other than Core's notebook: at most this many records
 * in one namespace of a Site, each at most this many bytes as JSON. Large or
 * time-series data stays in the app's own backend.
 */
export const SITE_RECORD_LIMITS = {
  max_namespace_records: 50_000,
  max_record_bytes: 16_384,
  max_types_per_namespace: 50,
} as const;

/** One field of a record type: a subset of JSON Schema. */
export interface SiteRecordFieldSchema {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  title?: string;
  description?: string;
  enum?: string[];
  /**
   * `markdown` and `text` are strings; `date` is YYYY-MM-DD; `uri` is http(s); `id` is a record or Page id.
   * `content_type` is the id of a content type of the Site and `content_field` the name of one of its fields:
   * the form offers the Site's own names. A stored name the Site no longer has stays valid.
   */
  format?: 'markdown' | 'text' | 'date' | 'date-time' | 'uri' | 'id' | 'content_type' | 'content_field';
  /** `content_field` only: the `content_type` field of the same record it belongs to. Defaults to the first one. */
  content_type_from?: string;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  items?: SiteRecordFieldSchema;
  maxItems?: number;
  properties?: Record<string, SiteRecordFieldSchema>;
  required?: string[];
  additionalProperties?: false;
  /** Set by the server; a caller's value is refused. */
  readOnly?: boolean;
  /** The value an added record gets when the caller leaves the field out. */
  default?: string | number | boolean;
  /** A value the server fills in when an added record leaves the field out: the time, today's date or the actor. */
  server_default?: 'now' | 'today' | 'actor';
}

export interface SiteRecordSchema {
  type: 'object';
  properties: Record<string, SiteRecordFieldSchema>;
  required?: string[];
  /** At least one of these groups of fields must be present (only `required` groups are supported). */
  anyOf?: Array<{ required: string[] }>;
  additionalProperties?: false;
}

/** Who may do what with a type's records, on the Site permission ladder (viewer and up read, editor and up write). */
export interface SiteRecordPermissions {
  read: SharePermission;
  write: SharePermission;
  /** Who sees the sensitive fields. Default `admin`. */
  sensitive_read?: SharePermission;
}

export interface SiteRecordTypeDefinition {
  namespace: string;
  type: string;
  label: string;
  /** What the type is for and how an agent should use it. */
  description: string;
  /** `document`: one Markdown record with fixed headings. `entry`: records in a list. */
  shape: 'document' | 'entry';
  schema: SiteRecordSchema;
  /** A document's fixed level-2 headings, in order. */
  headings?: string[];
  /** Fields a list may filter on with equality. */
  filterable?: string[];
  /** Personal data: left out of lists, audit logs and reads below `permissions.sensitive_read`. */
  sensitive?: string[];
  /** The field that names a record in lists and indexes. */
  title_field?: string;
  /** Whether a record names the Page it concerns (`page_id`). */
  page_link: 'none' | 'optional' | 'required';
  permissions: SiteRecordPermissions;
  /** `append_only`: records are never changed after they are added. */
  history: 'editable' | 'append_only';
  /**
   * Records are superseded, never deleted: the type gets a `superseded_by`
   * field (the id of the record of the same type that replaces it) and an
   * add may name the record it `supersedes`.
   */
  supersede?: boolean;
  /** Characters per record: the sum of its text values. */
  max_chars: number;
  /** Records of this type per Site. */
  max_records: number;
  /**
   * App types only: other apps on the Site may read these records (without
   * their sensitive fields) when a site administrator granted them
   * `site:records:shared:read`.
   */
  shareable?: boolean;
  /**
   * App types only: sensitive fields the app's own build derivation may still
   * read, and so publish. Every other sensitive field stays out of derivation
   * input.
   */
  publishable?: string[];
  /**
   * Set by Core, never declared: the records can be read but not changed,
   * because the app is disabled or was uninstalled. After uninstalling they
   * are deleted at `delete_after`.
   */
  read_only?: { reason: 'app_disabled' | 'app_uninstalled'; delete_after?: string };
  /** Set by Core for app types: the app that declares the type and its guidance for agents. */
  app?: SiteRecordAppSource;
}

/** The app behind an app's record types, as Core lists them. */
export interface SiteRecordAppSource {
  /** The app's extension id, which is also its namespace. */
  id: string;
  name: string;
  installation_id: string;
  status: 'enabled' | 'disabled' | 'uninstalled';
  /** The app's public instructions for agents (its manifest `documentation.agent_instructions`). */
  guidance?: string;
  documentation_url?: string;
}

export interface SiteRecordError { path: string; message: string }

const PERMISSION_RANK: Record<SharePermission, number> = { read: 0, write: 1, admin: 2 };

/** Whether `held` reaches `needed` on the permission ladder. */
export function siteRecordPermits(held: SharePermission, needed: SharePermission): boolean {
  return PERMISSION_RANK[held] >= PERMISSION_RANK[needed];
}

// ── The notebook ───────────────────────────────────────────────────────────

/** The fixed headings of each notebook document, in order. */
export const NOTEBOOK_DOCUMENT_HEADINGS = {
  brief: ['Purpose and audience', 'Languages and scope', 'Primary user journeys', 'Content authority and sources', 'Editorial constraints'],
  voice: ['Voice and tone', 'Words to use and avoid', 'Examples'],
  seo: ['Business goals and markets', 'Search intent and topics', 'Page roles and URL plan', 'Indexing policy', 'Measurement'],
  content_plan: ['Page plan', 'Page types', 'Taxonomy and navigation'],
} as const satisfies Record<string, readonly string[]>;

export type NotebookDocumentKind = keyof typeof NOTEBOOK_DOCUMENT_HEADINGS;
export const NOTEBOOK_DOCUMENT_KINDS = Object.keys(NOTEBOOK_DOCUMENT_HEADINGS) as NotebookDocumentKind[];
export const NOTEBOOK_ENTRY_KINDS = ['rule', 'decision', 'log', 'question', 'source', 'page_note'] as const;
export type NotebookEntryKind = typeof NOTEBOOK_ENTRY_KINDS[number];

export const NOTEBOOK_LIMITS = { document_chars: 40_000, entry_chars: 4_000, entries_per_kind: 2_000 } as const;

const NOTEBOOK_PERMISSIONS: SiteRecordPermissions = { read: 'read', write: 'write' };
const text = (title: string, description: string, maxLength: number = NOTEBOOK_LIMITS.entry_chars): SiteRecordFieldSchema => ({ type: 'string', format: 'text', maxLength, title, description });
const shortText = (title: string, description: string): SiteRecordFieldSchema => text(title, description, 500);
const stringList = (title: string, description: string, maxItems = 50): SiteRecordFieldSchema => ({ type: 'array', items: { type: 'string', maxLength: 1_000 }, maxItems, title, description });

const DOCUMENT_DESCRIPTIONS: Record<NotebookDocumentKind, [string, string]> = {
  brief: ['Brief', 'Who the Site is for, its languages and scope, the main journeys, which sources are authoritative and the editorial constraints.'],
  voice: ['Voice', 'How the Site sounds: voice and tone, words to use and avoid, and examples.'],
  seo: ['SEO strategy', 'Business goals and markets, search intent, Page roles and the URL plan, the indexing policy and how success is measured.'],
  content_plan: ['Content plan', 'The Pages the Site needs, its Page types, taxonomy and navigation.'],
};

function notebookDocument(kind: NotebookDocumentKind): SiteRecordTypeDefinition {
  const [label, description] = DOCUMENT_DESCRIPTIONS[kind];
  return {
    namespace: NOTEBOOK_NAMESPACE, type: kind, label, shape: 'document',
    description: `${description} One Markdown document with the fixed level-2 headings ${NOTEBOOK_DOCUMENT_HEADINGS[kind].map(h => `"${h}"`).join(', ')}.`,
    schema: {
      type: 'object', additionalProperties: false, required: ['markdown'],
      properties: { markdown: { type: 'string', format: 'markdown', maxLength: NOTEBOOK_LIMITS.document_chars, title: 'Text', description: 'The whole document as Markdown, with every fixed heading as a level-2 heading (## Heading).' } },
    },
    headings: [...NOTEBOOK_DOCUMENT_HEADINGS[kind]],
    page_link: 'none', permissions: NOTEBOOK_PERMISSIONS, history: 'editable',
    max_chars: NOTEBOOK_LIMITS.document_chars, max_records: 1,
  };
}

function notebookEntry(type: NotebookEntryKind, label: string, description: string, schema: SiteRecordSchema, extra: Partial<SiteRecordTypeDefinition> = {}): SiteRecordTypeDefinition {
  return {
    namespace: NOTEBOOK_NAMESPACE, type, label, description, shape: 'entry',
    schema: { additionalProperties: false, ...schema },
    page_link: 'none', permissions: NOTEBOOK_PERMISSIONS, history: 'editable',
    max_chars: NOTEBOOK_LIMITS.entry_chars, max_records: NOTEBOOK_LIMITS.entries_per_kind,
    ...extra,
  };
}

/** Core's notebook: four documents and six kinds of entries. */
export const NOTEBOOK_RECORD_TYPES: readonly SiteRecordTypeDefinition[] = [
  ...NOTEBOOK_DOCUMENT_KINDS.map(notebookDocument),
  notebookEntry('rule', 'Rule', 'A rule the owner confirmed, with who confirmed it and when. Never deleted: a changed rule is superseded by a new one (add with supersedes). Active rules are the ones without superseded_by.', {
    type: 'object', required: ['text', 'area', 'approved_by'],
    properties: {
      text: text('Rule', 'The rule, as confirmed.'),
      area: { type: 'string', enum: ['writing', 'design', 'operations'], title: 'Area', description: 'writing, design or operations.' },
      approved_by: shortText('Approved by', 'The person who confirmed the rule.'),
      approved_at: { type: 'string', format: 'date-time', server_default: 'now', title: 'Approved at', description: 'When it was confirmed: an ISO 8601 date and time, or a date (YYYY-MM-DD, read as the start of that day in UTC). Defaults to the time it is added.' },
    },
  }, { supersede: true, filterable: ['area'], title_field: 'text' }),
  notebookEntry('decision', 'Decision', 'A decision with its reason, scope and the alternatives considered. Never deleted: a changed decision is superseded by a new one.', {
    type: 'object', required: ['decision'],
    properties: {
      date: { type: 'string', format: 'date', server_default: 'today', title: 'Date', description: 'The date of the decision, YYYY-MM-DD. Defaults to today.' },
      decision: text('Decision', 'What was decided.'),
      reason: text('Reason', 'Why.'),
      scope: shortText('Scope', 'What it applies to: the whole Site, a section, a Page, a migration.'),
      alternatives: text('Alternatives considered', 'Alternatives that were considered.'),
    },
  }, { supersede: true, filterable: ['scope'], title_field: 'decision' }),
  notebookEntry('log', 'Log entry', 'A line in the work log: what a person or an agent chose to record. Append-only; the server sets the time and the actor. Page saves are not logged automatically.', {
    type: 'object', required: ['summary'],
    properties: {
      at: { type: 'string', format: 'date-time', readOnly: true, server_default: 'now', title: 'Time', description: 'Set by the server.' },
      actor: { type: 'string', readOnly: true, server_default: 'actor', title: 'Recorded by', description: 'Set by the server: who added the entry.' },
      summary: text('Summary', 'What was done or learned.'),
      links: stringList('Links', 'Related URLs or portal paths.', 20),
    },
  }, { history: 'append_only', title_field: 'summary' }),
  notebookEntry('question', 'Question', 'An open question for the owner or someone else, and its answer.', {
    type: 'object', required: ['text'],
    properties: {
      text: text('Question', 'The question.'),
      asked_of: shortText('Asked of', 'Who should answer.'),
      status: { type: 'string', enum: ['open', 'answered', 'dropped'], default: 'open', title: 'Status', description: 'open (default), answered or dropped.' },
      answer: text('Answer', 'The answer.'),
    },
  }, { filterable: ['status', 'asked_of'], title_field: 'text', page_link: 'optional' }),
  notebookEntry('source', 'Source', 'A source of facts: a URL or a media item, how authoritative it is and what it is used for.', {
    type: 'object', required: ['title'], anyOf: [{ required: ['url'] }, { required: ['media_id'] }],
    properties: {
      title: shortText('Title', 'What the source is.'),
      url: { type: 'string', format: 'uri', maxLength: 2_000, title: 'Web address', description: 'An http(s) URL. A url or a media_id is required.' },
      media_id: { type: 'string', format: 'id', maxLength: 128, title: 'Media item', description: 'A media item of the Site.' },
      authority: { type: 'string', enum: ['primary', 'secondary'], title: 'Authority', description: 'primary (the owner\'s own, authoritative) or secondary.' },
      used_for: shortText('Used for', 'What it is used for.'),
      notes: text('Notes', 'Notes.'),
    },
  }, { filterable: ['authority'], title_field: 'title', page_link: 'optional' }),
  notebookEntry('page_note', 'Page note', 'Notes on one Page: its purpose, sources, open questions and dated log lines. Read it before editing the Page.', {
    type: 'object',
    properties: {
      purpose: text('Purpose', 'What the Page is for.'),
      sources: stringList('Sources', 'Sources for the Page: URLs, media ids or source entry ids.'),
      open_questions: stringList('Open questions', 'Questions still open for the Page.'),
      log: {
        type: 'array', maxItems: 200, title: 'Log', description: 'Dated lines: [{ date: "YYYY-MM-DD", text }].',
        items: { type: 'object', additionalProperties: false, required: ['date', 'text'], properties: {
          date: { type: 'string', format: 'date', title: 'Date' }, text: { type: 'string', maxLength: 1_000, title: 'Text' },
        } },
      },
    },
  }, { page_link: 'required', title_field: 'purpose' }),
];

// ── Validation ─────────────────────────────────────────────────────────────

const isPlainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validDateTime(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && !Number.isNaN(Date.parse(value));
}

function validUri(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch { return false; }
}

function validateValue(schema: SiteRecordFieldSchema, value: unknown, path: string, errors: SiteRecordError[]): void {
  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') { errors.push({ path, message: 'must be a string' }); return; }
      if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push({ path, message: `must be at most ${schema.maxLength} characters (it has ${value.length})` });
      if (schema.enum && !schema.enum.includes(value)) errors.push({ path, message: `must be one of ${schema.enum.join(', ')}` });
      if (schema.format === 'date' && !validDate(value)) errors.push({ path, message: 'must be a date, YYYY-MM-DD' });
      if (schema.format === 'date-time' && !validDateTime(value)) errors.push({ path, message: 'must be an ISO 8601 date and time' });
      if (schema.format === 'uri' && !validUri(value)) errors.push({ path, message: 'must be an http or https URL' });
      if (schema.format === 'id' && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value)) errors.push({ path, message: 'must be an id' });
      return;
    }
    case 'number': case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value))) { errors.push({ path, message: `must be ${schema.type === 'integer' ? 'an integer' : 'a number'}` }); return; }
      if (schema.minimum !== undefined && value < schema.minimum) errors.push({ path, message: `must be at least ${schema.minimum}` });
      if (schema.maximum !== undefined && value > schema.maximum) errors.push({ path, message: `must be at most ${schema.maximum}` });
      return;
    }
    case 'boolean':
      if (typeof value !== 'boolean') errors.push({ path, message: 'must be true or false' });
      return;
    case 'array': {
      if (!Array.isArray(value)) { errors.push({ path, message: 'must be a list' }); return; }
      if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push({ path, message: `must have at most ${schema.maxItems} items` });
      if (schema.items) value.forEach((item, index) => validateValue(schema.items!, item, `${path}[${index}]`, errors));
      return;
    }
    case 'object': {
      if (!isPlainObject(value)) { errors.push({ path, message: 'must be an object' }); return; }
      validateObject(schema.properties ?? {}, schema.required ?? [], value, path, errors);
      return;
    }
  }
}

function validateObject(properties: Record<string, SiteRecordFieldSchema>, required: readonly string[], value: Record<string, unknown>, path: string, errors: SiteRecordError[]): void {
  const at = (key: string) => path ? `${path}.${key}` : key;
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(properties, key)) errors.push({ path: at(key), message: `is not a field of this type (fields: ${Object.keys(properties).join(', ')})` });
  }
  for (const key of required) {
    const present = value[key];
    if (present === undefined || present === null || (typeof present === 'string' && !present.trim())) errors.push({ path: at(key), message: 'is required' });
  }
  for (const [key, schema] of Object.entries(properties)) {
    if (value[key] === undefined || value[key] === null) continue;
    validateValue(schema, value[key], at(key), errors);
  }
}

/** The characters of a record: the sum of the lengths of its text values. */
export function siteRecordChars(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + siteRecordChars(item), 0);
  if (isPlainObject(value)) return Object.values(value).reduce((sum: number, item) => sum + siteRecordChars(item), 0);
  return 0;
}

/** A schema with the fields the type adds itself (`superseded_by` for superseded types). */
export function siteRecordSchemaProperties(definition: SiteRecordTypeDefinition): Record<string, SiteRecordFieldSchema> {
  return definition.supersede
    ? { ...definition.schema.properties, superseded_by: { type: 'string', format: 'id', maxLength: 64, description: 'The id of the record of the same type that replaces this one. Set it to supersede; never delete.' } }
    : definition.schema.properties;
}

/**
 * Validate a record's data against its type. `readOnly` fields the caller
 * set are refused unless `allowReadOnly` (the server's own values).
 */
/**
 * A date alone (YYYY-MM-DD) given for a top-level date-time field means the
 * start of that day in UTC, so a rule confirmed "on 2026-12-12" can be
 * recorded without inventing a time. Other values are returned unchanged and
 * validated as before.
 */
export function normalizeSiteRecordDates(definition: SiteRecordTypeDefinition, data: Record<string, unknown>): Record<string, unknown> {
  let out: Record<string, unknown> | null = null;
  for (const [key, field] of Object.entries(definition.schema.properties)) {
    const value = data[key];
    if (field.format !== 'date-time' || field.readOnly || typeof value !== 'string' || !validDate(value)) continue;
    out ??= { ...data };
    out[key] = `${value}T00:00:00.000Z`;
  }
  return out ?? data;
}

export function validateSiteRecordData(definition: SiteRecordTypeDefinition, data: unknown, options: { allowReadOnly?: boolean } = {}): SiteRecordError[] {
  const errors: SiteRecordError[] = [];
  if (!isPlainObject(data)) return [{ path: 'data', message: 'must be an object' }];
  const properties = siteRecordSchemaProperties(definition);
  validateObject(properties, definition.schema.required ?? [], data, '', errors);
  if (!options.allowReadOnly) {
    for (const [key, schema] of Object.entries(properties)) {
      if (schema.readOnly && data[key] !== undefined) errors.push({ path: key, message: 'is set by the server' });
    }
  }
  if (definition.schema.anyOf?.length && !definition.schema.anyOf.some(group => group.required.every(key => data[key] !== undefined && data[key] !== null && data[key] !== ''))) {
    errors.push({ path: '', message: `needs ${definition.schema.anyOf.map(group => group.required.join(' and ')).join(' or ')}` });
  }
  const chars = siteRecordChars(data);
  if (chars > definition.max_chars) errors.push({ path: '', message: `is ${chars} characters; a ${definition.label.toLowerCase()} holds at most ${definition.max_chars}` });
  if (definition.namespace !== NOTEBOOK_NAMESPACE) {
    const bytes = new TextEncoder().encode(JSON.stringify(data)).length;
    if (bytes > SITE_RECORD_LIMITS.max_record_bytes) errors.push({ path: '', message: `is ${bytes} bytes as JSON; a record holds at most ${SITE_RECORD_LIMITS.max_record_bytes}` });
  }
  if (definition.shape === 'document' && typeof data.markdown === 'string') errors.push(...notebookDocumentErrors(definition, data.markdown));
  return errors;
}

// ── Documents ──────────────────────────────────────────────────────────────

export interface MarkdownSections {
  /** Text before the first level-2 heading. */
  preamble: string;
  sections: Array<{ heading: string; content: string }>;
}

const H2 = /^##[ \t]+(.+?)[ \t#]*$/;

/** Split Markdown at its level-2 headings (outside fenced code). */
export function splitMarkdownSections(markdown: string): MarkdownSections {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const result: MarkdownSections = { preamble: '', sections: [] };
  let current: string[] = [];
  let heading: string | null = null;
  let fence: string | null = null;
  const flush = () => {
    const content = current.join('\n').replace(/^\n+|\s+$/g, '');
    if (heading === null) result.preamble = content;
    else result.sections.push({ heading, content });
  };
  for (const line of lines) {
    const fenceMatch = /^(```|~~~)/.exec(line.trim());
    if (fenceMatch) fence = fence === null ? fenceMatch[1]! : fence === fenceMatch[1] ? null : fence;
    const match = fence === null ? H2.exec(line) : null;
    if (match) { flush(); heading = match[1]!.trim(); current = []; continue; }
    current.push(line);
  }
  flush();
  return result;
}

/** Join sections back into Markdown. */
export function joinMarkdownSections(value: MarkdownSections): string {
  const parts = [value.preamble.trim(), ...value.sections.map(section => `## ${section.heading}\n\n${section.content.trim()}`.trim())].filter(Boolean);
  return `${parts.join('\n\n')}\n`;
}

/** An empty document with the type's fixed headings. */
export function emptyNotebookDocument(definition: Pick<SiteRecordTypeDefinition, 'headings'>): string {
  return joinMarkdownSections({ preamble: '', sections: (definition.headings ?? []).map(heading => ({ heading, content: '' })) });
}

/** Problems with a document's headings: every fixed heading once, and no other level-2 heading. */
export function notebookDocumentErrors(definition: Pick<SiteRecordTypeDefinition, 'headings'>, markdown: string): SiteRecordError[] {
  const headings = definition.headings ?? [];
  if (!headings.length) return [];
  const found = splitMarkdownSections(markdown).sections.map(section => section.heading);
  const errors: SiteRecordError[] = [];
  const fold = (value: string) => value.trim().toLowerCase();
  for (const heading of headings) {
    const count = found.filter(name => fold(name) === fold(heading)).length;
    if (count === 0) errors.push({ path: 'markdown', message: `is missing the heading "## ${heading}"` });
    if (count > 1) errors.push({ path: 'markdown', message: `has the heading "## ${heading}" ${count} times` });
  }
  for (const name of found) {
    if (!headings.some(heading => fold(heading) === fold(name))) errors.push({ path: 'markdown', message: `has the heading "## ${name}", which is not one of ${headings.map(h => `"${h}"`).join(', ')}; use ### for subheadings` });
  }
  return errors;
}

/** One section's content, matched case-insensitively; null when the heading is not one of the document's. */
export function readMarkdownSection(markdown: string, heading: string): string | null {
  const section = splitMarkdownSections(markdown).sections.find(item => item.heading.trim().toLowerCase() === heading.trim().toLowerCase());
  return section ? section.content : null;
}

/**
 * Replace one section of a document, keeping the rest. The heading must be
 * one of the type's fixed headings; the content may not hold level-2
 * headings of its own.
 */
export function replaceMarkdownSection(definition: Pick<SiteRecordTypeDefinition, 'headings'>, markdown: string, heading: string, content: string): { markdown: string } | { error: SiteRecordError } {
  const headings = definition.headings ?? [];
  const fixed = headings.find(item => item.toLowerCase() === heading.trim().toLowerCase());
  if (!fixed) return { error: { path: 'section', message: `must be one of ${headings.map(h => `"${h}"`).join(', ')}` } };
  if (splitMarkdownSections(content).sections.length) return { error: { path: 'content', message: 'may not contain level-2 headings (##); use ### for subheadings' } };
  const parsed = splitMarkdownSections(markdown || emptyNotebookDocument(definition));
  // Every fixed heading in order; content of headings the stored text lacks starts empty.
  const byName = new Map(parsed.sections.map(section => [section.heading.toLowerCase(), section.content]));
  const sections = headings.map(name => ({ heading: name, content: name === fixed ? content : byName.get(name.toLowerCase()) ?? '' }));
  return { markdown: joinMarkdownSections({ preamble: parsed.preamble, sections }) };
}

// ── Type definitions ───────────────────────────────────────────────────────

const PERMISSIONS: readonly SharePermission[] = ['read', 'write', 'admin'];
const SITE_RECORD_FORMATS: readonly string[] = ['markdown', 'text', 'date', 'date-time', 'uri', 'id', 'content_type', 'content_field'];

/** The `content_type` field a `content_field` field belongs to, or undefined when the type has none. */
export function contentTypeFieldFor(schema: SiteRecordSchema, field: SiteRecordFieldSchema): string | undefined {
  return field.content_type_from ?? Object.keys(schema.properties).find(name => schema.properties[name]!.format === 'content_type');
}

function fieldDefinitionErrors(schema: unknown, path: string, errors: string[], depth: number): void {
  if (!isPlainObject(schema)) { errors.push(`${path} must be an object`); return; }
  const allowed = ['string', 'number', 'integer', 'boolean', 'array', 'object'];
  if (!allowed.includes(String(schema.type))) errors.push(`${path}.type must be one of ${allowed.join(', ')}`);
  if (schema.title !== undefined && (typeof schema.title !== 'string' || schema.title.length > 120)) errors.push(`${path}.title must be text of at most 120 characters`);
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.some(item => typeof item !== 'string'))) errors.push(`${path}.enum must be a list of strings`);
  if (schema.server_default !== undefined && !['now', 'today', 'actor'].includes(String(schema.server_default))) errors.push(`${path}.server_default must be now, today or actor`);
  if (schema.format !== undefined && !SITE_RECORD_FORMATS.includes(String(schema.format))) errors.push(`${path}.format is not supported`);
  if ((schema.format === 'content_type' || schema.format === 'content_field') && (schema.type !== 'string' || depth > 0)) errors.push(`${path}.format ${schema.format} is for text fields of the record itself`);
  if (schema.content_type_from !== undefined && schema.format !== 'content_field') errors.push(`${path}.content_type_from is for content_field fields`);
  for (const key of ['maxLength', 'maxItems'] as const) if (schema[key] !== undefined && (!Number.isInteger(schema[key]) || (schema[key] as number) < 0)) errors.push(`${path}.${key} must be a whole number`);
  if (schema.type === 'array') {
    if (depth > 2) errors.push(`${path} nests too deeply`);
    else if (schema.items !== undefined) fieldDefinitionErrors(schema.items, `${path}.items`, errors, depth + 1);
  }
  if (schema.type === 'object') {
    if (depth > 2) { errors.push(`${path} nests too deeply`); return; }
    const properties = schema.properties;
    if (!isPlainObject(properties)) { errors.push(`${path}.properties must be an object`); return; }
    for (const [name, child] of Object.entries(properties)) {
      if (!SITE_RECORD_FIELD_PATTERN.test(name)) errors.push(`${path}.properties.${name} has an invalid name`);
      fieldDefinitionErrors(child, `${path}.properties.${name}`, errors, depth + 1);
    }
  }
}

/**
 * Check a record type declaration: Core checks its own at test time, and an
 * app's (phase 5, from its manifest) before it is registered.
 */
export function validateSiteRecordTypeDefinition(definition: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(definition)) return ['A record type must be an object'];
  const d = definition as Partial<SiteRecordTypeDefinition> & Record<string, unknown>;
  if (typeof d.namespace !== 'string' || !SITE_RECORD_NAMESPACE_PATTERN.test(d.namespace) || d.namespace.length > 128) errors.push('namespace is invalid');
  if (typeof d.type !== 'string' || !SITE_RECORD_TYPE_PATTERN.test(d.type)) errors.push('type must be lowercase letters, digits and _, starting with a letter');
  if (typeof d.label !== 'string' || !d.label.trim() || d.label.length > 80) errors.push('label is required (at most 80 characters)');
  if (typeof d.description !== 'string' || d.description.length > 2_000) errors.push('description is required (at most 2,000 characters)');
  if (d.shape !== 'document' && d.shape !== 'entry') errors.push('shape must be document or entry');
  if (d.page_link !== 'none' && d.page_link !== 'optional' && d.page_link !== 'required') errors.push('page_link must be none, optional or required');
  if (d.history !== 'editable' && d.history !== 'append_only') errors.push('history must be editable or append_only');
  const permissions = d.permissions as Partial<SiteRecordPermissions> | undefined;
  if (!isPlainObject(permissions) || !PERMISSIONS.includes(permissions.read as SharePermission) || !PERMISSIONS.includes(permissions.write as SharePermission)
    || (permissions.sensitive_read !== undefined && !PERMISSIONS.includes(permissions.sensitive_read))) errors.push('permissions.read and permissions.write must be read, write or admin');
  else if (!siteRecordPermits(permissions.write as SharePermission, permissions.read as SharePermission)) errors.push('permissions.write must be at least permissions.read');
  if (!Number.isInteger(d.max_chars) || (d.max_chars as number) < 1) errors.push('max_chars must be a positive whole number');
  if (!Number.isInteger(d.max_records) || (d.max_records as number) < 1) errors.push('max_records must be a positive whole number');
  if (d.namespace !== NOTEBOOK_NAMESPACE) {
    if ((d.max_chars as number) > SITE_RECORD_LIMITS.max_record_bytes) errors.push(`max_chars must be at most ${SITE_RECORD_LIMITS.max_record_bytes}`);
    if ((d.max_records as number) > SITE_RECORD_LIMITS.max_namespace_records) errors.push(`max_records must be at most ${SITE_RECORD_LIMITS.max_namespace_records}`);
  }
  const schema = d.schema as Partial<SiteRecordSchema> | undefined;
  if (!isPlainObject(schema) || schema.type !== 'object' || !isPlainObject(schema.properties)) {
    errors.push('schema must be { type: "object", properties }');
    return errors;
  }
  const names = Object.keys(schema.properties);
  for (const name of names) {
    if (!SITE_RECORD_FIELD_PATTERN.test(name)) errors.push(`schema.properties.${name} has an invalid name`);
    if (SITE_RECORD_RESERVED_FIELDS.includes(name) || (d.supersede && name === 'superseded_by')) errors.push(`schema.properties.${name} is reserved`);
    fieldDefinitionErrors(schema.properties[name], `schema.properties.${name}`, errors, 0);
  }
  for (const name of names) {
    const field = schema.properties[name]!;
    if (!isPlainObject(field) || field.format !== 'content_field') continue;
    const from = contentTypeFieldFor(schema as SiteRecordSchema, field);
    if (!from || schema.properties[from]?.format !== 'content_type') errors.push(`schema.properties.${name} needs a content_type field${from ? `, which ${from} is not` : ''}`);
  }
  for (const key of schema.required ?? []) if (!names.includes(key)) errors.push(`schema.required names unknown field ${key}`);
  for (const group of schema.anyOf ?? []) for (const key of group.required ?? []) if (!names.includes(key)) errors.push(`schema.anyOf names unknown field ${key}`);
  for (const key of d.filterable ?? []) {
    const field = schema.properties[key];
    if (!field || !['string', 'number', 'integer', 'boolean'].includes(field.type)) errors.push(`filterable field ${key} must be a scalar field of the schema`);
  }
  for (const key of d.sensitive ?? []) {
    if (!names.includes(key)) errors.push(`sensitive field ${key} is not in the schema`);
    if ((d.filterable ?? []).includes(key)) errors.push(`sensitive field ${key} cannot be filterable`);
    if (d.title_field === key) errors.push(`sensitive field ${key} cannot be the title_field`);
  }
  if (d.title_field !== undefined && !names.includes(d.title_field)) errors.push('title_field is not in the schema');
  if (d.shareable !== undefined && typeof d.shareable !== 'boolean') errors.push('shareable must be true or false');
  if (d.publishable !== undefined && !Array.isArray(d.publishable)) errors.push('publishable must be a list of sensitive fields');
  for (const key of Array.isArray(d.publishable) ? d.publishable : []) {
    if (!(d.sensitive ?? []).includes(key)) errors.push(`publishable field ${String(key)} must be one of the sensitive fields`);
  }
  if (d.namespace === NOTEBOOK_NAMESPACE && (d.shareable !== undefined || d.publishable !== undefined)) errors.push('shareable and publishable are for app types');
  if (d.shape === 'document') {
    if (d.max_records !== 1) errors.push('a document type holds one record (max_records 1)');
    if (!Array.isArray(d.headings) || !d.headings.length || d.headings.some(h => typeof h !== 'string' || !h.trim())) errors.push('a document type needs its headings');
    if (schema.properties.markdown?.type !== 'string') errors.push('a document type stores markdown');
  }
  return errors;
}
