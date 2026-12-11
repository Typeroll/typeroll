// POST /api/v1/sites/{siteId}/publishing/domains/release
//   { confirm_website_host, reason?, dry_run? }
//
// Release a custom domain a customer-publishing site no longer serves
// (lib/publishing/domain-release.ts). Fresh checks must prove that the website
// host does not reach this site and is not attached to its Pages project;
// anything else is refused with what was observed. Datastore-only: nothing
// changes at Cloudflare. Same permission as archiving (owner-organization
// admin), and allowed on an archived site so it can then be deleted.

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey, requireApiSiteLifecycleChange } from '../../../../../../../lib/api-auth';
import { connectionFailure, publishingJsonBody } from '../../../../../../../lib/publishing/http';
import { releaseSiteDomain } from '../../../../../../../lib/publishing/domain-release';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId, { allowArchivedWrites: true });
  if (!guard.ok) return guard.response;
  const allowed = await requireApiSiteLifecycleChange(guard.value);
  if (!allowed.ok) return allowed.response;
  const ctx = allowed.value;
  try {
    const body = await publishingJsonBody(request);
    return apiResponse(ctx, await releaseSiteDomain(ctx.orgId, ctx.siteId, body, `api-key:${ctx.keyPrefix}`), 200, body);
  }
  catch (error) { return connectionFailure(error); }
};
