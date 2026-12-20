// Site taxonomies (categories and tags): one place to create a taxonomy,
// link the choice fields of several content types to it, and add, rename,
// re-address, order and delete its terms. Taxonomies are stored in the
// version's settings document (`SiteSettings.taxonomies`, shared
// taxonomy-terms.ts), so they are versioned, branched, promoted, exported
// and published with the site like other settings, and save immediately. A
// linked field keeps `options`/`option_labels` mirroring the terms; every
// change here rewrites the mirror of every linked field.
//
// Pages store term ids, so a rename or a new address changes no Page; a new
// address writes one 301 from the old archive address, whichever content
// types use the term. Design: docs/plans/taxonomies.md.
import { fallBack } from './runtime/error-log';
import {
  archivePathError, archivePathKey, archiveRootPath, defaultArchivePath, isTaxonomyField, matchTerm, newTaxonomyId, newTermId, normalizeTerm, paths,
  pagesShadowedByRedirect, siteTaxonomies, suggestedArchivePath, taxonomyFromChoices, taxonomyIndex, taxonomyOptions, termArchiveRedirectPath, termIdsOf,
  uniqueTermSlug, validateTaxonomies, categorySlug, TERM_BLOCK_FIELDS, TERM_TEXT_FIELDS, TAXONOMY_LIMITS, TAXONOMY_ID_PATTERN,
  ensureBlockIds, oneQuoteFormat, invalidFieldValuesBody, invalidSelectValues, contentPagePath,
  type Block, type ContentType, type FieldDefinition, type Redirect, type SiteTaxonomy, type TaxonomyLink, type TaxonomyTerm, type WorkingCopy,
} from '@typeroll/shared';
import { vstore } from './version-store';
import { getStore } from './datastore';
import { markSiteDirty } from './auto-deploy';
import { assignRedirectDocId, loadRedirectWriteContext } from './redirect-write';
import { listContentTypes, type ContentTypeContext } from './content-type-service';
import { blockTreeInputError } from './block-tree-input';
import { siteBlockRegistry } from './block-write-warnings';
import { resolveMediaBlocks } from './media/media-field-writes';
import { taxonomyArchiveHosts } from './taxonomy-archives';

export class TaxonomyError extends Error {
  constructor(message: string, public status = 400, public code?: string, public details?: Record<string, unknown>) { super(message); }
}

/** A Page that uses a term: saved, or only in its unsaved working copy. */
export interface TermUsage { page_id: string; title: string; content_type: string; status?: string; working_copy?: boolean }
export interface TermWithUsage extends TaxonomyTerm { /** Saved Pages and working copies, of every linked content type, that have the term. */ usage: number }
/** A linked field with the names people see: the content type's plural label and the field's label. */
export interface TaxonomyFieldLink extends TaxonomyLink { content_type_label: string; field_label: string }
export interface TaxonomySummary {
  id: string;
  label: string;
  archive_path: string;
  /** The content type fields linked to the taxonomy. */
  fields: TaxonomyFieldLink[];
  terms: TermWithUsage[];
}
/** A 301 written (or left) because a term's archive address changed or the term was deleted. */
export interface TermRedirect { from_path: string; to_path: string; action: 'created' | 'updated' | 'kept' | 'skipped'; reason?: string }

type Usage = Map<string, TermUsage[]>;
interface State { taxonomies: SiteTaxonomy[]; types: ContentType[] }

async function loadState(ctx: ContentTypeContext): Promise<State> {
  const [settings, types] = await Promise.all([vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId), listContentTypes(ctx)]);
  return { taxonomies: siteTaxonomies(settings), types };
}

function find(state: State, id: string): { taxonomy: SiteTaxonomy; index: number } {
  const index = state.taxonomies.findIndex(taxonomy => taxonomy.id === id);
  if (index < 0) throw new TaxonomyError(`Taxonomy not found: ${id}`, 404, 'taxonomy_not_found');
  return { taxonomy: state.taxonomies[index]!, index };
}

const links = (state: State, id: string) => taxonomyIndex(state.types, state.taxonomies).links(id);

/** Which Pages of the linked content types have which term ids, saved Pages and unsaved working copies alike. */
async function termUsage(ctx: ContentTypeContext, fields: ReadonlyArray<Pick<TaxonomyLink, 'content_type' | 'field'>>): Promise<Usage> {
  const usage: Usage = new Map();
  if (!fields.length) return usage;
  const fieldOf = new Map(fields.map(link => [link.content_type, link.field]));
  const add = (id: string, entry: TermUsage) => { const list = usage.get(id) ?? []; if (!list.some(item => item.page_id === entry.page_id)) list.push(entry); usage.set(id, list); };
  const pages = (await vstore.pageSummaries(ctx.orgId, ctx.siteId, ctx.versionId)).filter(page => fieldOf.has(page.content_type ?? 'page'));
  const byId = new Map(pages.map(page => [page.id, page]));
  for (const page of pages) {
    const type = page.content_type ?? 'page';
    for (const id of termIdsOf(page.fields?.[fieldOf.get(type)!])) add(id, { page_id: page.id, title: page.title ?? '', content_type: type, status: page.status });
  }
  for (const copy of await workingCopies(ctx)) {
    const page = byId.get(copy.target_id);
    const values = copy.fields?.fields;
    if (copy.kind !== 'page' || !page || !values || typeof values !== 'object') continue;
    const type = page.content_type ?? 'page';
    for (const id of termIdsOf((values as Record<string, unknown>)[fieldOf.get(type)!])) add(id, { page_id: page.id, title: page.title ?? '', content_type: type, status: page.status, working_copy: true });
  }
  return usage;
}

async function workingCopies(ctx: ContentTypeContext): Promise<WorkingCopy[]> {
  return getStore().listDocs<WorkingCopy>(paths.workingCopies(ctx.orgId, ctx.siteId, ctx.versionId)).catch(fallBack('taxonomy-service/workingCopies/listDocs', [] as WorkingCopy[]));
}

/** Name each linked field as people see it; an id stands in for a missing label. */
function labelled(types: ReadonlyArray<ContentType>, fields: TaxonomyLink[]): TaxonomyFieldLink[] {
  return fields.map(link => {
    const type = types.find(candidate => candidate.id === link.content_type);
    const field = type?.fields.find(candidate => candidate.name === link.field);
    return { ...link, content_type_label: type?.label_plural || link.content_type, field_label: field?.label || link.field };
  });
}

function summary(taxonomy: SiteTaxonomy, fields: TaxonomyLink[], usage: Usage, types: ReadonlyArray<ContentType>): TaxonomySummary {
  return { id: taxonomy.id, label: taxonomy.label, archive_path: taxonomy.archive_path, fields: labelled(types, fields),
    terms: taxonomy.terms.map(term => ({ ...term, usage: usage.get(term.id)?.length ?? 0 })) };
}

/**
 * Store the site's taxonomies (validated together) and rewrite the choices of
 * every linked field that no longer mirrors its taxonomy's terms. `types` are
 * the content types to write as given (a field just linked or unlinked).
 */
async function store(ctx: ContentTypeContext, state: State, taxonomies: SiteTaxonomy[], changedTypes: ContentType[] = []): Promise<State> {
  const { taxonomies: valid, errors } = validateTaxonomies(taxonomies);
  if (!valid) throw new TaxonomyError(errors.slice(0, 5).join('; ').replace(/taxonomies\[\d+\]\.(terms\[\d+\]\.)?/g, ''), 400, 'invalid_taxonomy');
  const types = state.types.map(type => changedTypes.find(changed => changed.id === type.id) ?? type);
  const byId = new Map(valid.map(taxonomy => [taxonomy.id, taxonomy]));
  const writes = new Map(changedTypes.map(type => [type.id, type]));
  const mirrored = types.map(type => {
    let changed = false;
    const fields = type.fields.map(field => {
      const taxonomy = isTaxonomyField(field) ? byId.get(field.taxonomy) : undefined;
      if (!taxonomy) return field;
      const mirror = taxonomyOptions(taxonomy);
      if (JSON.stringify(mirror.options) === JSON.stringify(field.options) && JSON.stringify(mirror.option_labels) === JSON.stringify(field.option_labels)) return field;
      changed = true;
      return { ...field, ...mirror };
    });
    if (!changed) return type;
    const next = { ...type, fields };
    writes.set(type.id, next);
    return next;
  });
  if (JSON.stringify(valid) !== JSON.stringify(state.taxonomies)) await vstore.writeSettings(ctx.orgId, ctx.siteId, ctx.versionId, { taxonomies: valid });
  for (const type of writes.values()) await vstore.writeContentType(ctx.orgId, ctx.siteId, ctx.versionId, type.id, type);
  await markSiteDirty(ctx.orgId, ctx.siteId, ctx.versionId);
  return { taxonomies: valid, types: mirrored };
}

/**
 * Every taxonomy of the site (or those linked from one content type), with
 * how many Pages use each term. The terms' own blocks are left out to keep
 * the list small; readTaxonomy returns them.
 */
export async function listTaxonomies(ctx: ContentTypeContext, contentType?: string): Promise<TaxonomySummary[]> {
  const state = await loadState(ctx);
  const out: TaxonomySummary[] = [];
  for (const taxonomy of state.taxonomies) {
    const fields = links(state, taxonomy.id);
    if (contentType && !fields.some(link => link.content_type === contentType)) continue;
    const full = summary(taxonomy, fields, await termUsage(ctx, fields), state.types);
    out.push({ ...full, terms: full.terms.map(({ blocks_before: _before, blocks_after: _after, ...term }) => term) });
  }
  return out;
}

export async function readTaxonomy(ctx: ContentTypeContext, id: string): Promise<TaxonomySummary> {
  const state = await loadState(ctx);
  const { taxonomy } = find(state, id);
  const fields = links(state, id);
  return summary(taxonomy, fields, await termUsage(ctx, fields), state.types);
}

/**
 * Write the 301s for archive addresses that moved or went away: from each old
 * address to its target, and from its numbered pages to the target's
 * numbered pages (`pages: 'follow'`) or to the target itself (`pages:
 * 'target'`, a deleted term). Like a Page's automatic redirect: a rule
 * someone wrote for the old address wins, and a rule that would hide a live
 * Page is skipped. Automatic rules pointing at an old address follow to the
 * new one, so renames never chain; an automatic rule from an address a term
 * takes again is removed, so it does not hide the archive page.
 */
async function writeArchiveRedirects(ctx: ContentTypeContext, moves: Array<{ from: string; to: string; pages?: 'follow' | 'target' }>): Promise<TermRedirect[]> {
  const results: TermRedirect[] = [];
  const real = moves.filter(move => move.from !== move.to);
  if (!real.length) return results;
  const context = await loadRedirectWriteContext(ctx.orgId, ctx.siteId, ctx.versionId);
  let existing: Redirect[] = context.existing;
  const base = paths.redirects(ctx.orgId, ctx.siteId, ctx.versionId);
  const targets = new Set(real.flatMap(move => [move.to, `${move.to}/page/*`]));
  for (const rule of existing.filter(rule => rule.auto_generated === true && targets.has(rule.from_path))) await vstore.deleteRedirect(ctx.orgId, ctx.siteId, ctx.versionId, rule.id);
  existing = existing.filter(rule => !(rule.auto_generated === true && targets.has(rule.from_path)));
  for (const move of real) {
    const pagesTarget = move.pages === 'target' ? move.to : `${move.to}/page/:splat`;
    for (const [from, to, target] of [[move.from, move.to, move.from], [`${move.from}/page/*`, pagesTarget, `${move.from}/page/:splat`]] as const) {
      // Earlier automatic rules to the old address now go to the new one.
      for (const rule of existing.filter(rule => rule.auto_generated === true && rule.to_path === target)) {
        if (rule.from_path === to) { await vstore.deleteRedirect(ctx.orgId, ctx.siteId, ctx.versionId, rule.id); continue; }
        await getStore().setDoc(`${base}/${rule.id}`, { from_path: rule.from_path, to_path: to, status_code: rule.status_code, auto_generated: true });
        rule.to_path = to;
      }
      const own = existing.find(rule => rule.from_path === from);
      if (own && own.auto_generated !== true) { results.push({ from_path: from, to_path: own.to_path, action: 'kept', reason: 'A redirect someone wrote for this address is kept.' }); continue; }
      const hidden = pagesShadowedByRedirect(from, to, context.liveUrls);
      if (hidden.length) { results.push({ from_path: from, to_path: to, action: 'skipped', reason: `A live Page has this address: ${hidden[0]}` }); continue; }
      const { id } = own ? { id: own.id } : assignRedirectDocId(from, new Map(existing.map(rule => [rule.id, rule.from_path])));
      await getStore().setDoc(`${base}/${id}`, { from_path: from, to_path: to, status_code: 301, auto_generated: true });
      if (!own) existing = [...existing, { id, from_path: from, to_path: to, status_code: 301, auto_generated: true }];
      else own.to_path = to;
      results.push({ from_path: from, to_path: to, action: own ? 'updated' : 'created' });
    }
  }
  return results;
}

/** Remove automatic redirects from an archive address a term now has (they would hide its page). */
async function retireRedirectsFrom(ctx: ContentTypeContext, path: string): Promise<void> {
  for (const rule of await vstore.redirects(ctx.orgId, ctx.siteId, ctx.versionId))
    if (rule.auto_generated === true && (rule.from_path === path || rule.from_path === `${path}/page/*`)) await vstore.deleteRedirect(ctx.orgId, ctx.siteId, ctx.versionId, rule.id);
}

/** A choice field of a content type that a taxonomy can link: top-level select or multiselect. */
function choiceField(state: State, contentType: string, fieldName: string): { type: ContentType; field: FieldDefinition; index: number } {
  const type = state.types.find(candidate => candidate.id === contentType);
  if (!type) throw new TaxonomyError(`Content type not found: ${contentType}`, 404, 'content_type_not_found');
  const index = type.fields.findIndex(field => field.name === fieldName);
  if (index < 0) throw new TaxonomyError(`Field not found: ${contentType}.${fieldName}`, 404, 'field_not_found');
  const field = type.fields[index]!;
  if (field.type !== 'select' && field.type !== 'multiselect') throw new TaxonomyError(`${contentType}.${fieldName} is a ${field.type} field. Only a choice field (select or multiselect) can link categories or tags.`, 400, 'not_a_choice_field');
  return { type, field, index };
}

/** The values a field's Pages hold, saved and in working copies, with how many Pages hold each. */
async function fieldValues(ctx: ContentTypeContext, contentType: string, fieldName: string): Promise<Map<string, number>> {
  const usage = await termUsage(ctx, [{ content_type: contentType, field: fieldName }]);
  return new Map([...usage.entries()].map(([value, pages]) => [value, pages.length]));
}

export interface CreateTaxonomyResult {
  taxonomy: TaxonomySummary;
  dry_run: boolean;
  /** Converted from this field, which is now linked to the taxonomy. */
  converted_from?: { content_type: string; field: string };
  /** Values Pages have that are no choice of the converted field: they get no term and no archive page. */
  unmatched_values: Array<{ value: string; pages: number }>;
}

/**
 * Create a site taxonomy: empty (add terms afterwards), or converted from a
 * choice field (`content_type` and `field`), whose choices all become terms
 * whose ids are the stored values, so no Page changes; the field is then
 * linked to the taxonomy. `dry_run` only reports the plan.
 */
export async function createTaxonomy(ctx: ContentTypeContext, input: Record<string, unknown>): Promise<CreateTaxonomyResult> {
  for (const key of Object.keys(input)) if (!['id', 'label', 'archive_path', 'content_type', 'field', 'dry_run'].includes(key)) throw new TaxonomyError(`Unknown taxonomy property: ${key}`);
  const state = await loadState(ctx);
  if (state.taxonomies.length >= TAXONOMY_LIMITS.taxonomies) throw new TaxonomyError(`A site has at most ${TAXONOMY_LIMITS.taxonomies} taxonomies`, 409, 'taxonomy_limit');
  const dryRun = input.dry_run === true;
  const from = input.content_type !== undefined || input.field !== undefined ? choiceField(state, String(input.content_type ?? ''), String(input.field ?? '')) : undefined;
  if (from && isTaxonomyField(from.field)) throw new TaxonomyError(`${from.type.id}.${from.field.name} is already linked to the taxonomy "${from.field.taxonomy}". Unlink it first.`, 409, 'field_linked');
  const label = typeof input.label === 'string' && input.label.trim() ? input.label.trim() : from ? from.field.label : '';
  if (!label) throw new TaxonomyError('label is required, such as "Topics"');
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : newTaxonomyId(label, state.taxonomies);
  if (!TAXONOMY_ID_PATTERN.test(id)) throw new TaxonomyError('id: lowercase letters, digits, - and _, starting with a letter, such as "topics"', 400, 'invalid_taxonomy_id');
  if (state.taxonomies.some(taxonomy => taxonomy.id === id)) throw new TaxonomyError(`A taxonomy with the id "${id}" exists`, 409, 'taxonomy_exists');
  const archivePath = typeof input.archive_path === 'string' && input.archive_path.trim() ? input.archive_path.trim()
    : from ? suggestedArchivePath(from.type, from.field.name) : defaultArchivePath({ id, label });
  const pathError = archivePathError(archivePath);
  if (pathError) throw new TaxonomyError(pathError, 400, 'invalid_archive_path');
  assertArchivePathFree(state, archivePath);
  const taxonomy: SiteTaxonomy = from ? taxonomyFromChoices(from.field, { id, label, archive_path: archivePath }) : { id, label, archive_path: archivePath, terms: [] };
  let unmatched: Array<{ value: string; pages: number }> = [];
  let fields: TaxonomyLink[] = [];
  if (from) {
    const known = new Set(taxonomy.terms.map(term => term.id));
    unmatched = [...(await fieldValues(ctx, from.type.id, from.field.name)).entries()].filter(([value]) => !known.has(value)).map(([value, pages]) => ({ value, pages }));
    fields = [{ content_type: from.type.id, field: from.field.name, multiple: from.field.type === 'multiselect' }];
  }
  if (!dryRun) {
    const changed = from ? [{ ...from.type, fields: from.type.fields.map((field, i) => i === from.index ? { ...field, taxonomy: id } : field) }] : [];
    const next = await store(ctx, state, [...state.taxonomies, taxonomy], changed);
    fields = links(next, id);
  }
  const usage = from ? await termUsage(ctx, [{ content_type: from.type.id, field: from.field.name }]) : new Map();
  return { taxonomy: summary(taxonomy, fields, usage, state.types), dry_run: dryRun, ...(from ? { converted_from: { content_type: from.type.id, field: from.field.name } } : {}), unmatched_values: unmatched };
}

function assertArchivePathFree(state: State, archivePath: string, ownId?: string): void {
  const other = state.taxonomies.find(taxonomy => taxonomy.id !== ownId && archivePathKey(taxonomy.archive_path) === archivePathKey(archivePath));
  if (other) throw new TaxonomyError(`The taxonomy "${other.label}" has the archive address ${other.archive_path}. Give each taxonomy its own.`, 409, 'archive_path_taken');
}

export interface ConfigureTaxonomyResult {
  taxonomy: TaxonomySummary;
  dry_run: boolean;
  redirects: TermRedirect[];
}

/**
 * Rename a taxonomy or change its archive address. A new address writes a
 * 301 from every term's old archive address (and its numbered pages), once,
 * whichever content types use the terms. `dry_run` changes nothing.
 */
export async function configureTaxonomy(ctx: ContentTypeContext, id: string, input: Record<string, unknown>): Promise<ConfigureTaxonomyResult> {
  for (const key of Object.keys(input)) if (!['label', 'archive_path', 'dry_run'].includes(key)) throw new TaxonomyError(`Unknown taxonomy property: ${key}${key === 'id' ? ' (a taxonomy id never changes)' : ''}`);
  const state = await loadState(ctx);
  const { taxonomy: previous, index } = find(state, id);
  const dryRun = input.dry_run === true;
  const next: SiteTaxonomy = { ...previous };
  if (input.label !== undefined) {
    if (typeof input.label !== 'string' || !input.label.trim()) throw new TaxonomyError('label cannot be empty');
    next.label = input.label.trim();
  }
  if (input.archive_path !== undefined && input.archive_path !== null && input.archive_path !== '') {
    const archivePath = String(input.archive_path).trim();
    const pathError = archivePathError(archivePath);
    if (pathError) throw new TaxonomyError(pathError, 400, 'invalid_archive_path');
    assertArchivePathFree(state, archivePath, id);
    next.archive_path = archivePath;
  }
  const fields = links(state, id);
  let redirects: TermRedirect[] = [];
  if (!dryRun && JSON.stringify(next) !== JSON.stringify(previous)) {
    await store(ctx, state, state.taxonomies.map((taxonomy, i) => i === index ? next : taxonomy));
    if (next.archive_path !== previous.archive_path)
      redirects = await writeArchiveRedirects(ctx, previous.terms.map(term => ({ from: termArchiveRedirectPath(previous, term.slug), to: termArchiveRedirectPath(next, term.slug) })));
  }
  return { taxonomy: summary(next, fields, await termUsage(ctx, fields), state.types), dry_run: dryRun, redirects };
}

/**
 * Delete a taxonomy. Refused while a field links it (unlink them first; their
 * choices and Page values stay) or a menu lists its terms.
 */
export async function deleteTaxonomy(ctx: ContentTypeContext, id: string): Promise<{ deleted: { id: string; label: string } }> {
  const state = await loadState(ctx);
  const { taxonomy } = find(state, id);
  const fields = links(state, id);
  if (fields.length) throw new TaxonomyError(`"${taxonomy.label}" is linked from ${fields.map(link => `${link.content_type}.${link.field}`).join(', ')}. Unlink ${fields.length === 1 ? 'that field' : 'those fields'} first; their choices and every Page's value stay.`, 409, 'taxonomy_linked', { fields });
  const menus = (await vstore.menus(ctx.orgId, ctx.siteId, ctx.versionId)).filter(menu => menuListsTaxonomy(menu.items ?? [], id));
  if (menus.length) throw new TaxonomyError(`The menu${menus.length === 1 ? '' : 's'} ${menus.map(menu => `"${menu.name}"`).join(', ')} list${menus.length === 1 ? 's' : ''} the terms of "${taxonomy.label}". Remove those menu items first.`, 409, 'taxonomy_in_menu', { menus: menus.map(menu => ({ id: menu.id, name: menu.name })) });
  await store(ctx, state, state.taxonomies.filter(candidate => candidate.id !== id));
  return { deleted: { id: taxonomy.id, label: taxonomy.label } };
}

function menuListsTaxonomy(items: ReadonlyArray<{ type?: string; taxonomy?: string; children?: unknown[] }>, id: string): boolean {
  return items.some(item => (item.type === 'terms' && item.taxonomy === id) || menuListsTaxonomy((item.children ?? []) as never, id));
}

export interface LinkFieldResult {
  taxonomy: TaxonomySummary;
  field: { content_type: string; field: string };
  dry_run: boolean;
  /** How each value the field had (a choice or a Page's value) maps to a term. */
  matches: Array<{ value: string; term_id: string; by: 'id' | 'label' | 'slug' | 'added'; pages: number }>;
  /** Values without a term: Pages keep them, but they get no archive page. Send add_missing_terms to make them terms. */
  unmatched_values: Array<{ value: string; pages: number }>;
  /** Terms created for unmatched values (add_missing_terms). */
  added_terms: TaxonomyTerm[];
  /** Pages (saved or working copies) whose value was rewritten to the term id it matched by label or slug. */
  rewritten_pages: number;
}

/**
 * Link a content type's choice field to a taxonomy. Each value the field has
 * (its choices and what its Pages store) maps to a term by id, else by label,
 * else by slug; Pages storing a value matched by label or slug are rewritten
 * to the term's id. Values without a term are reported, or become terms with
 * `add_missing_terms` (the value as id). The field's choices then mirror the
 * terms. `dry_run` only reports. A content type links a taxonomy from one
 * field at most.
 */
export async function linkField(ctx: ContentTypeContext, id: string, contentType: string, fieldName: string, input: Record<string, unknown>): Promise<LinkFieldResult> {
  for (const key of Object.keys(input)) if (!['dry_run', 'add_missing_terms'].includes(key)) throw new TaxonomyError(`Unknown property: ${key}`);
  const state = await loadState(ctx);
  const { taxonomy, index } = find(state, id);
  const { type, field, index: fieldIndex } = choiceField(state, contentType, fieldName);
  if (isTaxonomyField(field)) {
    if (field.taxonomy === id) throw new TaxonomyError(`${contentType}.${fieldName} is already linked to "${taxonomy.label}"`, 409, 'field_linked');
    throw new TaxonomyError(`${contentType}.${fieldName} is linked to the taxonomy "${field.taxonomy}". Unlink it first.`, 409, 'field_linked');
  }
  const other = taxonomyIndex(state.types, state.taxonomies).fieldOf(contentType, id);
  if (other) throw new TaxonomyError(`${contentType}.${other} already links "${taxonomy.label}": a content type links a taxonomy from one field.`, 409, 'taxonomy_linked_in_type');
  const dryRun = input.dry_run === true;
  const addMissing = input.add_missing_terms === true;
  const pageValues = await fieldValues(ctx, contentType, fieldName);
  const labelOf = (value: string) => { const at = field.options?.indexOf(value) ?? -1; return at >= 0 ? field.option_labels?.[at] : undefined; };
  const values = [...new Set([...(field.options ?? []).filter(value => typeof value === 'string' && value !== ''), ...pageValues.keys()])];
  const terms = [...taxonomy.terms];
  const matches: LinkFieldResult['matches'] = [];
  const unmatched: LinkFieldResult['unmatched_values'] = [];
  const added: TaxonomyTerm[] = [];
  for (const value of values) {
    const match = matchTerm({ terms }, value, labelOf(value));
    if (match) { matches.push({ value, term_id: match.term_id, by: match.by, pages: pageValues.get(value) ?? 0 }); continue; }
    if (!addMissing) { unmatched.push({ value, pages: pageValues.get(value) ?? 0 }); continue; }
    const label = (labelOf(value)?.trim() || value.trim()).slice(0, TAXONOMY_LIMITS.label);
    const term = { id: value, label, slug: uniqueTermSlug(label || value, terms) };
    terms.push(term); added.push(term);
    matches.push({ value, term_id: value, by: 'added', pages: pageValues.get(value) ?? 0 });
  }
  if (terms.length > TAXONOMY_LIMITS.terms) throw new TaxonomyError(`A taxonomy has at most ${TAXONOMY_LIMITS.terms} terms`);
  const rewrite = new Map(matches.filter(match => match.value !== match.term_id).map(match => [match.value, match.term_id]));
  const next: SiteTaxonomy = { ...taxonomy, terms };
  let rewritten = 0;
  let fields = links(state, id);
  if (!dryRun) {
    const linked = { ...type, fields: type.fields.map((candidate, i) => i === fieldIndex ? { ...candidate, taxonomy: id } : candidate) };
    const stored = await store(ctx, state, state.taxonomies.map((candidate, i) => i === index ? next : candidate), [linked]);
    fields = links(stored, id);
    if (rewrite.size) rewritten = await rewriteValues(ctx, contentType, fieldName, rewrite);
  } else {
    fields = [...fields, { content_type: contentType, field: fieldName, multiple: field.type === 'multiselect' }];
    // Count Pages, not values: a Page storing two rewritten values changes once.
    if (rewrite.size) rewritten = await rewriteValues(ctx, contentType, fieldName, rewrite, { dryRun: true });
  }
  return { taxonomy: summary(next, fields, await termUsage(ctx, dryRun ? fields.slice(0, -1) : fields), state.types), field: { content_type: contentType, field: fieldName }, dry_run: dryRun,
    matches, unmatched_values: unmatched, added_terms: added, rewritten_pages: rewritten };
}

/**
 * Rewrite the stored values of a field (saved Pages and working copies) by a
 * value → term id map. Returns how many Pages change; `dryRun` only counts.
 */
async function rewriteValues(ctx: ContentTypeContext, contentType: string, fieldName: string, rewrite: Map<string, string>, { dryRun = false } = {}): Promise<number> {
  const map = (value: unknown): unknown => {
    if (typeof value === 'string') return rewrite.get(value) ?? value;
    if (Array.isArray(value)) return [...new Set(value.map(entry => typeof entry === 'string' ? rewrite.get(entry) ?? entry : entry))];
    return value;
  };
  const changed = (value: unknown) => JSON.stringify(map(value)) !== JSON.stringify(value);
  const touched = new Set<string>();
  const pages = (await vstore.pageSummaries(ctx.orgId, ctx.siteId, ctx.versionId)).filter(page => (page.content_type ?? 'page') === contentType);
  for (const page of pages) {
    const value = page.fields?.[fieldName];
    if (!changed(value)) continue;
    if (!dryRun) await vstore.writePage(ctx.orgId, ctx.siteId, ctx.versionId, page.id, { fields: { [fieldName]: map(value) } }, { actor: 'portal', actorId: 'taxonomy-link' });
    touched.add(page.id);
  }
  const ids = new Set(pages.map(page => page.id));
  for (const copy of await workingCopies(ctx)) {
    const values = copy.fields?.fields as Record<string, unknown> | undefined;
    if (copy.kind !== 'page' || !ids.has(copy.target_id) || !values || typeof values !== 'object' || !changed(values[fieldName])) continue;
    if (!dryRun) {
      const { id: key, ...rest } = copy;
      await getStore().setDoc(paths.workingCopy(ctx.orgId, ctx.siteId, key, ctx.versionId), { ...rest, fields: { ...copy.fields, fields: { ...values, [fieldName]: map(values[fieldName]) } } });
    }
    touched.add(copy.target_id);
  }
  return touched.size;
}

/**
 * Unlink a field from its taxonomy: it becomes a plain choice field with the
 * terms as its choices, and every Page keeps its value. Refused while a list
 * Page makes the taxonomy's archive pages through this field (they would
 * disappear): change that list's category field first.
 */
export async function unlinkField(ctx: ContentTypeContext, id: string, contentType: string, fieldName: string): Promise<{ taxonomy: TaxonomySummary; field: { content_type: string; field: string } }> {
  const state = await loadState(ctx);
  const { taxonomy } = find(state, id);
  const { type, field, index } = choiceField(state, contentType, fieldName);
  if (!isTaxonomyField(field) || field.taxonomy !== id) throw new TaxonomyError(`${contentType}.${fieldName} is not linked to "${taxonomy.label}"`, 409, 'field_not_linked');
  const host = (await taxonomyArchiveHosts(ctx)).get(id);
  if (host && host.content_type === contentType && host.field === fieldName)
    throw new TaxonomyError(`"${host.page.title ?? host.page.id}" (${host.path}) makes the archive pages of "${taxonomy.label}" with a list whose category field is ${fieldName}. Unlinking would remove those pages: change that list first, or link another content type's field and make it the list's category field.`, 409, 'taxonomy_archive_host', { page_id: host.page.id, path: host.path });
  const { taxonomy: _removed, ...plain } = field;
  const next = await store(ctx, state, state.taxonomies, [{ ...type, fields: type.fields.map((candidate, i) => i === index ? plain as FieldDefinition : candidate) }]);
  const fields = links(next, id);
  return { taxonomy: summary(taxonomy, fields, await termUsage(ctx, fields), next.types), field: { content_type: contentType, field: fieldName } };
}

const TERM_INPUT_KEYS = new Set<string>(['id', 'label', 'slug', 'position', ...TERM_TEXT_FIELDS, ...TERM_BLOCK_FIELDS]);

function checkTermInput(input: Record<string, unknown>, creating: boolean): void {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TaxonomyError('JSON object required');
  for (const key of Object.keys(input)) if (!TERM_INPUT_KEYS.has(key) || (!creating && (key === 'id' || key === 'position'))) throw new TaxonomyError(`Unknown term property: ${key}${!creating && key === 'id' ? ' (a term id never changes)' : ''}`);
  for (const key of ['label', 'slug', ...TERM_TEXT_FIELDS] as const)
    if (input[key] !== undefined && input[key] !== null && typeof input[key] !== 'string') throw new TaxonomyError(`${key} must be text`);
}

/**
 * A term's blocks as a Page's blocks are written: a valid block tree, select
 * values among their options (a value the stored blocks already hold stays),
 * every block with an id. Empty or null clears the list (undefined).
 */
async function termBlocksInput(ctx: ContentTypeContext, key: typeof TERM_BLOCK_FIELDS[number], value: unknown, stored: Block[] | undefined): Promise<Block[] | undefined> {
  if (value === null || (Array.isArray(value) && value.length === 0)) return undefined;
  const error = blockTreeInputError(value, key);
  if (error) throw new TaxonomyError(error, 400, 'invalid_blocks');
  const invalid = invalidSelectValues(value, await siteBlockRegistry(ctx), { root: key, stored: stored ?? [] });
  if (invalid.length) { const body = invalidFieldValuesBody(invalid); throw new TaxonomyError(body.error, 400, body.code, body.details); }
  const media = await resolveMediaBlocks(ctx, value as Block[], await siteBlockRegistry(ctx), stored, key);
  if ('issue' in media) throw new TaxonomyError(media.issue.message, media.issue.status, media.issue.code, media.issue.details);
  return oneQuoteFormat(stored, ensureBlockIds(structuredClone(media.value)));
}

/** Add a term. Its id and slug follow its label unless given; `position` (0-based) places it, default last. */
export async function createTerm(ctx: ContentTypeContext, id: string, input: Record<string, unknown>): Promise<{ term: TaxonomyTerm; taxonomy: TaxonomySummary }> {
  checkTermInput(input, true);
  const state = await loadState(ctx);
  const { taxonomy, index } = find(state, id);
  const label = String(input.label ?? '').trim();
  if (!label) throw new TaxonomyError('label is required');
  if (taxonomy.terms.some(term => term.label.toLocaleLowerCase() === label.toLocaleLowerCase())) throw new TaxonomyError(`A term is already called "${label}"`, 409, 'term_exists');
  const slug = typeof input.slug === 'string' && input.slug.trim() ? input.slug.trim() : uniqueTermSlug(label, taxonomy.terms);
  if (taxonomy.terms.some(term => term.slug === slug)) throw new TaxonomyError(`The address "${slug}" is taken by another term`, 409, 'term_slug_taken');
  const termId = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : newTermId(categorySlug(label) || slug, taxonomy.terms);
  if (taxonomy.terms.some(term => term.id === termId)) throw new TaxonomyError(`The term id "${termId}" is taken`, 409, 'term_id_taken');
  const term: TaxonomyTerm = { id: termId, label, slug };
  for (const key of TERM_TEXT_FIELDS) if (typeof input[key] === 'string' && (input[key] as string).trim()) term[key] = input[key] as string;
  for (const key of TERM_BLOCK_FIELDS) if (input[key] !== undefined) { const blocks = await termBlocksInput(ctx, key, input[key], undefined); if (blocks) term[key] = blocks; }
  if (taxonomy.terms.length >= TAXONOMY_LIMITS.terms) throw new TaxonomyError(`A taxonomy has at most ${TAXONOMY_LIMITS.terms} terms`);
  const position = typeof input.position === 'number' && Number.isInteger(input.position) ? Math.max(0, Math.min(input.position, taxonomy.terms.length)) : taxonomy.terms.length;
  const next = { ...taxonomy, terms: [...taxonomy.terms.slice(0, position), normalizeTerm(term), ...taxonomy.terms.slice(position)] };
  const stored = await store(ctx, state, state.taxonomies.map((candidate, i) => i === index ? next : candidate));
  const saved = find(stored, id).taxonomy;
  // A new term may take an address an older term had: its automatic redirect would hide the archive page.
  await retireRedirectsFrom(ctx, termArchiveRedirectPath(saved, slug));
  const fields = links(stored, id);
  return { term: saved.terms[position]!, taxonomy: summary(saved, fields, await termUsage(ctx, fields), stored.types) };
}

/**
 * Change a term: its name, address (slug), heading, intro, SEO texts or
 * own blocks; null or '' clears an optional text, null or [] a block list.
 * Pages keep the term id, so they follow. A new slug writes one 301 from the
 * old archive address, whichever content types use the term.
 */
export async function updateTerm(ctx: ContentTypeContext, id: string, termId: string, input: Record<string, unknown>): Promise<{ term: TaxonomyTerm; taxonomy: TaxonomySummary; redirects: TermRedirect[] }> {
  checkTermInput(input, false);
  const state = await loadState(ctx);
  const { taxonomy, index } = find(state, id);
  const at = taxonomy.terms.findIndex(term => term.id === termId);
  if (at < 0) throw new TaxonomyError(`Term not found: ${termId}`, 404, 'term_not_found');
  const current = taxonomy.terms[at]!;
  const updated: TaxonomyTerm = { ...current };
  if (typeof input.label === 'string') {
    const label = input.label.trim();
    if (!label) throw new TaxonomyError('label cannot be empty');
    if (taxonomy.terms.some(term => term.id !== termId && term.label.toLocaleLowerCase() === label.toLocaleLowerCase())) throw new TaxonomyError(`A term is already called "${label}"`, 409, 'term_exists');
    updated.label = label;
  }
  if (typeof input.slug === 'string') {
    const slug = input.slug.trim();
    if (taxonomy.terms.some(term => term.id !== termId && term.slug === slug)) throw new TaxonomyError(`The address "${slug}" is taken by another term`, 409, 'term_slug_taken');
    updated.slug = slug;
  }
  for (const key of TERM_TEXT_FIELDS) if (key in input) {
    const value = input[key];
    if (value === null || (typeof value === 'string' && !value.trim())) delete updated[key];
    else updated[key] = value as string;
  }
  for (const key of TERM_BLOCK_FIELDS) if (key in input) {
    const blocks = await termBlocksInput(ctx, key, input[key], current[key]);
    if (blocks) updated[key] = blocks; else delete updated[key];
  }
  const next = { ...taxonomy, terms: taxonomy.terms.map((term, i) => i === at ? normalizeTerm(updated) : term) };
  const stored = await store(ctx, state, state.taxonomies.map((candidate, i) => i === index ? next : candidate));
  const saved = find(stored, id).taxonomy;
  let redirects: TermRedirect[] = [];
  if (current.slug !== updated.slug) {
    await retireRedirectsFrom(ctx, termArchiveRedirectPath(saved, updated.slug));
    redirects = await writeArchiveRedirects(ctx, [{ from: termArchiveRedirectPath(taxonomy, current.slug), to: termArchiveRedirectPath(saved, updated.slug) }]);
  }
  const fields = links(stored, id);
  return { term: saved.terms[at]!, taxonomy: summary(saved, fields, await termUsage(ctx, fields), stored.types), redirects };
}

/** Put the terms in this order: every term id once. */
export async function reorderTerms(ctx: ContentTypeContext, id: string, termIds: unknown): Promise<{ taxonomy: TaxonomySummary }> {
  const state = await loadState(ctx);
  const { taxonomy, index } = find(state, id);
  if (!Array.isArray(termIds) || termIds.some(value => typeof value !== 'string')) throw new TaxonomyError('term_ids must be a list of term ids');
  const byId = new Map(taxonomy.terms.map(term => [term.id, term]));
  if (termIds.length !== byId.size || new Set(termIds).size !== termIds.length || termIds.some(value => !byId.has(value as string)))
    throw new TaxonomyError(`term_ids must list each of the ${byId.size} term ids once`, 400, 'invalid_order');
  const next = { ...taxonomy, terms: (termIds as string[]).map(value => byId.get(value)!) };
  const stored = await store(ctx, state, state.taxonomies.map((candidate, i) => i === index ? next : candidate));
  const fields = links(stored, id);
  return { taxonomy: summary(find(stored, id).taxonomy, fields, await termUsage(ctx, fields), stored.types) };
}

/**
 * Delete a term no Page of any linked content type uses. A term that saved
 * Pages or working copies still have is kept (409, with the Pages): remove the
 * tag from them or give them another category first, so no Page silently
 * loses it. The term's
 * archive address (and its numbered pages) then redirects (301) to the list
 * Page that made the archive pages, or to the taxonomy's archive root when a
 * Page has that address.
 */
export async function deleteTerm(ctx: ContentTypeContext, id: string, termId: string): Promise<{ deleted: TaxonomyTerm; taxonomy: TaxonomySummary; redirects: TermRedirect[] }> {
  const state = await loadState(ctx);
  const { taxonomy, index } = find(state, id);
  const term = taxonomy.terms.find(candidate => candidate.id === termId);
  if (!term) throw new TaxonomyError(`Term not found: ${termId}`, 404, 'term_not_found');
  const fields = links(state, id);
  const usage = await termUsage(ctx, fields);
  const users = usage.get(termId) ?? [];
  if (users.length) throw new TaxonomyError(termInUseMessage(term.label, users.length, fields), 409, 'term_in_use',
    { pages: users.slice(0, 50), total: users.length });
  const target = await deletedTermTarget(ctx, taxonomy);
  const next = { ...taxonomy, terms: taxonomy.terms.filter(candidate => candidate.id !== termId) };
  const stored = await store(ctx, state, state.taxonomies.map((candidate, i) => i === index ? next : candidate));
  const from = termArchiveRedirectPath(taxonomy, term.slug);
  const redirects = target ? await writeArchiveRedirects(ctx, [{ from, to: target, pages: 'target' }])
    : [{ from_path: from, to_path: '', action: 'skipped' as const, reason: 'No list Page makes this taxonomy\'s archive pages and no Page has its archive root address, so there is nothing to redirect to.' }];
  return { deleted: term, taxonomy: summary(find(stored, id).taxonomy, links(stored, id), usage, stored.types), redirects };
}

/**
 * Why a used term cannot be deleted, in the words of its fields: tags
 * (multiselect) are removed from Pages, a category (select) is replaced by
 * another; a taxonomy linked from both kinds names both ways.
 */
export function termInUseMessage(label: string, count: number, fields: ReadonlyArray<Pick<TaxonomyLink, 'multiple'>>): string {
  const pages = `${count} ${count === 1 ? 'Page' : 'Pages'}`, them = count === 1 ? 'it' : 'them';
  const tags = fields.length > 0 && fields.every(link => link.multiple), categories = fields.every(link => !link.multiple);
  if (tags) return `The tag "${label}" is used by ${pages}. Remove the tag from ${them} first, then delete it.`;
  if (categories) return `The category "${label}" is used by ${pages}. Give ${them} another category first, then delete it.`;
  return `"${label}" is used by ${pages}. Remove the term from ${them} or give ${them} another term first, then delete it.`;
}

/** Where a deleted term's archive goes: the list Page that made it, else a live Page at the archive root. */
async function deletedTermTarget(ctx: ContentTypeContext, taxonomy: SiteTaxonomy): Promise<string | null> {
  const host = (await taxonomyArchiveHosts(ctx)).get(taxonomy.id);
  if (host) return host.path;
  const root = archiveRootPath(taxonomy);
  const types = new Map((await listContentTypes(ctx)).map(type => [type.id, type]));
  for (const page of await vstore.pageSummaries(ctx.orgId, ctx.siteId, ctx.versionId)) {
    if (page.status !== 'published') continue;
    const type = types.get(page.content_type ?? 'page');
    const path = type ? contentPagePath(page, type) : null;
    if (path !== null && (path.replace(/\/+$/, '') || '/') === (root || '/')) return root || '/';
  }
  return null;
}
