// Answering a notebook question: the answer and its status in one change
// (answered, or dropped when it no longer needs one). A list action for
// SiteRecordList, used by the Notebook area and the editor's Page panel.

import { useId, useState } from 'react';
import type { RecordAction } from './SiteRecordList';
import { recordRequest, recordsApi, type RecordItem, type RecordTypeView } from './site-records-model';

export function QuestionAnswerForm({ siteId, view, record, onSaved, onCancel }: { siteId: string; view: RecordTypeView; record: RecordItem; onSaved: (record: RecordItem) => void; onCancel: () => void }) {
  const id = useId();
  const [answer, setAnswer] = useState(typeof record.data.answer === 'string' ? record.data.answer : '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(status: 'answered' | 'dropped' | 'open') {
    if (status === 'answered' && !answer.trim()) { setError('Write the answer first.'); document.getElementById(`${id}-answer`)?.focus(); return; }
    setBusy(true); setError(null);
    const result = await recordRequest<{ record: RecordItem }>(recordsApi(siteId, view.definition, record.id), {
      method: 'PATCH', body: { data: { status, answer: answer.trim() || null }, expected_updated_at: record.updated_at },
    });
    setBusy(false);
    if (!result.ok) { setError(result.body.code === 'record_changed' ? 'Someone changed this question after you opened it. Reload and try again.' : result.body.error ?? 'Saving failed.'); return; }
    onSaved(result.body.record);
  }

  const status = record.data.status;
  return (
    <form className="records-form" data-question-answer onSubmit={event => { event.preventDefault(); void save('answered'); }}>
      <div className="records-field">
        <label htmlFor={`${id}-answer`}>Answer</label>
        <textarea id={`${id}-answer`} rows={3} maxLength={4000} value={answer} onChange={event => { setAnswer(event.target.value); setError(null); }}
          aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} />
      </div>
      {error && <p className="records-form__error" role="alert" id={`${id}-error`}>{error}</p>}
      <div className="records-form__actions">
        <button type="submit" className="btn btn--sm" disabled={busy}>Save answer</button>
        {status !== 'dropped' && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void save('dropped')}>Drop question</button>}
        {status !== 'open' && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void save('open')}>Reopen</button>}
        <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/** The list action that opens the answer form, for people who write. */
export function answerAction(siteId: string, view: RecordTypeView): RecordAction[] {
  if (!view.writable) return [];
  return [{
    label: record => record.data.status === 'open' || !record.data.status ? 'Answer' : 'Change answer',
    when: () => true,
    render: ({ record, replace, close }) => <QuestionAnswerForm siteId={siteId} view={view} record={record} onCancel={close} onSaved={saved => { replace(saved); close(); }} />,
  }];
}
