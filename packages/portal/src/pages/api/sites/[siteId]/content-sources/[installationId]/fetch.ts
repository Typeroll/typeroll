// POST /api/sites/{siteId}/content-sources/{installationId}/fetch
//
// Asks the source now. New records become drafts and changes become proposals; nothing visitors see changes.

import { sessionSourceRoute } from '../../../../../../lib/app-content/routes';

export const POST = sessionSourceRoute('fetch');
