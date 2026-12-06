// GET /api/preview-fonts/{token}/{fonts.css | <hash>.woff2 | g/<path>}
// GET /api/preview-fonts/google/<name>
//
// The site's self-hosted fonts for sandboxed previews, which have an opaque
// origin and send no session. The token is signed by lib/fonts/preview-fonts
// and names the only stylesheet and files it serves. Google's public files
// need no token: `google` (never a valid token, which has a dot) serves any
// fonts.gstatic.com font file by its encoded path.

import type { APIRoute } from 'astro';
import { servePreviewFont, servePreviewGoogleFont } from '../../../../lib/fonts/preview-fonts';

export const prerender = false;

export const GET: APIRoute = async ({ params, request }) => params.token === 'google'
  ? servePreviewGoogleFont(params.file ?? '', { cacheKey: request.url })
  : servePreviewFont(params.token ?? '', params.file ?? '');
