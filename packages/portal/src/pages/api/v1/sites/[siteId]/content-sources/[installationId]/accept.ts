// POST /api/v1/sites/{siteId}/content-sources/{installationId}/accept
//
// Body { use?, keep?, separate?, decline?: [proposal id], decline_records?: [record id], ask_again?: [source_id] }. Each record is written only while it still holds what the proposal was compared with.

import { apiSourceRoute } from '../../../../../../../lib/app-content/routes';

export const POST = apiSourceRoute('accept');
