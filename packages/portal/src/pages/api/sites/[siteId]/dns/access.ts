// GET /api/sites/{siteId}/dns/access — who may change the site's DNS records:
// the organization's owners and administrators and site members with the
// dns capability. Owners and administrators only.

import type { APIRoute } from 'astro';
import { listSiteDnsAccess } from '../../../../../lib/publishing/site-dns/service';
import { SiteDnsError } from '../../../../../lib/publishing/site-dns/errors';
import { sessionDnsRun } from '../../../../../lib/publishing/site-dns/routes';

export const GET: APIRoute = ({ cookies, params, locals }) =>
  sessionDnsRun(cookies, params.siteId, locals, async ({ ref, actor }) => {
    if (!actor.canConfigure) throw new SiteDnsError('Only owners and administrators of the organization see who has DNS access.', 403, 'dns_manage_required');
    return { people: await listSiteDnsAccess(ref) };
  });
