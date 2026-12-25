// Export of one form's submissions as a CSV or JSON file, shared by the
// portal's Forms UI, the v1 API and MCP.
//
// Who may: whoever may read the submissions (the `forms` capability). Spam is
// left out unless asked for, and only an administrator may ask, as in the
// list (lib/form-submissions.ts).
//
// Bounds. A response holds at most EXPORT_MAX_ROWS rows and EXPORT_MAX_BYTES
// of answers, and reads at most EXPORT_MAX_SCANNED stored submissions, in
// pages of EXPORT_SCAN_PAGE from the store, so a form of any size costs a
// request a bounded amount of memory and time. When more remain, the response
// carries a cursor and the next request continues after it. A response that
// stopped at the reading bound may hold few rows or none and still carry a
// cursor: a caller follows the cursor until there is none, whatever the
// number of rows in a part.
//
// Order. Rows come in the order of their ids. An id normally starts with its
// creation time, so that is the order of arrival and a cursor stays valid
// while new submissions arrive. The exception is a submission that was held
// during a site transfer and replayed afterwards (lib/forms/steps-pipeline.ts
// gives it a random id before it is stored): it sorts by that id, not by its
// time, so it is out of place in the file, and one written behind the cursor
// while an export in several parts is running is missing from that export.
// `created_at` is right in every row; sort on it when the order matters.
//
// Columns, in this order: submission_id, created_at (ISO 8601, UTC), status
// (complete or partial), spam_status (empty, flagged, marked or cleared),
// spam_reasons, then one column per field of the form as it is now, in form
// order, then one per answer key that only older submissions have (sorted by
// name), then for each consent checkbox its recorded wording and time. A
// field whose name is also a column above is headed `data.<name>`.
//
// Left out on purpose: the visitor's IP address and browser (no longer stored;
// older documents may carry them), the spam score and the protocol signals,
// who reviewed a spam decision, retention and TTL timestamps, the state of
// app actions and webhook deliveries, campaign values, and private
// questionnaire responses (`intake`), which have their own administrator-only
// route. Expired submissions are never exported.
//
// CSV: RFC 4180 (fields with a comma, quote, CR or LF are quoted, quotes
// doubled, CRLF line ends), UTF-8 with a byte order mark so that Excel reads
// it as UTF-8. A list answer is joined with ", ". Spreadsheet formulas are
// neutralised: a cell whose first character is a tab or carriage return, or
// whose first character after leading whitespace is `=`, `+`, `-` or `@`
// (or the full-width form of one), is prefixed with a single quote, so `=1+1`
// arrives as `'=1+1`. The same is done inside a cell after a semicolon, tab,
// carriage return or line feed (`x;=1` arrives as `x;'=1`), because a
// spreadsheet whose locale separates fields with a semicolon, or an import
// set to another separator, starts a new cell there. That also prefixes a
// negative number and a phone number written with `+`; the JSON export has
// the values as they were submitted.

import { paths } from '@typeroll/shared';
import type { Form, FormSubmission } from '@typeroll/shared';
import { getStore } from './datastore';
import { isSpam, loadRetentionDays, spamFilter, submissionExpired, submissionFields, type SpamFilter } from './form-submissions';

const utf8 = new TextEncoder();

/** Rows one response holds at most; also the default. */
export const EXPORT_MAX_ROWS = 5000;
/** Answers and consent wordings one response holds at most, in UTF-8 bytes of their JSON. The row that passes it is the last. */
export const EXPORT_MAX_BYTES = 8 * 1024 * 1024;
/** Stored submissions one request reads at most, whether or not they end up in the export. */
export const EXPORT_MAX_SCANNED = 20_000;
/** Submissions per read from the store. */
export const EXPORT_SCAN_PAGE = 200;

export type ExportFormat = 'csv' | 'json';

/** The columns before the answers. A field with one of these names is headed `data.<name>`. */
export const EXPORT_SYSTEM_COLUMNS = ['submission_id', 'created_at', 'status', 'spam_status', 'spam_reasons'] as const;

/** One submission as the JSON export holds it: values as they were submitted. */
export interface ExportRow {
  submission_id: string;
  /** ISO 8601, UTC. */
  created_at: string;
  status: 'complete' | 'partial';
  /** null for a submission the spam checks never held. */
  spam_status: 'flagged' | 'marked' | 'cleared' | null;
  spam_reasons: string[];
  /** Every column of the export that is an answer, in column order; null where the submission has none. */
  data: Record<string, unknown>;
  /** The wording of each ticked consent checkbox, when the submission recorded it. */
  consents: Record<string, { text: string; accepted_at: string | null }>;
}

export interface SubmissionsExportPage {
  form_id: string;
  form_name: string;
  /** Answer columns: the form's current fields in form order, then keys only older submissions have. */
  fields: string[];
  /** Consent checkboxes with a recorded wording in this page, or on the form now. */
  consent_fields: string[];
  rows: ExportRow[];
  /** Pass as `cursor` to continue; null when this page ends the export. */
  next_cursor: string | null;
  spam: SpamFilter;
  from: string | null;
  to: string | null;
}

export class SubmissionsExportError extends Error {
  constructor(message: string, readonly status = 400, readonly code = 'invalid_export_request') { super(message); }
}

type StoredSubmission = FormSubmission & { id: string; intake?: unknown };

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const DAY_MS = 86_400_000;

/**
 * A `from` or `to` bound in ms. A date (`2026-03-01`) is that UTC day: its
 * first millisecond as `from`, its last as `to`. A time needs its offset
 * (`2026-03-01T08:00:00Z`). Both bounds are inclusive.
 */
export function exportDateBound(raw: string | null | undefined, which: 'from' | 'to'): number | null {
  if (raw == null || raw === '') return null;
  const value = raw.trim();
  const time = DATE_ONLY.test(value) || DATE_TIME.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) {
    throw new SubmissionsExportError(`${which} must be a date (2026-03-01) or a time with its offset (2026-03-01T08:00:00Z).`);
  }
  return DATE_ONLY.test(value) && which === 'to' ? time + DAY_MS - 1 : time;
}

/** The export format from a request value. */
export function exportFormat(raw: string | null | undefined): ExportFormat {
  if (raw == null || raw === '' || raw === 'csv') return 'csv';
  if (raw === 'json') return 'json';
  throw new SubmissionsExportError('format must be "csv" or "json".');
}

function exportLimit(raw: unknown): number {
  if (raw == null || raw === '') return EXPORT_MAX_ROWS;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1) throw new SubmissionsExportError(`limit must be a whole number from 1 to ${EXPORT_MAX_ROWS}.`);
  return Math.min(limit, EXPORT_MAX_ROWS);
}

function encodeCursor(afterId: string): string {
  return Buffer.from(JSON.stringify({ after_id: afterId }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string | null | undefined): string {
  if (!cursor) return '';
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof decoded?.after_id === 'string' && decoded.after_id) return decoded.after_id;
  } catch { /* refused below */ }
  throw new SubmissionsExportError('cursor is not one this export returned.');
}

function isoUtc(value: unknown): string {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
}

export interface SubmissionsExportOptions {
  /** May ask for spam. Others get `spam: exclude` or a refusal. */
  isAdmin: boolean;
  spam?: string | null;
  from?: string | null;
  to?: string | null;
  limit?: unknown;
  cursor?: string | null;
  now?: number;
  /** Smaller bounds, for tests. */
  bounds?: { maxBytes?: number; maxScanned?: number; scanPage?: number };
}

/**
 * One bounded page of a form's submissions in export shape. Throws
 * SubmissionsExportError for an unknown form (404), a request for spam
 * without admin permission (403) or an invalid parameter (400).
 */
export async function exportFormSubmissions(orgId: string, siteId: string, formId: string, options: SubmissionsExportOptions): Promise<SubmissionsExportPage> {
  const store = getStore();
  const form = await store.getDoc<Form>(`${paths.forms(orgId, siteId)}/${formId}`);
  if (!form) throw new SubmissionsExportError('Form not found', 404, 'not_found');
  if (options.spam != null && options.spam !== '' && !['exclude', 'only', 'include'].includes(options.spam)) {
    throw new SubmissionsExportError('spam must be "exclude", "only" or "include".');
  }
  const spam = spamFilter(options.spam);
  // The list quietly shows the inbox to a caller who may not see spam. A file
  // that is read later must not look complete when it is not, so this refuses.
  if (spam !== 'exclude' && !options.isAdmin) {
    throw new SubmissionsExportError('Only an administrator can export submissions kept as spam.', 403, 'admin_required');
  }
  const from = exportDateBound(options.from, 'from');
  const to = exportDateBound(options.to, 'to');
  if (from !== null && to !== null && from > to) throw new SubmissionsExportError('from must not be later than to.');
  const limit = exportLimit(options.limit);
  let after = decodeCursor(options.cursor);
  const days = await loadRetentionDays(orgId, siteId);
  const now = options.now ?? Date.now();

  const maxBytes = options.bounds?.maxBytes ?? EXPORT_MAX_BYTES;
  const maxScanned = options.bounds?.maxScanned ?? EXPORT_MAX_SCANNED;
  const scanPage = options.bounds?.scanPage ?? EXPORT_SCAN_PAGE;
  const collection = paths.submissions(orgId, siteId);
  const ofForm = [{ field: 'form_id', op: '==' as const, value: formId }];

  const kept: StoredSubmission[] = [];
  let bytes = 0;
  let scanned = 0;
  let full = false;
  let more = false;
  scan: for (;;) {
    const page = await store.listDocs<StoredSubmission>(collection, { filters: ofForm, startAfterId: after, limit: scanPage });
    for (const [index, submission] of page.entries()) {
      const created = Date.parse(submission.created_at ?? '');
      const wanted = !('intake' in submission)
        && !submissionExpired(submission as unknown as Record<string, unknown>, days, now)
        && (spam === 'include' || (spam === 'only') === isSpam(submission))
        && (from === null || created >= from) && (to === null || created <= to);
      // The page is full: read on only to learn whether another row follows,
      // so that a complete export never promises a part that would be empty.
      if (full && wanted) { more = true; break scan; }
      if (wanted) {
        kept.push(submission);
        bytes += utf8.encode(JSON.stringify([submission.data ?? {}, submission.consents ?? {}])).byteLength;
        full = kept.length >= limit || bytes >= maxBytes;
      }
      after = submission.id;
      if (++scanned >= maxScanned) {
        // Out of reading budget. More may remain when the store has a document after this one.
        more = index < page.length - 1
          || (page.length === scanPage && (await store.listDocs(collection, { filters: ofForm, startAfterId: after, limit: 1 })).length > 0);
        break scan;
      }
    }
    if (page.length < scanPage) break;
  }

  const current = submissionFields(form);
  const known = new Set(current.map((field) => field.name));
  const older = new Set<string>();
  const consentFields = new Set(current.filter((field) => field.type === 'gdpr_consent').map((field) => field.name));
  for (const submission of kept) {
    for (const key of Object.keys(submission.data ?? {})) if (!known.has(key)) older.add(key);
    for (const key of Object.keys(submission.consents ?? {})) consentFields.add(key);
  }
  const fields = [...current.map((field) => field.name), ...[...older].sort()];

  const rows = kept.map((submission): ExportRow => {
    const data = submission.data ?? {};
    const status = submission.spam?.status;
    return {
      submission_id: submission.id,
      created_at: isoUtc(submission.created_at),
      status: submission.status === 'partial' ? 'partial' : 'complete',
      spam_status: status === 'flagged' || status === 'marked' || status === 'cleared' ? status : null,
      spam_reasons: Array.isArray(submission.spam?.reasons) ? submission.spam.reasons.map(String) : [],
      data: Object.fromEntries(fields.map((name) => [name, Object.hasOwn(data, name) ? data[name] ?? null : null])),
      consents: Object.fromEntries(Object.entries(submission.consents ?? {})
        .filter(([, consent]) => consent && typeof consent.text === 'string')
        .map(([name, consent]) => [name, { text: consent.text, accepted_at: isoUtc(consent.accepted_at) || null }])),
    };
  });

  return {
    form_id: formId,
    form_name: String(form.name ?? formId),
    fields,
    consent_fields: [...consentFields],
    rows,
    next_cursor: more ? encodeCursor(after) : null,
    spam,
    from: from === null ? null : new Date(from).toISOString(),
    to: to === null ? null : new Date(to).toISOString(),
  };
}

// ─── CSV ─────────────────────────────────────────────────────────────────────

/** A cell's text: a list joined with ", ", an object as JSON, nothing for null. */
export function csvCellText(value: unknown): string {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map((item) => csvCellText(item)).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Tab or carriage return first, or `=`, `+`, `-`, `@` (also full-width) first after leading whitespace. */
const FORMULA_START = /^(?:[\t\r]|\s*[=+\-@＝＋－＠])/;
/** The same characters where another separator would start a cell: after a semicolon, tab, carriage return or line feed. */
const FORMULA_INSIDE = /([;\t\r\n])(\s*)(?=[=+\-@＝＋－＠])/g;

/**
 * The text with a single quote in front when a spreadsheet would read it as
 * a formula, and in front of every formula start inside it that follows a
 * character some spreadsheets split cells on.
 */
export function neutralizeFormula(text: string): string {
  const inside = text.replace(FORMULA_INSIDE, "$1$2'");
  return FORMULA_START.test(text) ? `'${inside}` : inside;
}

/** One RFC 4180 field: neutralised, and quoted when it holds a comma, a quote, CR or LF. */
export function csvField(value: unknown): string {
  const text = neutralizeFormula(csvCellText(value));
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const BOM = '\uFEFF';

/** The header of each answer column: the field name, or `data.<name>` when a column before the answers has that name. */
function answerHeader(name: string): string {
  return (EXPORT_SYSTEM_COLUMNS as readonly string[]).includes(name) ? `data.${name}` : name;
}

/** The column headers of a page's CSV, in order. */
export function exportCsvHeaders(page: Pick<SubmissionsExportPage, 'fields' | 'consent_fields'>): string[] {
  return [
    ...EXPORT_SYSTEM_COLUMNS,
    ...page.fields.map(answerHeader),
    ...page.consent_fields.flatMap((name) => [`${name}.consent_text`, `${name}.consent_accepted_at`]),
  ];
}

/** A page as a CSV file: byte order mark, header row, one row per submission, CRLF after every row. */
export function submissionsCsv(page: Pick<SubmissionsExportPage, 'fields' | 'consent_fields' | 'rows'>): string {
  const lines = [exportCsvHeaders(page).map(csvField).join(',')];
  for (const row of page.rows) {
    lines.push([
      row.submission_id, row.created_at, row.status, row.spam_status ?? '', row.spam_reasons,
      ...page.fields.map((name) => row.data[name]),
      ...page.consent_fields.flatMap((name) => [row.consents[name]?.text ?? '', row.consents[name]?.accepted_at ?? '']),
    ].map(csvField).join(','));
  }
  return `${BOM}${lines.join('\r\n')}\r\n`;
}

// ─── The file ────────────────────────────────────────────────────────────────

/** The form's name as a file name part: ASCII letters, digits and hyphens; the form id when nothing is left. */
export function exportFileSlug(name: string, formId: string): string {
  const slug = (text: string) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return slug(name) || slug(formId) || 'form';
}

/** `<form name>-submissions-<date>.<format>`, with the UTC date of the export. */
export function exportFileName(page: Pick<SubmissionsExportPage, 'form_name' | 'form_id'>, format: ExportFormat, now = new Date()): string {
  return `${exportFileSlug(page.form_name, page.form_id)}-submissions-${now.toISOString().slice(0, 10)}.${format}`;
}

/**
 * The export as a download: the CSV file, or a JSON array of rows. How many
 * rows it holds and the cursor of the next part travel in response headers,
 * so the body stays a plain file.
 */
export function submissionsExportResponse(page: SubmissionsExportPage, format: ExportFormat): Response {
  const body = format === 'csv' ? submissionsCsv(page) : `${JSON.stringify(page.rows)}\n`;
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${exportFileName(page, format)}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Typeroll-Export-Rows': String(page.rows.length),
      'Typeroll-Export-Complete': page.next_cursor ? 'false' : 'true',
      ...(page.next_cursor ? { 'Typeroll-Export-Next-Cursor': page.next_cursor } : {}),
    },
  });
}

/**
 * The same page as a JSON object with its cursor in the body, for callers
 * that cannot read response headers or keep a file (MCP). `rows` for JSON,
 * `csv` (the file's text) for CSV.
 */
export function submissionsExportEnvelope(page: SubmissionsExportPage, format: ExportFormat): Record<string, unknown> {
  return {
    form_id: page.form_id,
    format,
    filename: exportFileName(page, format),
    spam: page.spam,
    from: page.from,
    to: page.to,
    columns: exportCsvHeaders(page),
    row_count: page.rows.length,
    complete: page.next_cursor === null,
    next_cursor: page.next_cursor,
    ...(format === 'csv' ? { csv: submissionsCsv(page) } : { rows: page.rows }),
  };
}

/**
 * Read the request's parameters and answer with the export, or with the
 * refusal as JSON. The caller has checked the `forms` capability.
 * `envelope=true` answers with submissionsExportEnvelope instead of a file.
 */
export async function submissionsExportFromRequest(orgId: string, siteId: string, formId: string, url: URL, isAdmin: boolean): Promise<Response> {
  const query = url.searchParams;
  try {
    const format = exportFormat(query.get('format'));
    const page = await exportFormSubmissions(orgId, siteId, formId, {
      isAdmin, spam: query.get('spam'), from: query.get('from'), to: query.get('to'), limit: query.get('limit'), cursor: query.get('cursor'),
    });
    if (query.get('envelope') === 'true') {
      return new Response(JSON.stringify(submissionsExportEnvelope(page, format)), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
      });
    }
    return submissionsExportResponse(page, format);
  } catch (error) {
    if (!(error instanceof SubmissionsExportError)) throw error;
    return new Response(JSON.stringify({ error: error.message, code: error.code }), {
      status: error.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  }
}
