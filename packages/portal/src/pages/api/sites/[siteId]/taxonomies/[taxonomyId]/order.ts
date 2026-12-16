// PUT { term_ids }: the terms in this order.
import { portalTaxonomyRoute } from '../../../../../../lib/taxonomy-http';
export const PUT = portalTaxonomyRoute(params => ({ kind: 'reorder', taxonomy: params.taxonomyId ?? '' }));
