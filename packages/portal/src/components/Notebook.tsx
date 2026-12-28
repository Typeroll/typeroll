// The Notebook area of a Site: one kind at a time (the page's navigation
// chooses it), each read from the server on its own and lists a page at a
// time. Documents are edited section by section; entries use the generic
// record list and form. Everyone with access to the Site reads it; editors
// and up write; administrators restore earlier versions.

import { NOTEBOOK_NAMESPACE } from '@typeroll/shared';
import SiteRecordDocument from './SiteRecordDocument';
import SiteRecordList from './SiteRecordList';
import { answerAction } from './NotebookQuestions';
import { appRecordNote, kindCopy, listsNewestFirst, recordWords, type PageOption, type RecordTypeView } from './site-records-model';
import { SharedLabels } from '../i18n/model-words';
import { clientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import './SiteRecords.css';

export interface NotebookProps {
  siteId: string;
  /** The kind on screen. */
  view: RecordTypeView;
  /** Pages, when the kind names a Page. */
  pages?: PageOption[];
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels;
}

export default function Notebook({ siteId, view, pages, labels }: NotebookProps) {
  const t = clientTranslator(english, labels);
  const { definition } = view;
  const words = recordWords(labels);
  const copy = kindCopy(definition, words);
  const pageHref = (pageId: string) => `/app/sites/${encodeURIComponent(siteId)}/pages/${encodeURIComponent(pageId)}`;
  const isQuestion = definition.namespace === NOTEBOOK_NAMESPACE && definition.type === 'question';
  return (
    <SharedLabels.Provider value={labels ?? null}>
    <div className="records records-notebook" data-notebook-kind={definition.type}>
      <p className="records-intro">{copy.intro}</p>
      {definition.app && <p className="records-muted records-note" data-app-records={definition.app.id}>{appRecordNote(definition, labels && labels.language !== 'en' ? labels.language : undefined, words)}</p>}
      {!view.writable && !definition.read_only && <p className="records-muted records-note" data-notebook-read-only>{definition.app ? t('site.notebook.read_only_records') : t('site.notebook.read_only')}</p>}
      {definition.shape === 'document'
        ? <SiteRecordDocument siteId={siteId} view={view} labels={labels} />
        : <SiteRecordList siteId={siteId} view={view} pages={pages} pageHref={pageHref}
          initialFilters={isQuestion ? { status: 'open' } : undefined}
          order={listsNewestFirst(definition) ? 'newest' : 'oldest'}
          actions={isQuestion ? answerAction(siteId, view, words) : []} />}
    </div>
    </SharedLabels.Provider>
  );
}
