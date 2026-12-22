// POST /api/v1/sites/{siteId}/content-sources/{installationId}/fetch
//
// Asks the source now. New records become drafts and changes become proposals; nothing visitors see changes.

import { apiSourceRoute } from '../../../../../../../lib/app-content/routes';

export const POST = apiSourceRoute('fetch');
