// List every site shared *into* the calling user's org (accepted shares), and
// the shares it has been offered and not answered. Used by the
// dashboard's "Shared with me" section. One read against the flat
// share index + one site read per active share — small enough at
// agency-scale grants per recipient that no pagination is needed in v1.

import type { APIRoute } from 'astro';
import { requireFullSession, json } from '../../../lib/access';
import { hydrateSharedSites, listPendingShares } from '../../../lib/shares';

export const GET: APIRoute = async ({ cookies }) => {
  const guard = await requireFullSession(cookies);
  if (!guard.ok) return guard.response;
  const session = guard.value;
  const [entries, pending] = await Promise.all([hydrateSharedSites(session.orgId), listPendingShares(session.orgId)]);
  return json({
    // Offered and not answered yet: these grant nothing. An owner or
    // administrator answers with POST /api/me/shared-sites/{shareId}.
    pending_shares: pending,
    shared_sites: entries.map(({ share, site }) => ({
      site: {
        id: site.id,
        name: site.name,
        slug: site.slug,
        domain: site.domain,
      },
      owner_org_id: share.owner_org_id,
      permission: share.permission,
      shared_at: share.created_at,
      label: share.label,
    })),
  });
};
