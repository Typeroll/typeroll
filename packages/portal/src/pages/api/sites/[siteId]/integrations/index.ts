// Cookie-auth, admin-only: the tools of a site and what each is used for.
// The v1 API and MCP (list_integrations) return the same list.

import type { APIRoute } from 'astro';
import { paths } from '@typeroll/shared';
import { json, requireFullSession, requirePermission, requireSiteAccess } from '../../../../../lib/access';
import { siteIntegrations } from '../../../../../lib/connectors/site';
import { getStore } from '../../../../../lib/datastore';
import { accessDecisions } from '../../../../../lib/access-provider';

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const admin = requirePermission(guard.value, 'admin');
  if (!admin.ok) return admin.response;
  const { site, owner_org_id } = guard.value;
  const session = await requireFullSession(cookies);
  const role = session.ok && session.value.orgId === owner_org_id
    ? await accessDecisions().organizationRole(session.value.userId, owner_org_id) : null;
  const result = json({ ...await siteIntegrations(owner_org_id, site.id), can_install: role === 'owner' || role === 'admin' });
  result.headers.set('Cache-Control', 'no-store');
  return result;
};
