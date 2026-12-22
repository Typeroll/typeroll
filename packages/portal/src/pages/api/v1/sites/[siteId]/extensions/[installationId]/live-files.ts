// GET  /api/v1/sites/{siteId}/extensions/{installationId}/live-files
// POST /api/v1/sites/{siteId}/extensions/{installationId}/live-files
//
// The files an app has on the site, such as a calendar people subscribe to:
// their addresses, what they hold and what is wrong. POST asks the app again
// and writes what it answers; it publishes nothing. Reading needs read
// access, POST a site administrator. MCP: read_app_files, rewrite_app_files.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../../lib/api-auth';
import { readAppFiles, rewriteAppFiles } from '../../../../../../../lib/app-files/view';

const answer = (work: typeof readAppFiles, admin: boolean): APIRoute => async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.extensionIdentity) return apiError('Site API key required', 403, ctx);
  if (admin && ctx.permission !== 'admin') return apiError('Admin permission required', 403, ctx);
  const files = params.installationId ? await work(ctx.orgId, ctx.siteId, params.installationId) : null;
  return files ? apiResponse(ctx, { live_files: files }) : apiError('This app writes no files on the site', 404, ctx, { code: 'not_found' });
};

export const GET = answer(readAppFiles, false);
export const POST = answer(rewriteAppFiles, true);
