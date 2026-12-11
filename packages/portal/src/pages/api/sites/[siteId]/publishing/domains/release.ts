// Release a custom domain the site no longer serves — the portal (session)
// door. The rules live in lib/publishing/domain-release.ts and are shared with
// /api/v1/sites/{siteId}/publishing/domains/release (MCP
// `release_publishing_domain`). Same permission as archiving.

import type { APIRoute } from 'astro';
import { requireSiteAccess, requireSiteLifecycleChange } from '../../../../../../lib/access';
import { connectionBody, connectionFailure, privateJson } from '../../../../../../lib/publishing/http';
import { releaseSiteDomain } from '../../../../../../lib/publishing/domain-release';

export const POST: APIRoute = async context => {
  const guard = await requireSiteAccess(context.cookies, context.params.siteId, context.locals);
  if (!guard.ok) return guard.response;
  const allowed = requireSiteLifecycleChange(guard.value);
  if (!allowed.ok) return allowed.response;
  const { session, site, owner_org_id } = allowed.value;
  try { return privateJson(await releaseSiteDomain(owner_org_id, site.id, await connectionBody(context.request) as Record<string, unknown>, session.userId)); }
  catch (error) { return connectionFailure(error); }
};
