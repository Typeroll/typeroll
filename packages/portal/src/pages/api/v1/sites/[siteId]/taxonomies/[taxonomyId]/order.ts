// PUT { term_ids }: the terms in this order.
import { apiTaxonomyRoute } from '../../../../../../../lib/taxonomy-http';
export const PUT = apiTaxonomyRoute(params => ({ kind: 'reorder', taxonomy: params.taxonomyId ?? '' }));
