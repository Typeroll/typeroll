// Where a record without a page of its own is shown: the pages, page
// templates, header and footer whose lists include it, and the records that
// refer to it. Its editor has no preview, so this is how an editor sees that
// the record is there and where.
//
// Read at request time from the saved documents, like menu-usage, so it
// cannot drift. Lists are evaluated with the query the renderer uses
// (createPageSource) instead of rendering the pages.
//
// The work is bounded. Every page is read without its body, as the Pages list
// does. Bodies are read for at most MAX_PAGE_BODIES pages, ordinary pages
// first because that is where lists are; `complete` is false when pages were
// left out, so the answer never claims more than was looked at.

import {
  buildCoreBlockRegistry, contentPagePath, createPageSource, datedItems, DEFAULT_CONTENT_TYPE, globalBlockSourceFromPartials, hasOwnPage, initiallyShown,
  inlineGlobalBlocks, itemPassesAt, listedContentTypes, listFilterValues, listView, pageContentValues, refFields, refIds, resolveContentPage, resolveRenderVersion,
  withConventionalRootHome,
  type Block, type BlockType, type ContentType, type Page, type PageSource, type PageSourceConfig,
} from '@typeroll/shared';
import { vstore } from './version-store';

interface Ctx { orgId: string; siteId: string; versionId: string }
type Values = Record<string, unknown>;

/** Pages whose blocks are read for one answer. */
export const MAX_PAGE_BODIES = 300;
const BODY_BATCH = 50;
/** Places, and referring records, that one answer lists; the totals count all of them. */
const MAX_LISTED = 50;
/** Pages named for a template, header or footer that many pages share. */
const EXAMPLES = 3;

/**
 * - `shown`: the list includes the record.
 * - `outside_limit`: the list selects it but shows only its first records.
 * - `other_dates`: the list shows only upcoming, or only past, records.
 * - `missing_image`: a logo list leaves out records without a logo.
 */
export type AppearanceState = 'shown' | 'outside_limit' | 'other_dates' | 'missing_image';
/** A list of records, the records a page refers to, or the records that refer to a page. */
export type AppearanceVia = 'list' | 'related' | 'backlinks';

export interface AppearancePage { page_id: string; title: string; address: string; status: string; editor_path: string; preview_path: string }
export interface AppearancePlace {
  /** A page of its own, or a template, header or footer that several pages share. */
  kind: 'page' | 'template' | 'header' | 'footer';
  id: string;
  title: string;
  via: AppearanceVia;
  state: AppearanceState;
  /** Published pages that show the place (one for a page), and the first of them. */
  pages_total: number;
  pages: AppearancePage[];
}
export interface AppearanceReference { page_id: string; title: string; content_type: string; content_type_label: string; field: string; field_label: string; status: string; address: string | null; editor_path: string; preview_path: string | null }

export interface RecordAppearances {
  page_id: string;
  content_type: string;
  /** Lists show published records only. For an unpublished one the answer says where it will be shown once it is published. */
  status: string;
  places: AppearancePlace[];
  places_total: number;
  referenced_by: AppearanceReference[];
  referenced_by_total: number;
  /** False when the site has more pages with blocks than one answer reads; places on the others are then missing. */
  complete: boolean;
  pages_checked: number;
  pages_total: number;
}

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const isBound = (value: unknown): boolean => JSON.stringify(value ?? '').includes('{{');
const STATE_RANK: Record<AppearanceState, number> = { shown: 0, outside_limit: 1, other_dates: 2, missing_image: 3 };

/** `{{props.x}}` (or `{{page.x}}`) in a setting, from the values given. Other bindings stay. */
export function bind(data: Values, scope: 'props' | 'page', values: Values): Values {
  const pattern = new RegExp(`\\{\\{\\s*${scope}\\.([\\w]+)\\s*\\}\\}`, 'g');
  const one = (value: unknown): unknown => {
    if (typeof value !== 'string' || !value.includes('{{')) return Array.isArray(value) ? value.map(one) : value;
    const whole = new RegExp(`^${pattern.source}$`).exec(value);
    if (whole) return Object.hasOwn(values, whole[1]!) ? values[whole[1]!] : value;
    return value.replace(pattern, (token, name: string) => Object.hasOwn(values, name) ? String(values[name] ?? '') : token);
  };
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, one(value)]));
}

/** The settings of every list a tree shows: aliases expanded, global blocks in place, custom block types opened with their own values. */
export function listsInTree(blocks: readonly Block[] | undefined, registry: ReadonlyMap<string, BlockType>, props?: Values, stack: readonly string[] = []): Values[] {
  return (blocks ?? []).flatMap((block): Values[] => {
    if (!block || typeof block !== 'object') return [];
    let type = registry.get(block.type);
    let data: Values = block.data ?? {};
    for (let depth = 0; type?.expand_to && depth < 5; depth++) {
      data = { ...type.expand_to.defaults, ...data };
      type = registry.get(type.expand_to.target);
    }
    if (props) data = bind(data, 'props', props);
    // As rendered: a setting that is left out has its default, such as at most 12 items.
    const own = type?.id === 'core/repeater' ? [{ ...Object.fromEntries((type.schema ?? []).flatMap(field => field.default === undefined ? [] : [[field.name, field.default]])), ...data }] : [];
    if (type?.composition?.length && !stack.includes(type.id) && stack.length < 4) {
      const defaults = Object.fromEntries((type.schema ?? []).flatMap(field => field.default === undefined ? [] : [[field.name, field.default]]));
      return [...own, ...listsInTree(type.composition, registry, { ...defaults, ...data }, [...stack, type.id])];
    }
    return [...own, ...listsInTree(block.children, registry, props, stack), ...(block.slots ?? []).flatMap(slot => listsInTree(slot, registry, props, stack))];
  });
}

export interface Evaluation {
  record: Page;
  source: PageSource;
  types: Map<string, ContentType>;
  renderVersion: number;
  site: { time_zone?: unknown; language?: unknown };
  /** Answers per query: many pages of one template ask the same. */
  answers: Map<string, AppearanceState | null>;
}
/** The settings that decide which records a list shows. */
export const QUERY_SETTINGS = ['content_type', 'content_types', 'filter_field', 'filter_value', 'filter_values', 'order_by_filter_values', 'page_ids', 'pinned_ids', 'limit', 'paginate',
  'sort_by', 'sort_order', 'date_condition', 'date_start_field', 'date_end_field', 'item_block', 'logo_field'] as const;

/** Whether a list of Pages includes the record, for the page it is on (null for a place many pages share). */
export function pageListState(data: Values, page: Page | null, scope: Evaluation): AppearanceState | null {
  const { record, renderVersion } = scope;
  const recordType = record.content_type ?? 'page';
  const listed = listedContentTypes(data, renderVersion);
  if (listed.length && !listed.includes(recordType)) return null;
  const chosen = Array.isArray(data.page_ids) && data.page_ids.length > 0;
  // Without a content type, filter or chosen pages the list shows the current page's children (render version 14).
  if (!listed.length && renderVersion >= 14 && !text(data.filter_field) && !chosen) return page && record.parent === page.id ? 'shown' : null;
  // The current page is left out only where it could be in the list itself.
  const excluded = data.exclude_current === true && page && (!listed.length || listed.includes(page.content_type ?? 'page')) ? page.id : undefined;
  const key = JSON.stringify([excluded, ...QUERY_SETTINGS.map(name => data[name])]);
  if (!scope.answers.has(key)) scope.answers.set(key, queryState(data, listed, chosen, excluded, scope));
  return scope.answers.get(key)!;
}

function queryState(data: Values, listed: string[], chosen: boolean, excluded: string | undefined, scope: Evaluation): AppearanceState | null {
  const { record, renderVersion } = scope;
  const values = listFilterValues(data, renderVersion);
  const query: PageSourceConfig = {
    content_type: listed[0] ?? '', ...(listed.length > 1 ? { content_types: listed } : {}),
    ...(text(data.filter_field) ? { filter_field: text(data.filter_field), ...(values ? { filter_values: values } : typeof data.filter_value === 'string' ? { filter_value: data.filter_value } : {}) } : {}),
  };
  if (chosen && !refIds(data.page_ids).includes(record.id)) return null;
  // A filter that reads something other than the page cannot be decided here.
  if (isBound(query) || !scope.source({ ...query, ids: [record.id] }).length) return null;
  if (data.item_block === 'core/logo_item' && !hasLogo(data, record)) return 'missing_image';

  const paginated = Number(data.paginate) > 0;
  const limit = !paginated && Number(data.limit) > 0 ? Math.floor(Number(data.limit)) : undefined;
  const view = listView(data, { site: scope.site, language: scope.site.language, paginated });
  if (!limit && !view?.condition) return 'shown';
  const items = scope.source({
    ...query, ...(chosen ? { ids: refIds(data.page_ids) } : {}),
    ...(text(data.sort_by) ? { sort_by: text(data.sort_by) } : {}), ...(data.sort_order === 'asc' || data.sort_order === 'desc' ? { sort_order: data.sort_order } : {}),
    ...(values && data.order_by_filter_values === true ? { order_by_filter_values: true } : {}),
    ...(Array.isArray(data.pinned_ids) ? { pinned_ids: refIds(data.pinned_ids) } : {}),
    ...(excluded ? { exclude_id: excluded } : {}),
  }).filter(item => data.item_block !== 'core/logo_item' || hasLogo(data, item));
  if (!view?.condition) return items.slice(0, limit).some(item => item.id === record.id) ? 'shown' : 'outside_limit';
  const ordered = Boolean(data.sort_by) || chosen || (Array.isArray(data.pinned_ids) && data.pinned_ids.length > 0);
  const dated = datedItems(items, view, undefined, ordered, paginated);
  const position = dated.findIndex(item => item.id === record.id);
  const passes = position < 0 ? null : itemPassesAt(dated[position]!, view);
  if (passes === null || (view.condition === 'past' ? passes > view.now : passes <= view.now)) return 'other_dates';
  return paginated || initiallyShown(dated, view, limit).has(position) ? 'shown' : 'outside_limit';
}

function hasLogo(data: Values, record: Page | Values): boolean {
  const values = 'fields' in record ? { ...pageContentValues(record as Page), ...(record.fields as Values) } : record;
  const logo = (values as Values)[text(data.logo_field) || 'logo'];
  return Boolean(typeof logo === 'string' ? logo.trim() : logo);
}

/** The fields of `page` that refer to `id`. */
export function fieldsReferringTo(page: Pick<Page, 'fields'>, type: ContentType | undefined, id: string) {
  return type ? refFields(type).filter(({ field }) => refIds(page.fields?.[field.name]).includes(id)) : [];
}

/** Whether the record passes the list's own filter (render version 36). */
function passesOwnFilter(data: Values, scope: Evaluation): boolean {
  const target = text(data.content_type);
  const values = listFilterValues(data, scope.renderVersion);
  const filter = scope.renderVersion >= 36 && text(data.filter_field)
    ? { filter_field: text(data.filter_field), ...(values ? { filter_values: values } : typeof data.filter_value === 'string' ? { filter_value: data.filter_value } : {}) } : {};
  return scope.source({ content_type: target, ids: [scope.record.id], ...filter }).length > 0;
}

/** The best way a tree's lists show the record on one page, or null. */
function appearanceOn(lists: readonly Values[], page: Page, scope: Evaluation): { via: AppearanceVia; state: AppearanceState } | null {
  let best: { via: AppearanceVia; state: AppearanceState } | null = null;
  const consider = (via: AppearanceVia, state: AppearanceState | null) => { if (state && (!best || STATE_RANK[state] < STATE_RANK[best.state])) best = { via, state }; };
  for (const settings of lists) {
    const source = settings.source_type;
    if (source === 'pages') consider('list', pageListState(isBound(settings) ? bind(settings, 'page', { ...pageContentValues(page), id: page.id }) : settings, page, scope));
    else if (source === 'related') {
      const field = text(settings.field);
      if (field && refIds(page.fields?.[field]).includes(scope.record.id) && passesOwnFilter(settings, scope)) consider('related', 'shown');
    } else if (source === 'backlinks' && fieldsReferringTo(scope.record, scope.types.get(scope.record.content_type ?? 'page'), page.id).length && passesOwnFilter(settings, scope)) consider('backlinks', 'shown');
  }
  return best;
}

/** Lists that show the same on every page they are on; the others are decided per page. */
const sameEverywhere = (settings: Values, renderVersion: number): boolean => settings.source_type === 'pages' && !isBound(settings)
  && (listedContentTypes(settings, renderVersion).length > 0 || Boolean(text(settings.filter_field)) || (Array.isArray(settings.page_ids) && settings.page_ids.length > 0));

/** Where the record is shown and what refers to it, or null when there is no such page. */
export async function recordAppearances(ctx: Ctx, pageId: string): Promise<RecordAppearances | null> {
  const { orgId, siteId, versionId } = ctx;
  const [summaries, contentTypes, templates, partials, blockTypes, settings] = await Promise.all([
    vstore.pageSummaries(orgId, siteId, versionId), vstore.contentTypes(orgId, siteId, versionId), vstore.pageTemplates(orgId, siteId, versionId),
    vstore.partials(orgId, siteId, versionId), vstore.blockTypes(orgId, siteId, versionId), vstore.settings(orgId, siteId, versionId),
  ]);
  const stored = summaries.find(page => page.id === pageId);
  if (!stored) return null;
  const types = new Map<string, ContentType>([[DEFAULT_CONTENT_TYPE.id, DEFAULT_CONTENT_TYPE], ...contentTypes.map(type => [type.id, type] as const)]);
  const all = withConventionalRootHome(summaries as Page[], contentTypes).pages;
  const typeOf = (page: Pick<Page, 'content_type'>) => types.get(page.content_type ?? 'page');
  // Lists show published records: a draft is asked about as it will be.
  const record = { ...stored, status: 'published' } as Page;
  const scope: Evaluation = {
    record, types, renderVersion: resolveRenderVersion(settings?.render_version), site: { time_zone: (settings as Values | null)?.time_zone, language: (settings as Values | null)?.language },
    source: createPageSource(contentTypes, all.map(page => page.id === pageId ? record : page)),
    answers: new Map(),
  };

  const registry = buildCoreBlockRegistry();
  for (const type of blockTypes) registry.set(type.id, type);
  const globals = globalBlockSourceFromPartials(partials);
  const listsOf = (blocks: Block[] | undefined) => blocks?.length ? listsInTree(inlineGlobalBlocks(blocks, globals), registry) : [];

  const link = (page: Page): AppearancePage | null => {
    const type = typeOf(page), address = type ? contentPagePath(page, type) : null;
    return address ? { page_id: page.id, title: page.title, address, status: page.status, editor_path: editorPath(siteId, page.id), preview_path: `/api/sites/${siteId}/preview/browse${address}` } : null;
  };
  const withPage = all.filter(page => { const type = typeOf(page); return type && hasOwnPage(page, type); });
  const published = withPage.filter(page => page.status === 'published');

  const places: AppearancePlace[] = [];
  /** A template, header or footer: the pages that share it, and those of them on which its lists show the record. */
  const shared = (kind: 'template' | 'header' | 'footer', id: string, title: string, blocks: Block[] | undefined, pages: Page[]) => {
    const lists = listsOf(blocks);
    if (!lists.length || !pages.length) return;
    const fixed = lists.filter(list => sameEverywhere(list, scope.renderVersion)), perPage = lists.filter(list => !sameEverywhere(list, scope.renderVersion));
    let best = fixed.length ? appearanceOn(fixed, pages[0]!, scope) : null;
    let on = best ? pages : [];
    if (best?.state !== 'shown' && perPage.length) {
      const found = pages.flatMap(page => { const appearance = appearanceOn(perPage, page, scope); return appearance ? [{ page, appearance }] : []; });
      const top = found.reduce<typeof found[number] | null>((a, b) => !a || STATE_RANK[b.appearance.state] < STATE_RANK[a.appearance.state] ? b : a, null);
      if (top && (!best || STATE_RANK[top.appearance.state] < STATE_RANK[best.state])) { best = top.appearance; on = found.filter(entry => entry.appearance.state === best!.state).map(entry => entry.page); }
    }
    if (best) places.push({ kind, id, title, ...best, pages_total: on.length, pages: on.slice(0, EXAMPLES).flatMap(page => link(page) ?? []) });
  };
  for (const partial of partials) if ((partial.kind === 'header' || partial.kind === 'footer') && partial.status === 'published') shared(partial.kind, partial.id, partial.name, partial.blocks, published);
  for (const template of templates) shared('template', template.id, template.label || template.name || template.id, template.blocks, published.filter(page => page.content_mode === 'blocks' && resolveContentPage(page, typeOf(page)!)?.template === template.id));

  // Ordinary pages first, then published before drafts, then the latest changed.
  const candidates = withPage.filter(page => page.content_mode === 'blocks' && (page.status === 'published' || page.status === 'draft'))
    .sort((a, b) => Number((a.content_type ?? 'page') !== 'page') - Number((b.content_type ?? 'page') !== 'page')
      || Number(a.status !== 'published') - Number(b.status !== 'published') || (b.date_updated ?? '').localeCompare(a.date_updated ?? '') || a.id.localeCompare(b.id));
  const checked = candidates.slice(0, MAX_PAGE_BODIES);
  for (let offset = 0; offset < checked.length; offset += BODY_BATCH) {
    const batch = checked.slice(offset, offset + BODY_BATCH);
    const bodies = new Map((await vstore.pagesById(orgId, siteId, versionId, batch.map(page => page.id))).map(page => [page.id, page.blocks]));
    for (const page of batch) {
      const appearance = appearanceOn(listsOf(bodies.get(page.id)), page, scope), target = appearance && link(page);
      if (appearance && target) places.push({ kind: 'page', id: page.id, title: page.title, ...appearance, pages_total: 1, pages: [target] });
    }
  }
  // What a visitor sees now first.
  places.sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || Number(a.kind === 'page' && a.pages[0]?.status !== 'published') - Number(b.kind === 'page' && b.pages[0]?.status !== 'published'));

  const references = all.filter(page => page.id !== pageId).flatMap((page): AppearanceReference[] => {
    const type = typeOf(page), [first] = fieldsReferringTo(page, type, pageId);
    if (!type || !first) return [];
    const target = link(page);
    return [{ page_id: page.id, title: page.title, content_type: type.id, content_type_label: type.label_singular, field: first.field.name, field_label: first.field.label || first.field.name,
      status: page.status, address: target?.address ?? null, editor_path: editorPath(siteId, page.id), preview_path: target?.preview_path ?? null }];
  });

  return {
    page_id: pageId, content_type: stored.content_type ?? 'page', status: stored.status,
    places: places.slice(0, MAX_LISTED), places_total: places.length,
    referenced_by: references.slice(0, MAX_LISTED), referenced_by_total: references.length,
    complete: checked.length === candidates.length, pages_checked: checked.length, pages_total: candidates.length,
  };
}

export const editorPath = (siteId: string, pageId: string) => `/app/sites/${siteId}/pages/${encodeURIComponent(pageId)}`;

/** The answer of both routes: a record with a page of its own is opened there instead, so it is refused with its address. */
export async function recordAppearancesAnswer(ctx: Ctx, pageId: string): Promise<{ value: RecordAppearances } | { error: string; code: string; status: number }> {
  const page = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId);
  if (!page) return { error: 'Page not found', code: 'not_found', status: 404 };
  const type = (page.content_type ?? 'page') === 'page' ? DEFAULT_CONTENT_TYPE : await vstore.contentType(ctx.orgId, ctx.siteId, ctx.versionId, page.content_type!);
  if (!type) return { error: `The page's content type "${page.content_type}" does not exist.`, code: 'content_type_not_found', status: 404 };
  if (hasOwnPage(page, type)) {
    const address = contentPagePath(page, type);
    return { error: `This record has a page of its own${address ? `, ${address}` : ''}. This lists where records without one are shown.`, code: 'record_has_own_page', status: 409 };
  }
  const value = await recordAppearances(ctx, pageId);
  return value ? { value } : { error: 'Page not found', code: 'not_found', status: 404 };
}
