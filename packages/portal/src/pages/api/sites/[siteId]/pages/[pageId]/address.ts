// GET — the page's address and where it comes from (slug, path, fields).
// POST { slug } or { path } — give a page a new address. The change is saved
// like an editor Save (revision, automatic 301 from the old address, redirect
// hygiene) and reaches the live site at the next publication.
import type { APIRoute } from 'astro';
import { json, requireSiteAccess, requirePermission } from '../../../../../../lib/access';
import { changePageAddress } from '../../../../../../lib/page-manage';
import { pageAddressInfo } from '../../../../../../lib/page-address';
import { pageContentType } from '../../../../../../lib/page-fields';
import { vstore } from '../../../../../../lib/version-store';
import { WorkingCopyError } from '../../../../../../lib/working-copy';

export const GET: APIRoute = async ({ params, cookies, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { owner_org_id, site, versionId } = guard.value;
  const ctx = { orgId: owner_org_id, siteId: site.id, versionId };
  const page = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, params.pageId!);
  if (!page) return json({ error: 'Page not found' }, 404);
  const type = await pageContentType(ctx, page);
  if (!type) return json({ error: 'Content type not found' }, 400);
  return json({ ...pageAddressInfo(page, type), slug: page.slug, path: page.path ?? null, route_template: type.route_template, content_type_label: type.label_singular });
};

export const POST: APIRoute = async ({ request, params, cookies, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const permission = requirePermission(guard.value, 'write');
  if (!permission.ok) return permission.response;
  const { owner_org_id, site, versionId, session, design } = guard.value;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'JSON object required' }, 400);
  try {
    const result = await changePageAddress({ orgId: owner_org_id, siteId: site.id, versionId, canDesign: design }, params.pageId!, body, session.email ?? 'portal');
    return json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof WorkingCopyError) return json(error.toBody(), error.status);
    throw error;
  }
};
