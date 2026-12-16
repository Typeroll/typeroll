// PATCH: rename, re-address (slug: writes a 301 from the old archive address) or edit a term's texts. DELETE: delete an unused term.
import { portalTaxonomyRoute } from '../../../../../../../../../lib/taxonomy-http';
const target = (params: Record<string, string | undefined>) => ({ content_type: params.name ?? '', field: params.field ?? '', term_id: params.termId ?? '' });
export const PATCH = portalTaxonomyRoute(params => ({ kind: 'update_term', ...target(params) }));
export const DELETE = portalTaxonomyRoute(params => ({ kind: 'delete_term', ...target(params) }));
