// POST /api/v1/sites/{siteId}/content-sources/{installationId}/show
//
// Body { record_ids: [id] }. Makes drafts from the source visible, and says record by record what happened.

import { apiSourceRoute } from '../../../../../../../lib/app-content/routes';

export const POST = apiSourceRoute('show');
