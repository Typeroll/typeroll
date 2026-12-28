// What a person is told after a save: whether visitors see the change yet, and
// the choice to publish now. Editors call announceSaved; SavedNotice (in
// AppLayout) shows it.

import { visibilityMessage, visibleTime, waitingPlaces, type Visibility, type VisibilityTranslator } from '../lib/visibility';
import { ENGLISH, type CoreT } from './publishing-text';

export const SAVED_EVENT = 'typeroll:content-saved';
export const PUBLISHED_EVENT = 'typeroll:site-published';
/** Sent when saved content is changed again: what the notice said about the save is no longer what the editor holds. */
export const EDITED_EVENT = 'typeroll:content-edited';

export interface SavedDetail {
  action?: 'saved' | 'deleted';
  /** The publish status after the save, for content that has one. */
  status?: string;
  /** The status before a status change. */
  was?: string;
  /** The page or record that was saved, and what visitors see of it: the save's own answer. */
  page_id?: string;
  visibility?: Visibility;
  /** Part of what was saved is on the live site already (live fields). */
  partlyLive?: boolean;
  /** Settings: not every setting changes what visitors see. */
  settings?: boolean;
  /** Saved without the person asking (autosave). Not shown again once dismissed. */
  auto?: boolean;
}

export interface SavedContext {
  canPublish: boolean;
  /** The name of the version being edited, when it is not the main one. */
  version?: string;
  /** The reader's language: the notice's words (`core.saved.`), what the save said about visibility, and their locale for a time. English without them. */
  t?: CoreT;
  visibility?: VisibilityTranslator;
  locale?: string;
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
  const t = context.t ?? ENGLISH;
  const by = context.canPublish ? '' : ` ${t('core.saved.by_publisher')}`;
  // The save said what visitors see. Only what still waits for the site is a reason to publish.
  if (detail.visibility && detail.visibility.state !== 'unknown') {
    const seen = detail.visibility, waits = seen.settled && !seen.site.publishing_now && (seen.state === 'waiting' || seen.state === 'leaving' && seen.waits_for_publication.length > 0 || waitingPlaces(seen).length > 0);
    return { text: `${visibilityMessage(seen, { time: context.locale ? iso => visibleTime(iso, context.locale) : visibleTime, brief: true, t: context.visibility })}${waits ? by : ''}`, publish: waits && context.canPublish };
  }
  const visible = ships(detail.status);
  const removed = detail.action === 'deleted' || (!visible && detail.was !== undefined && ships(detail.was));
  if (!visible && !removed) return { text: t(detail.status === 'draft' ? 'core.saved.message.draft' : 'core.saved.message.hidden'), publish: false };
  // With a version open, the sentence names its address.
  const kind = removed ? (detail.action === 'deleted' ? 'deleted' : 'unpublished') : detail.partlyLive ? 'partly_live' : detail.settings ? 'settings' : 'visible';
  const text = context.version ? t(`core.saved.message.${kind}_version`, { version: context.version }) : t(`core.saved.message.${kind}`);
  return { text: `${text}${by}`, publish: context.canPublish };
}

/** Whether the notice appears: an autosave does not bring back a notice the person has closed. */
export const showsNotice = (detail: SavedDetail, dismissed: boolean): boolean => !(detail.auto && dismissed);
