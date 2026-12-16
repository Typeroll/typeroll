// Site records and the Site notebook. Records are working data about a Site
// that is never published: Core's `notebook` namespace (documents and
// entries an editor's agent reads and writes) and the record types the apps
// on the Site declare in their manifests, each app in its own namespace. They belong to the Site, not to a version, so these tools
// take no `version`. The generic tools map onto
// /api/v1/sites/{siteId}/records; the notebook tools onto the same routes
// with the namespace `notebook`, plus /notebook/documents/{kind} for
// documents and their sections.

import { z } from 'zod';
import { ApiError } from '../client.js';
import { fail, ok, withErrorBoundary, type ToolDef, type ToolResult } from './helpers.js';

const DOCUMENT_KINDS = ['brief', 'voice', 'seo', 'content_plan'] as const;
const ENTRY_KINDS = ['rule', 'decision', 'log', 'question', 'source', 'page_note'] as const;
const ALL_KINDS = [...DOCUMENT_KINDS, ...ENTRY_KINDS] as const;

const NOTEBOOK_MODEL =
  'The notebook holds what an editor needs about the Site, on the server, for everyone with access to it (viewers read; editors and up write). It is one per Site (branches share it) and is never published. ' +
  'Documents (Markdown with fixed level-2 headings): brief (Purpose and audience; Languages and scope; Primary user journeys; Content authority and sources; Editorial constraints), voice (Voice and tone; Words to use and avoid; Examples), seo (Business goals and markets; Search intent and topics; Page roles and URL plan; Indexing policy; Measurement), content_plan (Page plan; Page types; Taxonomy and navigation). ' +
  'Entries: rule { text, area: writing|design|operations, approved_by, approved_at }, decision { date, decision, reason, scope, alternatives }, log { summary, links } (append-only; the server sets at and actor), question { text, asked_of, status: open|answered|dropped, answer }, source { title, url or media_id, authority: primary|secondary, used_for, notes }, page_note { purpose, sources, open_questions, log: [{ date, text }] } with page_id. ' +
  'Rules and decisions are never deleted: a changed one is superseded (add the new one with supersedes: <old id>); active rules are those without superseded_by. ' +
  'Limits: 40,000 characters per document, 4,000 per entry, 2,000 entries per kind. Every write keeps a revision (list_notebook_revisions).';

const kindParam = z.enum(ALL_KINDS).describe('brief, voice, seo or content_plan (documents); rule, decision, log, question, source or page_note (entries).');
const documentKind = z.enum(DOCUMENT_KINDS).describe('brief, voice, seo or content_plan.');
const entryKind = z.enum(ENTRY_KINDS).describe('rule, decision, log, question, source or page_note.');
const namespaceParam = z.string().min(1).max(128).describe('The namespace: "notebook" for Core\'s notebook, or an app id.');
const typeParam = z.string().min(1).max(64).describe('The record type, as list_site_record_types names it.');
const recordId = z.string().min(1).max(64).describe('The record id.');
const filterParam = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe('Equality filters on the type\'s filterable fields, e.g. { "status": "open" } for questions or { "area": "writing" } for rules. REST query: filter.<field>=<value>.');
const cursorParam = z.string().max(100).optional().describe('next_cursor of the previous page.');
const limitParam = z.number().int().min(1).max(200).optional().describe('Records per page (default 50, at most 200).');
const orderParam = z.enum(['oldest', 'newest']).optional().describe('oldest first (the default) or newest first, the records added last at the top.');
const expectedUpdatedAt = z.string().max(64).optional().describe('updated_at as you read it: a change made in between is refused with 409 instead of overwritten.');

const seg = (value: string) => encodeURIComponent(value);

function listQuery(args: { filter?: Record<string, string | number | boolean>; page_id?: string; include_superseded?: boolean; cursor?: string; limit?: number; order?: 'oldest' | 'newest' }): Record<string, string | number | undefined> {
  const query: Record<string, string | number | undefined> = {
    page_id: args.page_id, cursor: args.cursor, limit: args.limit,
    include_superseded: args.include_superseded ? 'true' : undefined,
    order: args.order === 'newest' ? 'newest' : undefined,
  };
  for (const [field, value] of Object.entries(args.filter ?? {})) query[`filter.${field}`] = String(value);
  return query;
}

/** A refused write with every problem and its path. */
function recordFailure(error: unknown, readAgain: string): ToolResult {
  if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
    const body = error.body as { code?: string; details?: { errors?: Array<{ path: string; message: string }> } } | null;
    return {
      content: [{ type: 'text', text: JSON.stringify({
        error: error.message, status: error.status, ...(body?.code ? { code: body.code } : {}),
        ...(body?.details?.errors ? { errors: body.details.errors } : {}),
        hint: error.status === 409 && body?.code === 'record_changed' ? `Someone changed it after you read it. ${readAgain} and reapply your change.`
          : error.status === 409 && body?.code === 'record_append_only' ? 'Log entries are never changed: add a new one.'
            : error.status === 409 && body?.code === 'record_type_read_only' ? 'The app that keeps these records is disabled or uninstalled: they can be read, not changed.'
              : 'Fix each listed path and send the change again.',
      }, null, 2) }],
      isError: true,
    };
  }
  return fail(error);
}

export const siteRecordTools: ToolDef[] = [
  {
    name: 'list_site_record_types',
    description:
      'List the record types of the selected Site that you may read: Core\'s notebook (namespace "notebook") and the types each app on the Site declares, in a namespace named by the app id. Site records are working data about the Site, a Page or a business that are never published. ' +
      'Each type has its JSON Schema (fields and labels), filterable and sensitive fields, who reads and writes it, whether records are superseded instead of changed, its limits, and its count, size and last change; app types also name their app. ' +
      '`apps` lists each app with its status and guidance for agents: follow it, and its guide (read_app_documentation), before you write the app\'s records. The records of a disabled or uninstalled app are read_only (writable: false); an uninstalled app\'s records are deleted at read_only.delete_after. ' +
      'Use the generic record tools for app types, with the permissions each type declares. For the notebook, prefer the notebook tools (read_site_instructions, read_notebook_document, list_notebook_entries).',
    inputSchema: { namespace: z.string().max(128).optional().describe('Only this namespace, e.g. "notebook".') },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, 'records', { namespace: args.namespace }))),
  },
  {
    name: 'list_site_records',
    description:
      'List one page of records of one type, oldest first, or newest first with order: "newest"; pass next_cursor for the next page. Sensitive fields are left out of lists (read_site_record shows them to the roles the type allows). ' +
      'Superseded records are left out unless include_superseded is true. Filter on the type\'s filterable fields with `filter`, and on the linked Page with `page_id`.',
    inputSchema: { namespace: namespaceParam, type: typeParam, filter: filterParam, page_id: z.string().max(128).optional().describe('Only records linked to this Page.'), include_superseded: z.boolean().optional(), order: orderParam, cursor: cursorParam, limit: limitParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `records/${seg(args.namespace)}/${seg(args.type)}`, listQuery(args)))),
  },
  {
    name: 'read_site_record',
    description: 'Read one site record with its data, linked Page and who changed it last. Sensitive fields are shown only to the roles the type allows (otherwise hidden_fields names them).',
    inputSchema: { namespace: namespaceParam, type: typeParam, record_id: recordId },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `records/${seg(args.namespace)}/${seg(args.type)}/${seg(args.record_id)}`))),
  },
  {
    name: 'add_site_record',
    description:
      'Add a record of one type, validated against the type\'s JSON Schema (list_site_record_types); invalid input answers 400 with every problem and its path. Needs the write permission the type declares (editors and up for the notebook and by default for app types); a disabled or uninstalled app\'s types refuse writes. ' +
      'page_id links the record to a Page where the type allows it. For types that are superseded instead of changed, `supersedes` names the record this one replaces; nothing is ever deleted. Every write keeps a revision.',
    inputSchema: {
      namespace: namespaceParam, type: typeParam,
      data: z.record(z.string(), z.unknown()).describe('The record\'s fields, as the type\'s schema declares them.'),
      page_id: z.string().max(128).optional().describe('The Page the record concerns, where the type links Pages.'),
      id: z.string().max(64).optional().describe('An id of your choice (lowercase letters, digits, - and _); generated when left out.'),
      supersedes: z.string().max(64).optional().describe('The id of the record of the same type this one replaces.'),
    },
    handler: async (args, { client, siteId }) => {
      try {
        const { namespace, type, ...body } = args;
        return ok(await client.post(siteId, `records/${seg(namespace)}/${seg(type)}`, body));
      } catch (error) { return recordFailure(error, 'read_site_record'); }
    },
  },
  {
    name: 'update_site_record',
    description:
      'Change named fields of a record (a null clears one; fields you leave out are kept), or its linked page_id. Validated like add_site_record. Append-only types refuse changes. ' +
      'To supersede a record, set superseded_by to the id of the record that replaces it. Pass expected_updated_at from read_site_record to avoid overwriting someone else\'s change.',
    inputSchema: {
      namespace: namespaceParam, type: typeParam, record_id: recordId,
      data: z.record(z.string(), z.unknown()).optional().describe('The fields to change.'),
      page_id: z.string().max(128).nullable().optional().describe('Link to another Page; null removes the link where the type allows it.'),
      expected_updated_at: expectedUpdatedAt,
    },
    handler: async (args, { client, siteId }) => {
      try {
        const { namespace, type, record_id, ...body } = args;
        return ok(await client.patch(siteId, `records/${seg(namespace)}/${seg(type)}/${seg(record_id)}`, body));
      } catch (error) { return recordFailure(error, 'read_site_record'); }
    },
  },
];

export const notebookTools: ToolDef[] = [
  {
    name: 'read_notebook_document',
    description:
      'Read one notebook document (brief, voice, seo or content_plan) as Markdown, or one section of it with `section` (one of its fixed headings). Before anything is written it answers the empty template (exists: false). ' +
      'Read the brief before writing content, the voice before writing copy, seo before SEO work and content_plan before adding Pages. ' + NOTEBOOK_MODEL,
    inputSchema: { kind: documentKind, section: z.string().max(200).optional().describe('One fixed heading, e.g. "Voice and tone".') },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `notebook/documents/${seg(args.kind)}`, { section: args.section }))),
  },
  {
    name: 'list_notebook_entries',
    description:
      'List notebook entries of one kind, paged (next_cursor): oldest first, except the log, which starts with the newest (set order to choose). Filter with `filter` (rule: area; decision: scope; question: status, asked_of; source: authority) and `page_id` (questions, sources and page notes of one Page). ' +
      'Active rules only unless include_superseded. Read the page_note of a Page before editing it. ' + NOTEBOOK_MODEL,
    inputSchema: { kind: entryKind, filter: filterParam, page_id: z.string().max(128).optional().describe('Only entries about this Page.'), include_superseded: z.boolean().optional().describe('Include superseded rules and decisions.'), order: orderParam, cursor: cursorParam, limit: limitParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `records/notebook/${seg(args.kind)}`, listQuery({ ...args, order: args.order ?? (args.kind === 'log' ? 'newest' : 'oldest') })))),
  },
  {
    name: 'update_notebook_document',
    description:
      'Change a notebook document: replace one section (`section` and `content`, Markdown without ## headings; ### is fine) or the whole document (`markdown`, which must keep every fixed heading as ## and add no others). The first write creates it. Editors and up. ' +
      'Record only what the owner confirmed or what the work established, not guesses. Pass expected_updated_at from read_notebook_document. ' + NOTEBOOK_MODEL,
    inputSchema: {
      kind: documentKind,
      section: z.string().max(200).optional().describe('The fixed heading of the section to replace.'),
      content: z.string().max(40_000).optional().describe('The section\'s new Markdown content, without its heading.'),
      markdown: z.string().max(40_000).optional().describe('The whole document instead of one section.'),
      expected_updated_at: expectedUpdatedAt,
    },
    handler: async (args, { client, siteId }) => {
      try {
        const { kind, ...body } = args;
        return ok(await client.patch(siteId, `notebook/documents/${seg(kind)}`, body));
      } catch (error) { return recordFailure(error, 'read_notebook_document'); }
    },
  },
  {
    name: 'add_notebook_entry',
    description:
      'Add a notebook entry: a rule the owner confirmed (approved_by names who confirmed it; approved_at defaults to now), a decision with its reason, a log line, an open question, a source, or a page_note (with page_id). ' +
      'Record confirmed rules, decisions and sources here as soon as they are confirmed, so every editor and agent of the Site works from them; never keep them only in local files or the chat. ' +
      'To change a rule or decision, add the new one with supersedes: <old id>; the old one stays, marked superseded. ' + NOTEBOOK_MODEL,
    inputSchema: {
      kind: entryKind,
      data: z.record(z.string(), z.unknown()).describe('The entry\'s fields for its kind, e.g. { "text": "Never promise delivery dates", "area": "writing", "approved_by": "Anna Berg" } for a rule.'),
      page_id: z.string().max(128).optional().describe('The Page the entry concerns: required for page_note, optional for question and source.'),
      supersedes: z.string().max(64).optional().describe('Rules and decisions: the id of the entry this one replaces.'),
    },
    handler: async (args, { client, siteId }) => {
      try {
        const { kind, ...body } = args;
        return ok(await client.post(siteId, `records/notebook/${seg(kind)}`, body));
      } catch (error) { return recordFailure(error, 'list_notebook_entries'); }
    },
  },
  {
    name: 'update_notebook_entry',
    description:
      'Change a notebook entry: answer a question (status "answered" and answer), drop it (status "dropped"), edit a page note, correct a source, or edit or supersede a rule or decision (superseded_by: the id of the entry that replaces it). ' +
      'Only the fields you pass change; a null clears one. Log entries are append-only. Pass expected_updated_at from the list. ' + NOTEBOOK_MODEL,
    inputSchema: {
      kind: entryKind, entry_id: recordId,
      data: z.record(z.string(), z.unknown()).optional().describe('The fields to change.'),
      page_id: z.string().max(128).nullable().optional().describe('Move the entry to another Page.'),
      expected_updated_at: expectedUpdatedAt,
    },
    handler: async (args, { client, siteId }) => {
      try {
        const { kind, entry_id, ...body } = args;
        return ok(await client.patch(siteId, `records/notebook/${seg(kind)}/${seg(entry_id)}`, body));
      } catch (error) { return recordFailure(error, 'list_notebook_entries'); }
    },
  },
  {
    name: 'list_notebook_revisions',
    description:
      'The history of a notebook document or entry, newest first: one revision per write (add, update, supersede, restore) with its time and actor. Each revision holds the value before that write; pass revision_id to read it. ' +
      'For a document omit entry_id. A site administrator can put the value back with restore_notebook_revision.',
    inputSchema: {
      kind: kindParam,
      entry_id: recordId.optional().describe('The entry; omit for a document.'),
      revision_id: z.string().max(64).optional().describe('Read this one revision with the previous value.'),
      limit: z.number().int().min(1).max(100).optional(),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const base = `records/notebook/${seg(args.kind)}/${seg(args.entry_id ?? 'default')}/revisions`;
      return ok(args.revision_id ? await client.get(siteId, `${base}/${seg(args.revision_id)}`) : await client.get(siteId, base, { limit: args.limit }));
    }),
  },
  {
    name: 'restore_notebook_revision',
    description:
      'Put a notebook document or entry back to the value it had before revision revision_id (list_notebook_revisions). The restore is itself a write with a revision, so it can be undone. A revision that added an entry cannot be restored (entries are never deleted), and log entries are not restored. Site administrators only.',
    inputSchema: { kind: kindParam, entry_id: recordId.optional().describe('The entry; omit for a document.'), revision_id: z.string().max(64) },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, `records/notebook/${seg(args.kind)}/${seg(args.entry_id ?? 'default')}/revisions/${seg(args.revision_id)}/restore`, {}))),
  },
];
