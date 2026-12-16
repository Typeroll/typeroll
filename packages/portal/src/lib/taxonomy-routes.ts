// The REST surface of site taxonomies, shared by the public API (/api/v1, API
// keys) and the portal's own API (/api, signed-in members): both call these
// with an authorized site context and turn the result into a response.
import {
  TaxonomyError, configureTaxonomy, createTaxonomy, createTerm, deleteTaxonomy, deleteTerm, linkField, listTaxonomies, readTaxonomy, reorderTerms, unlinkField, updateTerm,
} from './taxonomy-service';
import type { ContentTypeContext } from './content-type-service';

export type TaxonomyAction =
  | { kind: 'list'; content_type?: string }
  | { kind: 'create' }
  | { kind: 'read' | 'configure' | 'delete' | 'create_term' | 'reorder'; taxonomy: string }
  | { kind: 'link' | 'unlink'; taxonomy: string; content_type: string; field: string }
  | { kind: 'update_term' | 'delete_term'; taxonomy: string; term_id: string };

export type TaxonomyOutcome = { ok: true; status: number; body: unknown } | { ok: false; status: number; error: string; code?: string; details?: Record<string, unknown> };

/** Whether the action changes the site (needs write access). */
export const taxonomyActionWrites = (action: TaxonomyAction) => action.kind !== 'list' && action.kind !== 'read';

export async function runTaxonomyAction(ctx: ContentTypeContext, action: TaxonomyAction, body: unknown): Promise<TaxonomyOutcome> {
  const input = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  try {
    switch (action.kind) {
      case 'list': return { ok: true, status: 200, body: { taxonomies: await listTaxonomies(ctx, action.content_type) } };
      case 'create': { const result = await createTaxonomy(ctx, input); return { ok: true, status: result.dry_run ? 200 : 201, body: result }; }
      case 'read': return { ok: true, status: 200, body: { taxonomy: await readTaxonomy(ctx, action.taxonomy) } };
      case 'configure': return { ok: true, status: 200, body: await configureTaxonomy(ctx, action.taxonomy, input) };
      case 'delete': return { ok: true, status: 200, body: await deleteTaxonomy(ctx, action.taxonomy) };
      case 'link': return { ok: true, status: 200, body: await linkField(ctx, action.taxonomy, action.content_type, action.field, input) };
      case 'unlink': return { ok: true, status: 200, body: await unlinkField(ctx, action.taxonomy, action.content_type, action.field) };
      case 'create_term': return { ok: true, status: 201, body: await createTerm(ctx, action.taxonomy, input) };
      case 'reorder': return { ok: true, status: 200, body: await reorderTerms(ctx, action.taxonomy, input.term_ids) };
      case 'update_term': return { ok: true, status: 200, body: await updateTerm(ctx, action.taxonomy, action.term_id, input) };
      case 'delete_term': return { ok: true, status: 200, body: await deleteTerm(ctx, action.taxonomy, action.term_id) };
    }
  } catch (error) {
    if (error instanceof TaxonomyError) return { ok: false, status: error.status, error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.details ? { details: error.details } : {}) };
    throw error;
  }
}
