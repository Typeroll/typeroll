import { fallBack } from '../../../../../lib/runtime/error-log';
import type { APIRoute } from 'astro';
import { requireSiteAccess, requirePermission } from '../../../../../lib/access';
import { vstore } from '../../../../../lib/version-store';

export const POST: APIRoute = async ({ request, cookies, params, redirect, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const { session, site, versionId, owner_org_id } = guard.value;

  const form = await request.formData();
  const id = String(form.get('id') ?? '');
  if (!id) return new Response('id required', { status: 400 });

  const removed = await vstore.redirect(owner_org_id, site.id, versionId, id).catch(fallBack('delete/POST/redirect', null));
  await vstore.deleteRedirect(owner_org_id, site.id, versionId, id);
  // The page offers Undo with the removed rule, which adds it again through the same checks.
  return redirect(`/app/sites/${site.id}/redirects?${new URLSearchParams(removed
    ? { saved: '1', deleted: removed.from_path, to: removed.to_path, status_code: String(removed.status_code ?? 301) }
    : { saved: '1' })}`);
};
