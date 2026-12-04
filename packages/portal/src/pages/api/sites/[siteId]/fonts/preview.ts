// GET /api/sites/{siteId}/fonts/preview?family=Lora → { stylesheet } — the path
// of a signed stylesheet that shows a Google family in the portal. Typeroll
// fetches the files, so the browser never contacts Google.

import type { APIRoute } from 'astro';
import { FAMILY_PATTERN, isSystemFont } from '@typeroll/shared';
import { json, requireSiteAccess } from '../../../../../lib/access';
import { previewFamilyStylesheet } from '../../../../../lib/fonts/preview-fonts';

export const GET: APIRoute = async ({ cookies, params, locals, url }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const family = url.searchParams.get('family')?.trim() ?? '';
  if (!FAMILY_PATTERN.test(family) || isSystemFont(family)) return json({ error: 'Name a font family.' }, 400);
  return json({ stylesheet: previewFamilyStylesheet(guard.value.owner_org_id, guard.value.site.id, family) });
};
