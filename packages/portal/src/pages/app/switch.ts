// GET /app/switch?organization_id=<id>[&group_id=<id>]
//
// Open the portal in one of the person's Organizations: select it and go to
// its dashboard. A link for navigation drawn outside the portal (an external
// access provider's shared navigation, lib/access-provider/navigation.ts),
// which can only link, not post. Selecting is the same as the organization
// switcher's POST /api/orgs/switch: a browser-local preference, never an
// authorization claim; every page checks membership again. `group_id` is
// accepted for such templates and not used: the dashboard lists every Site
// the person may open. An Organization the person does not work in leaves
// the selection unchanged.

import type { APIRoute } from 'astro';
import { getSession } from '../../lib/auth';
import { organizationMembership, rememberOrganization, selectOrganization } from '../../lib/organization-session';

const go = (location: string) => new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store' } });

export const GET: APIRoute = async ({ cookies, url }) => {
  const session = await getSession(cookies);
  if (!session) return go(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  const orgId = url.searchParams.get('organization_id');
  if (orgId && await organizationMembership(session.userId, orgId)) {
    if (session.orgId) await rememberOrganization(session.userId, session.orgId);
    await rememberOrganization(session.userId, orgId);
    selectOrganization(cookies, session.userId, orgId);
  }
  return go('/app');
};
