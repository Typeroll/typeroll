// GET /api/v1/sites/{siteId}/dns/access — who may change the site's DNS
// records: { people: [{ user_id, email, display_name, level, source, role, since }] }.
// Owners and administrators of the owning organization.

import type { APIRoute } from 'astro';
import { listSiteDnsAccess } from '../../../../../../lib/publishing/site-dns/service';
import { SiteDnsError } from '../../../../../../lib/publishing/site-dns/errors';
import { apiDnsRun } from '../../../../../../lib/publishing/site-dns/routes';

export const GET: APIRoute = ({ request, params }) =>
  apiDnsRun(request, params.siteId, async ({ ref, actor }) => {
    if (!actor.canConfigure) throw new SiteDnsError('Only owners and administrators of the organization see who has DNS access.', 403, 'dns_manage_required');
    return { people: await listSiteDnsAccess(ref) };
  });
