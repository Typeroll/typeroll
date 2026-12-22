// Where the lists of a publication are, and which of them show one record.
//
// Taken once per publication from its frozen source, while its live lists are
// written (live-lists.ts), and stored in the same small document. A save can
// then name the lists that show a record at once and those that keep the
// published version, without reading a page body. The record's form reads the
// saved design instead (record-appearances.ts), which may be newer.

import {
  buildCoreBlockRegistry, contentPagePath, createPageSource, DEFAULT_CONTENT_TYPE, globalBlockSourceFromPartials, hasOwnPage, inlineGlobalBlocks, isLiveList, followsPublication,
  listedContentTypes, refFields, refIds, resolveContentPage, resolveRenderVersion,
  type Block, type BlockType, type ContentType, type Page, type PageTemplate, type Partial as PartialDoc, type SiteSettings,
} from '@typeroll/shared';
import { fieldsReferringTo, listsInTree, pageListState, QUERY_SETTINGS, type Evaluation } from './record-appearances';

type Values = Record<string, unknown>;

export interface PublishedPlace {
  kind: 'page' | 'template' | 'header' | 'footer';
  id: string;
  title: string;
  /** The page's address; null for a place that several pages share. */
  address: string | null;
  /** Its list changes when a record is saved. */
  live: boolean;
  /** The settings that decide which records the list shows. */
  settings: Values;
}
/** The settings of a list that decide which records it shows, to tell lists apart. */
export const listSettings = (data: Values): Values => Object.fromEntries(['source_type', 'exclude_current', ...QUERY_SETTINGS].flatMap(name => data[name] === undefined ? [] : [[name, data[name]]]));
export interface PublishedPlaces {
  places: PublishedPlace[];
  /** Records that a published page refers to, where the site has lists of related records. */
  related: string[];
  render_version: number;
  site: { time_zone?: unknown; language?: unknown };
}

/** More places than this, or settings longer than this, are not kept: an answer then names fewer places. */
const MAX_PLACES = 200, MAX_SETTINGS_CHARACTERS = 3000, MAX_RELATED = 5000;

type Publication = { pages: Page[]; partials: PartialDoc[]; pageTemplates?: PageTemplate[]; blockTypes?: BlockType[]; settings: SiteSettings };

/** The lists of a publication that can show records of `liveTypes`. */
export function publishedPlaces(publication: Publication, contentTypes: ContentType[], liveTypes: readonly string[]): PublishedPlaces {
  const renderVersion = resolveRenderVersion(publication.settings.render_version);
  const registry = buildCoreBlockRegistry();
  for (const type of publication.blockTypes ?? []) registry.set(type.id, type);
  const globals = globalBlockSourceFromPartials(publication.partials.filter(partial => partial.kind === 'free'));
  const types = new Map<string, ContentType>([[DEFAULT_CONTENT_TYPE.id, DEFAULT_CONTENT_TYPE], ...contentTypes.map(type => [type.id, type] as const)]);
  const places: PublishedPlace[] = [];
  const relatedFields = new Set<string>();
  const add = (kind: PublishedPlace['kind'], id: string, title: string, address: string | null, blocks: Block[] | undefined) => {
    if (!blocks?.length) return;
    for (const data of listsInTree(inlineGlobalBlocks(blocks, globals), registry)) {
      const source = data.source_type;
      if (source === 'related') { if (typeof data.field === 'string') relatedFields.add(data.field); continue; }
      if (source !== 'pages' && source !== 'backlinks') continue;
      const listed = source === 'pages' ? listedContentTypes(data, renderVersion) : typeof data.content_type === 'string' && data.content_type ? [data.content_type] : [];
      if (listed.length && !listed.some(type => liveTypes.includes(type))) continue;
      const settings = listSettings(data);
      if (places.length >= MAX_PLACES || JSON.stringify(settings).length > MAX_SETTINGS_CHARACTERS) continue;
      const place = { kind, id, title, address, live: isLiveList(data) && !followsPublication(data), settings };
      if (!places.some(other => JSON.stringify(other) === JSON.stringify(place))) places.push(place);
    }
  };
  const used = new Set<string>();
  for (const page of publication.pages) {
    const type = types.get(page.content_type ?? 'page'), resolved = type ? resolveContentPage(page, type) : null;
    if (!type || !resolved || !hasOwnPage(page, type) || page.content_mode !== 'blocks') continue;
    if (resolved.template) used.add(resolved.template);
    add('page', page.id, page.title, contentPagePath(page, type), page.blocks);
  }
  for (const template of publication.pageTemplates ?? []) if (used.has(template.id)) add('template', template.id, template.label || template.name || template.id, null, template.blocks);
  for (const partial of publication.partials) if (partial.kind === 'header' || partial.kind === 'footer') add(partial.kind, partial.id, partial.name, null, partial.content_mode === 'blocks' ? partial.blocks : undefined);

  const related = new Set<string>();
  if (relatedFields.size) for (const page of publication.pages) {
    const type = types.get(page.content_type ?? 'page');
    if (!type || !hasOwnPage(page, type)) continue;
    for (const { field } of refFields(type)) if (relatedFields.has(field.name)) for (const id of refIds(page.fields?.[field.name])) if (related.size < MAX_RELATED) related.add(id);
  }
  return { places, related: [...related], render_version: renderVersion, site: { time_zone: publication.settings.time_zone, language: publication.settings.language } };
}

/** The published lists that show this record by their settings, as if it is published. An item limit is not counted. */
export function placesShowing(record: Page, contentTypes: ContentType[], published: PublishedPlaces): { live: PublishedPlace[]; later: PublishedPlace[]; related: boolean } {
  const shown = { ...record, status: 'published' } as Page;
  const scope: Evaluation = {
    record: shown, types: new Map(contentTypes.map(type => [type.id, type])), renderVersion: published.render_version, site: published.site,
    source: createPageSource(contentTypes, [shown]), answers: new Map(),
  };
  const refersTo = (place: PublishedPlace): boolean => {
    const type = scope.types.get(record.content_type ?? 'page');
    if (place.kind === 'page') return fieldsReferringTo(shown, type, place.id).length > 0;
    return type ? refFields(type).some(({ field }) => refIds(record.fields?.[field.name]).length > 0) : false;
  };
  const showing = published.places.filter(place => place.settings.source_type === 'backlinks' ? refersTo(place)
    : pageListState(place.settings, place.kind === 'page' ? { id: place.id, content_type: 'page' } as Page : null, scope) === 'shown');
  return { live: showing.filter(place => place.live), later: showing.filter(place => !place.live), related: published.related.includes(record.id) };
}
