// A Page's notes and open questions beside the Page in the editors: the
// notebook's Page notes and the open questions that name this Page, read
// from the server when the panel opens. Editors and up add and change them;
// viewers read them. The whole notebook is in the Site's Notebook area.

import { NOTEBOOK_RECORD_TYPES, type SharePermission } from '@typeroll/shared';
import SiteRecordList from './SiteRecordList';
import { answerAction } from './NotebookQuestions';
import { recordTypeView } from './site-records-model';
import './SiteRecords.css';

export interface PageNotesPanelProps {
  siteId: string;
  pageId: string;
  /** The person's permission on the Site: write and up add and change notes. */
  permission: SharePermission;
  /** The editors' dark panels. */
  dark?: boolean;
}

const pageNote = NOTEBOOK_RECORD_TYPES.find(item => item.type === 'page_note')!;
const question = NOTEBOOK_RECORD_TYPES.find(item => item.type === 'question')!;

export default function PageNotesPanel({ siteId, pageId, permission, dark = false }: PageNotesPanelProps) {
  const notes = recordTypeView(pageNote, permission);
  const questions = recordTypeView(question, permission);
  return (
    <div className={`records records-page-notes${dark ? ' records--dark' : ''}`} data-page-notes={pageId}>
      <SiteRecordList siteId={siteId} view={notes} pageId={pageId} compact headingLevel={4} pageSize={10}
        title="Notes on this Page" addLabel="Add note" emptyText="No notes on this Page yet." />
      <SiteRecordList siteId={siteId} view={questions} pageId={pageId} compact headingLevel={4} pageSize={10}
        fixedFilters={{ status: 'open' }} actions={answerAction(siteId, questions)}
        title="Open questions" addLabel="Ask a question" emptyText="No open questions on this Page." />
      <p className="records-muted records-note">
        <a href={`/app/sites/${encodeURIComponent(siteId)}/notebook?kind=page_note`}>Open the Site's notebook</a>
      </p>
    </div>
  );
}
