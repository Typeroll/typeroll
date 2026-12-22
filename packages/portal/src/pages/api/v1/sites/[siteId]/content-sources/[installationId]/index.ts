// GET /api/v1/sites/{siteId}/content-sources/{installationId}
//
// One source: its drafts that nobody has seen, the proposals of the last fetch and what stays because it was changed here. Asks nobody and changes nothing.

import { apiSourceRoute } from '../../../../../../../lib/app-content/routes';

export const GET = apiSourceRoute('read');
