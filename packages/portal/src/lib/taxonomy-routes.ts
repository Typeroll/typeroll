// The REST surface of taxonomies, shared by the public API (/api/v1, API
// keys) and the portal's own API (/api, signed-in members): both call these
// with an authorized site context and turn the result into a response.
import { TaxonomyError, configureTaxonomy, createTerm, deleteTerm, listTaxonomies, readTaxonomy, removeTaxonomy, reorderTerms, updateTerm } from './taxonomy-service';
import type { ContentTypeContext } from './content-type-service';

export type TaxonomyAction =
  | { kind: 'list'; content_type?: string }
  | { kind: 'read' | 'configure' | 'remove' | 'create_term' | 'reorder'; content_type: string; field: string }
  | { kind: 'update_term' | 'delete_term'; content_type: string; field: string; term_id: string };

export type TaxonomyOutcome = { ok: true; status: number; body: unknown } | { ok: false; status: number; error: string; code?: string; details?: Record<string, unknown> };

/** Whether the action changes the site (needs write access). */
export const taxonomyActionWrites = (action: TaxonomyAction) => action.kind !== 'list' && action.kind !== 'read';

export async function runTaxonomyAction(ctx: ContentTypeContext, action: TaxonomyAction, body: unknown): Promise<TaxonomyOutcome> {
  const input = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  try {
    switch (action.kind) {
      case 'list': return { ok: true, status: 200, body: { taxonomies: await listTaxonomies(ctx, action.content_type) } };
      case 'read': return { ok: true, status: 200, body: { taxonomy: await readTaxonomy(ctx, action.content_type, action.field) } };
      case 'configure': return { ok: true, status: 200, body: await configureTaxonomy(ctx, action.content_type, action.field, input) };
      case 'remove': return { ok: true, status: 200, body: await removeTaxonomy(ctx, action.content_type, action.field) };
      case 'create_term': return { ok: true, status: 201, body: await createTerm(ctx, action.content_type, action.field, input) };
      case 'reorder': return { ok: true, status: 200, body: await reorderTerms(ctx, action.content_type, action.field, input.term_ids) };
      case 'update_term': return { ok: true, status: 200, body: await updateTerm(ctx, action.content_type, action.field, action.term_id, input) };
      case 'delete_term': return { ok: true, status: 200, body: await deleteTerm(ctx, action.content_type, action.field, action.term_id) };
    }
  } catch (error) {
    if (error instanceof TaxonomyError) return { ok: false, status: error.status, error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.details ? { details: error.details } : {}) };
    throw error;
  }
}
