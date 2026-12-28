// What visitors see of a page or record now, and what waits for a
// publication: one answer for the editors, the lists, REST and MCP, and the
// words for it. Pure, so the browser uses the same sentences as the API.
//
// Two words, never mixed. A record is visible or a draft; only the whole
// site is published. "Visible" is said only of what a live file or the last
// publication was seen to hold (page-visibility.ts decides that).
//
// The sentences exist in every interface language (the `system.visibility.`
// messages of the portal's catalogs): pass a translator to get them, and
// English, which is what the API writes, when none is given.
import { translate, type Catalog, type InterfaceLanguage } from '@typeroll/shared';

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

/** A translator of the `system.visibility.` messages: the portal's catalogs on the server, a component's `labels` in the browser. */
export type VisibilityTranslator = (key: string, values?: Readonly<Record<string, string | number>>) => string;

export interface VisibilityWords {
  /** A moment, for the reader. The API writes ISO. */
  time?: (iso: string) => string;
  /** Leaves out what always follows a publication: search on the site and search engines. */
  brief?: boolean;
  /** The reader's language (visibilityTranslator()). English without it. */
  t?: VisibilityTranslator;
}

/**
 * The English words, which are also what the API writes. The portal's catalog
 * (i18n/catalogs/en/system.json) repeats them as the source of the other
 * languages, and a test keeps the two the same. They are here, and not read
 * from the catalog, so the browser gets these sentences and nothing else of
 * the catalog.
 */
export const VISIBILITY_ENGLISH = {
  'system.visibility.status.draft': 'Draft',
  'system.visibility.status.review': 'In review',
  'system.visibility.status.unlisted': 'Unlisted',
  'system.visibility.status.published': 'Visible',
  'system.visibility.status.deleted': 'Deleted',
  'system.visibility.status.scheduled': 'Scheduled',
  'system.visibility.try_again': 'Try again, or publish the site.',
  'system.visibility.problem.not_everything': 'Not everything could be updated.',
  'system.visibility.problem.some_lists': 'Some lists could not be updated.',
  'system.visibility.place.own_page': 'its page',
  'system.visibility.place.header': 'the header',
  'system.visibility.place.footer': 'the footer',
  'system.visibility.place.lists': 'lists that include it',
  'system.visibility.place.references': 'pages that refer to it',
  'system.visibility.place.search': 'search and search engines',
  'system.visibility.place_in.own_page': 'its page',
  'system.visibility.place_in.header': 'the header',
  'system.visibility.place_in.footer': 'the footer',
  'system.visibility.place_in.lists': 'lists that include it',
  'system.visibility.place_in.references': 'pages that refer to it',
  'system.visibility.place_in.search': 'search and search engines',
  'system.visibility.list.and': '{first} and {last}',
  'system.visibility.list.more.one': '{named} and {count} more place',
  'system.visibility.list.more.other': '{named} and {count} more places',
  'system.visibility.when.site': 'when the site is published',
  'system.visibility.when.version': 'when the version “{version}” is published at its own address',
  'system.visibility.until.site': 'until the site is published',
  'system.visibility.until.version': 'until the version “{version}” is published at its own address',
  'system.visibility.schedule.hide': 'It becomes a draft again {time}.',
  'system.visibility.schedule.show': 'It becomes visible {time}.',
  'system.visibility.not_this_version': 'The live site does not show the version “{version}”.',
  'system.visibility.search_follows': 'Search on the site and search engines follow when the site is published.',
  'system.visibility.later.show.one': '{places} shows it {when}.',
  'system.visibility.later.show.other': '{places} show it {when}.',
  'system.visibility.later.change.one': '{places} changes {when}.',
  'system.visibility.later.change.other': '{places} change {when}.',
  'system.visibility.later.keep.one': '{places} keeps the earlier version {until}.',
  'system.visibility.later.keep.other': '{places} keep the earlier version {until}.',
  'system.visibility.unsaved': 'There are unsaved changes, which visitors do not see.',
  'system.visibility.draft.unlisted': 'Unlisted. No list shows it, so visitors do not see it.',
  'system.visibility.draft': '{word}. Visitors do not see it.',
  'system.visibility.scheduled': 'Scheduled. Visitors do not see it until {time}, when it becomes visible and the site is published.',
  'system.visibility.deleted': 'Deleted. Visitors no longer see it.',
  'system.visibility.visible.part': 'Part of the site since {time}. Lists show it where their settings include it.',
  'system.visibility.visible.site': 'Visible on the site since {time}.',
  'system.visibility.visible.site_in': 'Visible on the site since {time} in {places}.',
  'system.visibility.visible.version': 'Visible at the address of the version “{version}” since {time}.',
  'system.visibility.visible.version_in': 'Visible at the address of the version “{version}” since {time} in {places}.',
  'system.visibility.visible.unlisted': 'Only people who have its address find it.',
  'system.visibility.waiting.now': 'Saved. The site is being published now, and this shows when that is finished.',
  'system.visibility.waiting.site': 'Saved. Waits until the site is published.',
  'system.visibility.waiting.site_first': 'Saved. Waits until the site is published for the first time.',
  'system.visibility.waiting.version': 'Saved. Waits until the version “{version}” is published at its own address.',
  'system.visibility.waiting.version_first': 'Saved. Waits until the version “{version}” is published at its own address for the first time.',
  'system.visibility.earlier_until_then': 'Visitors see the earlier version until then.',
  'system.visibility.not_until_then': 'Visitors do not see it until then.',
  'system.visibility.updating': 'Saved. It is being shown on the live site now, which takes about a minute.',
  'system.visibility.failed': 'Saved, but not shown on the live site.',
  'system.visibility.earlier_now': 'Visitors see the earlier version.',
  'system.visibility.not_listed': 'Saved. No list on the site shows it now. A list can leave it out by its filter, its dates or its number of items.',
  'system.visibility.leaving.problem': '{word}, but visitors still see it.',
  'system.visibility.leaving.now': '{word}. It is being taken off the live site now, which takes about a minute.',
  'system.visibility.leaving.shown.one': '{places} shows it {until}.',
  'system.visibility.leaving.shown.other': '{places} show it {until}.',
  'system.visibility.leaving.own_page': '{word}. Visitors still see its page {until}.',
  'system.visibility.leaving.in': '{word}. Visitors still see it in {places} {until}.',
  'system.visibility.leaving.it': '{word}. Visitors still see it {until}.',
  'system.visibility.unknown': 'Saved. What visitors see now could not be checked.',
  'system.visibility.save.draft': 'Save draft',
  'system.visibility.save.show': 'Save and show on the site',
  'system.visibility.save.show_short': 'Save and show',
  'system.visibility.save.plain': 'Save',
  'system.visibility.label.earlier': 'Visible, earlier version',
  'system.visibility.label.not_yet': 'Not visible yet',
  'system.visibility.label.saved': 'Saved',
  'system.visibility.label.not_shown': 'Not shown',
  'system.visibility.note.waiting': 'Waits until the site is published',
  'system.visibility.note.updating': 'Being shown on the site now',
  'system.visibility.note.failed': 'The live site was not updated',
  'system.visibility.note.not_listed': 'No list shows it now',
  'system.visibility.note.leaving': 'Visitors see it until the site is published',
  'system.visibility.note.scheduled_at': 'Becomes visible {time}',
  'system.visibility.note.scheduled': 'Becomes visible at a set time',
  'system.visibility.short.visible': 'Visible since {time}',
  'system.visibility.short.publishing': 'Saved. Being published now',
  'system.visibility.short.waiting': 'Saved. Waits until the site is published',
  'system.visibility.short.updating': 'Saved. Being shown on the site now',
  'system.visibility.short.failed': 'Saved, but not shown on the site',
  'system.visibility.short.not_listed': 'Saved. No list shows it now',
  'system.visibility.short.leaving_problem': '{word}, but still on the site',
  'system.visibility.short.leaving': '{word}. On the site until it is published',
  'system.visibility.short.leaving_now': '{word}. Being taken off the site now',
  'system.visibility.short.scheduled': 'Scheduled. Becomes visible {time}',
  'system.visibility.short.draft': '{word}. Visitors do not see it',
  'system.visibility.unsaved.earlier': 'Unsaved changes. Visitors see the earlier version.',
  'system.visibility.unsaved.unseen': 'Unsaved changes. Visitors do not see them.',
} as const satisfies Catalog;

const PREFIX = 'system.visibility.';
const ENGLISH: Catalog = VISIBILITY_ENGLISH;
const english: VisibilityTranslator = (key, values) => translate({ en: ENGLISH }, 'en', key, values);

/**
 * The translator for a reader: the `system.visibility.` messages of their language (a component's `labels`,
 * or a whole catalog on the server), with English for what it lacks and when none is given.
 */
export function visibilityTranslator(labels?: { language: InterfaceLanguage; messages: Catalog } | null): VisibilityTranslator {
  if (!labels || labels.language === 'en') return english;
  const catalogs = { en: ENGLISH, [labels.language]: labels.messages };
  return (key, values) => translate(catalogs, labels.language, key, values);
}

type Say = (key: string, values?: Readonly<Record<string, string | number>>) => string;
const sayIn = (t: VisibilityTranslator = english): Say => (key, values) => t(`${PREFIX}${key}`, values);

export const TRY_AGAIN = VISIBILITY_ENGLISH['system.visibility.try_again'];
const MAX_NAMED = 3;
/** Places that are named by what they are, not by a title. */
const NAMED: ReadonlySet<VisibilityPlace['kind']> = new Set(['own_page', 'header', 'footer', 'lists', 'references', 'search']);
/** `place`: as the subject of a sentence; `place_in`: after the language's "in". */
type PlaceForm = 'place' | 'place_in';

const distinctNames = (places: readonly VisibilityPlace[], say: Say, form: PlaceForm): string[] =>
  [...new Set(places.map(place => NAMED.has(place.kind) ? say(`${form}.${place.kind}`) : (place.title || place.address || place.id)))];
const several = (places: readonly VisibilityPlace[]): boolean => distinctNames(places, sayIn(), 'place').length > 1 || places.some(place => place.kind === 'lists' || place.kind === 'references');

function namesOf(places: readonly VisibilityPlace[], say: Say, form: PlaceForm): string {
  const names = distinctNames(places, say, form);
  const named = names.slice(0, MAX_NAMED), rest = names.length - named.length;
  if (rest) return say('list.more', { named: named.join(', '), count: rest });
  return named.length > 1 ? say('list.and', { first: named.slice(0, -1).join(', '), last: named.at(-1)! }) : named[0] ?? '';
}

/** "Matches, Home and 2 more places". */
export function placeNames(places: readonly VisibilityPlace[], t?: VisibilityTranslator): string {
  return namesOf(places, sayIn(t), 'place');
}

/** The places an editor should hear about. Search always follows a publication, so it is left to the details. */
export const waitingPlaces = (visibility: Pick<Visibility, 'waits_for_publication'>): VisibilityPlace[] => visibility.waits_for_publication.filter(place => place.kind !== 'search');

/** The word for a stored status. Stored values and API values do not change. */
export const STATUS_LABEL: Record<string, string> = {
  draft: VISIBILITY_ENGLISH['system.visibility.status.draft'], review: VISIBILITY_ENGLISH['system.visibility.status.review'],
  unlisted: VISIBILITY_ENGLISH['system.visibility.status.unlisted'], published: VISIBILITY_ENGLISH['system.visibility.status.published'],
};
export const statusLabel = (status: string, t?: VisibilityTranslator): string => (Object.hasOwn(STATUS_LABEL, status) ? sayIn(t)(`status.${status}`) : status);
/** A draft that becomes visible by itself is not called a draft: an editor reads that as nothing being set. */
export const SCHEDULED = VISIBILITY_ENGLISH['system.visibility.status.scheduled'];
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** What the server said went wrong, in the reader's language when it is one of the server's own sentences. */
const PROBLEMS: Readonly<Record<string, string>> = {
  [VISIBILITY_ENGLISH['system.visibility.try_again']]: 'try_again',
  [VISIBILITY_ENGLISH['system.visibility.problem.not_everything']]: 'problem.not_everything',
  [VISIBILITY_ENGLISH['system.visibility.problem.some_lists']]: 'problem.some_lists',
};
const problemText = (text: string, say: Say): string => (Object.hasOwn(PROBLEMS, text) ? say(PROBLEMS[text]!) : text);

/** The answer in one or more plain sentences. */
export function visibilityMessage(facts: VisibilityFacts, words: VisibilityWords = {}): string {
  const time = words.time ?? (iso => iso), say = sayIn(words.t), { record, site } = facts;
  const later = waitingPlaces(facts), search = !words.brief && facts.waits_for_publication.length > later.length;
  const target = site.version ? 'version' : 'site', version = site.version ?? '';
  const when = say(`when.${target}`, { version }), until = say(`until.${target}`, { version });
  const word = record.deleted ? say('status.deleted') : statusLabel(record.status, words.t);
  const schedule = !facts.scheduled || record.deleted ? null : say(facts.scheduled.action === 'hide' ? 'schedule.hide' : 'schedule.show', { time: time(facts.scheduled.at) });
  const otherVersion = site.version ? say('not_this_version', { version }) : null;
  const searchText = search ? say('search_follows') : null;
  // The verb follows the number of places: "shows" for one, "show" for several.
  const count = several(later) ? 2 : 1, places = sentence(namesOf(later, say, 'place'));
  const laterText = !later.length ? null : facts.earlier_version_visible === false ? say('later.show', { places, when, count })
    : facts.earlier_version_visible === null ? say('later.change', { places, when, count })
      : say('later.keep', { places, until, count });
  const problem = facts.problem ? [problemText(facts.problem.message, say), problemText(facts.problem.what_to_do, say)] : [];
  const sentences = ((): Array<string | null> => {
    switch (facts.state) {
      case 'draft': return record.status === 'unlisted' ? [say('draft.unlisted'), schedule] : [say('draft', { word })];
      case 'scheduled': return [say('scheduled', { time: time(facts.scheduled!.at) })];
      case 'deleted': return [say('deleted'), searchText];
      case 'visible': {
        if (!record.has_own_page && !facts.shown_in.length) return [say('visible.part', { time: time(facts.visible_since!) }), schedule, otherVersion];
        const own = facts.shown_in.length === 1 && facts.shown_in[0]!.kind === 'own_page', named = !own && facts.shown_in.length > 0;
        return [say(`visible.${target}${named ? '_in' : ''}`, { version, time: time(facts.visible_since!), places: named ? namesOf(facts.shown_in, say, 'place_in') : '' }),
          record.status === 'unlisted' ? say('visible.unlisted') : null, laterText, searchText, ...problem, schedule, otherVersion];
      }
      case 'waiting': return site.publishing_now ? [say('waiting.now')]
        : [say(`waiting.${target}${site.published_at ? '' : '_first'}`, { version }),
          facts.earlier_version_visible === true ? say('earlier_until_then') : facts.earlier_version_visible === false ? say('not_until_then') : null, ...problem, schedule, otherVersion];
      case 'updating': return [say('updating'), facts.earlier_version_visible ? say('earlier_until_then') : null];
      case 'failed': return [say('failed'), facts.earlier_version_visible ? say('earlier_now') : null, ...problem];
      case 'not_listed': return [say('not_listed'), laterText, schedule];
      case 'leaving': {
        if (facts.problem) return [say('leaving.problem', { word }), ...problem];
        const its = later[0]?.kind === 'own_page';
        if (!facts.settled) return [say('leaving.now', { word }), later.length ? say('leaving.shown', { places, until, count }) : null];
        return [its ? say('leaving.own_page', { word, until }) : later.length ? say('leaving.in', { word, places: namesOf(later, say, 'place_in'), until }) : say('leaving.it', { word, until })];
      }
      default: return [say('unknown')];
    }
  })();
  return [facts.unsaved_changes ? say('unsaved') : null, ...sentences].filter(Boolean).join(' ');
}

/** Whether visitors see the record, or some version of it, somewhere now. */
export const seenByVisitors = (visibility: Pick<Visibility, 'state' | 'earlier_version_visible'>): boolean =>
  visibility.state === 'visible' || visibility.state === 'leaving' || visibility.earlier_version_visible === true;

/** What the save button will do, for a saved status and what the save will reach. */
export function saveLabel(input: { status: string; live: boolean }, t?: VisibilityTranslator): { full: string; short: string } {
  const say = sayIn(t);
  if (input.status === 'draft' || input.status === 'review') return { full: say('save.draft'), short: say('save.draft') };
  return input.live ? { full: say('save.show'), short: say('save.show_short') } : { full: say('save.plain'), short: say('save.plain') };
}

/** A page's row in a list: the word, and what it waits for. */
export function visibilityLabel(visibility: (Pick<Visibility, 'state' | 'earlier_version_visible'> & { scheduled?: Visibility['scheduled'] }) | null, status: string, time?: (iso: string) => string, t?: VisibilityTranslator): { label: string; note: string | null; tone: 'visible' | 'waiting' | 'problem' | 'quiet' } {
  const say = sayIn(t);
  // "Visible" is the word for the status `published`, but in a list it is read as a fact.
  const label = statusLabel(status, t), saved = status === 'published' ? say('label.saved') : label;
  if (!visibility) return { label: saved, note: null, tone: 'quiet' };
  switch (visibility.state) {
    case 'visible': return { label, note: null, tone: 'visible' };
    case 'waiting': return { label: status === 'unlisted' ? label : visibility.earlier_version_visible ? say('label.earlier') : visibility.earlier_version_visible === false ? say('label.not_yet') : say('label.saved'), note: say('note.waiting'), tone: 'waiting' };
    case 'updating': return { label: saved, note: say('note.updating'), tone: 'waiting' };
    case 'failed': return { label: say('label.not_shown'), note: say('note.failed'), tone: 'problem' };
    case 'not_listed': return { label: saved, note: say('note.not_listed'), tone: 'quiet' };
    case 'leaving': return { label, note: say('note.leaving'), tone: 'waiting' };
    case 'scheduled': return { label: say('status.scheduled'), note: visibility.scheduled && time ? say('note.scheduled_at', { time: time(visibility.scheduled.at) }) : say('note.scheduled'), tone: 'waiting' };
    default: return { label: saved, note: null, tone: 'quiet' };
  }
}

/** One line for a narrow top bar. */
export function visibilityShort(visibility: VisibilityFacts, time: (iso: string) => string = iso => iso, t?: VisibilityTranslator): string {
  const say = sayIn(t);
  const word = visibility.record.deleted ? say('status.deleted') : statusLabel(visibility.record.status, t);
  switch (visibility.state) {
    case 'visible': return say('short.visible', { time: time(visibility.visible_since!) });
    case 'waiting': return visibility.site.publishing_now ? say('short.publishing') : say('short.waiting');
    case 'updating': return say('short.updating');
    case 'failed': return say('short.failed');
    case 'not_listed': return say('short.not_listed');
    case 'leaving': return visibility.problem ? say('short.leaving_problem', { word }) : visibility.settled ? say('short.leaving', { word }) : say('short.leaving_now', { word });
    case 'scheduled': return say('short.scheduled', { time: time(visibility.scheduled!.at) });
    case 'draft': return say('short.draft', { word });
    case 'deleted': return say('status.deleted');
    default: return say('label.saved');
  }
}

/** While there are unsaved changes: what visitors see meanwhile. */
export const unsavedMessage = (visibility: Pick<Visibility, 'state' | 'earlier_version_visible'> | null, t?: VisibilityTranslator): string =>
  sayIn(t)(visibility && seenByVisitors(visibility) ? 'unsaved.earlier' : 'unsaved.unseen');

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
