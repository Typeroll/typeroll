// POST /api/sites/{siteId}/content-sources/{installationId}/accept
//
// Body { use?: [proposal id], keep?: [proposal id], ask_again?: [source_id] }. Each record is written only while it still holds what the proposal was compared with.

import { sessionSourceRoute } from '../../../../../../lib/app-content/routes';

export const POST = sessionSourceRoute('accept');
