// The Notebook area of a Site: one kind at a time (the page's navigation
// chooses it), each read from the server on its own and lists a page at a
// time. Documents are edited section by section; entries use the generic
// record list and form. Everyone with access to the Site reads it; editors
// and up write; administrators restore earlier versions.

import { NOTEBOOK_NAMESPACE } from '@typeroll/shared';
import SiteRecordDocument from './SiteRecordDocument';
import SiteRecordList from './SiteRecordList';
import { answerAction } from './NotebookQuestions';
import { appRecordNote, kindCopy, listsNewestFirst, type PageOption, type RecordTypeView } from './site-records-model';
import './SiteRecords.css';

export interface NotebookProps {
  siteId: string;
  /** The kind on screen. */
  view: RecordTypeView;
  /** Pages, when the kind names a Page. */
  pages?: PageOption[];
}

export default function Notebook({ siteId, view, pages }: NotebookProps) {
  const { definition } = view;
  const copy = kindCopy(definition);
  const pageHref = (pageId: string) => `/app/sites/${encodeURIComponent(siteId)}/pages/${encodeURIComponent(pageId)}`;
  const isQuestion = definition.namespace === NOTEBOOK_NAMESPACE && definition.type === 'question';
  return (
    <div className="records records-notebook" data-notebook-kind={definition.type}>
      <p className="records-intro">{copy.intro}</p>
      {definition.app && <p className="records-muted records-note" data-app-records={definition.app.id}>{appRecordNote(definition)}</p>}
      {!view.writable && !definition.read_only && <p className="records-muted records-note" data-notebook-read-only>You can read {definition.app ? 'these records' : 'the notebook'}. Editors and administrators change {definition.app ? 'them' : 'it'}.</p>}
      {definition.shape === 'document'
        ? <SiteRecordDocument siteId={siteId} view={view} />
        : <SiteRecordList siteId={siteId} view={view} pages={pages} pageHref={pageHref}
          initialFilters={isQuestion ? { status: 'open' } : undefined}
          order={listsNewestFirst(definition) ? 'newest' : 'oldest'}
          actions={isQuestion ? answerAction(siteId, view) : []} />}
    </div>
  );
}
