import { isPreviewHost, matchesPreviewOrigin, previewPurpose } from '../../../../lib/preview-origin';
import type { APIRoute } from 'astro';
import { PREVIEW_MEDIA_GRACE_SECONDS, verifyActivePreviewToken } from '../../../../lib/preview-signing';
import { privateMediaReadUrl } from '../../../../lib/publishing/media-storage';
import { connectionFailure } from '../../../../lib/publishing/http';

// Each request re-checks the link and access. The storage URL it redirects to
// lives at most PREVIEW_MEDIA_GRACE_SECONDS, so revoking a link or a person's
// access ends media reads within that grace. The browser may reuse this
// redirect while its target is valid. `variant` names a prepared size and
// format (`w640.avif`), the same files a publication uses.
export const GET: APIRoute = async ({ request, params }) => {
  const query = new URL(request.url).searchParams;
  const ticket = await verifyActivePreviewToken(query.get('token'));
  if (!ticket || ticket.site_id !== params.siteId || (isPreviewHost(new URL(request.url)) && !matchesPreviewOrigin(request, ticket, previewPurpose(ticket)))) return new Response('Preview expired or unavailable.', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  try {
    const remaining = Math.floor(ticket.exp - Date.now() / 1000);
    const ttl = Math.max(1, Math.min(PREVIEW_MEDIA_GRACE_SECONDS, remaining));
    const url = await privateMediaReadUrl(ticket.org_id, ticket.site_id, params.mediaId!, ttl, { variant: query.get('variant') ?? undefined });
    // Stop reusing the redirect shortly before the URL it points at expires.
    const cacheSeconds = Math.max(0, ttl - 10);
    return new Response(null, { status: 302, headers: { Location: url, 'Cache-Control': cacheSeconds ? `private, max-age=${cacheSeconds}` : 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' } });
  } catch (error) { return connectionFailure(error); }
};
