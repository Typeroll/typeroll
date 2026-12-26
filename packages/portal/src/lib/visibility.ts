// What visitors see of a page or record now, and what waits for a
// publication: one answer for the editors, the lists, REST and MCP, and the
// words for it. Pure, so the browser uses the same sentences as the API.
//
// Two words, never mixed. A record is visible or a draft; only the whole
// site is published. "Visible" is said only of what a live file or the last
// publication was seen to hold (page-visibility.ts decides that).

export type VisibilityState =
  /** Visitors do not see it. */
  | 'draft'
  /** A draft that becomes visible at a set time. */
  | 'scheduled'
  /** Visitors see the saved version. */
  | 'visible'
  /** Saved. Visitors see it, or the change, when the site is published. */
  | 'waiting'
  /** On its way to the live site, or off it: not confirmed yet. */
  | 'updating'
  /** It did not reach the live site, or did not leave it. */
  | 'failed'
  /** Visible by its status, but no list on the site shows it. */
  | 'not_listed'
  /** A draft or deleted, but visitors still see it until the site is published. */
  | 'leaving'
  /** Deleted, and no longer on the site. */
  | 'deleted'
  /** Could not be found out. */
  | 'unknown';

export interface VisibilityPlace {
  /** `own_page`: the record's page; `lists`: every list that includes it; `references`: pages that refer to it; `search`: search on the site and search engines. */
  kind: 'own_page' | 'page' | 'template' | 'header' | 'footer' | 'lists' | 'references' | 'search' | 'file';
  id: string;
  title: string;
  /** `file`: a file beside the site's pages, such as a calendar people subscribe to; its address is absolute. */
  /** The page's address, or null for a place that several pages share. */
  address: string | null;
}

export interface Visibility {
  state: VisibilityState;
  /** Since when visitors see what is saved now. */
  visible_since: string | null;
  /** Lists and pages that show the saved version now. A shared template is one place. */
  shown_in: VisibilityPlace[];
  /** Where the saved version shows, or is taken away, only when the site is published. */
  waits_for_publication: VisibilityPlace[];
  /** Whether visitors see an earlier version somewhere meanwhile. Null when that is not known. */
  earlier_version_visible: boolean | null;
  /** Saving this record with the status `published` changes what visitors see at once, without a publication. */
  live_on_save: boolean;
  /** An unsaved draft exists. Everything else here is about the saved version. */
  unsaved_changes: boolean;
  /** False while a live file is being written: ask again in a few seconds. */
  settled: boolean;
  /** What went wrong on the way to the live site, and what to do. */
  problem: { message: string; what_to_do: string } | null;
  /** Shown or hidden by itself at this time, when the site is published too. */
  scheduled: { action: 'show' | 'hide'; at: string } | null;
  record: { status: string; has_own_page: boolean; deleted: boolean };
  /** The last publication of this version, and whether one is reaching visitors now. `version` names a version other than the live site's. */
  site: { published_at: string | null; publishing_now: boolean; version: string | null };
  /** All of this in plain sentences, to pass on to an editor. */
  message: string;
}

/** Everything `visibilityMessage` reads. */
export type VisibilityFacts = Omit<Visibility, 'message'>;
export interface VisibilityWords {
  /** A moment, for the reader. The API writes ISO. */
  time?: (iso: string) => string;
  /** Leaves out what always follows a publication: search on the site and search engines. */
  brief?: boolean;
}

export const TRY_AGAIN = 'Try again, or publish the site.';
const MAX_NAMED = 3;
const NAMES: Partial<Record<VisibilityPlace['kind'], string>> = { own_page: 'its page', header: 'the header', footer: 'the footer', lists: 'lists that include it', references: 'pages that refer to it', search: 'search and search engines' };

const distinctNames = (places: readonly VisibilityPlace[]): string[] => [...new Set(places.map(place => NAMES[place.kind] ?? (place.title || place.address || place.id)))];
const several = (places: readonly VisibilityPlace[]): boolean => distinctNames(places).length > 1 || places.some(place => place.kind === 'lists' || place.kind === 'references');

/** "Matches, Home and 2 more places". */
export function placeNames(places: readonly VisibilityPlace[]): string {
  const names = distinctNames(places);
  const named = names.slice(0, MAX_NAMED), rest = names.length - named.length;
  if (rest) return `${named.join(', ')} and ${rest} more ${rest === 1 ? 'place' : 'places'}`;
  return named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0] ?? '';
}

/** The places an editor should hear about. Search always follows a publication, so it is left to the details. */
export const waitingPlaces = (visibility: Pick<Visibility, 'waits_for_publication'>): VisibilityPlace[] => visibility.waits_for_publication.filter(place => place.kind !== 'search');

/** The word for a stored status. Stored values and API values do not change. */
export const STATUS_LABEL: Record<string, string> = { draft: 'Draft', review: 'In review', unlisted: 'Unlisted', published: 'Visible' };
export const statusLabel = (status: string): string => STATUS_LABEL[status] ?? status;
/** A draft that becomes visible by itself is not called a draft: an editor reads that as nothing being set. */
export const SCHEDULED = 'Scheduled';
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The answer in one or more plain sentences. */
export function visibilityMessage(facts: VisibilityFacts, words: VisibilityWords = {}): string {
  const time = words.time ?? (iso => iso), { record, site } = facts;
  const later = waitingPlaces(facts), search = !words.brief && facts.waits_for_publication.length > later.length;
  const publish = site.version ? `the version “${site.version}” is published at its own address` : 'the site is published';
  const word = record.deleted ? 'Deleted' : statusLabel(record.status);
  const schedule = !facts.scheduled || record.deleted ? '' : facts.scheduled.action === 'hide' ? ` It becomes a draft again ${time(facts.scheduled.at)}.` : ` It becomes visible ${time(facts.scheduled.at)}.`;
  const version = site.version ? ` The live site does not show the version “${site.version}”.` : '';
  const searchText = search ? ' Search on the site and search engines follow when the site is published.' : '';
  const laterText = !later.length ? '' : facts.earlier_version_visible === false ? ` ${sentence(placeNames(later))} ${several(later) ? 'show' : 'shows'} it when ${publish}.`
    : facts.earlier_version_visible === null ? ` ${sentence(placeNames(later))} ${several(later) ? 'change' : 'changes'} when ${publish}.`
      : ` ${sentence(placeNames(later))} ${several(later) ? 'keep' : 'keeps'} the earlier version until ${publish}.`;
  const problem = facts.problem ? ` ${facts.problem.message} ${facts.problem.what_to_do}` : '';
  const text = ((): string => {
    switch (facts.state) {
      case 'draft': return record.status === 'unlisted' ? `Unlisted. No list shows it, so visitors do not see it.${schedule}` : `${word}. Visitors do not see it.`;
      case 'scheduled': return `${SCHEDULED}. Visitors do not see it until ${time(facts.scheduled!.at)}, when it becomes visible and the site is published.`;
      case 'deleted': return `Deleted. Visitors no longer see it.${searchText}`;
      case 'visible': {
        if (!record.has_own_page && !facts.shown_in.length) return `Part of the site since ${time(facts.visible_since!)}. Lists show it where their settings include it.${schedule}${version}`;
        const own = facts.shown_in.length === 1 && facts.shown_in[0]!.kind === 'own_page';
        return `Visible ${site.version ? `at the address of the version “${site.version}”` : 'on the site'} since ${time(facts.visible_since!)}${own || !facts.shown_in.length ? '' : ` in ${placeNames(facts.shown_in)}`}.${record.status === 'unlisted' ? ' Only people who have its address find it.' : ''}${laterText}${searchText}${problem}${schedule}${version}`;
      }
      case 'waiting': return site.publishing_now ? 'Saved. The site is being published now, and this shows when that is finished.'
        : `Saved. Waits until ${publish}${site.published_at ? '' : ' for the first time'}.${facts.earlier_version_visible === true ? ' Visitors see the earlier version until then.' : facts.earlier_version_visible === false ? ' Visitors do not see it until then.' : ''}${problem}${schedule}${version}`;
      case 'updating': return `Saved. It is being shown on the live site now, which takes about a minute.${facts.earlier_version_visible ? ' Visitors see the earlier version until then.' : ''}`;
      case 'failed': return `Saved, but not shown on the live site.${facts.earlier_version_visible ? ' Visitors see the earlier version.' : ''}${problem}`;
      case 'not_listed': return `Saved. No list on the site shows it now. A list can leave it out by its filter, its dates or its number of items.${laterText}${schedule}`;
      case 'leaving': {
        if (facts.problem) return `${word}, but visitors still see it.${problem}`;
        const its = later[0]?.kind === 'own_page';
        if (!facts.settled) return `${word}. It is being taken off the live site now, which takes about a minute.${later.length ? ` ${sentence(placeNames(later))} ${several(later) ? 'show' : 'shows'} it until ${publish}.` : ''}`;
        return `${word}. Visitors still see ${its ? 'its page' : `it${later.length ? ` in ${placeNames(later)}` : ''}`} until ${publish}.`;
      }
      default: return 'Saved. What visitors see now could not be checked.';
    }
  })();
  return `${facts.unsaved_changes ? 'There are unsaved changes, which visitors do not see. ' : ''}${text}`;
}

/** Whether visitors see the record, or some version of it, somewhere now. */
export const seenByVisitors = (visibility: Pick<Visibility, 'state' | 'earlier_version_visible'>): boolean =>
  visibility.state === 'visible' || visibility.state === 'leaving' || visibility.earlier_version_visible === true;

/** What the save button will do, for a saved status and what the save will reach. */
export function saveLabel(input: { status: string; live: boolean }): { full: string; short: string } {
  if (input.status === 'draft' || input.status === 'review') return { full: 'Save draft', short: 'Save draft' };
  return input.live ? { full: 'Save and show on the site', short: 'Save and show' } : { full: 'Save', short: 'Save' };
}

/** A page's row in a list: the word, and what it waits for. */
export function visibilityLabel(visibility: (Pick<Visibility, 'state' | 'earlier_version_visible'> & { scheduled?: Visibility['scheduled'] }) | null, status: string, time?: (iso: string) => string): { label: string; note: string | null; tone: 'visible' | 'waiting' | 'problem' | 'quiet' } {
  // "Visible" is the word for the status `published`, but in a list it is read as a fact.
  const label = statusLabel(status), saved = status === 'published' ? 'Saved' : label;
  if (!visibility) return { label: saved, note: null, tone: 'quiet' };
  switch (visibility.state) {
    case 'visible': return { label, note: null, tone: 'visible' };
    case 'waiting': return { label: status === 'unlisted' ? label : visibility.earlier_version_visible ? 'Visible, earlier version' : visibility.earlier_version_visible === false ? 'Not visible yet' : 'Saved', note: 'Waits until the site is published', tone: 'waiting' };
    case 'updating': return { label: saved, note: 'Being shown on the site now', tone: 'waiting' };
    case 'failed': return { label: 'Not shown', note: 'The live site was not updated', tone: 'problem' };
    case 'not_listed': return { label: saved, note: 'No list shows it now', tone: 'quiet' };
    case 'leaving': return { label, note: 'Visitors see it until the site is published', tone: 'waiting' };
    case 'scheduled': return { label: SCHEDULED, note: visibility.scheduled && time ? `Becomes visible ${time(visibility.scheduled.at)}` : 'Becomes visible at a set time', tone: 'waiting' };
    default: return { label: saved, note: null, tone: 'quiet' };
  }
}

/** One line for a narrow top bar. */
export function visibilityShort(visibility: VisibilityFacts, time: (iso: string) => string = iso => iso): string {
  const word = visibility.record.deleted ? 'Deleted' : statusLabel(visibility.record.status);
  switch (visibility.state) {
    case 'visible': return `Visible since ${time(visibility.visible_since!)}`;
    case 'waiting': return visibility.site.publishing_now ? 'Saved. Being published now' : 'Saved. Waits until the site is published';
    case 'updating': return 'Saved. Being shown on the site now';
    case 'failed': return 'Saved, but not shown on the site';
    case 'not_listed': return 'Saved. No list shows it now';
    case 'leaving': return visibility.problem ? `${word}, but still on the site` : visibility.settled ? `${word}. On the site until it is published` : `${word}. Being taken off the site now`;
    case 'scheduled': return `${SCHEDULED}. Becomes visible ${time(visibility.scheduled!.at)}`;
    case 'draft': return `${word}. Visitors do not see it`;
    case 'deleted': return 'Deleted';
    default: return 'Saved';
  }
}

/** While there are unsaved changes: what visitors see meanwhile. */
export const unsavedMessage = (visibility: Pick<Visibility, 'state' | 'earlier_version_visible'> | null): string =>
  visibility && seenByVisitors(visibility) ? 'Unsaved changes. Visitors see the earlier version.' : 'Unsaved changes. Visitors do not see them.';

/**
 * For content without an answer of its own, such as a header or a global
 * block: it follows the publication, so its dates decide.
 */
export function publicationVisibility(input: { status: string; updatedAt?: string | null; publishedAt?: string | null }): Visibility {
  const ships = input.status === 'published' || input.status === 'unlisted';
  const current = Boolean(input.publishedAt && !(input.updatedAt && input.updatedAt > input.publishedAt));
  const facts: VisibilityFacts = {
    state: !ships ? 'draft' : current ? 'visible' : 'waiting', visible_since: ships && current ? input.publishedAt! : null, shown_in: [], waits_for_publication: [],
    earlier_version_visible: input.publishedAt ? null : false, live_on_save: false, unsaved_changes: false, settled: true, problem: null, scheduled: null,
    record: { status: input.status, has_own_page: true, deleted: false }, site: { published_at: input.publishedAt ?? null, publishing_now: false, version: null },
  };
  return { ...facts, message: visibilityMessage(facts) };
}

/** A moment as a person says it: the time today, otherwise the date and the time. */
export function visibleTime(iso: string, locale?: string | string[], now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, at.toDateString() === now.toDateString() ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' }).format(at);
}
