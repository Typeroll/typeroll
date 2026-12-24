import { isolatedPreviewOrigin } from '../../../../lib/preview-origin';
// POST /api/sites/{siteId}/preview-link  body: { path?, render_version? }
//
// Portal (session) counterpart of POST /api/v1/sites/{siteId}/preview-link,
// used to preview a render-version upgrade before saving it. The link is a
// normal signed, expiring preview link for the active site version. It shows
// unpublished content to anyone who holds it, so minting one needs write
// permission on the site; read-only members preview inside the portal.

import type { APIRoute } from 'astro';
import { requireSiteAccess, requirePermission, resolveRequestedVersion, unknownVersionResponse, json } from '../../../../lib/access';
import { signPreviewTicket, isPreviewSigningConfigured } from '../../../../lib/preview-signing';
import { isRenderVersion, LATEST_RENDER_VERSION } from '@typeroll/shared';

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const write = requirePermission(guard.value, 'write');
  if (!write.ok) return write.response;
  if (!isPreviewSigningConfigured()) return json({ error: 'Preview links are not configured on this server' }, 503);
  const { site, owner_org_id } = guard.value;
  const selected = await resolveRequestedVersion(owner_org_id, site.id, new URL(request.url).searchParams.get('version') ?? guard.value.versionId);
  if (!selected.ok) return unknownVersionResponse(selected.requested);
  const { versionId } = selected;
  const body = (await request.json().catch(() => ({}))) as { path?: unknown; render_version?: unknown };
  if (body.render_version !== undefined && !isRenderVersion(body.render_version)) {
    return json({ error: `render_version must be an integer from 1 to ${LATEST_RENDER_VERSION}` }, 400);
  }
  const path = typeof body.path === 'string' ? body.path.replace(/^\/+/, '').replace(/[?#].*$/, '') : '';
  const { token, expiresAt } = signPreviewTicket({
    orgId: owner_org_id,
    siteId: site.id,
    versionId,
    ttlSeconds: 4 * 60 * 60,
    renderVersion: body.render_version as number | undefined,
    previewEpoch: site.preview_epoch,
    mintedBy: guard.value.session.userId,
  });
  return json({ url: `${isolatedPreviewOrigin({ org_id: owner_org_id, site_id: site.id, version_id: versionId }, 'view') ?? ''}/preview/${site.id}/${path}?t=${encodeURIComponent(token)}`, expires_at: expiresAt });
};
