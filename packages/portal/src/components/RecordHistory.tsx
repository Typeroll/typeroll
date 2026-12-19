// A site record's history: one revision per write, newest first, each with
// the value the record had before it. Everyone who reads the record reads
// its history; Site administrators restore a revision (the restore is a
// write with its own revision, so it can be undone).

import { useEffect, useState } from 'react';
import { displayValue, fieldLabel, formatWhen, recordRequest, recordsApi, typeFields, type RecordItem, type RecordTypeView } from './site-records-model';
import { confirmInPage } from '../lib/confirm-dialog';

interface RevisionSummary { id: string; created_at: string; created_by: string; action: 'add' | 'update' | 'supersede' | 'restore'; restored_from?: string; previous_chars?: number }
interface RevisionDetail { previous: { data: Record<string, unknown>; page_id: string | null; hidden_fields?: string[] } | null }

const ACTION_TEXT: Record<RevisionSummary['action'], string> = { add: 'Added', update: 'Changed', supersede: 'Superseded', restore: 'Restored' };

export interface RecordHistoryProps {
  siteId: string;
  view: RecordTypeView;
  recordId: string;
  /** Called with the record after a restore. */
  onRestored?: (record: RecordItem) => void;
}

export default function RecordHistory({ siteId, view, recordId, onRestored }: RecordHistoryProps) {
  const { definition } = view;
  const [revisions, setRevisions] = useState<RevisionSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, RevisionDetail | 'loading'>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  async function load() {
    const result = await recordRequest<{ revisions: RevisionSummary[]; total: number }>(`${recordsApi(siteId, definition, recordId, 'revisions')}?limit=20`);
    if (!result.ok) { setError(result.body.error ?? 'The history could not be loaded.'); return; }
    setRevisions(result.body.revisions); setTotal(result.body.total); setError(null);
  }
  useEffect(() => { void load(); }, [siteId, definition.namespace, definition.type, recordId]);

  async function toggle(revision: RevisionSummary) {
    if (open[revision.id]) { setOpen(({ [revision.id]: _gone, ...rest }) => rest); return; }
    setOpen(current => ({ ...current, [revision.id]: 'loading' }));
    const result = await recordRequest<{ revision: RevisionDetail }>(recordsApi(siteId, definition, recordId, 'revisions', revision.id));
    if (!result.ok) { setError(result.body.error ?? 'The revision could not be loaded.'); setOpen(({ [revision.id]: _gone, ...rest }) => rest); return; }
    setOpen(current => ({ ...current, [revision.id]: result.body.revision }));
  }

  async function restore(revision: RevisionSummary) {
    if (!await confirmInPage({ title: `Restore the ${definition.label.toLowerCase()} as it was before this change?`, body: ['The current version stays in the history.'], confirmLabel: 'Restore this version' })) return;
    setBusy(revision.id); setStatus(null);
    const result = await recordRequest<{ record: RecordItem }>(recordsApi(siteId, definition, recordId, 'revisions', revision.id, 'restore'), { method: 'POST' });
    setBusy(null);
    if (!result.ok) { setError(result.body.error ?? 'Restoring failed.'); return; }
    setStatus('Restored. The restore is in the history too.');
    onRestored?.(result.body.record);
    await load();
  }

  if (error && !revisions) return <p className="records-error" role="alert">{error}</p>;
  if (!revisions) return <p className="records-muted" role="status">Loading the history…</p>;
  const fields = typeFields(definition);
  return (
    <div className="records-history" data-record-history={recordId}>
      <h4 className="records-history__title">History <span className="records-muted">· {total} change{total === 1 ? '' : 's'}{total > revisions.length ? `, latest ${revisions.length} shown` : ''}</span></h4>
      {error && <p className="records-error" role="alert">{error}</p>}
      {status && <p className="records-status" role="status">{status}</p>}
      <ol className="records-history__list">
        {revisions.map(revision => {
          const detail = open[revision.id];
          return (
            <li key={revision.id} data-revision={revision.id}>
              <div className="records-history__row">
                <span><strong>{ACTION_TEXT[revision.action]}</strong> {formatWhen(revision.created_at)} <span className="records-muted">by {revision.created_by || 'unknown'}</span></span>
                <span className="records-history__actions">
                  {revision.action !== 'add' && <button type="button" className="btn btn--ghost btn--sm" aria-expanded={!!detail} onClick={() => void toggle(revision)}>{detail ? 'Hide earlier version' : 'Earlier version'}</button>}
                  {view.restorable && revision.action !== 'add' && <button type="button" className="btn btn--secondary btn--sm" disabled={busy !== null} onClick={() => void restore(revision)}>{busy === revision.id ? 'Restoring…' : 'Restore'}</button>}
                </span>
              </div>
              {detail === 'loading' && <p className="records-muted" role="status">Loading…</p>}
              {detail && detail !== 'loading' && detail.previous && (
                definition.shape === 'document'
                  ? <pre className="records-history__markdown">{String(detail.previous.data.markdown ?? '')}</pre>
                  : <dl className="records-details">
                    {Object.entries(detail.previous.data).filter(([, value]) => value !== undefined && value !== null && value !== '').map(([key, value]) => (
                      <div key={key}><dt>{fieldLabel(key, fields[key])}</dt><dd>{displayValue(fields[key], value)}</dd></div>
                    ))}
                  </dl>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
