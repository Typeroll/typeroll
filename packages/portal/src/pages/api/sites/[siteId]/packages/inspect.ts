// POST /api/sites/{siteId}/packages/inspect   — what importing a package would do
//      multipart/form-data: file (the .typeroll), options? (JSON:
//      { design: "content" | "styles" | "full", fonts?, only?, font_licence_confirmed? })
//      → { package, signature, plan, warnings, errors, needs }   (plan.scripts, needs.scripts: JavaScript it adds)
//
// Reads and verifies the package and plans the import against the site's
// current state; writes nothing to the site, so read access is enough. `errors` lists what would stop the import;
// `needs` says whether it requires admin and a font licence confirmation.
// Like import, only a member who may write stages the file in private
// storage; a read-only member's package is held in memory, at most 16 MB.

import type { APIRoute } from 'astro';
import { requireSiteAccess, json } from '../../../../../lib/access';
import { inspectSitePackage, parseImportOptions } from '../../../../../lib/packages/package-import';
import { discardPackages, inspectStaging, packageFailureBody, packageUpload, type ReceivedPackage } from '../../../../../lib/packages/package-requests';

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { site, owner_org_id, versionId, permission } = guard.value;
  let received: ReceivedPackage | null = null;
  try {
    const upload = await packageUpload(request, inspectStaging(owner_org_id, permission));
    received = upload;
    return json(await inspectSitePackage(owner_org_id, site.id, versionId, upload.source, parseImportOptions(upload.options)));
  } catch (error) {
    const refused = packageFailureBody(error);
    if (!refused) throw error;
    return json(refused.body, refused.status);
  } finally {
    await discardPackages(received);
  }
};
