// GET    /api/v1/sites/{siteId}/versions/{versionId}
// DELETE /api/v1/sites/{siteId}/versions/{versionId}     discard a branch
//
// Deleting main is refused — it's the canonical history. Deleting a branch
// removes the SiteVersion doc and the per-branch overrides + tombstones,
// and takes the branch's published preview offline (lib/publishing/preview-removal.ts);
// any docs that branched-overrode will fall back to main automatically.

import { eraseVersionConversations } from '../../../../../../lib/chat/conversations';
import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { getStore } from '../../../../../../lib/datastore';
import { pruneBulkRedirectsAfter } from '../../../../../../lib/publishing/bulk-redirects';
import { forgetRenderCaches } from '../../../../../../lib/builds/render-cache';
import { removePreviewsAfterVersionDelete, runningVersionPublication } from '../../../../../../lib/publishing/preview-removal';
import { paths, MAIN_VERSION_ID } from '@typeroll/shared';
import type { SiteVersion } from '@typeroll/shared';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const versionId = params.versionId;
  if (!versionId) return apiError('Missing versionId');
  if (versionId === MAIN_VERSION_ID) {
    return apiResponse(ctx, {
      version: {
        id: MAIN_VERSION_ID, name: 'Main', kind: 'main',
        created_at: ctx.site.created_at ?? new Date().toISOString(),
        robots_blocked: false,
      },
    });
  }
  const doc = await getStore().getDoc<SiteVersion>(paths.version(ctx.orgId, ctx.siteId, versionId));
  if (!doc) return apiError('Not found', 404);
  return apiResponse(ctx, { version: doc });
};

export const DELETE: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  // Same rule as the portal's delete action.
  if (ctx.permission !== 'admin') return apiError('Deleting a branch requires admin permission on the site', 403, ctx);
  const versionId = params.versionId;
  if (!versionId) return apiError('Missing versionId');
  if (versionId === MAIN_VERSION_ID) {
    return apiError('main cannot be deleted', 400);
  }
  const doc = await getStore().getDoc<SiteVersion>(paths.version(ctx.orgId, ctx.siteId, versionId));
  if (!doc) return apiError('Not found', 404);
  // Same rule as the portal: a running publication would put the preview online again.
  const running = await runningVersionPublication(ctx.orgId, ctx.siteId, versionId);
  if (running) return apiError('A publication of this branch is still running. Wait until it has finished, then delete the branch.', 409, ctx, { code: 'publication_in_progress', details: { job_id: running.id, retryable: true } });
  await eraseVersionConversations(ctx.orgId, ctx.siteId, versionId);
  await getStore().deleteTree(paths.version(ctx.orgId, ctx.siteId, versionId));
  // Best effort and bounded: the Version's static redirect overflow leaves the managed list.
  await pruneBulkRedirectsAfter(ctx.orgId, 'version_deleted');
  await forgetRenderCaches(ctx.orgId, ctx.siteId, versionId);
  // The branch's published preview goes offline with it.
  const preview = await removePreviewsAfterVersionDelete(ctx.orgId, ctx.siteId);
  return apiResponse(ctx, { ok: true, preview });
};
