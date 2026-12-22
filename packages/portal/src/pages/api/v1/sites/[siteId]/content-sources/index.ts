// GET /api/v1/sites/{siteId}/content-sources
//
// The sources outside the site that apps on it can fetch records from, and whether the caller may.

import { apiSourceRoute } from '../../../../../../lib/app-content/routes';

export const GET = apiSourceRoute('list');
