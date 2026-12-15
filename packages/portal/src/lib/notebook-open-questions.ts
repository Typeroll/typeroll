// The first open questions of a Site's notebook, for the handover views
// (components/OpenQuestions.tsx). One page of the list, never the whole
// notebook; Page titles only for the questions shown.

import type { SharePermission } from '@typeroll/shared';
import type { OpenQuestion } from '../components/OpenQuestions';
import { notebookType } from './site-records/notebook';
import { listSiteRecords } from './site-records/store';
import type { SiteRecordScope } from './site-records/registry';

export const OPEN_QUESTIONS_SHOWN = 8;

export async function openNotebookQuestions(
  scope: SiteRecordScope,
  permission: SharePermission,
  pageTitle: (pageId: string) => Promise<string | null>,
): Promise<{ questions: OpenQuestion[]; more: boolean }> {
  // One more than shown says whether there are more.
  const list = await listSiteRecords(scope, notebookType('question'), permission, { filters: { status: 'open' }, limit: OPEN_QUESTIONS_SHOWN + 1 });
  const questions: OpenQuestion[] = [];
  for (const record of list.records.slice(0, OPEN_QUESTIONS_SHOWN)) {
    const title = record.page_id ? await pageTitle(record.page_id) : null;
    questions.push({
      id: record.id,
      text: typeof record.data.text === 'string' ? record.data.text : '',
      ...(typeof record.data.asked_of === 'string' && record.data.asked_of ? { asked_of: record.data.asked_of } : {}),
      page: record.page_id && title !== null ? { id: record.page_id, title } : null,
    });
  }
  return { questions, more: list.records.length > OPEN_QUESTIONS_SHOWN };
}
