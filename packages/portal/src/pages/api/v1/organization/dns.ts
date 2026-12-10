// GET /api/v1/organization/dns — every site's DNS state as last seen:
//   { sites: [{ site_id, site_name, enabled, zone_name, scope, last_state, last_quota,
//     last_checked_at, last_change_at, people_with_dns }], protection: { revision, rules } }
// PUT /api/v1/organization/dns — the organization's default protection
// rules: { revision, rules?: [...], apply_preset?: 'email' }.
// An organization API key reads; a personal connection of an owner or
// administrator also changes the rules. MCP: list_organization_site_dns,
// set_organization_dns_protection.

import type { APIRoute } from 'astro';
import { apiResponse } from '../../../../lib/api-auth';
import { listOrganizationSiteDns, readOrganizationDnsRules, updateOrganizationDnsRules } from '../../../../lib/publishing/site-dns/service';
import { apiOrganizationDnsActor, noStore, readJson, siteDnsErrorResponse } from '../../../../lib/publishing/site-dns/routes';

export const GET: APIRoute = async ({ request }) => {
  const guard = await apiOrganizationDnsActor(request);
  if (!guard.ok) return guard.response;
  const { ctx } = guard.value;
  try {
    const { id: _id, ...rules } = await readOrganizationDnsRules(ctx.tokenOrgId);
    void _id;
    return noStore(apiResponse(ctx, { sites: await listOrganizationSiteDns(ctx.tokenOrgId), protection: rules }));
  } catch (error) { return siteDnsErrorResponse(error, ctx); }
};

export const PUT: APIRoute = async ({ request }) => {
  const body = await readJson(request.clone());
  const guard = await apiOrganizationDnsActor(request);
  if (!guard.ok) return guard.response;
  const { ctx, actor } = guard.value;
  try { return noStore(apiResponse(ctx, await updateOrganizationDnsRules(ctx.tokenOrgId, actor, body))); }
  catch (error) { return siteDnsErrorResponse(error, ctx); }
};
