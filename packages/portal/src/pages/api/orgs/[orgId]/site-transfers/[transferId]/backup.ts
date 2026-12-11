// GET /api/orgs/{orgId}/site-transfers/{transferId}/backup — the backup a
// transfer took of the site before anything moved: the manifest, one part
// (`?part=<id>`) or one zip (`?format=zip`). The sending Organization only.

import type { APIRoute } from 'astro';
import { requireMemberManager } from '../../../../../../lib/member-routes';
import { backupResponse } from '../../../../../../lib/site-transfer/routes';

export const GET: APIRoute = async ({ cookies, params, url }) => {
  const guard = await requireMemberManager(cookies, params.orgId);
  if (!guard.ok) return guard.response;
  return backupResponse(params.transferId ?? '', guard.value.orgId, url, guard.value.role);
};
