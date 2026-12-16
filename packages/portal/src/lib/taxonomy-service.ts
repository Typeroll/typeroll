// Taxonomies of content types (categories and tags): one place to add,
// rename, re-address, order and delete the terms of a choice field. Terms
// live on the field definition (shared taxonomy-terms.ts) and save
// immediately, like every content type change. Pages store term ids, so a
// rename or a new address changes no Page; a new address writes a 301 from
// the old archive address, as a Page's new address does.
// Design: docs/plans/taxonomies.md.
import {
  archivePathError, isTaxonomyField, newTermId, normalizeTerm, paths, pagesShadowedByRedirect, suggestedArchivePath, taxonomyFromChoices,
  taxonomyOptions, termArchiveRedirectPath, termIdsOf, uniqueTermSlug, validateTaxonomy, categorySlug, TERM_BLOCK_FIELDS, TERM_TEXT_FIELDS, TAXONOMY_LIMITS,
  ensureBlockIds, invalidFieldValuesBody, invalidSelectValues,
  type Block, type ContentType, type FieldDefinition, type FieldTaxonomy, type Redirect, type TaxonomyTerm, type WorkingCopy,
} from '@typeroll/shared';
import { vstore } from './version-store';
import { getStore } from './datastore';
import { markSiteDirty } from './auto-deploy';
import { assignRedirectDocId, loadRedirectWriteContext } from './redirect-write';
import { listContentTypes, type ContentTypeContext } from './content-type-service';
import { blockTreeInputError } from './block-tree-input';
import { siteBlockRegistry } from './block-write-warnings';

export class TaxonomyError extends Error {
  constructor(message: string, public status = 400, public code?: string, public details?: Record<string, unknown>) { super(message); }
}

/** A Page that uses a term: saved, or only in its unsaved working copy. */
export interface TermUsage { page_id: string; title: string; status?: string; working_copy?: boolean }
export interface TermWithUsage extends TaxonomyTerm { /** Saved Pages and working copies that have the term. */ usage: number }
export interface TaxonomySummary {
  content_type: string;
  field: string;
  label: string;
  /** multiselect: a Page can have several terms (tags). */
  multiple: boolean;
  archive_path: string;
  terms: TermWithUsage[];
}
/** A 301 written (or left) because a term's archive address changed. */
export interface TermRedirect { from_path: string; to_path: string; action: 'created' | 'updated' | 'kept' | 'skipped'; reason?: string }

type Usage = Map<string, TermUsage[]>;

async function load(ctx: ContentTypeContext, contentType: string, fieldName: string): Promise<{ type: ContentType; field: FieldDefinition; index: number }> {
  const type = (await listContentTypes(ctx)).find(candidate => candidate.id === contentType);
  if (!type) throw new TaxonomyError(`Content type not found: ${contentType}`, 404, 'content_type_not_found');
  const index = type.fields.findIndex(field => field.name === fieldName);
  if (index < 0) throw new TaxonomyError(`Field not found: ${contentType}.${fieldName}`, 404, 'field_not_found');
  return { type, field: type.fields[index]!, index };
}

function taxonomyOf(type: ContentType, field: FieldDefinition): FieldTaxonomy {
  if (!isTaxonomyField(field)) throw new TaxonomyError(`${type.id}.${field.name} holds no taxonomy. Convert the choice field with configure_taxonomy first.`, 409, 'not_a_taxonomy');
  return field.taxonomy;
}

/** Which Pages of the type have which term ids, saved Pages and unsaved working copies alike. */
async function termUsage(ctx: ContentTypeContext, contentType: string, fieldName: string): Promise<Usage> {
  const usage: Usage = new Map();
  const add = (id: string, entry: TermUsage) => { const list = usage.get(id) ?? []; if (!list.some(item => item.page_id === entry.page_id)) list.push(entry); usage.set(id, list); };
  const pages = (await vstore.pages(ctx.orgId, ctx.siteId, ctx.versionId)).filter(page => (page.content_type ?? 'page') === contentType);
  const byId = new Map(pages.map(page => [page.id, page]));
  for (const page of pages) for (const id of termIdsOf(page.fields?.[fieldName])) add(id, { page_id: page.id, title: page.title ?? '', status: page.status });
  const copies = await getStore().listDocs<WorkingCopy>(paths.workingCopies(ctx.orgId, ctx.siteId, ctx.versionId)).catch(() => [] as WorkingCopy[]);
  for (const copy of copies) {
    const page = byId.get(copy.target_id);
    const fields = copy.fields?.fields;
    if (copy.kind !== 'page' || !page || !fields || typeof fields !== 'object') continue;
    for (const id of termIdsOf((fields as Record<string, unknown>)[fieldName])) add(id, { page_id: page.id, title: page.title ?? '', status: page.status, working_copy: true });
  }
  return usage;
}

function summary(type: ContentType, field: FieldDefinition, taxonomy: FieldTaxonomy, usage: Usage): TaxonomySummary {
  return { content_type: type.id, field: field.name, label: field.label, multiple: field.type === 'multiselect', archive_path: taxonomy.archive_path,
    terms: taxonomy.terms.map(term => ({ ...term, usage: usage.get(term.id)?.length ?? 0 })) };
}

/** Store the field's new taxonomy (and its mirrored choices) on the content type. */
async function store(ctx: ContentTypeContext, type: ContentType, index: number, taxonomy: FieldTaxonomy | null): Promise<ContentType> {
  const fields = type.fields.map((field, i) => {
    if (i !== index) return field;
    if (!taxonomy) { const { taxonomy: _removed, ...rest } = field; return rest as FieldDefinition; }
    return { ...field, taxonomy, ...taxonomyOptions(taxonomy) };
  });
  const next = { ...type, fields };
  await vstore.writeContentType(ctx.orgId, ctx.siteId, ctx.versionId, type.id, next);
  await markSiteDirty(ctx.orgId, ctx.siteId, ctx.versionId);
  return next;
}

/**
 * Every taxonomy of the site (or of one content type), with how many Pages
 * use each term. The terms' own blocks are left out to keep the list small;
 * readTaxonomy returns them.
 */
export async function listTaxonomies(ctx: ContentTypeContext, contentType?: string): Promise<TaxonomySummary[]> {
  const out: TaxonomySummary[] = [];
  for (const type of await listContentTypes(ctx)) {
    if (contentType && type.id !== contentType) continue;
    for (const field of type.fields.filter(isTaxonomyField)) {
      const full = summary(type, field, field.taxonomy, await termUsage(ctx, type.id, field.name));
      out.push({ ...full, terms: full.terms.map(({ blocks_before: _before, blocks_after: _after, ...term }) => term) });
    }
  }
  return out;
}

export async function readTaxonomy(ctx: ContentTypeContext, contentType: string, fieldName: string): Promise<TaxonomySummary> {
  const { type, field } = await load(ctx, contentType, fieldName);
  return summary(type, field, taxonomyOf(type, field), await termUsage(ctx, contentType, fieldName));
}

/**
 * Write the 301s for archive addresses that moved: from each old address
 * (and its numbered pages) to the new one. Like a Page's automatic redirect:
 * a rule someone wrote for the old address wins, and a rule that would hide
 * a live Page is skipped. Automatic rules pointing at an old address follow
 * to the new one, so renames never chain; an automatic rule from an address
 * a term takes again is removed, so it does not hide the archive page.
 */
async function writeArchiveRedirects(ctx: ContentTypeContext, moves: Array<{ from: string; to: string }>): Promise<TermRedirect[]> {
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
    for (const [from, to, target] of [[move.from, move.to, move.from], [`${move.from}/page/*`, `${move.to}/page/:splat`, `${move.from}/page/:splat`]] as const) {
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

export interface ConfigureTaxonomyResult {
  taxonomy: TaxonomySummary;
  /** The choice field became a taxonomy in this call. */
  converted: boolean;
  dry_run: boolean;
  /** Values Pages have that are no choice of the field: they get no term and no archive page. */
  unmatched_values: Array<{ value: string; pages: number }>;
  redirects: TermRedirect[];
}

/**
 * Turn a choice field into a taxonomy, or change a taxonomy's archive
 * address. Converting is explicit and keeps every choice as a term whose id
 * is the stored value, so no Page changes; `dry_run` only reports the plan.
 */
export async function configureTaxonomy(ctx: ContentTypeContext, contentType: string, fieldName: string, input: { archive_path?: unknown; dry_run?: unknown }): Promise<ConfigureTaxonomyResult> {
  const { type, field, index } = await load(ctx, contentType, fieldName);
  if (field.type !== 'select' && field.type !== 'multiselect') throw new TaxonomyError(`${contentType}.${fieldName} is a ${field.type} field. Only a choice field (select or multiselect) can hold categories or tags.`, 400, 'not_a_choice_field');
  const dryRun = input.dry_run === true;
  const archivePath = input.archive_path === undefined || input.archive_path === null || input.archive_path === ''
    ? (isTaxonomyField(field) ? field.taxonomy.archive_path : suggestedArchivePath(type, fieldName)) : String(input.archive_path).trim();
  const pathError = archivePathError(archivePath);
  if (pathError) throw new TaxonomyError(pathError, 400, 'invalid_archive_path');
  const usage = await termUsage(ctx, contentType, fieldName);
  if (!isTaxonomyField(field)) {
    const taxonomy = taxonomyFromChoices(field, archivePath);
    const known = new Set(taxonomy.terms.map(term => term.id));
    const unmatched_values = [...usage.entries()].filter(([value]) => !known.has(value)).map(([value, pages]) => ({ value, pages: pages.length }));
    const stored = dryRun ? type : await store(ctx, type, index, taxonomy);
    return { taxonomy: summary(stored, { ...field, taxonomy }, taxonomy, usage), converted: true, dry_run: dryRun, unmatched_values, redirects: [] };
  }
  const previous = field.taxonomy;
  const taxonomy: FieldTaxonomy = { ...previous, archive_path: archivePath };
  let redirects: TermRedirect[] = [];
  let stored = type;
  if (!dryRun && archivePath !== previous.archive_path) {
    stored = await store(ctx, type, index, taxonomy);
    redirects = await writeArchiveRedirects(ctx, previous.terms.map(term => ({ from: termArchiveRedirectPath(previous, term.slug), to: termArchiveRedirectPath(taxonomy, term.slug) })));
  }
  return { taxonomy: summary(stored, field, taxonomy, usage), converted: false, dry_run: dryRun, unmatched_values: [], redirects };
}

/** Turn a taxonomy back into a plain choice field. Its choices and every Page's value stay. */
export async function removeTaxonomy(ctx: ContentTypeContext, contentType: string, fieldName: string): Promise<{ content_type: ContentType }> {
  const { type, field, index } = await load(ctx, contentType, fieldName);
  taxonomyOf(type, field);
  return { content_type: await store(ctx, type, index, null) };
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
  return ensureBlockIds(structuredClone(value) as Block[]);
}

function validated(taxonomy: FieldTaxonomy): FieldTaxonomy {
  const result = validateTaxonomy(taxonomy);
  if (!result.taxonomy) throw new TaxonomyError(result.errors.slice(0, 5).join('; ').replace(/taxonomy\.terms\[\d+\]\./g, ''), 400, 'invalid_term');
  return result.taxonomy;
}

/** Add a term. Its id and slug follow its label unless given; `position` (0-based) places it, default last. */
export async function createTerm(ctx: ContentTypeContext, contentType: string, fieldName: string, input: Record<string, unknown>): Promise<{ term: TaxonomyTerm; taxonomy: TaxonomySummary }> {
  checkTermInput(input, true);
  const { type, field, index } = await load(ctx, contentType, fieldName);
  const taxonomy = taxonomyOf(type, field);
  const label = String(input.label ?? '').trim();
  if (!label) throw new TaxonomyError('label is required');
  if (taxonomy.terms.some(term => term.label.toLocaleLowerCase() === label.toLocaleLowerCase())) throw new TaxonomyError(`A term is already called "${label}"`, 409, 'term_exists');
  const slug = typeof input.slug === 'string' && input.slug.trim() ? input.slug.trim() : uniqueTermSlug(label, taxonomy.terms);
  if (taxonomy.terms.some(term => term.slug === slug)) throw new TaxonomyError(`The address "${slug}" is taken by another term`, 409, 'term_slug_taken');
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : newTermId(categorySlug(label) || slug, taxonomy.terms);
  if (taxonomy.terms.some(term => term.id === id)) throw new TaxonomyError(`The term id "${id}" is taken`, 409, 'term_id_taken');
  const term: TaxonomyTerm = { id, label, slug };
  for (const key of TERM_TEXT_FIELDS) if (typeof input[key] === 'string' && (input[key] as string).trim()) term[key] = input[key] as string;
  for (const key of TERM_BLOCK_FIELDS) if (input[key] !== undefined) { const blocks = await termBlocksInput(ctx, key, input[key], undefined); if (blocks) term[key] = blocks; }
  const position = typeof input.position === 'number' && Number.isInteger(input.position) ? Math.max(0, Math.min(input.position, taxonomy.terms.length)) : taxonomy.terms.length;
  if (taxonomy.terms.length >= TAXONOMY_LIMITS.terms) throw new TaxonomyError(`A taxonomy has at most ${TAXONOMY_LIMITS.terms} terms`);
  const next = validated({ ...taxonomy, terms: [...taxonomy.terms.slice(0, position), term, ...taxonomy.terms.slice(position)] });
  const stored = await store(ctx, type, index, next);
  // A new term may take an address an older term had: its automatic redirect would hide the archive page.
  await retireRedirectsFrom(ctx, termArchiveRedirectPath(next, slug));
  return { term: next.terms[position]!, taxonomy: summary(stored, stored.fields[index]!, next, await termUsage(ctx, contentType, fieldName)) };
}

/** Remove automatic redirects from an archive address a term now has (they would hide its page). */
async function retireRedirectsFrom(ctx: ContentTypeContext, path: string): Promise<void> {
  for (const rule of await vstore.redirects(ctx.orgId, ctx.siteId, ctx.versionId))
    if (rule.auto_generated === true && (rule.from_path === path || rule.from_path === `${path}/page/*`)) await vstore.deleteRedirect(ctx.orgId, ctx.siteId, ctx.versionId, rule.id);
}

/**
 * Change a term: its name, address (slug), heading, intro, SEO texts or
 * own blocks; null or '' clears an optional text, null or [] a block list.
 * Pages keep the term id, so they follow. A new slug writes a 301 from the
 * old archive address.
 */
export async function updateTerm(ctx: ContentTypeContext, contentType: string, fieldName: string, termId: string, input: Record<string, unknown>): Promise<{ term: TaxonomyTerm; taxonomy: TaxonomySummary; redirects: TermRedirect[] }> {
  checkTermInput(input, false);
  const { type, field, index } = await load(ctx, contentType, fieldName);
  const taxonomy = taxonomyOf(type, field);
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
  const next = validated({ ...taxonomy, terms: taxonomy.terms.map((term, i) => i === at ? normalizeTerm(updated) : term) });
  const stored = await store(ctx, type, index, next);
  let redirects: TermRedirect[] = [];
  if (current.slug !== updated.slug) {
    await retireRedirectsFrom(ctx, termArchiveRedirectPath(next, updated.slug));
    redirects = await writeArchiveRedirects(ctx, [{ from: termArchiveRedirectPath(taxonomy, current.slug), to: termArchiveRedirectPath(next, updated.slug) }]);
  }
  return { term: next.terms[at]!, taxonomy: summary(stored, stored.fields[index]!, next, await termUsage(ctx, contentType, fieldName)), redirects };
}

/** Put the terms in this order: every term id once. */
export async function reorderTerms(ctx: ContentTypeContext, contentType: string, fieldName: string, termIds: unknown): Promise<{ taxonomy: TaxonomySummary }> {
  const { type, field, index } = await load(ctx, contentType, fieldName);
  const taxonomy = taxonomyOf(type, field);
  if (!Array.isArray(termIds) || termIds.some(id => typeof id !== 'string')) throw new TaxonomyError('term_ids must be a list of term ids');
  const byId = new Map(taxonomy.terms.map(term => [term.id, term]));
  if (termIds.length !== byId.size || new Set(termIds).size !== termIds.length || termIds.some(id => !byId.has(id as string)))
    throw new TaxonomyError(`term_ids must list each of the ${byId.size} term ids once`, 400, 'invalid_order');
  const next = { ...taxonomy, terms: (termIds as string[]).map(id => byId.get(id)!) };
  const stored = await store(ctx, type, index, next);
  return { taxonomy: summary(stored, stored.fields[index]!, next, await termUsage(ctx, contentType, fieldName)) };
}

/**
 * Delete a term no Page uses. A term that saved Pages or working copies still
 * have is kept (409, with the Pages): give them another term first, so no
 * Page silently loses its category.
 */
export async function deleteTerm(ctx: ContentTypeContext, contentType: string, fieldName: string, termId: string): Promise<{ deleted: TaxonomyTerm; taxonomy: TaxonomySummary }> {
  const { type, field, index } = await load(ctx, contentType, fieldName);
  const taxonomy = taxonomyOf(type, field);
  const term = taxonomy.terms.find(candidate => candidate.id === termId);
  if (!term) throw new TaxonomyError(`Term not found: ${termId}`, 404, 'term_not_found');
  const usage = await termUsage(ctx, contentType, fieldName);
  const users = usage.get(termId) ?? [];
  if (users.length) throw new TaxonomyError(`"${term.label}" is used by ${users.length} ${users.length === 1 ? 'Page' : 'Pages'}. Give ${users.length === 1 ? 'it' : 'them'} another ${field.label.toLowerCase() || 'term'} first, then delete the term.`, 409, 'term_in_use',
    { pages: users.slice(0, 50), total: users.length });
  const next = { ...taxonomy, terms: taxonomy.terms.filter(candidate => candidate.id !== termId) };
  const stored = await store(ctx, type, index, next);
  return { deleted: term, taxonomy: summary(stored, stored.fields[index]!, next, usage) };
}
