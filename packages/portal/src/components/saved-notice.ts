// What a person is told after a save: whether visitors see the change yet, and
// the choice to publish now. Editors call announceSaved; SavedNotice (in
// AppLayout) shows it.

export const SAVED_EVENT = 'typeroll:content-saved';
export const PUBLISHED_EVENT = 'typeroll:site-published';

export interface SavedDetail {
  action?: 'saved' | 'deleted';
  /** The publish status after the save, for content that has one. */
  status?: string;
  /** The status before a status change. */
  was?: string;
  /** A record, when it may be in lists that update without a publication. */
  record?: { content_type?: string; own_page?: boolean };
  /** Part of what was saved is on the live site already (live fields). */
  partlyLive?: boolean;
  /** Settings: not every setting changes what visitors see. */
  settings?: boolean;
  /** Saved without the person asking (autosave). Not shown again once dismissed. */
  auto?: boolean;
}

export interface SavedContext {
  canPublish: boolean;
  /** Content types whose records are in lists that update without a publication. */
  liveTypes?: string[];
  /** The name of the version being edited, when it is not the main one. */
  version?: string;
}

export interface SavedMessage { text: string; publish: boolean }

const ships = (status: string | undefined) => status === undefined || status === 'published' || status === 'unlisted';

export function announceSaved(detail: SavedDetail = {}): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<SavedDetail>(SAVED_EVENT, { detail }));
}

const NEXT_PAGE_KEY = 'typeroll-saved';

/** Tell about the save on the page that opens next (a deleted item's list). */
export function announceSavedOnNextPage(detail: SavedDetail): void {
  try { sessionStorage.setItem(NEXT_PAGE_KEY, JSON.stringify(detail)); } catch { /* Storage is off: no notice. */ }
}

/** A save made before this page opened: from the previous page, or a form that came back with ?saved=1. */
export function takeSavedFromPreviousPage(): SavedDetail | null {
  try {
    const stored = sessionStorage.getItem(NEXT_PAGE_KEY);
    sessionStorage.removeItem(NEXT_PAGE_KEY);
    if (stored) return JSON.parse(stored) as SavedDetail;
  } catch { /* Storage is off. */ }
  const query = new URLSearchParams(window.location.search);
  return query.get('saved') === '1' && !['publishing', 'access'].includes(query.get('section') ?? '') ? { settings: true } : null;
}

export function savedMessage(detail: SavedDetail, context: SavedContext): SavedMessage {
  const visible = ships(detail.status);
  const removed = detail.action === 'deleted' || (!visible && detail.was !== undefined && ships(detail.was));
  const live = Boolean(!context.version && detail.record && detail.record.own_page === false && detail.record.content_type && context.liveTypes?.includes(detail.record.content_type));
  if (!visible && !removed) {
    return { text: `Saved${detail.status === 'draft' ? ' as a draft' : ''}. Visitors don’t see it, and publishing doesn’t include it until its status is Published.`, publish: false };
  }
  const where = context.version ? `at the address of the version “${context.version}” ` : '';
  const next = context.canPublish ? 'the next publication' : 'the next publication, by someone who may publish this site';
  const text = removed
    ? live ? `${detail.action === 'deleted' ? 'Deleted' : 'Saved'}. Lists that update without publishing leave it out within about a minute. Other places change after ${next}.`
      : `${detail.action === 'deleted' ? 'Deleted' : 'Saved'}. Visitors can see it ${where}until ${next}.`
    : live ? `Saved. Lists that update without publishing show it within about a minute. Other places show it after ${next}.`
      : detail.partlyLive ? `Saved. Live fields show within a minute. Everything else shows ${where}after ${next}.`
        : detail.settings ? `Saved. Changes to the website show ${where}after ${next}.`
          : `Saved. Visitors see it ${where}after ${next}.`;
  return { text, publish: context.canPublish };
}

/** Whether the notice appears: an autosave does not bring back a notice the person has closed. */
export const showsNotice = (detail: SavedDetail, dismissed: boolean): boolean => !(detail.auto && dismissed);
