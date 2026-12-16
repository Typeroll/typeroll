// PUT { dry_run?, add_missing_terms? }: link a content type's choice field to the taxonomy (values map to terms by id, label or slug).
// DELETE: unlink it (it keeps the terms as plain choices; Pages keep their values).
import { portalTaxonomyRoute } from '../../../../../../../../lib/taxonomy-http';
const target = (params: Record<string, string | undefined>) => ({ taxonomy: params.taxonomyId ?? '', content_type: params.contentType ?? '', field: params.field ?? '' });
export const PUT = portalTaxonomyRoute(params => ({ kind: 'link', ...target(params) }));
export const DELETE = portalTaxonomyRoute(params => ({ kind: 'unlink', ...target(params) }));
