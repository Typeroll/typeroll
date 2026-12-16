// The portal's file list of a publication (Recent deploys, Publish menu): the
// same list and query as GET /api/v1/sites/{siteId}/deploys/{jobId}/files.

import type { APIRoute } from 'astro';
import { requireSiteAccess, json } from '../../../../../../lib/access';
import { getStore } from '../../../../../../lib/datastore';
import { paths } from '@typeroll/shared';
import type { DeployJob } from '@typeroll/shared';
import { ConnectionError } from '../../../../../../lib/publishing/connections';
import { publishedFilesQuery, readPublishedFiles } from '../../../../../../lib/publishing/published-files';

export const GET: APIRoute = async ({ cookies, params, locals, request }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { site, owner_org_id } = guard.value;
  const { deployId } = params;
  if (!deployId) return json({ error: 'Missing deployId' }, 400);
  const job = await getStore().getDoc<DeployJob>(paths.deploy(owner_org_id, site.id, deployId));
  if (!job) return json({ error: 'Not found' }, 404);
  try {
    return json(await readPublishedFiles(owner_org_id, { ...job, id: deployId }, publishedFilesQuery(new URL(request.url).searchParams)));
  } catch (error) {
    if (error instanceof ConnectionError) return json({ error: error.message, code: error.code }, error.status);
    throw error;
  }
};
