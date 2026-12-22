// GET: whether this file works as the hover animation of the Site logo block,
// for the block's settings and the file's details (lib/media/logo-animation.ts).

import type { APIRoute } from 'astro';
import { paths, type Media } from '@typeroll/shared';
import { json, requireSiteAccess } from '../../../../../../lib/access';
import { getStore } from '../../../../../../lib/datastore';
import { publicLogoAnimationReport } from '../../../../../../lib/media/logo-animation';

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  if (!params.mediaId) return json({ error: 'Missing mediaId' }, 400);
  const { site, owner_org_id } = guard.value;
  const media = await getStore().getDoc<Media & { id: string }>(`${paths.media(owner_org_id, site.id)}/${params.mediaId}`);
  return media ? json(await publicLogoAnimationReport(owner_org_id, media)) : json({ error: 'Not found' }, 404);
};
