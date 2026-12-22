// What an editor, REST and MCP see of a source that fills a site with
// records: one object for reading it, fetching, accepting and showing. Types
// only, so the browser uses the same.

import type { Visibility } from '../visibility';

export interface SourceFieldView {
  name: string;
  label: string;
  /** What the site has. Null when it is empty. */
  yours: unknown;
  /** What the source says. */
  theirs: unknown;
  /** The same two as text for people: a record's title instead of its id. */
  yours_text: string;
  theirs_text: string;
  /** Someone changed it here, so it stays also when the rest is accepted. */
  stays: boolean;
}
export interface SourceRecordView { record_id: string; content_type: string; content_type_label: string; title: string; editor_path: string | null }
export interface SourceProposalView extends SourceRecordView {
  id: string;
  /**
   * `new`: not added yet; accepting adds a draft. `changed`: the source says something else than the record.
   * `question`: the app thinks a record of yours is the same as an item of the source. `removed`: you deleted it; accepting adds it again as a draft.
   */
  kind: 'new' | 'changed' | 'question' | 'removed';
  /** The record's status now: `published` means that visitors see it. */
  status: string | null;
  fields: SourceFieldView[];
  note: string | null;
  /** Why it could not be done the last time someone tried. */
  problem: string | null;
}
/** Something you turned down. It comes back when the source says something else, or when you ask for it again. */
export interface SourceDeclinedView extends SourceRecordView { source_id: string; kind: 'changed' | 'new' | 'removed'; fields: SourceFieldView[] }
export interface SourceDraftView extends SourceRecordView {
  fields: Array<{ label: string; text: string }>;
  /** What the app says about it. */
  note: string | null;
  /** Someone has changes of it that are not saved, so it cannot be shown yet. */
  unsaved_changes: boolean;
  visibility: Visibility;
}
export interface SourceResult {
  record_id: string;
  title: string;
  /** `added`, `updated`, `shown`, `already_visible`, `kept`, `declined`, `asked_again`, or `failed` with `code` and `message`. */
  result: 'added' | 'updated' | 'shown' | 'already_visible' | 'kept' | 'declined' | 'asked_again' | 'failed';
  code?: string;
  message?: string;
  /** `needs_records`: show these in the same request, and it can be shown too. */
  needs?: Array<{ record_id: string; title: string }>;
  /** Done, but worth looking at: a record it points to is a draft or has no picture. */
  warnings?: string[];
  visibility?: Visibility;
}
export interface ContentSourceSummary {
  /** The installation. */
  id: string;
  app: { id: string; name: string };
  action_label: string;
  source_name: string;
  content_types: Array<{ id: string; label_singular: string; label_plural: string }>;
  /** The caller may fetch, accept and show. Otherwise `why_not` says why. */
  can_edit: boolean;
  why_not: string | null;
}
export interface ContentSourceView extends ContentSourceSummary {
  state: 'never' | 'fetching' | 'ready' | 'failed';
  fetched_at: string | null;
  /** After this the proposals must be fetched again before they can be accepted. */
  expires_at: string | null;
  expired: boolean;
  problem: { message: string; what_to_do: string } | null;
  /** The app's own words about the last answer. */
  report: string | null;
  warnings: Array<{ code: string; message: string; record_id?: string }>;
  /** Records from the source that no visitor has seen yet. */
  drafts: SourceDraftView[];
  proposals: SourceProposalView[];
  /** Records whose only differences are changes made here. They stay; both values can be read. */
  your_changes: Array<SourceRecordView & { fields: SourceFieldView[] }>;
  /** Items you answered "keep mine" about. */
  keep_mine: Array<SourceRecordView & { source_id: string }>;
  declined: SourceDeclinedView[];
  counts: { drafts: number; new: number; changed: number; questions: number; removed: number; your_changes: number; declined: number; unchanged: number; not_listed: number };
  /** What the request did, record by record. */
  results?: SourceResult[];
  /** All of this in one or two sentences. */
  message: string;
}
/** At most this many records in one request; the portal sends more in several. */
export const MAX_PER_REQUEST = 50;
