// The export of form submissions a source keeps when it transfers a site with
// `export_then_delete`.
//
// Built with the same listing the portal, the API and MCP show submissions
// with (form-submissions.ts `listFormSubmissions`, as an administrator, spam
// included), page by page, into the source Organization: a header document
// and numbered parts, each well under the store's document limit. The
// transfer does not remove a submission before the export is complete. The
// export expires after SITE_TRANSFER_EXPORT_RETENTION_DAYS.

import { SITE_TRANSFER_EXPORT_RETENTION_DAYS, paths, siteTransferPaths } from '@typeroll/shared';
import { getStore } from '../datastore';
import { listFormSubmissions } from '../form-submissions';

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

interface ExportPart { form_id: string | null; fields: unknown; submissions: unknown[]; delete_at: string }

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
      const data: ExportPart = { form_id: formId, fields: page.fields, submissions: items, delete_at: deleteAt };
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
    for (const [n, items] of split(loose).entries()) {
      const data: ExportPart = { form_id: null, fields: null, submissions: items, delete_at: deleteAt };
      await store.setDoc(siteTransferPaths.exportPart(input.orgId, input.transferId, `9999-without-form-${n}`), data as unknown as Record<string, unknown>);
      operations++;
      exported += items.length;
    }
  }
  const parts = await store.listDocs<ExportPart>(siteTransferPaths.exportParts(input.orgId, input.transferId));
  const total = parts.reduce((sum, part) => sum + (Array.isArray(part.submissions) ? part.submissions.length : 0), 0);
  const done = index >= forms.length;
  await store.updateDoc(headerPath, { parts: parts.length, submissions: total, forms, ...(done ? { complete: true, completed_at: new Date(now).toISOString() } : {}) });
  return { done, cursor: done ? null : `${index}:${listCursor ?? ''}`, exported, operations };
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
      parts.forEach((part, i) => controller.enqueue(encoder.encode(`${i ? ',' : ''}${JSON.stringify({ form_id: part.form_id, fields: part.fields, submissions: part.submissions })}`)));
      controller.enqueue(encoder.encode(']}'));
      controller.close();
    },
  });
}
