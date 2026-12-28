// A site record's history: one revision per write, newest first, each with
// the value the record had before it. Everyone who reads the record reads
// its history; Site administrators restore a revision (the restore is a
// write with its own revision, so it can be undone).

import { useEffect, useState } from 'react';
import { displayValue, fieldLabel, formatWhen, recordRequest, recordsApi, typeFields, typeLabelInSentence, type RecordItem, type RecordTypeView } from './site-records-model';
import { useRecordWords } from './record-words';
import { confirmInPage } from '../lib/confirm-dialog';

interface RevisionSummary { id: string; created_at: string; created_by: string; action: 'add' | 'update' | 'supersede' | 'restore'; restored_from?: string; previous_chars?: number }
interface RevisionDetail { previous: { data: Record<string, unknown>; page_id: string | null; hidden_fields?: string[] } | null }


export interface RecordHistoryProps {
  siteId: string;
  view: RecordTypeView;
  recordId: string;
  /** Called with the record after a restore. */
  onRestored?: (record: RecordItem) => void;
}

export default function RecordHistory({ siteId, view, recordId, onRestored }: RecordHistoryProps) {
  const { definition } = view;
  const { t, locale } = useRecordWords();
  const [revisions, setRevisions] = useState<RevisionSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, RevisionDetail | 'loading'>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  async function load() {
    const result = await recordRequest<{ revisions: RevisionSummary[]; total: number }>(`${recordsApi(siteId, definition, recordId, 'revisions')}?limit=20`, {}, t);
    if (!result.ok) { setError(result.body.error ?? t('content.shared.records.history_load_failed')); return; }
    setRevisions(result.body.revisions); setTotal(result.body.total); setError(null);
  }
  useEffect(() => { void load(); }, [siteId, definition.namespace, definition.type, recordId]);

  async function toggle(revision: RevisionSummary) {
    if (open[revision.id]) { setOpen(({ [revision.id]: _gone, ...rest }) => rest); return; }
    setOpen(current => ({ ...current, [revision.id]: 'loading' }));
    const result = await recordRequest<{ revision: RevisionDetail }>(recordsApi(siteId, definition, recordId, 'revisions', revision.id), {}, t);
    if (!result.ok) { setError(result.body.error ?? t('content.shared.records.revision_load_failed')); setOpen(({ [revision.id]: _gone, ...rest }) => rest); return; }
    setOpen(current => ({ ...current, [revision.id]: result.body.revision }));
  }

  async function restore(revision: RevisionSummary) {
    if (!await confirmInPage({ title: t('content.shared.records.restore_title', { type: typeLabelInSentence(definition, t) }), body: [t('content.shared.records.restore_body')], confirmLabel: t('content.shared.records.restore_confirm') })) return;
    setBusy(revision.id); setStatus(null);
    const result = await recordRequest<{ record: RecordItem }>(recordsApi(siteId, definition, recordId, 'revisions', revision.id, 'restore'), { method: 'POST' }, t);
    setBusy(null);
    if (!result.ok) { setError(result.body.error ?? t('content.shared.records.restore_failed')); return; }
    setStatus(t('content.shared.records.restored_note'));
    onRestored?.(result.body.record);
    await load();
  }

  if (error && !revisions) return <p className="records-error" role="alert">{error}</p>;
  if (!revisions) return <p className="records-muted" role="status">{t('content.shared.records.loading_history')}</p>;
  const fields = typeFields(definition);
  return (
    <div className="records-history" data-record-history={recordId}>
      <h4 className="records-history__title">{t('content.shared.records.history')} <span className="records-muted">· {t('content.shared.records.changes', { count: total })}{total > revisions.length ? `, ${t('content.shared.records.latest_shown', { count: revisions.length })}` : ''}</span></h4>
      {error && <p className="records-error" role="alert">{error}</p>}
      {status && <p className="records-status" role="status">{status}</p>}
      <ol className="records-history__list">
        {revisions.map(revision => {
          const detail = open[revision.id];
          return (
            <li key={revision.id} data-revision={revision.id}>
              <div className="records-history__row">
                <span><strong>{t(`content.shared.records.action.${revision.action}`)}</strong> {formatWhen(revision.created_at, locale)} <span className="records-muted">{t('content.shared.records.by_who', { who: revision.created_by || t('content.shared.records.unknown') })}</span></span>
                <span className="records-history__actions">
                  {revision.action !== 'add' && <button type="button" className="btn btn--ghost btn--sm" aria-expanded={!!detail} onClick={() => void toggle(revision)}>{detail ? t('content.shared.records.hide_earlier') : t('content.shared.records.earlier')}</button>}
                  {view.restorable && revision.action !== 'add' && <button type="button" className="btn btn--secondary btn--sm" disabled={busy !== null} onClick={() => void restore(revision)}>{busy === revision.id ? t('content.shared.records.restoring') : t('content.shared.records.restore')}</button>}
                </span>
              </div>
              {detail === 'loading' && <p className="records-muted" role="status">{t('content.shared.records.loading')}</p>}
              {detail && detail !== 'loading' && detail.previous && (
                definition.shape === 'document'
                  ? <pre className="records-history__markdown">{String(detail.previous.data.markdown ?? '')}</pre>
                  : <dl className="records-details">
                    {Object.entries(detail.previous.data).filter(([, value]) => value !== undefined && value !== null && value !== '').map(([key, value]) => (
                      <div key={key}><dt>{fieldLabel(key, fields[key], t)}</dt><dd>{displayValue(fields[key], value, locale, t)}</dd></div>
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
