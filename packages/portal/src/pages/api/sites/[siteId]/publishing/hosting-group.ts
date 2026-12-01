import type { APIRoute } from 'astro';
import { requireSiteAccess, requirePermission } from '../../../../../lib/access';
import { privateJson, connectionBody, connectionFailure } from '../../../../../lib/publishing/http';
import { siteHostingGroup, assignHostingGroup, listHostingGroups } from '../../../../../lib/publishing/hosting-groups';

export const GET: APIRoute = async context => {
  const guard = await requireSiteAccess(context.cookies, context.params.siteId, context.locals);
  if (!guard.ok) return guard.response;
  // A share recipient sees only the assigned group, not the owner
  // organization's other Hosting Groups.
  try {
    const selected = await siteHostingGroup(guard.value.owner_org_id, guard.value.site.id);
    const groups = guard.value.is_owner ? await listHostingGroups(guard.value.owner_org_id) : [selected];
    return privateJson({ selected, groups: groups.map(({ id, name, sites_domain }) => ({ id, name, sites_domain })) });
  }
  catch (error) { return connectionFailure(error); }
};

export const PUT: APIRoute = async context => {
  const guard = await requireSiteAccess(context.cookies, context.params.siteId, context.locals);
  if (!guard.ok) return guard.response;
  const admin = requirePermission(guard.value, 'admin');
  if (!admin.ok) return admin.response;
  try { return privateJson(await assignHostingGroup(guard.value.owner_org_id, guard.value.site.id, await connectionBody(context.request) as Record<string, unknown>)); }
  catch (error) { return connectionFailure(error); }
};
