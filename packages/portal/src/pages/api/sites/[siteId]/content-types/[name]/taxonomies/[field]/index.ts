// GET: one taxonomy with its terms. PUT: convert the choice field to a
// taxonomy, or change its archive_path (dry_run reports only). DELETE: turn
// the taxonomy back into plain choices.
import { portalTaxonomyRoute } from '../../../../../../../../lib/taxonomy-http';
const target = (params: Record<string, string | undefined>) => ({ content_type: params.name ?? '', field: params.field ?? '' });
export const GET = portalTaxonomyRoute(params => ({ kind: 'read', ...target(params) }));
export const PUT = portalTaxonomyRoute(params => ({ kind: 'configure', ...target(params) }));
export const DELETE = portalTaxonomyRoute(params => ({ kind: 'remove', ...target(params) }));
