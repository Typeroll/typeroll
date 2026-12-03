// POST /api/v1/sites/{siteId}/packages/inspect   — what importing a package would do
//      JSON: { data_base64 | source_url, options? } → { package, signature, plan, warnings, errors, needs }
//
// data_base64 holds at most 16 MB; source_url (https, public address) up to
// the package limit of 200 MB, written to private storage while it is read.
// Writes nothing to the site, so read permission is enough. Like import, only
// a key that may write stages a source_url download in private storage; with
// read permission it is held in memory, at most 16 MB, like data_base64.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { inspectSitePackage, parseImportOptions } from '../../../../../../lib/packages/package-import';
import { discardPackages, inspectStaging, packageFromJson, type ReceivedPackage } from '../../../../../../lib/packages/package-requests';
import { packageApiFailure } from '../../../../../../lib/packages/package-api';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.extensionIdentity) return apiError('Extension credentials cannot import packages', 403, ctx);
  let received: ReceivedPackage | null = null;
  try {
    const { options, ...upload } = await packageFromJson(request, inspectStaging(ctx.orgId, ctx.permission));
    received = upload;
    return apiResponse(ctx, await inspectSitePackage(ctx.orgId, ctx.siteId, ctx.versionId, upload.source, parseImportOptions(options)));
  } catch (error) { return packageApiFailure(error, ctx); } finally { await discardPackages(received); }
};
