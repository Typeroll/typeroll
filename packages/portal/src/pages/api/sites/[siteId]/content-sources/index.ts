// GET /api/sites/{siteId}/content-sources
//
// The sources outside the site that apps on it can fetch records from, and whether the caller may.

import { sessionSourceRoute } from '../../../../../lib/app-content/routes';

export const GET = sessionSourceRoute('list');
