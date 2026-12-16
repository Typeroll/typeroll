// GET: every taxonomy (categories, tags) of the site, or of ?content_type=, with term usage counts.
import { apiTaxonomyRoute } from '../../../../../lib/taxonomy-http';
export const GET = apiTaxonomyRoute((_params, url) => ({ kind: 'list', content_type: url.searchParams.get('content_type') || undefined }));
