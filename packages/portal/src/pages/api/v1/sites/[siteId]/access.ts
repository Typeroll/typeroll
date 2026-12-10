import type { APIRoute } from 'astro';
import { requireApiKey, apiResponse } from '../../../../../lib/api-auth';
import { readOrganizationAccess } from '../../../../../lib/organization-access';
export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const access = await readOrganizationAccess(guard.value.orgId);
  // A site member learns what the site allows now, not the owning
  // organization's plan, dates or reasons.
  if (guard.value.access === 'site_member') {
    const { can_read, can_write, can_publish, can_accept_forms } = access;
    return apiResponse(guard.value, { access: { can_read, can_write, can_publish, can_accept_forms } });
  }
  return apiResponse(guard.value, { access });
};
