// A document record (the notebook's brief, voice, SEO strategy and content
// plan): Markdown with fixed level-2 headings, shown and edited one section
// at a time. Each save replaces that section only (PATCH { section,
// content, expected_updated_at }), so two people editing different sections
// do not overwrite each other, and a change made since reading is refused
// instead of lost. Read-only without write permission; the history lists
// every save and administrators restore an earlier version.

import { useEffect, useId, useState } from 'react';
import { splitMarkdownSections } from '@typeroll/shared';
import RecordHistory from './RecordHistory';
import { formatWhen, recordRequest, recordsApi, type RecordTypeView } from './site-records-model';

interface DocumentView { markdown: string; exists: boolean; headings: string[]; updated_at: string; updated_by: string }

export interface SiteRecordDocumentProps {
  siteId: string;
  view: RecordTypeView;
}

const DOCUMENT_ID = 'default';

export default function SiteRecordDocument({ siteId, view }: SiteRecordDocumentProps) {
  const { definition } = view;
  const baseId = useId();
  const [document, setDocument] = useState<DocumentView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [history, setHistory] = useState(false);

  async function load() {
    const result = await recordRequest<{ document: DocumentView }>(recordsApi(siteId, definition, DOCUMENT_ID));
    if (!result.ok) { setError(result.body.error ?? 'The document could not be loaded.'); return; }
    setDocument(result.body.document); setError(null);
  }
  useEffect(() => { void load(); }, [siteId, definition.namespace, definition.type]);

  if (error) return <p className="records-error" role="alert">{error}</p>;
  if (!document) return <p className="records-muted" role="status">Loading…</p>;

  const parsed = splitMarkdownSections(document.markdown);
  const content = (heading: string) => parsed.sections.find(section => section.heading.toLowerCase() === heading.toLowerCase())?.content ?? '';
  const headings = definition.headings ?? document.headings;

  async function save(heading: string) {
    setBusy(true); setSaveError(null);
    const result = await recordRequest<{ document: DocumentView }>(recordsApi(siteId, definition, DOCUMENT_ID), {
      method: 'PATCH', body: { section: heading, content: draft, ...(document?.exists && document.updated_at ? { expected_updated_at: document.updated_at } : {}) },
    });
    setBusy(false);
    if (!result.ok) {
      setSaveError(result.body.code === 'record_changed'
        ? 'Someone changed this document after you opened it. Copy your text, reload the page and apply it again.'
        : result.body.error ?? 'Saving failed.');
      return;
    }
    setDocument(result.body.document);
    setEditing(null);
    setStatus(`${heading} saved.`);
  }

  return (
    <div className="records-document" data-record-document={definition.type}>
      <p className="records-muted records-document__meta">
        {document.exists ? <>Last changed {formatWhen(document.updated_at)}{document.updated_by ? ` by ${document.updated_by}` : ''}</> : view.writable ? 'Nothing written yet. Fill in a section to start.' : 'Nothing written yet.'}
      </p>
      {status && <p className="records-status" role="status">{status}</p>}
      {parsed.preamble && <div className="records-document__section"><div className="records-document__text">{parsed.preamble}</div></div>}
      {headings.map((heading, index) => {
        const text = content(heading);
        const sectionId = `${baseId}-section-${index}`;
        const isEditing = editing === heading;
        return (
          <section key={heading} className="records-document__section" aria-labelledby={sectionId} data-document-section={heading}>
            <div className="records-document__head">
              <h3 id={sectionId}>{heading}</h3>
              {view.writable && !isEditing && (
                <button type="button" className="btn btn--secondary btn--sm" disabled={editing !== null} aria-label={`Edit ${heading}`}
                  onClick={() => { setEditing(heading); setDraft(text); setSaveError(null); setStatus(null); }}>Edit</button>
              )}
            </div>
            {isEditing ? (
              <form className="records-form" onSubmit={event => { event.preventDefault(); void save(heading); }}>
                <label htmlFor={`${sectionId}-text`} className="records-visually-hidden">{heading}</label>
                <textarea id={`${sectionId}-text`} className="records-document__editor" rows={10} value={draft} autoFocus
                  aria-describedby={`${sectionId}-hint${saveError ? ` ${sectionId}-error` : ''}`} aria-invalid={saveError ? true : undefined}
                  onChange={event => setDraft(event.target.value)} />
                <p className="records-field__hint" id={`${sectionId}-hint`}>Markdown. Use ### for subheadings; the section headings are fixed.</p>
                {saveError && <p className="records-form__error" role="alert" id={`${sectionId}-error`}>{saveError}</p>}
                <div className="records-form__actions">
                  <button type="submit" className="btn btn--sm" disabled={busy}>{busy ? 'Saving…' : 'Save section'}</button>
                  <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => { setEditing(null); setSaveError(null); }}>Cancel</button>
                </div>
              </form>
            ) : text
              ? <div className="records-document__text">{text}</div>
              : <p className="records-muted records-document__empty">Empty.</p>}
          </section>
        );
      })}
      {document.exists && (
        <div className="records-document__history">
          <button type="button" className="btn btn--ghost btn--sm" aria-expanded={history} onClick={() => setHistory(open => !open)}>{history ? 'Hide history' : 'History'}</button>
          {history && <RecordHistory siteId={siteId} view={view} recordId={DOCUMENT_ID} onRestored={() => { setEditing(null); void load(); }} />}
        </div>
      )}
    </div>
  );
}
