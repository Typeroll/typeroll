// GET: one taxonomy with its terms, linked fields and usage. PATCH { label?, archive_path?, dry_run? }:
// rename or re-address (a new archive_path writes 301s from the old term addresses). DELETE: delete an unlinked taxonomy.
import { apiTaxonomyRoute } from '../../../../../../../lib/taxonomy-http';
const target = (params: Record<string, string | undefined>) => ({ taxonomy: params.taxonomyId ?? '' });
export const GET = apiTaxonomyRoute(params => ({ kind: 'read', ...target(params) }));
export const PATCH = apiTaxonomyRoute(params => ({ kind: 'configure', ...target(params) }));
export const DELETE = apiTaxonomyRoute(params => ({ kind: 'delete', ...target(params) }));
