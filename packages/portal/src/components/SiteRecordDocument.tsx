// A document record (the notebook's brief, voice, SEO strategy and content
// plan): Markdown with fixed level-2 headings, shown and edited one section
// at a time. Each save replaces that section only (PATCH { section,
// content, expected_updated_at }), so two people editing different sections
// do not overwrite each other, and a change made since reading is refused
// instead of lost. Read-only without write permission; the history lists
// every save and administrators restore an earlier version.

import { useEffect, useId, useMemo, useState } from 'react';
import { splitMarkdownSections } from '@typeroll/shared';
import RecordHistory from './RecordHistory';
import { formatWhen, recordRequest, recordsApi, recordWords, type RecordTypeView } from './site-records-model';
import { clientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { builtInText, idKey } from '../i18n/built-in';

interface DocumentView { markdown: string; exists: boolean; headings: string[]; updated_at: string; updated_by: string }

export interface SiteRecordDocumentProps {
  siteId: string;
  view: RecordTypeView;
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels;
}

const DOCUMENT_ID = 'default';

export default function SiteRecordDocument({ siteId, view, labels }: SiteRecordDocumentProps) {
  const t = clientTranslator(english, labels);
  // The record models' own words (a request without an answer), from the same labels.
  const recordT = useMemo(() => recordWords(labels), [labels]);
  const locale = labels && labels.language !== 'en' ? labels.language : undefined;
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
    const result = await recordRequest<{ document: DocumentView }>(recordsApi(siteId, definition, DOCUMENT_ID), {}, recordT);
    if (!result.ok) { setError(result.body.error ?? t('site.notebook.document.load_failed')); return; }
    setDocument(result.body.document); setError(null);
  }
  useEffect(() => { void load(); }, [siteId, definition.namespace, definition.type]);

  if (error) return <p className="records-error" role="alert">{error}</p>;
  if (!document) return <p className="records-muted" role="status">{t('site.common.loading')}</p>;

  const parsed = splitMarkdownSections(document.markdown);
  const content = (heading: string) => parsed.sections.find(section => section.heading.toLowerCase() === heading.toLowerCase())?.content ?? '';
  const headings = definition.headings ?? document.headings;
  // The notebook's fixed headings are shown in the person's language. The document keeps them in English: a
  // section is found and saved by its stored heading, and agents read the same Markdown. A type of an app keeps its own.
  const shown = (heading: string) => (definition.namespace === 'notebook' ? builtInText(english, t, `site.notebook.heading.${idKey(heading.toLowerCase())}`, heading) : heading);

  async function save(heading: string) {
    setBusy(true); setSaveError(null);
    const result = await recordRequest<{ document: DocumentView }>(recordsApi(siteId, definition, DOCUMENT_ID), {
      method: 'PATCH', body: { section: heading, content: draft, ...(document?.exists && document.updated_at ? { expected_updated_at: document.updated_at } : {}) },
    }, recordT);
    setBusy(false);
    if (!result.ok) {
      setSaveError(result.body.code === 'record_changed'
        ? t('site.notebook.document.changed')
        : result.body.error ?? t('site.notebook.document.save_failed'));
      return;
    }
    setDocument(result.body.document);
    setEditing(null);
    setStatus(t('site.notebook.document.section_saved', { heading: shown(heading) }));
  }

  return (
    <div className="records-document" data-record-document={definition.type}>
      <p className="records-muted records-document__meta">
        {document.exists
          ? document.updated_by ? t('site.notebook.document.last_changed_by', { when: formatWhen(document.updated_at, locale), who: document.updated_by }) : t('site.notebook.document.last_changed', { when: formatWhen(document.updated_at, locale) })
          : view.writable ? t('site.notebook.document.nothing_yet_writable') : t('site.notebook.document.nothing_yet')}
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
              <h3 id={sectionId}>{shown(heading)}</h3>
              {view.writable && !isEditing && (
                <button type="button" className="btn btn--secondary btn--sm" disabled={editing !== null} aria-label={t('site.notebook.document.edit_section', { heading: shown(heading) })}
                  onClick={() => { setEditing(heading); setDraft(text); setSaveError(null); setStatus(null); }}>{t('site.common.edit')}</button>
              )}
            </div>
            {isEditing ? (
              <form className="records-form" onSubmit={event => { event.preventDefault(); void save(heading); }}>
                <label htmlFor={`${sectionId}-text`} className="records-visually-hidden">{shown(heading)}</label>
                <textarea id={`${sectionId}-text`} className="records-document__editor" rows={10} value={draft} autoFocus
                  aria-describedby={`${sectionId}-hint${saveError ? ` ${sectionId}-error` : ''}`} aria-invalid={saveError ? true : undefined}
                  onChange={event => setDraft(event.target.value)} />
                <p className="records-field__hint" id={`${sectionId}-hint`}>{t('site.notebook.document.markdown_hint')}</p>
                {saveError && <p className="records-form__error" role="alert" id={`${sectionId}-error`}>{saveError}</p>}
                <div className="records-form__actions">
                  <button type="submit" className="btn btn--sm" disabled={busy}>{busy ? t('site.common.saving') : t('site.notebook.document.save_section')}</button>
                  <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => { setEditing(null); setSaveError(null); }}>{t('site.common.cancel')}</button>
                </div>
              </form>
            ) : text
              ? <div className="records-document__text">{text}</div>
              : <p className="records-muted records-document__empty">{t('site.notebook.document.empty')}</p>}
          </section>
        );
      })}
      {document.exists && (
        <div className="records-document__history">
          <button type="button" className="btn btn--ghost btn--sm" aria-expanded={history} onClick={() => setHistory(open => !open)}>{history ? t('site.notebook.document.hide_history') : t('site.notebook.document.history')}</button>
          {history && <RecordHistory siteId={siteId} view={view} recordId={DOCUMENT_ID} onRestored={() => { setEditing(null); void load(); }} />}
        </div>
      )}
    </div>
  );
}
