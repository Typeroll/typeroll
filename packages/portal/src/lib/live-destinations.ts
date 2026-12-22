// Live destinations: files on the live site that change when a record is
// saved, without a publication. Today that is the lists with `live_updates`
// (live-lists.ts) and the files apps have Core write (app-files). A destination answers two questions about a record: may a
// save change what visitors see, and what do its files hold now. Whatever
// writes files of its own when a record is saved is one more entry in
// DESTINATIONS; saving, the editor, REST and MCP then speak about it the same.

import { appFileAnswer, appFilesRecordsChanged, appFileTypes, readAppFilesState, requestAppFiles } from './app-files/service';
import { hasOwnPage, MAIN_VERSION_ID, type ContentType, type Page, type PageSummary } from '@typeroll/shared';
import { liveListRecordsChanged, liveListVisibility, refreshLiveLists, retryLiveLists, writtenVersion } from './live-lists';
import { placesShowing, type PublishedPlace } from './published-places';
import { savedAt } from './record-version';
import { ignoreError } from './runtime/error-log';
import { runMaintenance } from './runtime/background-tasks';
import type { VisibilityPlace } from './visibility';

type RecordRow = Page | PageSummary;

/** What one destination's files say about one record. */
export interface LiveAnswer {
  /**
   * - `current`: a written file shows the saved version;
   * - `earlier`: a written file holds an earlier version, or a record that is hidden now;
   * - `absent`: the files were written after the save and show nothing of it;
   * - `pending`: the save has not reached the files yet;
   * - `failed`: it did not reach them.
   */
  state: 'current' | 'earlier' | 'absent' | 'pending' | 'failed';
  /** The files hold some version of the record. */
  held: boolean;
  since: string | null;
  problem: string | null;
  /** Where visitors see the saved version now. */
  shown_in: VisibilityPlace[];
  /** Where its settings say it shows once the files are written. */
  expected: VisibilityPlace[];
  /** Where the published version stays until the site is published. */
  later: VisibilityPlace[];
}

export interface LiveDestinationState {
  /** Content types whose records it shows. */
  types: readonly string[];
  /**
   * Its files stand beside the site's pages and lists: they show the saved
   * version also of a record with its own page, and a record they leave out
   * may still show in a list.
   */
  beside?: true;
  /** What its files hold is recorded. False once: after an update, until they are looked at again. */
  known: boolean;
  /** `hidden`: the record is a draft, unlisted or deleted now, so no file should show it. */
  answer(record: RecordRow, type: ContentType, options: { hidden: boolean; now: number; contentTypes: ContentType[] }): LiveAnswer;
}

export interface LiveDestination {
  id: string;
  /** Records of these types were saved or removed on main. Returns at once where nothing shows them. */
  recordsChanged(orgId: string, siteId: string, types: Array<string | undefined>): Promise<void>;
  /** Small documents only: read with every save and every list of pages. */
  read(orgId: string, siteId: string): Promise<LiveDestinationState>;
  /** Write again what is not written. */
  refresh(orgId: string, siteId: string): Promise<void>;
  /** Noted before `refresh` runs after the answer: until then the answer is `pending`, not the old failure. */
  retried(orgId: string, siteId: string): Promise<void>;
}

/** A save that has not reached the files after this long did not get there. */
export const LIVE_WRITE_PATIENCE_MS = 120_000;

/** A list that is live but was not found among the places, such as one whose settings follow the page. */
const SOME_LIST: VisibilityPlace = { kind: 'lists', id: 'live', title: 'Lists that update at once', address: null };

const lists: LiveDestination = {
  id: 'lists',
  recordsChanged: liveListRecordsChanged,
  refresh: (orgId, siteId) => refreshLiveLists(orgId, siteId),
  retried: retryLiveLists,
  async read(orgId, siteId) {
    const { state, publication_id } = await liveListVisibility(orgId, siteId);
    // Pages read only the files of their own publication, so after the next one these say nothing until they are written again.
    const inUse = !publication_id || state?.publication_id === publication_id;
    const written = inUse ? state?.lists ?? [] : [];
    const failure = state?.problem ?? written.find(list => list.error)?.error ?? null, warning = written.find(list => list.warning)?.warning ?? null;
    const read = state?.read_at ?? '', tried = [read, state?.problem_at ?? ''].sort().at(-1)!;
    return {
      types: state?.types ?? [],
      known: Boolean(state?.lists || state?.problem) || !state?.types?.length,
      answer(record, type, { hidden, now, contentTypes }) {
        const own = hasOwnPage(record, type), version = writtenVersion(record, own), saved = savedAt(record);
        const places = state?.places && !own ? placesShowing(record as Page, contentTypes, state.places) : { live: [], later: [], related: false };
        const later: VisibilityPlace[] = [...distinct(places.later), ...(places.related ? [{ kind: 'references' as const, id: record.id, title: 'Pages that refer to it', address: null }] : [])];
        const entries = written.flatMap(list => list.records[record.id] ? [{ ...list.records[record.id]!, settings: JSON.stringify(list.settings) }] : []);
        const held = entries.length > 0, since = (rows: typeof entries) => rows.map(entry => entry.since).sort()[0] ?? null;
        const answer = (state: LiveAnswer['state'], rest: Partial<LiveAnswer> = {}): LiveAnswer => ({ state, held, since: since(entries), problem: null, shown_in: [], expected: distinct(places.live), later, ...rest });
        // Nothing to take away: a failed write keeps the records of the file before, so this is said only when it is true.
        if (hidden && !held) return answer('absent');
        if (!hidden) {
          // The file may hold a record that its list does not show: a past match in a list of coming ones, or one beyond the limit.
          const current = entries.filter(entry => entry.version === version), shownIn: PublishedPlace[] = [];
          const showing = current.filter(entry => {
            const known = state?.places?.places.some(place => place.live && JSON.stringify(place.settings) === entry.settings);
            const at = places.live.filter(place => JSON.stringify(place.settings) === entry.settings);
            if (!known || own) return !entry.hidden;
            if (!at.length || (Number(at[0]!.settings.limit) > 0 && entry.hidden)) return false;
            shownIn.push(...at);
            return true;
          });
          if (showing.length) return answer('current', { since: since(showing), problem: failure ?? warning, shown_in: shownIn.length ? distinct(shownIn) : [SOME_LIST] });
          if (current.length && !failure) return answer('absent');
        }
        // Read after the save. A record that should be gone, or that has a newer version, was saved while they were read.
        if (inUse && read && read >= saved && !failure && !(held && (hidden || !own))) return answer(held ? 'earlier' : 'absent');
        const again = state?.retry_at && state.retry_at > tried && now - Date.parse(state.retry_at) < LIVE_WRITE_PATIENCE_MS;
        if (again || (state?.lease_until ?? 0) > now) return answer('pending');
        if (failure && tried >= saved) return answer('failed', { problem: failure });
        const busy = now - (Date.parse(saved) || 0) < LIVE_WRITE_PATIENCE_MS;
        return busy ? answer('pending') : answer('failed', { problem: failure ?? 'The live site was not updated after the last save.' });
      },
    };
  },
};

const distinct = (places: PublishedPlace[]): VisibilityPlace[] => places.filter((place, index) => places.findIndex(other => other.kind === place.kind && other.id === place.id) === index)
  .map(({ kind, id, title, address }) => ({ kind, id, title, address }));

/** Files that apps return, such as a calendar people subscribe to. The app names the records each file shows. */
const appFiles: LiveDestination = {
  id: 'app_files',
  recordsChanged: appFilesRecordsChanged,
  refresh: async () => undefined,
  retried: async (orgId, siteId) => { if (await readAppFilesState(orgId, siteId)) await requestAppFiles(orgId, siteId); },
  async read(orgId, siteId) {
    const state = await readAppFilesState(orgId, siteId);
    return {
      types: appFileTypes(state), beside: true, known: true,
      answer(record, _type, { hidden, now }) {
        const found = state && appFileAnswer(state, record, { hidden, saved: savedAt(record), now, patience: LIVE_WRITE_PATIENCE_MS });
        const places: VisibilityPlace[] = (found?.places ?? []).map(({ name, title, url }) => ({ kind: 'file' as const, id: name, title, address: url }));
        if (!found) return { state: 'absent', held: false, since: null, problem: null, shown_in: [], expected: [], later: [] };
        const current = found.state === 'current';
        return { state: found.state, held: places.length > 0, since: found.since, problem: found.problem, shown_in: current ? places : [], expected: places, later: [] };
      },
    };
  },
};

export const DESTINATIONS: readonly LiveDestination[] = [lists, appFiles];

/** Everything on the live site that follows saves is brought up to date after the answer. Never fails or delays the save. */
export async function recordsChanged(orgId: string, siteId: string, versionId: string, types: Array<string | undefined>): Promise<void> {
  if (versionId !== MAIN_VERSION_ID) return;
  for (const destination of DESTINATIONS) await destination.recordsChanged(orgId, siteId, types).catch(ignoreError(`live-destinations/${destination.id}/recordsChanged`));
}

export async function readDestinations(orgId: string, siteId: string, versionId: string): Promise<LiveDestinationState[]> {
  return versionId === MAIN_VERSION_ID ? Promise.all(DESTINATIONS.map(destination => destination.read(orgId, siteId))) : [];
}

/** Try again what did not reach the live site, after the answer. */
export async function refreshDestinations(orgId: string, siteId: string): Promise<void> {
  for (const destination of DESTINATIONS) await destination.retried(orgId, siteId);
  await runMaintenance(async () => { for (const destination of DESTINATIONS) await destination.refresh(orgId, siteId); }, 'live files will be written at the next save');
}
