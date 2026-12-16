// GET: every taxonomy (categories, tags) of the site, or those linked from ?content_type=, with term usage counts.
// POST: create a taxonomy { label, id?, archive_path? }, or convert a choice field { content_type, field, dry_run? }.
import { portalTaxonomyRoute } from '../../../../../lib/taxonomy-http';
export const GET = portalTaxonomyRoute((_params, url) => ({ kind: 'list', content_type: url.searchParams.get('content_type') || undefined }));
export const POST = portalTaxonomyRoute(() => ({ kind: 'create' }));
