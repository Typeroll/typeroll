// GET /api/orgs/{orgId}/site-transfers/{transferId}/submissions-export — the
// form submissions a transfer with `export_then_delete` exported for the
// source Organization before deleting them, as one JSON download.

import type { APIRoute } from 'astro';
import { requireMemberManager } from '../../../../../../lib/member-routes';
import { submissionsExportResponse } from '../../../../../../lib/site-transfer/routes';

export const GET: APIRoute = async ({ cookies, params }) => {
  const guard = await requireMemberManager(cookies, params.orgId);
  if (!guard.ok) return guard.response;
  return submissionsExportResponse(params.transferId ?? '', guard.value.orgId);
};
