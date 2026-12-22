// Decides what visitors see of a page or record now (visibility.ts has the
// states and the words). The same answer for every surface: the editors, the
// Pages list, REST, MCP and the assistant.
//
// The rule it keeps: `visible` is said only of a version that was seen to be
// on the live site. Either a live file was written with exactly this version
// (live-destinations.ts), or the last finished publication began after the
// page was last saved. A save only asks for the live files to be written, so
// its own answer usually says `updating` with `settled: false`; asking again
// gives the outcome. Nothing here can fail or delay a save.
//
// Reads a handful of small documents, never page bodies, however many pages
// it answers for.

import { contentPagePath, DEFAULT_CONTENT_TYPE, hasOwnPage, MAIN_VERSION_ID, paths, type ContentType, type Page, type PageSummary, type SiteVersion } from '@typeroll/shared';
import { getDocuments } from './datastore';
import { readDestinations, refreshDestinations, type LiveAnswer, type LiveDestinationState } from './live-destinations';
import { publishedPageIds } from './published-pages';
import { savedAt } from './record-version';
import { fallBack, ignoreError, logSkipped } from './runtime/error-log';
import { vstore } from './version-store';
import { TRY_AGAIN, visibilityMessage, type Visibility, type VisibilityFacts, type VisibilityPlace } from './visibility';
import { readWorkingCopy } from './working-copy';

export interface VisibilityCtx { orgId: string; siteId: string; versionId: string }
type PageRow = Page | PageSummary;

/** Everything the answers for any number of pages share. */
export interface VisibilityContext {
  /** The name of the version, when it is not the live site's. */
  version: string | null;
  deployedAt: string | null;
  /** Saved before this is in the last publication. */
  cutoff: string | null;
  distributing: boolean;
  destinations: LiveDestinationState[];
  types: Map<string, ContentType>;
  /** The pages in the last publication, when that is known. */
  published: Set<string> | null;
  now: number;
}

const ships = (status: string | undefined) => status === 'published' || status === 'unlisted';
const SEARCH: VisibilityPlace = { kind: 'search', id: 'search', title: 'Search on the site and search engines', address: null };
const LISTS: VisibilityPlace = { kind: 'lists', id: 'lists', title: 'Lists that include it', address: null };

/** `published: 'stored'` answers at once and leaves "an earlier version" open when the publication was not looked at yet. */
export async function visibilityContext(ctx: VisibilityCtx, options: { types?: ContentType[]; published?: 'read' | 'stored' } = {}): Promise<VisibilityContext> {
  const { orgId, siteId, versionId } = ctx;
  const [[version], destinations, types, published] = await Promise.all([
    getDocuments<SiteVersion>([paths.version(orgId, siteId, versionId)]), readDestinations(orgId, siteId, versionId),
    options.types ?? vstore.contentTypes(orgId, siteId, versionId), publishedPageIds(orgId, siteId, versionId, { stored: options.published !== 'read' }).catch(fallBack('page-visibility/publishedPageIds', null)),
  ]);
  const deployedAt = version?.last_deployed_at ?? null;
  return {
    version: versionId === MAIN_VERSION_ID ? null : version?.name || versionId,
    deployedAt, cutoff: version?.last_deployed_content_at ?? deployedAt, distributing: Boolean(version?.distributing_deploy_id),
    destinations, types: new Map([[DEFAULT_CONTENT_TYPE.id, DEFAULT_CONTENT_TYPE], ...types.map(type => [type.id, type] as const)]), published, now: Date.now(),
  };
}

export interface VisibilitySubject {
  page: PageRow;
  unsaved?: boolean;
  /** Deleted by this write; `page` is what it was. */
  deleted?: boolean;
  /** The page before this write, when a write asks: it settles what the last publication holds. */
  before?: PageRow | null;
}

/** One page's answer. */
export function visibilityOf(subject: VisibilitySubject, context: VisibilityContext): Visibility {
  const { page, deleted = false } = subject;
  const type = context.types.get(page.content_type ?? 'page');
  const own = Boolean(type && hasOwnPage(page, type));
  const saved = savedAt(page), status = page.status ?? 'draft';
  const inPublication = (row: PageRow) => Boolean(context.cutoff && !context.distributing && ships(row.status) && savedAt(row) <= context.cutoff);
  const live = type ? context.destinations.filter(destination => destination.types.includes(type.id)) : [];
  // Files beside the pages: they show the saved version at once whether or not the record has a page of its own.
  const lists = live.filter(destination => !destination.beside);
  const now = context.now;
  const record = deleted ? { ...page, _saved_at: new Date(now).toISOString() } as PageRow : page;
  // A record that is not listed (a draft, unlisted, deleted) leaves the files that show it.
  const listed = !deleted && status === 'published';
  const ask = (destination: LiveDestinationState) => destination.answer(record, type!, { hidden: !listed, now, contentTypes: [...context.types.values()] });
  // A record leaves a file it is in also when its type is no longer one of those the files show.
  const files: LiveAnswer[] = type ? context.destinations.filter(destination => destination.beside).map(ask).filter(answer => answer.state !== 'absent') : [];
  const answers: LiveAnswer[] = [...type ? lists.filter(destination => destination.known).map(ask) : [], ...files];
  const unknown = live.some(destination => !destination.known);
  const ownPlace: VisibilityPlace[] = own ? [{ kind: 'own_page', id: page.id, title: page.title, address: contentPagePath(page as Page, type!) }] : [];
  const elsewhere: VisibilityPlace[] = own ? [...ownPlace, LISTS] : lists.length ? answers.flatMap(item => item.later) : [LISTS];
  const laterPlaces = elsewhere;

  const unpublishAt = (page as { unpublish_at?: string | null }).unpublish_at, publishAt = (page as { publish_at?: string | null }).publish_at;
  const facts: VisibilityFacts = {
    state: 'unknown', visible_since: null, shown_in: [], waits_for_publication: [], earlier_version_visible: null,
    live_on_save: live.length > 0 && (!own || lists.length < live.length), unsaved_changes: subject.unsaved === true, settled: true, problem: null,
    scheduled: deleted ? null : status === 'published' ? unpublishAt ? { action: 'hide', at: unpublishAt } : null : publishAt ? { action: 'show', at: publishAt } : null,
    record: { status, has_own_page: own, deleted }, site: { published_at: context.deployedAt, publishing_now: context.distributing, version: context.version },
  };
  const answer = (): Visibility => ({ ...facts, message: visibilityMessage(facts) });
  /** Whether the last publication holds some version of the page. */
  const wasPublished = (): boolean | null => !context.deployedAt ? false : inPublication(page) && !deleted ? true
    : context.published ? context.published.has(page.id) : subject.before && inPublication(subject.before) ? true : null;
  const failure = answers.find(item => item.state === 'failed'), pending = answers.some(item => item.state === 'pending');

  // ── Taken away: a draft, deleted, or a listed record that is unlisted ──────
  if (deleted || !ships(status) || (!own && !listed)) {
    // Saved as a draft before the last publication began: that one left it out.
    const published = !deleted && context.cutoff && !context.distributing && saved <= context.cutoff && !ships(status) ? false : wasPublished();
    const remains = published ? elsewhere : [];
    if (unknown) { Object.assign(facts, { settled: false }); return answer(); }
    if (failure || pending) {
      Object.assign(facts, { state: 'leaving', settled: !pending, waits_for_publication: published ? [...remains, SEARCH] : [], earlier_version_visible: true,
        problem: failure ? { message: failure.problem!, what_to_do: TRY_AGAIN } : null });
      return answer();
    }
    if (remains.length) { Object.assign(facts, { state: 'leaving', waits_for_publication: [...remains, SEARCH], earlier_version_visible: true }); return answer(); }
    Object.assign(facts, { state: deleted ? 'deleted' : facts.scheduled ? 'scheduled' : 'draft', waits_for_publication: published ? [SEARCH] : [], earlier_version_visible: published === null ? null : false });
    return answer();
  }

  // ── Shown at once: a record without its own page in a live destination ─────
  if (!own && lists.length > 0 || files.some(item => item.state === 'current') || !own && files.length > 0) {
    const changed = !inPublication(page);
    const waits = changed ? [...laterPlaces, SEARCH] : [];
    const current = answers.filter(item => item.state === 'current');
    if (current.length) {
      const problem = answers.find(item => item.problem)?.problem;
      Object.assign(facts, { state: 'visible', visible_since: current.map(item => item.since!).sort()[0], shown_in: [...current.flatMap(item => item.shown_in), ...(changed ? [] : laterPlaces)], waits_for_publication: waits, earlier_version_visible: changed && laterPlaces.length ? wasPublished() : false,
        settled: !pending, problem: problem ? { message: files.some(item => item.problem) ? 'Not everything could be updated.' : 'Some lists could not be updated.', what_to_do: TRY_AGAIN } : null });
      return answer();
    }
    facts.waits_for_publication = waits;
    facts.earlier_version_visible = answers.some(item => item.held) || (changed ? wasPublished() : null);
    // Not saved since the last publication began: until the files are written again, its pages show the lists they were published with.
    const absent = answers.length > 0 && answers.every(item => item.state === 'absent');
    if (!changed && !absent) { Object.assign(facts, { state: 'visible', visible_since: context.deployedAt, shown_in: [...answers.flatMap(item => item.expected), ...laterPlaces], earlier_version_visible: false }); return answer(); }
    if (unknown) { facts.settled = false; return answer(); }
    if (failure) { Object.assign(facts, { state: 'failed', problem: { message: failure.problem!, what_to_do: TRY_AGAIN } }); return answer(); }
    if (pending) { Object.assign(facts, { state: 'updating', settled: false }); return answer(); }
    if (!changed && laterPlaces.length) { Object.assign(facts, { state: 'visible', visible_since: context.deployedAt, shown_in: laterPlaces, earlier_version_visible: false }); return answer(); }
    Object.assign(facts, { state: 'not_listed', earlier_version_visible: false });
    return answer();
  }

  // ── Everything else follows the publication ───────────────────────────────
  const beside = { settled: !pending, problem: failure ? { message: failure.problem!, what_to_do: TRY_AGAIN } : null };
  if (inPublication(page)) { Object.assign(facts, { state: 'visible', visible_since: context.deployedAt, shown_in: ownPlace, earlier_version_visible: false, ...beside }); return answer(); }
  Object.assign(facts, { state: 'waiting', waits_for_publication: [...elsewhere, SEARCH], earlier_version_visible: wasPublished(), ...beside });
  return answer();
}

function unknownVisibility({ page, deleted = false, unsaved = false }: VisibilitySubject): Visibility {
  const facts: VisibilityFacts = { state: 'unknown', visible_since: null, shown_in: [], waits_for_publication: [], earlier_version_visible: null, live_on_save: false, unsaved_changes: unsaved, settled: true, problem: null, scheduled: null,
    record: { status: page.status ?? 'draft', has_own_page: false, deleted }, site: { published_at: null, publishing_now: false, version: null } };
  return { ...facts, message: visibilityMessage(facts) };
}

/** What visitors see of one page now, read again: the outcome of the last save. */
export async function readPageVisibility(ctx: VisibilityCtx, pageId: string): Promise<Visibility | null> {
  const page = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId);
  if (!page) return null;
  const [context, draft] = await Promise.all([visibilityContext(ctx, { published: 'read' }), readWorkingCopy(ctx, { kind: 'page', id: pageId })]);
  await rebuildUnknown(ctx, context);
  return visibilityOf({ page, unsaved: Boolean(draft) }, context);
}

/** The first look after an update: the files are there, but not what they hold. Reads them in again after the answer. */
export async function rebuildUnknown(ctx: VisibilityCtx, context: VisibilityContext): Promise<void> {
  if (context.destinations.some(destination => !destination.known)) await refreshDestinations(ctx.orgId, ctx.siteId).catch(ignoreError('page-visibility/rebuildUnknown'));
}

/** Write again what did not reach the live site, and answer. */
export async function retryPageVisibility(ctx: VisibilityCtx, pageId: string): Promise<Visibility | null> {
  if (ctx.versionId === MAIN_VERSION_ID) await refreshDestinations(ctx.orgId, ctx.siteId).catch(ignoreError('page-visibility/retryPageVisibility'));
  return readPageVisibility(ctx, pageId);
}

/** The answers for the pages of a list, from one read of the shared documents. Null when they could not be found out. */
export async function pageVisibilities(ctx: VisibilityCtx, pages: PageRow[], types?: ContentType[]): Promise<Map<string, Visibility> | null> {
  try {
    const context = await visibilityContext(ctx, { types, published: 'read' });
    await rebuildUnknown(ctx, context);
    return new Map(pages.map(page => [page.id, visibilityOf({ page }, context)]));
  } catch (error) { logSkipped('page-visibility/pageVisibilities', error); return null; }
}

/** The answer a write gives about the page it wrote. The write has succeeded: a failure here is only "unknown". */
export async function visibilityAfterWrite(ctx: VisibilityCtx, subject: VisibilitySubject): Promise<Visibility> {
  try {
    // Taking a page off the site must say whether visitors still see it; everything else can leave that open.
    const hides = subject.deleted || !ships(subject.page.status);
    return visibilityOf(subject, await visibilityContext(ctx, { published: hides ? 'read' : 'stored' }));
  } catch (error) { logSkipped('page-visibility/visibilityAfterWrite', error); return unknownVisibility(subject); }
}

/** The answers of a write to several pages, from one read of the shared documents. */
export async function visibilitiesAfterWrite(ctx: VisibilityCtx, subjects: VisibilitySubject[]): Promise<Visibility[]> {
  if (!subjects.length) return [];
  try {
    const context = await visibilityContext(ctx, { published: subjects.some(({ page, deleted }) => deleted || !ships(page.status)) ? 'read' : 'stored' });
    return subjects.map(subject => visibilityOf(subject, context));
  } catch (error) { logSkipped('page-visibility/visibilitiesAfterWrite', error); return subjects.map(unknownVisibility); }
}

export interface VisibilitySummary {
  total: number;
  /** How many pages are in each state. */
  states: Partial<Record<Visibility['state'], number>>;
  /** At most 50 of them, those that change what visitors see first. */
  pages: Array<{ page_id: string; title: string; visibility: Visibility }>;
  message: string;
}
const SUMMARY_PAGES = 50;
const RANK: Visibility['state'][] = ['failed', 'updating', 'visible', 'leaving', 'unknown', 'waiting', 'not_listed', 'scheduled', 'draft', 'deleted'];

export function visibilitySummary(rows: VisibilitySummary['pages']): VisibilitySummary {
  const states: VisibilitySummary['states'] = {};
  for (const { visibility } of rows) states[visibility.state] = (states[visibility.state] ?? 0) + 1;
  const live = rows.filter(({ visibility }) => visibility.live_on_save && ['visible', 'updating', 'failed', 'unknown'].includes(visibility.state)).length;
  const waiting = (states.waiting ?? 0) + (states.leaving ?? 0);
  const message = [live && `${live} ${live === 1 ? 'record is' : 'records are'} in lists that update at once: visitors see the saved version without a publication.`,
    states.failed && `${states.failed} did not reach the live site.`, waiting && `${waiting} ${waiting === 1 ? 'waits' : 'wait'} until the site is published.`].filter(Boolean).join(' ') || 'Nothing visitors see changed.';
  return { total: rows.length, states, message, pages: [...rows].sort((a, b) => RANK.indexOf(a.visibility.state) - RANK.indexOf(b.visibility.state)).slice(0, SUMMARY_PAGES) };
}

/** The same for pages saved by a bulk write, read by id. */
export async function summarizeVisibility(ctx: VisibilityCtx, pageIds: readonly string[], deleted: PageRow[] = []): Promise<VisibilitySummary | null> {
  try {
    const wanted = new Set(pageIds);
    const pages = wanted.size ? (await vstore.pageSummaries(ctx.orgId, ctx.siteId, ctx.versionId)).filter(page => wanted.has(page.id)) : [];
    const subjects = [...pages.map(page => ({ page })), ...deleted.map(page => ({ page, deleted: true }))];
    const answers = await visibilitiesAfterWrite(ctx, subjects);
    return visibilitySummary(subjects.map(({ page }, index) => ({ page_id: page.id, title: page.title, visibility: answers[index]! })));
  } catch (error) { logSkipped('page-visibility/summarizeVisibility', error); return null; }
}

/** What a merged branch changed for visitors: its records may be in lists that update at once. */
export const promotedVisibility = (ctx: { orgId: string; siteId: string }, applied: { pages: { added: string[]; modified: string[] } }): Promise<VisibilitySummary | null> =>
  summarizeVisibility({ ...ctx, versionId: MAIN_VERSION_ID }, [...applied.pages.added, ...applied.pages.modified]);
