// POST: add a term (label; optional slug, id, heading, intro, seo_title, seo_description, position).
import { portalTaxonomyRoute } from '../../../../../../../../../lib/taxonomy-http';
export const POST = portalTaxonomyRoute(params => ({ kind: 'create_term', content_type: params.name ?? '', field: params.field ?? '' }));
