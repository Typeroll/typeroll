// The export of form submissions a source keeps when it transfers a site with
// `export_then_delete`.
//
// Built with the same listing the portal, the API and MCP show submissions
// with (form-submissions.ts `listFormSubmissions`, as an administrator, spam
// included), page by page, into the source Organization: a header document
// and numbered parts, each well under the store's document limit. The
// transfer does not remove a submission before the export is complete. The
// export expires after SITE_TRANSFER_EXPORT_RETENTION_DAYS.
//
// The listing reads only: a frozen site's expired submissions are not purged
// meanwhile (form-submissions.ts). Each part records a fingerprint of every
// submission it holds. Before the verification and again before anything is
// removed, `reconcileSubmissionsExport` adds a later part for every submission
// of the site that the export does not hold as it is now (written after the
// export, or changed since); a later part's copy replaces an earlier one. A
// submission that expired meanwhile needs no export: it would have been
// deleted anyway, and the export keeps the copy it took.

import { SITE_TRANSFER_EXPORT_RETENTION_DAYS, paths, siteTransferPaths } from '@typeroll/shared';
import { getStore } from '../datastore';
import { adminSubmissionViews, listFormSubmissions, loadRetentionDays, loadSubmissionFields, submissionExpired, submissionFingerprint } from '../form-submissions';

/** A part stays well below the 1.9 MB document limit. */
const PART_BYTES = 1_200_000;

export interface SubmissionsExportHeader {
  transfer_id: string;
  organization_id: string;
  site_id: string;
  site_name: string;
  created_at: string;
  complete: boolean;
  completed_at?: string | null;
  parts: number;
  submissions: number;
  forms: string[];
  delete_at: string;
}

interface ExportPart {
  form_id: string | null; fields: unknown; submissions: unknown[]; delete_at: string;
  /** Submission id → fingerprint of what this part holds of it. */
  fingerprints?: Record<string, string>;
  /** Added after the export completed; replaces earlier copies of the same submissions. */
  late?: boolean;
}

const fingerprintsOf = (items: unknown[]) => Object.fromEntries((items as Array<Record<string, unknown> & { id: string }>)
  .filter(item => typeof item?.id === 'string').map(item => [item.id, submissionFingerprint(item)]));

/** What the export holds: submission id → fingerprint, later parts replacing earlier ones. */
function exportedFingerprints(parts: Array<ExportPart & { id: string }>): Map<string, string> {
  const known = new Map<string, string>();
  for (const part of [...parts].sort((a, b) => a.id.localeCompare(b.id))) {
    for (const [id, fingerprint] of Object.entries(part.fingerprints ?? fingerprintsOf(Array.isArray(part.submissions) ? part.submissions : []))) known.set(id, fingerprint);
  }
  return known;
}

/** Form ids that have submissions or exist, in a stable order. */
async function formIds(orgId: string, siteId: string): Promise<string[]> {
  const store = getStore();
  const [forms, submissions] = await Promise.all([
    store.listDocs(paths.forms(orgId, siteId)),
    store.listDocs<{ form_id?: string }>(paths.submissions(orgId, siteId)),
  ]);
  return [...new Set([...forms.map(form => form.id), ...submissions.map(item => item.form_id).filter((id): id is string => typeof id === 'string')])].sort();
}

/** Submissions in parts that each fit one document. */
function split(submissions: unknown[]): unknown[][] {
  const chunks: unknown[][] = [];
  let chunk: unknown[] = [], size = 0;
  for (const submission of submissions) {
    const bytes = JSON.stringify(submission).length;
    if (chunk.length && size + bytes > PART_BYTES) { chunks.push(chunk); chunk = []; size = 0; }
    chunk.push(submission); size += bytes;
  }
  if (chunk.length) chunks.push(chunk);
  return chunks;
}

/**
 * One bounded slice of the export. `cursor` is `{form index}:{listing cursor}`.
 * Returns done once every form's submissions are stored and the header says complete.
 */
export async function exportSubmissionsSlice(input: {
  transferId: string; orgId: string; siteId: string; siteName: string; cursor: string | null; budget: number; now?: number;
}): Promise<{ done: boolean; cursor: string | null; exported: number; operations: number }> {
  const store = getStore();
  const now = input.now ?? Date.now();
  const headerPath = siteTransferPaths.exportDoc(input.orgId, input.transferId);
  const deleteAt = new Date(now + SITE_TRANSFER_EXPORT_RETENTION_DAYS * 86_400_000).toISOString();
  let header = await store.getDoc<SubmissionsExportHeader>(headerPath);
  if (header?.complete) return { done: true, cursor: null, exported: 0, operations: 1 };
  const forms = await formIds(input.orgId, input.siteId);
  if (!header) {
    const fresh: SubmissionsExportHeader = {
      transfer_id: input.transferId, organization_id: input.orgId, site_id: input.siteId, site_name: input.siteName,
      created_at: new Date(now).toISOString(), complete: false, parts: 0, submissions: 0, forms, delete_at: deleteAt,
    };
    await store.setDoc(headerPath, fresh as unknown as Record<string, unknown>);
    header = { ...fresh, id: input.transferId } as SubmissionsExportHeader & { id: string };
  }
  let [indexText, listCursor] = (input.cursor ?? '0:').split(/:(.*)/s) as [string, string | undefined];
  let index = Number(indexText) || 0;
  let exported = 0, operations = 0;
  while (index < forms.length && operations < input.budget) {
    const formId = forms[index]!;
    const page = await listFormSubmissions(input.orgId, input.siteId, formId, { limit: 200, cursor: listCursor || null, isAdmin: true, spam: 'include' });
    operations += 2;
    const chunks = split(page.submissions);
    for (const items of chunks) {
      // Part ids derive from the position, so a repeated slice overwrites instead of duplicating.
      const part = `${String(index).padStart(4, '0')}-${(listCursor || 'start').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)}-${chunks.indexOf(items)}`;
      const data: ExportPart = { form_id: formId, fields: page.fields, submissions: items, delete_at: deleteAt, fingerprints: fingerprintsOf(items) };
      await store.setDoc(siteTransferPaths.exportPart(input.orgId, input.transferId, part), data as unknown as Record<string, unknown>);
      operations++;
      exported += items.length;
    }
    if (page.next_cursor) listCursor = page.next_cursor;
    else { index++; listCursor = ''; }
  }
  if (index >= forms.length) {
    // Submissions that name no form (no listing shows them) are exported as they are stored.
    const loose = (await store.listDocs<{ form_id?: unknown }>(paths.submissions(input.orgId, input.siteId)))
      .filter(item => typeof item.form_id !== 'string' || !item.form_id);
    operations++;
    const views = await adminSubmissionViews(input.orgId, input.siteId, loose as Array<Record<string, unknown> & { id: string }>);
    const looseFingerprints = fingerprintsOf(views);
    for (const [n, items] of split(loose).entries()) {
      const data: ExportPart = { form_id: null, fields: null, submissions: items, delete_at: deleteAt,
        fingerprints: Object.fromEntries((items as Array<{ id: string }>).map(item => [item.id, looseFingerprints[item.id]!])) };
      await store.setDoc(siteTransferPaths.exportPart(input.orgId, input.transferId, `9999-without-form-${n}`), data as unknown as Record<string, unknown>);
      operations++;
      exported += items.length;
    }
  }
  const parts = await store.listDocs<ExportPart>(siteTransferPaths.exportParts(input.orgId, input.transferId));
  const total = exportedFingerprints(parts).size;
  const done = index >= forms.length;
  await store.updateDoc(headerPath, { parts: parts.length, submissions: total, forms, ...(done ? { complete: true, completed_at: new Date(now).toISOString() } : {}) });
  return { done, cursor: done ? null : `${index}:${listCursor ?? ''}`, exported, operations };
}

/** The site's submissions the export does not hold as they are now (not expired), as administrator views. */
async function missingFromExport(orgId: string, siteId: string, transferId: string, now: number) {
  const store = getStore();
  const [parts, stored, days] = await Promise.all([
    store.listDocs<ExportPart>(siteTransferPaths.exportParts(orgId, transferId)),
    store.listDocs<Record<string, unknown>>(paths.submissions(orgId, siteId)),
    loadRetentionDays(orgId, siteId),
  ]);
  const known = exportedFingerprints(parts);
  const current = stored.filter(item => !submissionExpired(item, days, now));
  const views = await adminSubmissionViews(orgId, siteId, current);
  return { views: views.filter(view => known.get(view.id) !== submissionFingerprint(view as unknown as Record<string, unknown>)), total: known.size };
}

/**
 * Whether the complete export holds every submission of the site as it is now
 * (expired ones excepted). `missing` names those it does not.
 */
export async function checkSubmissionsExport(orgId: string, siteId: string, transferId: string, now = Date.now()): Promise<{ complete: boolean; exported: number; missing: string[] }> {
  const header = await readSubmissionsExportHeader(orgId, transferId);
  if (!header?.complete) return { complete: false, exported: header?.submissions ?? 0, missing: [] };
  const { views, total } = await missingFromExport(orgId, siteId, transferId, now);
  return { complete: true, exported: total, missing: views.map(view => view.id) };
}

/**
 * Add a later part for every submission the complete export does not hold as
 * it is now. Returns how many were added. Safe to repeat.
 */
export async function reconcileSubmissionsExport(orgId: string, siteId: string, transferId: string, now = Date.now()): Promise<number> {
  const store = getStore();
  const header = await readSubmissionsExportHeader(orgId, transferId);
  if (!header?.complete) return 0;
  const { views } = await missingFromExport(orgId, siteId, transferId, now);
  if (!views.length) return 0;
  const byForm = new Map<string | null, typeof views>();
  for (const view of views) {
    const formId = typeof view.form_id === 'string' && view.form_id ? view.form_id : null;
    byForm.set(formId, [...byForm.get(formId) ?? [], view]);
  }
  let n = 0;
  for (const [formId, items] of byForm) {
    const fields = formId ? await loadSubmissionFields(orgId, siteId, formId) : null;
    for (const chunk of split(items)) {
      const data: ExportPart = { form_id: formId, fields, submissions: chunk, delete_at: header.delete_at, fingerprints: fingerprintsOf(chunk), late: true };
      await store.setDoc(siteTransferPaths.exportPart(orgId, transferId, `late-${String(now).padStart(15, '0')}-${String(n++).padStart(4, '0')}`), data as unknown as Record<string, unknown>);
    }
  }
  const parts = await store.listDocs<ExportPart>(siteTransferPaths.exportParts(orgId, transferId));
  await store.updateDoc(siteTransferPaths.exportDoc(orgId, transferId), { parts: parts.length, submissions: exportedFingerprints(parts).size });
  return views.length;
}

export async function readSubmissionsExportHeader(orgId: string, transferId: string): Promise<SubmissionsExportHeader | null> {
  return getStore().getDoc<SubmissionsExportHeader>(siteTransferPaths.exportDoc(orgId, transferId));
}

/** The export as one JSON document, streamed part by part. */
export function submissionsExportStream(orgId: string, transferId: string, header: SubmissionsExportHeader): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const parts = (await getStore().listDocs<ExportPart>(siteTransferPaths.exportParts(orgId, transferId))).sort((a, b) => a.id.localeCompare(b.id));
      const { delete_at: _deleteAt, ...meta } = header as SubmissionsExportHeader & { id?: string };
      void _deleteAt;
      delete (meta as { id?: string }).id;
      controller.enqueue(encoder.encode(`${JSON.stringify({ ...meta, format: 'typeroll-form-submissions-export/1' }).slice(0, -1)},"parts":[`));
      parts.forEach((part, i) => controller.enqueue(encoder.encode(`${i ? ',' : ''}${JSON.stringify({ form_id: part.form_id, fields: part.fields, submissions: part.submissions, ...(part.late ? { late: true } : {}) })}`)));
      controller.enqueue(encoder.encode(']}'));
      controller.close();
    },
  });
}
