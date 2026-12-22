// Lists that update without a publication (`live_updates`, shared live-list.ts).
//
// The published page shows the list as of its publication. When a record of
// the listed content type is saved on main, the list is rendered again and
// written to a small public file that the published page reads. The design
// is the published one (settings, block types, templates, other pages: the
// frozen source of the last publication); only the records are current:
//   - a record without its own page appears as soon as it is published, and
//     changes and disappears with every save;
//   - a record with its own page shows as in the last publication, because
//     its link must lead somewhere, and leaves when it is unpublished.
// A list that follows publications (a list in a shared template, header or
// footer, live-list.ts shareRecordLists) shows the published records only: a
// save changes nothing, and the next publication writes it.
// Both renderers use the same renderBlocks, so a file holds what the next
// publication would build.
//
// Nothing here may fail a save or a publication: without a file the page
// keeps showing its published list.

import { createHash, randomUUID } from 'node:crypto';
import {
  buildBacklinkIndex, buildCoreBlockRegistry, buildMediaLookup, composePageWithTemplate, createPageSource, DEFAULT_CONTENT_TYPE, globalBlockSourceFromPartials, hasOwnPage,
  LIVE_LIST_PREFIX, MAIN_VERSION_ID, paths, pageContentValues, publicContentPage, renderBlocks, resolveAuthoredVariables, resolveContentPage, resolveRenderVersion,
  routeKind, settingsForLanguage, sharedRecordLists, shareRecordLists, siteContext, siteTimeZone, snippetFile, snippetSourceFrom, transformBodyForSeo,
  type Block, type BlockType, type ContentType, type LiveListFile, type Media, type Page, type PageSourceConfig, type PageSummary, type PageTemplate, type Partial as PartialDoc, type RenderContext, type RenderedLiveList, type SiteFields, type SiteSettings, type Snippet,
} from '@typeroll/shared';
import { findReferences, replaceReferences, resolvePublicationReferences } from '../../../../scripts/fixtures/static-publication/references.mjs';
import { mediaVariantSuffix } from '../../../../scripts/fixtures/static-publication/media-recipe.mjs';
import { getDocuments, getStore } from './datastore';
import { applySiteMediaReplacements } from './media/replacement';
import { privateMediaReferences } from './media/readiness';
import { siteMediaPrefix } from './media-keys';
import { readOrganizationAccess } from './organization-access';
import { deleteLiveFile, deleteLiveImage, liveFilesTarget, liveImageUrl, liveStatePath, movedLiveContent, publishLiveFile, publishLiveImage } from './publishing/live-files';
import { preparedImageMetadata } from './publishing/media-storage';
import { readSnapshot, type SnapshotReference } from './publishing/publication-snapshot';
import { runMaintenance } from './runtime/background-tasks';
import { ignoreError } from './runtime/error-log';
import { listSettings, publishedPlaces, type PublishedPlaces } from './published-places';
import { recordContent, recordStamp, savedAt } from './record-version';
import { sanitizeBody } from './sanitize';

const LEASE_MS = 60_000;
const MAX_ROUNDS = 5;
/** Pages rendered to find the lists, at most; a list in a template or footer needs only one page. */
const MAX_RENDERS = 100;
/** Widest prepared copy of an unpublished image that a live list shows. */
const LIVE_IMAGE_WIDTH = 1024;

interface LiveListState {
  /** The publication the lists were rendered from. */
  publication_id?: string;
  /** Content types whose records change a list. */
  types?: string[];
  /** Written files, by list key: a digest of their content. */
  files?: Record<string, string>;
  images?: string[];
  /** Images a list would show once background preparation has handled them. */
  waiting_media?: string[];
  /**
   * What the written files hold. Absent until the lists are written by a release that records it.
   * An array, because the store merges objects: a record or an error that is gone would stay.
   */
  lists?: WrittenList[];
  /** Saves before this moment are in the files, except where a list has an error. */
  read_at?: string;
  /** Where the lists of the publication are (published-places.ts). */
  places?: PublishedPlaces | null;
  /** Why no list could be written at all. */
  problem?: string | null;
  /** When that was tried. */
  problem_at?: string | null;
  /** Someone asked to try again. */
  retry_at?: string;
  requested?: string;
  lease?: string | null;
  lease_until?: number;
}

/** The records in one list's file as visitors read it: after a failed write, the ones of the file before. */
export interface WrittenList {
  key: string;
  /** The settings that decide what it shows (listSettings), as in PublishedPlace. */
  settings: Record<string, unknown>;
  records: Record<string, WrittenRecord>;
  /** The newest version could not be written. */
  error?: string;
  /** Written, but pages may not be allowed to read it. */
  warning?: string;
}
export interface WrittenRecord {
  /** Its saved version (recordStamp), or `published:<date>` for a record that shows as in the publication. */
  version: string;
  /** Since when visitors see what it holds. */
  since: string;
  content: string;
  /** In the file, but the list does not show it when the page opens. */
  hidden?: true;
}
/** More records than this in all lists together are not recorded: their visibility is then unknown. */
const MAX_WRITTEN_RECORDS = 6000;
export type LiveListVisibility = Pick<LiveListState, 'publication_id' | 'types' | 'lists' | 'read_at' | 'places' | 'problem' | 'problem_at' | 'retry_at' | 'lease_until'>;

type Publication = {
  pages: Page[]; partials: PartialDoc[]; pageTemplates?: PageTemplate[]; blockTypes?: BlockType[]; contentTypes?: ContentType[]; menus?: unknown[]; settings: SiteSettings;
  siteFields?: SiteFields; snippets?: Snippet[]; site?: { live_base_url?: string }; site_url: string; publication_id: string; published_at?: string;
  media_manifest?: { entries?: ManifestEntry[] } | null; reference_mapping?: { media: Array<[string, string]>; website_origins: string[] };
};
interface ManifestEntry { id: string; cdn_url: string; sha256: string; media_recipe?: string }

const statePath = (orgId: string, siteId: string) => liveStatePath(orgId, siteId, 'lists');
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

/** A record was saved or removed on main. Returns at once where no live list shows its type. */
export async function liveListRecordsChanged(orgId: string, siteId: string, types: Array<string | undefined>): Promise<void> {
  // No live list shows plain pages.
  if (types.every(type => !type || type === 'page')) return;
  // Nothing of this delays the save's answer, not even finding out whether the site has live lists.
  await runMaintenance(async () => {
    const state = await getStore().getDoc<LiveListState>(statePath(orgId, siteId));
    if (state?.types?.length && types.some(type => type && state.types!.includes(type))) await refreshLiveLists(orgId, siteId);
  }, 'live lists will be refreshed at the next save');
}

/** Recorded before the work after the answer, so a second try is not answered with the failure of the first. */
export async function retryLiveLists(orgId: string, siteId: string): Promise<void> {
  await getStore().compareAndUpdateDoc<LiveListState>(statePath(orgId, siteId), () => true, { retry_at: new Date().toISOString() });
}

/** What the live lists show now, with the publication they are read by. One small document each. */
export async function liveListVisibility(orgId: string, siteId: string): Promise<{ state: LiveListVisibility | null; publication_id: string | null }> {
  const [state, target] = await getDocuments<any>([statePath(orgId, siteId), `${paths.site(orgId, siteId)}/publishing_targets/${MAIN_VERSION_ID}`]);
  const publication = target?.last_publication?.publication_id ?? (state ? (await movedLiveContent(orgId, siteId))?.publication?.publication_id : null) ?? null;
  return { state: state as LiveListVisibility | null, publication_id: publication };
}

/** Images prepared in the background may complete a list that waits for them. */
export async function liveListMediaReady(orgId: string, siteId: string, mediaIds: string[]): Promise<void> {
  const state = await getStore().getDoc<LiveListState>(statePath(orgId, siteId));
  if (state?.waiting_media?.some(id => mediaIds.includes(id))) await refreshLiveLists(orgId, siteId);
}

/**
 * Brings every live list of the site up to date. One refresh runs at a time;
 * a request during it makes it run once more, so the last save always wins.
 */
export async function refreshLiveLists(orgId: string, siteId: string, options: { rewrite?: boolean } = {}): Promise<void> {
  const store = getStore(), path = statePath(orgId, siteId), lease = randomUUID();
  await store.createDocIfMissing(path, {});
  await store.updateDoc(path, { requested: randomUUID() });
  if (!await store.compareAndUpdateDoc<LiveListState>(path, state => (state.lease_until ?? 0) <= Date.now(), { lease, lease_until: Date.now() + LEASE_MS })) return;
  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const state = await store.getDoc<LiveListState>(path);
      if (state?.lease !== lease) return;
      const next = await writeLists(orgId, siteId, state, options.rewrite === true && round === 0);
      // Only the holder of the lease records what it wrote.
      if (!await store.compareAndUpdateDoc<LiveListState>(path, current => current.lease === lease, { ...next, lease_until: Date.now() + LEASE_MS })) return;
      if (await store.compareAndUpdateDoc<LiveListState>(path, current => current.lease === lease && current.requested === state.requested, { lease: null, lease_until: 0 })) return;
    }
  } catch (error) {
    // Kept for the editor and for agents; the next refresh that succeeds clears it.
    await store.compareAndUpdateDoc<LiveListState>(path, current => current.lease === lease, { problem: 'The lists could not be written to the live site.', problem_at: new Date().toISOString() });
    throw error;
  } finally {
    await store.compareAndUpdateDoc<LiveListState>(path, current => current.lease === lease, { lease: null, lease_until: 0 });
  }
}

/** After a successful main publication. Never fails it. */
export async function refreshLiveListsAfterPublication(orgId: string, siteId: string, versionId: string): Promise<void> {
  if (versionId !== MAIN_VERSION_ID) return;
  try { await (await import('./live-content-sync')).settleMovedLiveContent(orgId, siteId); }
  catch (error) { console.warn(`[live-files] site ${siteId}: live files not written to the site's own storage after its first publication`, error instanceof Error ? error.message : error); }
  try { await refreshLiveLists(orgId, siteId); }
  catch (error) { console.warn(`[live-lists] site ${siteId}: not refreshed after the publication`, error instanceof Error ? error.message : error); }
  // Apps' files link to the pages of the publication that is live now. Only asked for here; the work runs by itself.
  try { await (await import('./app-files/service')).appFilesSiteChanged(orgId, siteId, { installation: true }); }
  catch (error) { ignoreError('live-lists/appFilesSiteChanged')(error); }
}

async function writeLists(orgId: string, siteId: string, state: LiveListState, rewrite: boolean): Promise<LiveListState> {
  if (!(await readOrganizationAccess(orgId)).can_publish) return { problem: 'The organization may not publish now, so nothing is changed on the live site.', problem_at: new Date().toISOString() };
  const readAt = new Date().toISOString();
  const reference = (await getStore().getDoc<{ last_publication?: SnapshotReference & { snapshot_job_id?: string; publication_id?: string } }>(`${paths.site(orgId, siteId)}/publishing_targets/${MAIN_VERSION_ID}`))?.last_publication
    // A site that arrived with its domain shows the sender's publication until it is published here.
    ?? (await movedLiveContent(orgId, siteId))?.publication ?? undefined;
  const target = await liveFilesTarget(orgId, siteId);
  const frozen = reference?.snapshot_job_id && target.available ? withSharedLists(await readSnapshot({ orgId, siteId, jobId: reference.snapshot_job_id }, reference) as Publication) : null;
  const types = frozen ? liveListTypes(frozen) : [];
  const published = new Set<string>();
  const files: Record<string, string> = {};
  const lists: WrittenList[] = [];
  let images: string[] = [], waiting: string[] = [], tracked = 0;
  const places = !frozen || !types.length ? null
    : state.places && state.publication_id === reference?.publication_id ? state.places : publishedPlaces(frozen, frozen.contentTypes ?? [], types);
  if (frozen && target.available && (types.length || holdsSharedLists(frozen))) {
    const rendered = await renderLiveLists(orgId, siteId, frozen, types, target.base_url);
    images = rendered.images; waiting = rendered.waiting;
    for (const file of rendered.files) {
      published.add(file.key);
      const { updated_at: _at, ...content } = file;
      const current = digest([target.base_url, content]);
      const before = state.lists?.find(list => list.key === file.key);
      const { records: held, settings = {} } = rendered.records.get(file.key) ?? {};
      const keep = (list: WrittenList) => { const count = Object.keys(list.records).length; if (held && tracked + count <= MAX_WRITTEN_RECORDS) { lists.push(list); tracked += count; } };
      const now = () => writtenRecords(held ?? [], before, frozen.published_at);
      if (!rewrite && state.files?.[file.key] === current) { files[file.key] = current; keep({ key: file.key, settings, records: now(), ...(before?.warning ? { warning: before.warning } : {}) }); continue; }
      let written = await publishLiveFile(orgId, siteId, `${LIVE_LIST_PREFIX}${file.key}`, file);
      // Pages that share a list are not built again for it, so a write that failed for a moment must not leave it until the next publication.
      for (let attempt = 0; !written.published && written.code === 'write_failed' && attempt < 2; attempt++) written = await publishLiveFile(orgId, siteId, `${LIVE_LIST_PREFIX}${file.key}`, file);
      // A failed write is tried again at the next save.
      files[file.key] = written.published ? current : '';
      keep(written.published ? { key: file.key, settings, records: now(), ...(written.warning ? { warning: written.warning } : {}) }  : { key: file.key, settings, records: before?.records ?? {}, error: written.problem ?? written.reason });
    }
  }
  // Files of lists that are no longer published. A page from before still shows its own list.
  for (const key of Object.keys(state.files ?? {})) if (!published.has(key)) await deleteLiveFile(orgId, siteId, `${LIVE_LIST_PREFIX}${key}`);
  for (const image of state.images ?? []) if (!images.includes(image)) await deleteLiveImage(orgId, siteId, image);
  return { publication_id: reference?.publication_id ?? '', types, files, images, waiting_media: waiting, lists, read_at: readAt, places, problem: null, problem_at: null };
}

/** The records a written file holds. `since` stays while a record shows the same. */
function writtenRecords(held: HeldRecord[], before: WrittenList | undefined, publishedAt: string | undefined): Record<string, WrittenRecord> {
  const now = new Date().toISOString();
  return Object.fromEntries(held.map(({ id, version, content, saved_at, hidden }) => {
    const earlier = before?.records[id];
    // Nothing recorded yet: it shows since it was saved, or since the publication that has it.
    const first = before ? now : publishedAt && saved_at <= publishedAt ? publishedAt : saved_at || now;
    return [id, { version, content, ...(hidden ? { hidden: true as const } : {}), since: earlier?.content === content ? earlier.since : first }];
  }));
}

/**
 * The publication with its shared lists marked, as the build does. Here it
 * does not matter how many pages share them: a file nobody reads is harmless,
 * while a page built when more pages shared a list still reads its file.
 */
function withSharedLists(publication: Publication): Publication {
  const version = publication.settings.render_version;
  const share = <T extends { blocks?: Block[] }>(holder: T): T => holder.blocks?.length ? { ...holder, blocks: shareRecordLists(holder.blocks, version) } : holder;
  return { ...publication, pageTemplates: publication.pageTemplates?.map(share), partials: publication.partials.map(partial => partial.kind === 'free' ? partial : share(partial)) };
}
const holdsSharedLists = (publication: Publication) => [...publication.pageTemplates ?? [], ...publication.partials].some(holder => sharedRecordLists(holder.blocks ?? []).length > 0);

/** The content types of every list in the publication that asks for live updates. */
export function liveListTypes(publication: Pick<Publication, 'pages' | 'partials' | 'pageTemplates' | 'blockTypes'>): string[] {
  const types = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== 'object') return;
    const data = value as Record<string, unknown>;
    if ((data.live_updates === true || data.live_updates === 'true') && typeof data.content_type === 'string' && data.content_type && data.content_type !== 'page') types.add(data.content_type);
    Object.values(data).forEach(visit);
  };
  for (const list of [publication.pages.map(page => page.blocks), publication.partials.map(partial => partial.blocks), (publication.pageTemplates ?? []).map(template => template.blocks), (publication.blockTypes ?? []).map(type => [type.composition, type.schema])]) visit(list);
  return [...types].sort();
}

/**
 * The records the lists show: the published pages, with the listed types as
 * they are now. Both sides are public pages of the published content types.
 */
export function liveListRecords(frozen: Page[], current: Page[], types: ContentType[]): Page[] {
  const live = new Map(types.map(type => [type.id, type]));
  const before = new Map(frozen.map(page => [page.id, page]));
  const kept = frozen.filter(page => !live.has(page.content_type ?? 'page'));
  return [...kept, ...current.flatMap(page => {
    const type = live.get(page.content_type ?? 'page');
    if (!type || page.status !== 'published') return [];
    // Without its own page there is no link to wait for.
    if (!hasOwnPage(page, type)) return [publicContentPage(page, type)];
    const published = before.get(page.id);
    if (!published || published.status !== 'published' || (published.content_type ?? 'page') !== type.id) return [];
    return [published];
  })];
}

interface HeldRecord { id: string; version: string; content: string; saved_at: string; hidden: boolean }

/** The version of a record in a live list: as saved, or as published when it has a page of its own. */
export const writtenVersion = (page: Page | PageSummary, ownPage: boolean): string => ownPage ? `published:${page.date_updated ?? ''}` : recordStamp(page);

async function renderLiveLists(orgId: string, siteId: string, frozen: Publication, typeIds: string[], baseUrl: string): Promise<{ files: LiveListFile[]; records: Map<string, { records: HeldRecord[]; settings: Record<string, unknown> }>; images: string[]; waiting: string[] }> {
  const publication = resolvePublicationReferences(frozen) as Publication;
  const contentTypes = (publication.contentTypes ?? []).some(type => type.id === 'page') ? publication.contentTypes! : [DEFAULT_CONTENT_TYPE, ...publication.contentTypes ?? []];
  const listed = contentTypes.filter(type => typeIds.includes(type.id));
  const stored = (await Promise.all(listed.map(type => getStore().listDocs<Page>(paths.pages(orgId, siteId), { filters: [{ field: 'content_type', op: '==', value: type.id }, { field: 'status', op: '==', value: 'published' }] })))).flat();
  const media = await liveMedia(orgId, siteId, publication, await applySiteMediaReplacements(stored, orgId, siteId), baseUrl);
  const pages = liveListRecords(publication.pages, media.records, listed);

  const registry = buildCoreBlockRegistry();
  for (const type of publication.blockTypes ?? []) registry.set(type.id, type);
  const lists = new Map<string, RenderedLiveList & { settings: SiteSettings; sizes?: string }>();
  const pageSources = new Map<string, ReturnType<typeof createPageSource>>();
  const free = publication.partials.filter(partial => partial.kind === 'free');
  const globalBlockSource = globalBlockSourceFromPartials(free);
  const backlinks = buildBacklinkIndex(contentTypes, pages.filter(page => page.status === 'published'));
  const byId = new Map(contentTypes.map(type => [type.id, type]));
  const siteFields = { groups: publication.siteFields?.groups ?? [], values: publication.siteFields?.values ?? {} } as SiteFields;

  const render = (blocks: Block[], page: Page, type: ContentType) => {
    const settings = settingsForLanguage(publication.settings, page.language);
    const renderVersion = resolveRenderVersion(settings.render_version);
    const trailing = settings.trailing_slash ?? 'always';
    if (!pageSources.has(trailing)) {
      const current = createPageSource(contentTypes, pages, trailing), published = createPageSource(contentTypes, publication.pages, trailing);
      pageSources.set(trailing, Object.assign((config: PageSourceConfig) => (config.as_published ? published : current)(config), current));
    }
    const context: RenderContext = {
      route: routeKind({ page, defaultContentType: 'page' }), content_type: { ...type }, backlinks,
      page: { ...pageContentValues(publicContentPage(page, type)), blocks },
      site: { ...siteContext(settings as unknown as Record<string, unknown>, undefined, siteFields), live_base_url: baseUrl, url: new URL(publication.site_url).href },
    } as RenderContext;
    renderBlocks(blocks, {
      registry, context, renderVersion, globalBlockSource, pageSource: pageSources.get(trailing)!, menuSource: { menus: publication.menus ?? [] } as never, siteFieldDefinitions: siteFields.groups,
      snippetSource: snippetSourceFrom((publication.snippets ?? []).map(snippet => snippetFile(snippet, siteTimeZone(settings)))), onMissingType: () => '',
      onLiveList: list => { if (!lists.has(list.key)) lists.set(list.key, { ...list, settings, sizes: page.image_sizes_default || settings.image_sizes_default || undefined }); },
    });
  };

  // Only trees that hold a live list, directly or through a block they use, are rendered.
  const sources = new Set<string>(['"live_updates"']);
  for (let grew = true; grew;) {
    grew = false;
    const add = (id: string, value: unknown) => { const mark = JSON.stringify(id); if (!sources.has(mark) && holds(value)) { sources.add(mark); grew = true; } };
    const holds = (value: unknown) => { const text = JSON.stringify(value ?? null); return [...sources].some(mark => text.includes(mark)); };
    for (const partial of free) { add(partial.id, partial.blocks); if (sources.has(JSON.stringify(partial.id)) && partial.name) sources.add(JSON.stringify(partial.name)); }
    for (const type of publication.blockTypes ?? []) add(type.id, [type.composition, type.schema, type.template]);
  }
  const holds = (value: unknown) => { const text = JSON.stringify(value ?? null); return [...sources].some(mark => text.includes(mark)); };
  const templates = new Map((publication.pageTemplates ?? []).map(template => [template.id, template]));
  const seen = new Set<string>();
  let renders = 0;
  const routed = publication.pages.flatMap(page => {
    const type = byId.get(page.content_type ?? 'page');
    const resolved = type ? resolveContentPage(page, type) : null;
    return resolved ? [{ page: resolved, type: type! }] : [];
  });
  const once = (name: string, page: Page, value: unknown, type: ContentType, blocks: () => Block[]) => {
    const key = JSON.stringify([name, page.language ?? '']);
    if (seen.has(key) || renders >= MAX_RENDERS || !holds(value)) return;
    seen.add(key); renders++;
    render(blocks(), page, type);
  };
  for (const { page, type } of routed) {
    const template = page.template ? templates.get(page.template) : undefined;
    const blocks = page.content_mode === 'blocks' ? page.blocks ?? [] : [];
    once(`page:${page.id}`, page, blocks, type, () => template?.blocks?.length ? composePageWithTemplate(template.blocks, blocks) : blocks);
    if (template?.blocks?.length && page.content_mode === 'blocks') once(`template:${template.id}`, page, template.blocks, type, () => composePageWithTemplate(template.blocks, blocks));
    for (const partial of publication.partials) if (partial.kind !== 'free' && partial.content_mode === 'blocks') once(`partial:${partial.id}`, page, partial.blocks, type, () => partial.blocks ?? []);
  }
  // A shared list is rendered by itself too: the page above may hide it with a condition, while others show it.
  const alone = new Set<string>();
  for (const { page, type } of routed) {
    for (const holder of [page.template ? templates.get(page.template) : undefined, ...publication.partials.filter(partial => partial.kind !== 'free')]) {
      const name = JSON.stringify([holder?.id, holder && 'kind' in holder ? holder.kind : 'template', page.language ?? '']);
      if (!holder?.blocks?.length || alone.has(name)) continue;
      alone.add(name);
      for (const block of sharedRecordLists(holder.blocks)) render([block], page, type);
    }
  }
  if (renders >= MAX_RENDERS) console.warn(`[live-lists] site ${siteId}: more than ${MAX_RENDERS} pages hold a live list; the rest change at the next publication`);

  // The same passes as the build: sanitize, responsive images, authored variables.
  const updated_at = new Date().toISOString();
  const lookup = await media.lookup([...lists.values()].flatMap(list => list.items));
  const files = [...lists.values()].map((list): LiveListFile => ({ format: 1, key: list.key, updated_at, ...(publication.published_at ? { published_at: publication.published_at } : {}), hash: list.hash, choices: list.choices, items: list.items.map(item =>
    resolveAuthoredVariables(transformBodyForSeo(sanitizeBody(item, list.settings.iframe_allowed_hosts), lookup.media, { defaultSizes: list.sizes, leadingImage: false, sizesRenderVersion: resolveRenderVersion(list.settings.render_version) }),
      { year: new Date().getUTCFullYear(), renderVersion: resolveRenderVersion(list.settings.render_version), siteName: list.settings.site_name, fields: siteFields.values })) }));
  if (privateMediaReferences(files).length) throw new Error('A live list would name a private file');
  // Read from the stored records: the rendered ones have other image addresses.
  const live = new Map(listed.map(type => [type.id, type])), asSaved = new Map(stored.map(page => [page.id, page])), asPublished = new Map(frozen.pages.map(page => [page.id, page]));
  const records = new Map([...lists.values()].filter(list => !list.follows_publication).map(list => [list.key, { settings: listSettings(list.list_settings), records: [...new Set(list.ids)].flatMap((id): HeldRecord[] => {
    const saved = asSaved.get(id), type = saved && live.get(saved.content_type ?? 'page');
    if (!saved || !type) return [];
    const own = hasOwnPage(saved, type), page = own ? asPublished.get(id) ?? saved : saved;
    return [{ id, version: writtenVersion(page, own), content: own ? page.date_updated ?? '' : recordContent(page), saved_at: savedAt(page), hidden: !list.shown[list.ids.indexOf(id)] }];
  }) }]));
  return { files, records, images: lookup.images, waiting: media.waiting };
}

/**
 * Public addresses of the images in current records. An image the last
 * publication serves keeps its address. A newer one is copied, as a prepared
 * WebP, to the live files; until it is prepared the record shows without it.
 */
async function liveMedia(orgId: string, siteId: string, publication: Publication, records: Page[], baseUrl: string) {
  const stored = new Set((await getStore().getDoc<LiveListState>(statePath(orgId, siteId)))?.images ?? []);
  const entries = new Map((publication.media_manifest?.entries ?? []).map(entry => [entry.id, entry]));
  const ids = [...new Set(privateMediaReferences(records).filter(reference => reference.siteId === siteId).map(reference => reference.mediaId))];
  const items = ids.length ? await getDocuments<Media>(ids.map(id => `${paths.media(orgId, siteId)}/${id}`)) : [];
  const replacements = new Map<string, string>(publication.reference_mapping?.media ?? []);
  const waiting: string[] = [];
  const prefix = items.some(Boolean) ? await siteMediaPrefix(orgId, siteId) : '';
  const copied = new Map<string, { media: Media & { id: string }; variants: Array<{ width: number; format: 'webp'; cdn_url: string; size_bytes: number; name: string }> }>();
  for (const item of items) {
    if (!item) continue;
    const entry = entries.get(item.id);
    if (entry && entry.sha256 === item.sha256) { replacements.set(item.cdn_url, entry.cdn_url); continue; }
    const prepared = preparedImageMetadata(item);
    if (!prepared || !item.sha256) { replacements.set(item.cdn_url, ''); if (item.mime_type?.startsWith('image/')) waiting.push(item.id); continue; }
    const webp = prepared.variants.filter(variant => variant.format === 'webp').sort((a, b) => a.width - b.width);
    const chosen = webp.filter(variant => variant.width <= LIVE_IMAGE_WIDTH);
    const variants = [];
    for (const variant of chosen.length ? chosen : webp.slice(0, 1)) {
      const name = `${item.sha256.slice(0, 16)}.${variant.slot}.webp`;
      const known = stored.has(name);
      const url = known ? liveImageUrl(baseUrl, name) : await publishLiveImage(orgId, siteId, name, `private/${prefix}/prepared/v3/${item.sha256}/${variant.slot}.webp`);
      if (url) variants.push({ width: variant.width, format: 'webp' as const, cdn_url: url, size_bytes: variant.size_bytes, name });
    }
    const largest = variants.at(-1);
    replacements.set(item.cdn_url, largest?.cdn_url ?? '');
    if (largest) copied.set(largest.cdn_url, { media: item, variants });
    else waiting.push(item.id);
  }
  const target = new URL(publication.site_url).origin;
  const origins = new Map((publication.reference_mapping?.website_origins ?? []).map(origin => [new URL(origin).origin, target] as [string, string]));
  const mapped = replaceReferences(replaceReferences(records, replacements), origins, { origins: true }) as Page[];
  // Whatever is left names a file of another site or a deleted one.
  const clean = JSON.parse(JSON.stringify(mapped).replace(/(?:https?:\/\/[^\s"'<>/\\]+)?\/api\/sites\/[a-zA-Z0-9_%.-]+\/media\/[a-zA-Z0-9_%.-]+\/content(?:\?[^\s"'<>)\\]*)?/g, '')) as Page[];
  return {
    records: clean, waiting,
    /** Image sizes and variants for the addresses that the rendered items name. */
    lookup: async (html: string[]) => {
      const named = findReferences(JSON.stringify(html), [...[...entries.values()].map(entry => entry.cdn_url), ...copied.keys()]);
      const served = [...entries.values()].filter(entry => named.has(entry.cdn_url));
      const documents = served.length ? await getDocuments<Media>(served.map(entry => `${paths.media(orgId, siteId)}/${entry.id}`)) : [];
      const media: Media[] = served.flatMap((entry, index) => {
        const item = documents[index];
        if (!item) return [];
        const prepared = item.sha256 === entry.sha256 ? preparedImageMetadata(item) : null;
        return [{ ...item, cdn_url: entry.cdn_url, ...(prepared ? { width: prepared.width, height: prepared.height, source_width: prepared.source_width, source_height: prepared.source_height, animated: prepared.animated } : {}),
          variants: prepared && (entry.media_recipe ?? 'v2') === 'v3' ? prepared.variants.map(variant => ({ width: variant.width, format: variant.format, size_bytes: variant.size_bytes, sha256: variant.sha256, cdn_url: entry.cdn_url + mediaVariantSuffix(variant.slot, entry.sha256, variant.format, 'v3') })) : [] } as Media];
      });
      const images: string[] = [];
      for (const [url, copy] of copied) {
        if (!named.has(url)) continue;
        images.push(...copy.variants.map(variant => variant.name));
        const largest = copy.variants.at(-1)!, prepared = copy.media.prepared_image!;
        media.push({ ...copy.media, cdn_url: url, mime_type: 'image/webp', width: largest.width, height: Math.round(prepared.height * largest.width / prepared.width), variants: copy.variants.map(({ name: _name, ...variant }) => variant) });
      }
      return { media: buildMediaLookup(media), images };
    },
  };
}
