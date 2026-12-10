// GET /api/orgs/{orgId}/dns — every site's DNS state as last seen and the
// organization's default protection rules. PUT changes the rules:
//   { revision, rules?: [...], apply_preset?: 'email' }
// Owners and administrators only. Same as /api/v1/organization/dns.

import type { APIRoute } from 'astro';
import { json } from '../../../../lib/access';
import { listOrganizationSiteDns, readOrganizationDnsRules, updateOrganizationDnsRules } from '../../../../lib/publishing/site-dns/service';
import { noStore, readJson, sessionOrganizationDnsActor, siteDnsErrorResponse } from '../../../../lib/publishing/site-dns/routes';

export const GET: APIRoute = async ({ cookies, params }) => {
  const guard = await sessionOrganizationDnsActor(cookies, params.orgId);
  if (!guard.ok) return guard.response;
  try {
    const { id: _id, ...rules } = await readOrganizationDnsRules(guard.value.orgId);
    void _id;
    return noStore(json({ sites: await listOrganizationSiteDns(guard.value.orgId), protection: rules }));
  } catch (error) { return siteDnsErrorResponse(error); }
};

export const PUT: APIRoute = async ({ cookies, params, request }) => {
  const guard = await sessionOrganizationDnsActor(cookies, params.orgId);
  if (!guard.ok) return guard.response;
  try { return noStore(json(await updateOrganizationDnsRules(guard.value.orgId, guard.value.actor, await readJson(request)))); }
  catch (error) { return siteDnsErrorResponse(error); }
};
