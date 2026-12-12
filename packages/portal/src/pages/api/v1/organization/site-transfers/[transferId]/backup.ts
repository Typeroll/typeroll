// GET /api/v1/organization/site-transfers/{transferId}/backup — the backup a
// transfer took of the site before anything moved, for the sending
// Organization: the manifest (JSON, format typeroll-site-transfer-backup/1),
// one part with `?part=<id>`, or everything as one zip with `?format=zip`.
// Kept for SITE_TRANSFER_BACKUP_RETENTION_DAYS, then deleted.

import type { APIRoute } from 'astro';
import { withApiIdentity } from '../../../../../../lib/api-auth';
import { backupResponse } from '../../../../../../lib/site-transfer/routes';
import { requireTransferManager } from '../../../../../../lib/site-transfer/api-guard';

export const GET: APIRoute = async ({ request, params, url }) => {
  const guard = await requireTransferManager(request);
  if (!guard.ok) return guard.response;
  return withApiIdentity(guard.value.ctx, await backupResponse(params.transferId ?? '', guard.value.ctx.tokenOrgId, url, guard.value.person.role));
};
