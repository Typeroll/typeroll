// `working_copy_unsaved` (incident 2026-12-21): an agent removed a wrong link
// with update_page but did not save, so the change waited in the page's draft
// until the editor opened the portal and saved it. Every API write that leaves
// an unsaved draft now says so in its answer, with how to save it. Saving
// stays explicit: nothing here saves, and a write that saved gets no warning.
//
// apiResponse (api-auth.ts) applies `withUnsavedWorkingCopyWarnings` to every
// successful API write, so REST and MCP (which calls REST) get the same
// warning from one place. It reads the answer the write route already gives:
// `has_unsaved_changes` (top level, or on `page` / `partial`) unless the write
// reports `saved: true`, and per row of a batch (`results[]` with `staged`
// fields and `saved: false`).

export const WORKING_COPY_UNSAVED = 'working_copy_unsaved';

export interface WorkingCopyUnsavedWarning {
  code: typeof WORKING_COPY_UNSAVED;
  message: string;
  /** The draft that is unsaved; null when the answer does not name it. */
  target: { kind: string; id: string } | null;
  /** How to save it. What visitors then see is in the save's own `visibility`. */
  save_with: ['save: true', 'commit_working_copy'];
}

/** The warning for one unsaved draft. */
export function workingCopyUnsavedWarning(target: { kind: string; id: string } | null, staged?: readonly string[]): WorkingCopyUnsavedWarning {
  const what = target ? `the unsaved draft of ${target.kind} "${target.id}"` : 'unsaved drafts (working copies)';
  const fields = staged?.length ? ` (${staged.join(', ')})` : '';
  const commit = target ? `commit_working_copy with target { kind: "${target.kind}", id: "${target.id}" }` : 'commit_working_copy';
  return {
    code: WORKING_COPY_UNSAVED,
    message: `This change${fields} is in ${what}: it is not saved, and only the portal editor and draft previews show it. ` +
      `When the editor asked for the change, save it now: repeat the write with save: true, or call ${commit} (block tools have no save flag). ` +
      'Then pass on `visibility.message` from its answer: some records are public once saved.',
    target,
    save_with: ['save: true', 'commit_working_copy'],
  };
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function idOf(value: unknown): string | null {
  return isObject(value) && typeof value.id === 'string' && value.id ? value.id : null;
}

/** The draft an API path writes: /pages/{id}, /partials/{id}, /containers/{kind}/{id}, /working-copy/{kind}/{id}. */
export function draftTargetFromPath(path: string | undefined): { kind: string; id: string } | null {
  if (!path) return null;
  const segments = path.split('?')[0]!.split('/').filter(Boolean).map(segment => {
    try { return decodeURIComponent(segment); } catch { return segment; }
  });
  for (let i = 0; i < segments.length - 1; i++) {
    const [name, next, after] = [segments[i], segments[i + 1]!, segments[i + 2]];
    if (name === 'pages' && !['batch-write', 'batch-read', 'create'].includes(next)) return { kind: 'page', id: next };
    if (name === 'partials') return { kind: 'partial', id: next };
    if ((name === 'containers' || name === 'working-copy') && after) return { kind: next, id: after };
  }
  return null;
}

function hasUnsaved(data: Json): boolean {
  if (data.saved === true || data.committed === true) return false;
  return data.has_unsaved_changes === true
    || (isObject(data.page) && data.page.has_unsaved_changes === true)
    || (isObject(data.partial) && data.partial.has_unsaved_changes === true);
}

function addWarning(data: Json, warning: WorkingCopyUnsavedWarning): Json {
  if (data.warnings !== undefined && !Array.isArray(data.warnings)) return data;
  const warnings = (data.warnings as unknown[] | undefined) ?? [];
  if (warnings.some(existing => isObject(existing) && existing.code === WORKING_COPY_UNSAVED)) return data;
  return { ...data, warnings: [...warnings, warning] };
}

/**
 * The answer of a successful write, with a `working_copy_unsaved` warning
 * where it left an unsaved draft. Other answers come back unchanged.
 */
export function withUnsavedWorkingCopyWarnings(data: unknown, request: { method: string; path?: string }): unknown {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method.toUpperCase()) || !isObject(data)) return data;
  if (data.dry_run === true) return data;
  let out = data;
  if (hasUnsaved(data)) {
    const target = idOf(data.page) ? { kind: 'page', id: idOf(data.page)! }
      : idOf(data.partial) ? { kind: 'partial', id: idOf(data.partial)! }
      : draftTargetFromPath(request.path);
    const staged = Array.isArray(data.staged_fields) ? data.staged_fields.filter((field): field is string => typeof field === 'string') : undefined;
    out = addWarning(out, workingCopyUnsavedWarning(target, staged));
  }
  if (Array.isArray(data.results)) {
    const results = data.results.map(row => {
      if (!isObject(row) || row.ok !== true || row.saved === true || !Array.isArray(row.staged) || !row.staged.length) return row;
      const id = typeof row.page_id === 'string' ? row.page_id : null;
      return addWarning(row, workingCopyUnsavedWarning(id ? { kind: 'page', id } : null, row.staged.filter((field): field is string => typeof field === 'string')));
    });
    out = { ...out, results };
  }
  return out;
}
