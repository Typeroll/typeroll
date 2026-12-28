// GET /api/sites/{siteId}/fonts/{fontId}/file   — the served WOFF2 file, for
//     same-origin portal pages that preview the font with @font-face.
//
// Private and short-lived in caches: the file is the site's licensed font,
// served only to people with access to the site. The ETag is its sha256.
//
// A font whose stored file is gone, incomplete or no longer matches its
// sha256 answers 404 `font_file_missing`: the page goes on with its fallback
// font, and the log says which file was skipped. A storage failure is not
// that, and stays an error.

import type { APIRoute } from 'astro';
import { requireSiteAccess, json } from '../../../../../../lib/access';
import { pathParam } from '../../../../../../lib/path-param';
import { readSiteFont, readSiteFontBytes } from '../../../../../../lib/fonts/font-library';
import { logSkipped } from '../../../../../../lib/runtime/error-log';

/** What readSiteFontBytes and font storage say when the file itself is the problem. */
const fileMissing = (error: unknown): boolean => error instanceof Error &&
  (['NoSuchKey', 'NotFound'].includes(error.name) || /is missing|no longer in the site's Fonts library|has no file|failed integrity verification/.test(error.message));

export const GET: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { site, owner_org_id } = guard.value;
  const id = pathParam(params.fontId);
  if (!id) return json({ error: 'Missing fontId' }, 400);
  const font = await readSiteFont(owner_org_id, site.id, id);
  if (!font) return json({ error: 'Font not found', code: 'font_not_found' }, 404);
  const etag = `"${font.file.sha256}"`;
  const headers = { 'Content-Type': 'font/woff2', 'Cache-Control': 'private, max-age=3600', ETag: etag, 'X-Content-Type-Options': 'nosniff' };
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
  let bytes: Uint8Array;
  try {
    bytes = await readSiteFontBytes(owner_org_id, site.id, font);
  } catch (error) {
    if (!fileMissing(error)) throw error;
    logSkipped('fonts/file/readSiteFontBytes', error);
    return json({ error: 'The font\'s file is missing. Upload the font again.', code: 'font_file_missing' }, 404);
  }
  return new Response(new Uint8Array(bytes), { headers: { ...headers, 'Content-Length': String(bytes.byteLength) } });
};
