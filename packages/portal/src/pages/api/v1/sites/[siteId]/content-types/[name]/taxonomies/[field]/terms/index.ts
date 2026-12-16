// POST: add a term (label; optional slug, id, heading, intro, seo_title, seo_description, position).
import { apiTaxonomyRoute } from '../../../../../../../../../../lib/taxonomy-http';
export const POST = apiTaxonomyRoute(params => ({ kind: 'create_term', content_type: params.name ?? '', field: params.field ?? '' }));
