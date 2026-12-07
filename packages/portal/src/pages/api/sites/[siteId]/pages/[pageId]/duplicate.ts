// POST — create a draft copy of the page. A form post opens the copy in the
// editor; a JSON request answers { page, warnings? }.
import type { APIRoute } from 'astro';
import { json, requireSiteAccess, requirePermission } from '../../../../../../lib/access';
import { duplicatePage } from '../../../../../../lib/page-manage';
import { WorkingCopyError } from '../../../../../../lib/working-copy';

export const POST: APIRoute = async ({ request, params, cookies, locals, redirect }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const permission = requirePermission(guard.value, 'write');
  if (!permission.ok) return permission.response;
  const { owner_org_id, site, versionId, session, design } = guard.value;
  const isJson = (request.headers.get('content-type') ?? '').includes('application/json');
  const body: unknown = isJson ? await request.json().catch(() => null) : Object.fromEntries(await request.formData().catch(() => new FormData()));
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'JSON object required' }, 400);
  try {
    const { page, warnings } = await duplicatePage({ orgId: owner_org_id, siteId: site.id, versionId, canDesign: design }, params.pageId!, { title: (body as Record<string, unknown>).title }, 'portal', session.email ?? 'portal');
    if (!isJson) return redirect(`/app/sites/${site.id}/pages/${encodeURIComponent(page.id)}`);
    return json({ page, ...(warnings?.length ? { warnings } : {}) });
  } catch (error) {
    if (error instanceof WorkingCopyError) return json(error.toBody(), error.status);
    throw error;
  }
};
