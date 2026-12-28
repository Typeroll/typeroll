// Pure helpers behind the organization collection: the entries as the
// collection API returns them, filtering by text and source, grouping by
// kind and category, the lines a card shows, what can be saved from a site
// and the request bodies. OrganizationCollection.tsx and the block editor's
// Collection section stay thin around these.

import type { CollectionEntryKind, CollectionEntrySource } from '@typeroll/shared';
import type { Exportable } from './package-export-model';
import type { ImportReport } from './package-import-model';
import { englishContent, type ContentT } from './content-i18n';

/** What GET /api/sites/{siteId}/collection returns for one entry. */
export interface CollectionEntryView {
  id: string;
  kind: CollectionEntryKind;
  name: string;
  description?: string;
  category?: string;
  preview_url?: string;
  languages?: string[];
  source: CollectionEntrySource;
  read_only?: boolean;
  updated_at: string;
  summary: CollectionEntrySummary;
}

export interface CollectionEntrySummary {
  block_count?: number;
  top_level_types?: string[];
  styles: number;
  block_types: number;
  media: number;
}

/** POST …/collection/{entryId}/insert. */
export interface CollectionInsertResult {
  /** A package import report; `renamed` lists `{ section, from, to }` (or is keyed by section). */
  report: ImportReport;
  page?: { id?: string; title?: string; blocks?: unknown[] } & Record<string, unknown>;
}

export const collectionApi = (siteId: string) => `/api/sites/${encodeURIComponent(siteId)}/collection`;
export const collectionPageHref = (siteId: string) => `/app/sites/${encodeURIComponent(siteId)}/collection`;

// ── Kinds ─────────────────────────────────────────────────────────────────

export const COLLECTION_KIND_ORDER: readonly CollectionEntryKind[] = ['section', 'block_template', 'global_block', 'page_template', 'block_type', 'package'];

/** A kind's name, for one entry or for the group of them, in the person's language. */
export function collectionKindLabel(kind: CollectionEntryKind, form: 'one' | 'many', t: ContentT = englishContent): string {
  switch (kind) {
    case 'section': return form === 'one' ? t('content.collection.kind.section') : t('content.collection.kind.sections');
    case 'block_template': return form === 'one' ? t('content.collection.kind.block_template') : t('content.collection.kind.block_templates');
    case 'global_block': return form === 'one' ? t('content.collection.kind.global_block') : t('content.collection.kind.global_blocks');
    case 'page_template': return form === 'one' ? t('content.collection.kind.page_template') : t('content.collection.kind.page_templates');
    case 'block_type': return form === 'one' ? t('content.collection.kind.block_type') : t('content.collection.kind.block_types');
    case 'package': return form === 'one' ? t('content.collection.kind.package') : t('content.collection.kind.packages');
  }
}

/** The kinds' English names; a screen in another language asks collectionKindLabel(). */
export const COLLECTION_KIND_LABELS: Record<CollectionEntryKind, { one: string; many: string }> = Object.fromEntries(
  COLLECTION_KIND_ORDER.map(kind => [kind, { one: collectionKindLabel(kind, 'one'), many: collectionKindLabel(kind, 'many') }]),
) as Record<CollectionEntryKind, { one: string; many: string }>;

/** Kinds that place blocks on a page; the rest are only added to the site. */
const PAGE_KINDS: ReadonlySet<CollectionEntryKind> = new Set(['section', 'block_template', 'global_block']);
export const canInsertIntoPage = (entry: Pick<CollectionEntryView, 'kind'>) => PAGE_KINDS.has(entry.kind);

/** The button that adds an entry to the site's own library. */
export function libraryActionLabel(kind: CollectionEntryKind, t: ContentT = englishContent): string {
  switch (kind) {
    case 'section': case 'block_template': return t('content.collection.add.templates');
    case 'global_block': return t('content.collection.add.global_blocks');
    case 'page_template': return t('content.collection.add.page_templates');
    case 'block_type': return t('content.collection.add.block_types');
    case 'package': return t('content.collection.add.site');
  }
}

/** Typeroll's built-ins and other read-only entries cannot be edited or deleted. */
export const isEditableEntry = (entry: Pick<CollectionEntryView, 'read_only' | 'source'>) => !entry.read_only && entry.source.type !== 'builtin';

// ── Sources ───────────────────────────────────────────────────────────────

export type SourceFilter = 'all' | 'organization' | 'typeroll' | 'apps' | 'packages';

export function sourceFilters(t: ContentT = englishContent): ReadonlyArray<{ value: SourceFilter; label: string }> {
  return [
    { value: 'all', label: t('content.collection.source.all') },
    { value: 'organization', label: t('content.collection.source.organization') },
    { value: 'typeroll', label: 'Typeroll' },
    { value: 'apps', label: t('content.collection.source.apps') },
    { value: 'packages', label: t('content.collection.kind.packages') },
  ];
}

export const SOURCE_FILTERS: ReadonlyArray<{ value: SourceFilter; label: string }> = sourceFilters();

export function sourceFilterOf(source: Pick<CollectionEntrySource, 'type'>): Exclude<SourceFilter, 'all'> {
  switch (source.type) {
    case 'builtin': return 'typeroll';
    case 'app': return 'apps';
    case 'package': return 'packages';
    default: return 'organization';
  }
}

/** Where an entry came from, in a few words. */
export function sourceLine(source: CollectionEntrySource, siteNames: Record<string, string> = {}, t: ContentT = englishContent): string {
  switch (source.type) {
    case 'builtin': return t('content.collection.from.builtin');
    case 'app': return source.publisher ? t('content.collection.from.app_by', { publisher: source.publisher }) : t('content.collection.from.app');
    case 'package': {
      return source.package_name
        ? t('content.collection.from.package', { name: `${source.package_name}${source.version ? ` ${source.version}` : ''}` })
        : t('content.collection.from.a_package');
    }
    default: {
      const site = source.site_id ? siteNames[source.site_id] : undefined;
      return site ? t('content.collection.from.site', { site }) : t('content.collection.from.organization');
    }
  }
}

/** The publisher and whether its signature was verified, or null when there is none to show. */
export function publisherOf(source: CollectionEntrySource): { name: string; verified: boolean } | null {
  if (source.type === 'builtin') return { name: source.publisher ?? 'Typeroll', verified: true };
  if (!source.publisher) return null;
  return { name: source.publisher, verified: source.verified === true };
}

// ── Filtering and grouping ────────────────────────────────────────────────

export interface CollectionFilter { query: string; source: SourceFilter; kind?: CollectionEntryKind | 'all' }

/** A search also finds an entry by its kind's name, in English and in the language of `t`. */
export function filterEntries<T extends CollectionEntryView>(entries: readonly T[], filter: CollectionFilter, t: ContentT = englishContent): T[] {
  const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter(entry => {
    if (filter.source !== 'all' && sourceFilterOf(entry.source) !== filter.source) return false;
    if (filter.kind && filter.kind !== 'all' && entry.kind !== filter.kind) return false;
    if (!words.length) return true;
    const text = [entry.name, entry.description, entry.category, entry.source.publisher, entry.source.package_name, COLLECTION_KIND_LABELS[entry.kind].one, collectionKindLabel(entry.kind, 'one', t)]
      .filter(Boolean).join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  });
}

export interface CollectionGroup<T> {
  kind: CollectionEntryKind;
  label: string;
  categories: Array<{ category: string | null; entries: T[] }>;
  count: number;
}

/** Entries by kind (in COLLECTION_KIND_ORDER), then by category (alphabetical, uncategorized last), then by name. */
export function groupEntries<T extends Pick<CollectionEntryView, 'kind' | 'category' | 'name'>>(entries: readonly T[], t: ContentT = englishContent): Array<CollectionGroup<T>> {
  return COLLECTION_KIND_ORDER.flatMap(kind => {
    const ofKind = entries.filter(entry => entry.kind === kind);
    if (!ofKind.length) return [];
    const byCategory = new Map<string | null, T[]>();
    for (const entry of ofKind) {
      const key = entry.category?.trim() || null;
      byCategory.set(key, [...byCategory.get(key) ?? [], entry]);
    }
    const categories = [...byCategory.entries()]
      .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
      .map(([category, list]) => ({ category, entries: [...list].sort((a, b) => a.name.localeCompare(b.name)) }));
    return [{ kind, label: collectionKindLabel(kind, 'many', t), categories, count: ofKind.length }];
  });
}

/** The categories already used for a kind, for the category suggestions. */
export function knownCategories(entries: ReadonlyArray<Pick<CollectionEntryView, 'category'>>): string[] {
  return [...new Set(entries.map(entry => entry.category?.trim()).filter((value): value is string => Boolean(value)))].sort((a, b) => a.localeCompare(b));
}

/** "4 blocks · 2 styles · 1 block type · 3 media files". */
export function summaryLine(summary: CollectionEntrySummary | undefined, t: ContentT = englishContent): string {
  if (!summary) return '';
  const parts: string[] = [];
  if (typeof summary.block_count === 'number') parts.push(t('content.collection.count.blocks', { count: summary.block_count }));
  if (summary.styles) parts.push(t('content.collection.count.styles', { count: summary.styles }));
  if (summary.block_types) parts.push(t('content.collection.count.block_types', { count: summary.block_types }));
  if (summary.media) parts.push(t('content.collection.count.media_files', { count: summary.media }));
  return parts.join(' · ');
}

/** Said wherever an entry is inserted: its styles are created, never mapped. */
export const stylesNote = (t: ContentT = englishContent) => t('content.collection.styles_note');
export const STYLES_NOTE = stylesNote();

/** "hero-title → hero-title-2" for each renamed style in an insert report. */
export function renamedStyles(report: CollectionInsertResult['report'] | null | undefined): Array<{ from: string; to: string }> {
  const renamed = report?.renamed;
  if (Array.isArray(renamed)) return renamed.filter(item => item.section === 'styles').map(({ from, to }) => ({ from, to }));
  const styles = renamed && typeof renamed === 'object' ? (renamed as Record<string, unknown>).styles : undefined;
  if (Array.isArray(styles)) return styles.flatMap(item => item && typeof item === 'object' && typeof (item as Record<string, unknown>).to === 'string'
    ? [{ from: String((item as Record<string, unknown>).from ?? ''), to: String((item as Record<string, unknown>).to) }] : []);
  if (styles && typeof styles === 'object') return Object.entries(styles).map(([from, to]) => ({ from, to: String(to) }));
  return [];
}

// ── Editing an entry ──────────────────────────────────────────────────────

export interface EntryFields { name: string; description: string; category: string }

export function entryFieldProblems(fields: EntryFields, t: ContentT = englishContent): Partial<Record<keyof EntryFields, string>> {
  const problems: Partial<Record<keyof EntryFields, string>> = {};
  if (!fields.name.trim()) problems.name = t('content.collection.problem.name_missing');
  else if (fields.name.trim().length > 120) problems.name = t('content.collection.problem.name_long', { max: 120 });
  if (fields.description.trim().length > 500) problems.description = t('content.collection.problem.description_long', { max: 500 });
  if (fields.category.trim().length > 60) problems.category = t('content.collection.problem.category_long', { max: 60 });
  return problems;
}

/** The PATCH body: only fields that changed; an emptied description or category is sent as "". */
export function entryPatch(entry: Pick<CollectionEntryView, 'name' | 'description' | 'category'>, fields: EntryFields): Partial<EntryFields> {
  const patch: Partial<EntryFields> = {};
  if (fields.name.trim() !== entry.name) patch.name = fields.name.trim();
  if (fields.description.trim() !== (entry.description ?? '')) patch.description = fields.description.trim();
  if (fields.category.trim() !== (entry.category ?? '')) patch.category = fields.category.trim();
  return patch;
}

// ── Saving from a site ────────────────────────────────────────────────────

export type SaveKind = Exclude<CollectionEntryKind, 'package'>;
export interface SaveChoice { key: string; kind: SaveKind; id: string; label: string; group: string; category?: string }

/** The collection kind of a site block template: a section, or a block template. */
export const templateSaveKind = (template: { kind?: 'block' | 'section' }): SaveKind => template.kind === 'section' ? 'section' : 'block_template';

/** What a site can save to the collection, from GET /packages/exportable. */
export function saveChoices(exportable: Exportable | null, t: ContentT = englishContent): SaveChoice[] {
  if (!exportable) return [];
  const choice = (kind: SaveKind, id: string, label: string, group: string, category?: string): SaveChoice => ({ key: `${kind}:${id}`, kind, id, label, group, ...(category ? { category } : {}) });
  return [
    ...(exportable.block_templates ?? []).map(item => choice(templateSaveKind(item), item.id, item.name, t('content.collection.save.group_templates'), item.category)),
    ...(exportable.page_templates ?? []).map(item => choice('page_template', item.id, item.name, collectionKindLabel('page_template', 'many', t))),
    ...(exportable.global_blocks ?? []).map(g => choice('global_block', g.id, g.name, collectionKindLabel('global_block', 'many', t))),
    ...(exportable.block_types ?? []).map(b => choice('block_type', b.id, b.label, collectionKindLabel('block_type', 'many', t))),
  ];
}

export function saveBody(choice: Pick<SaveChoice, 'kind' | 'id'>, fields: Partial<EntryFields> = {}): Record<string, string> {
  const body: Record<string, string> = { kind: choice.kind, id: choice.id };
  if (fields.name?.trim()) body.name = fields.name.trim();
  if (fields.description?.trim()) body.description = fields.description.trim();
  if (fields.category?.trim()) body.category = fields.category.trim();
  return body;
}

// ── Inserting ─────────────────────────────────────────────────────────────

export type InsertTarget = { target: 'library' } | { target: 'page'; page_id: string; after_block_id?: string; position?: number };

export function insertBody(target: InsertTarget): InsertTarget {
  if (target.target === 'library') return { target: 'library' };
  return {
    target: 'page', page_id: target.page_id,
    ...(target.after_block_id ? { after_block_id: target.after_block_id } : {}),
    ...(!target.after_block_id && typeof target.position === 'number' ? { position: target.position } : {}),
  };
}

/** A short line for the editor after an insert: "Inserted Pricing. Created 2 styles; renamed hero → hero-2." */
export function insertedLine(name: string, report: CollectionInsertResult['report'] | null | undefined, t: ContentT = englishContent): string {
  const created = report?.created && typeof report.created === 'object' ? (report.created as Record<string, unknown>).styles : undefined;
  const count = Array.isArray(created) ? created.length : typeof created === 'number' ? created : 0;
  const renamed = renamedStyles(report);
  const moved = new Set(renamed.map(item => item.to));
  const fresh = Array.isArray(created) ? created.filter(item => !(typeof item === 'string' && moved.has(item))).length : count;
  const parts: string[] = [];
  if (fresh) parts.push(t('content.collection.inserted.created', { count: fresh }));
  if (renamed.length) parts.push(t('content.collection.inserted.renamed', { styles: renamed.map(item => `${item.from} → ${item.to}`).join(', ') }));
  return parts.length ? t('content.collection.inserted.with_styles', { name, changes: parts.join('; ') }) : t('content.collection.inserted.plain', { name });
}

/** The 404 the collection API gives a person who may not use it. */
export const collectionUnavailable = (t: ContentT = englishContent) => t('content.collection.unavailable.text');
export const COLLECTION_UNAVAILABLE = collectionUnavailable();
