// GET /api/v1/organization/site-transfers/{transferId}/submissions-export —
// the form submissions a transfer with `export_then_delete` exported for the
// source Organization before deleting them, as one JSON document
// (format typeroll-form-submissions-export/1). The source Organization only.

import type { APIRoute } from 'astro';
import { withApiIdentity } from '../../../../../../lib/api-auth';
import { submissionsExportResponse } from '../../../../../../lib/site-transfer/routes';
import { requireTransferManager } from '../../../../../../lib/site-transfer/api-guard';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireTransferManager(request);
  if (!guard.ok) return guard.response;
  return withApiIdentity(guard.value.ctx, await submissionsExportResponse(params.transferId ?? '', guard.value.ctx.tokenOrgId));
};
