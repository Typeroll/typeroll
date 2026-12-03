import type { APIRoute } from 'astro';
import { requireApiKey, apiResponse, apiError, isApiSiteOwner } from '../../../../../../lib/api-auth';
import { connectionFailure, publishingJsonBody } from '../../../../../../lib/publishing/http';
import { siteHostingGroup, assignHostingGroup, listHostingGroups } from '../../../../../../lib/publishing/hosting-groups';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  // A caller reaching the site through a share sees only its assigned group,
  // not the owner organization's other Hosting Groups.
  try {
    const selected = await siteHostingGroup(guard.value.orgId, guard.value.siteId);
    const groups = await isApiSiteOwner(guard.value) ? await listHostingGroups(guard.value.orgId) : [selected];
    return apiResponse(guard.value, { selected, groups: groups.map(({ id, name, sites_domain }) => ({ id, name, sites_domain })) });
  }
  catch (error) { return connectionFailure(error); }
};

export const PUT: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  if (guard.value.permission !== 'admin') return apiError('Domain management requires admin permission on the site.', 403);
  // The Hosting Groups belong to the owner organization; a share, however privileged, may not move the site between them.
  if (!await isApiSiteOwner(guard.value)) return apiError('Only the owning organization can change the site’s Hosting Group.', 403, guard.value);
  try { return apiResponse(guard.value, await assignHostingGroup(guard.value.orgId, guard.value.siteId, await publishingJsonBody(request))); }
  catch (error) { return connectionFailure(error); }
};
