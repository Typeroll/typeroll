// GET /api/sites/{siteId}/embed-settings — what the Embed block's inspector
// needs to warn about an embed that cannot show on the published site:
// whether the cookie banner is on (a consent-gated embed waits for it) and
// the site's own iframe hosts (other iframe addresses are dropped).

import type { APIRoute } from 'astro';
import { normalizeIframeAllowedHosts } from '@typeroll/shared';
import { requireSiteAccess, json } from '../../../../lib/access';
import { vstore } from '../../../../lib/version-store';

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { site, versionId, owner_org_id: orgId } = guard.value;
  const settings = await vstore.settings(orgId, site.id, versionId);
  return json({
    cookie_banner_enabled: settings?.cookie_consent?.enabled === true,
    iframe_allowed_hosts: normalizeIframeAllowedHosts(settings?.iframe_allowed_hosts).hosts,
  });
};
