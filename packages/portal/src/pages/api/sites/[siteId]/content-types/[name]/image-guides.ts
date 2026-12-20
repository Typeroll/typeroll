// GET /api/sites/{siteId}/content-types/{name}/image-guides?template=…
//
// Where the content type's image fields are shown and how they are cropped
// there. The page editor reads it once, for a type with an image field.

import type { APIRoute } from 'astro';
import { json, requireSiteAccess } from '../../../../../../lib/access';
import { listContentTypes } from '../../../../../../lib/content-type-service';
import { imageGuidesFor } from '../../../../../../lib/image-guides';

export const GET: APIRoute = async ({ request, params, cookies, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { owner_org_id: orgId, site, versionId } = guard.value;
  const ctx = { orgId, siteId: site.id, versionId };
  const type = (await listContentTypes(ctx)).find(candidate => candidate.id === params.name);
  if (!type) return json({ error: 'Content type not found' }, 404);
  return json({ image_guides: await imageGuidesFor(ctx, type, new URL(request.url).searchParams.get('template')) });
};
