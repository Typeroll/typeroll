// POST: add a term (label; optional slug, id, heading, intro, seo_title, seo_description, blocks_before, blocks_after, position).
import { portalTaxonomyRoute } from '../../../../../../../lib/taxonomy-http';
export const POST = portalTaxonomyRoute(params => ({ kind: 'create_term', taxonomy: params.taxonomyId ?? '' }));
