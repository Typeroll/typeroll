import type { APIRoute } from 'astro';
import { json, requireOwnerPermission, requireSiteAccess } from '../../../../../../../lib/access';
import { ExtensionRegistryError } from '../../../../../../../lib/extensions/registry';
import { pairExtensionIssuer } from '../../../../../../../lib/extensions/trust-pairing';
import { logError } from '../../../../../../../lib/runtime/error-log';

export const POST: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  // Pairing makes the provider trust tokens issued for this installation: the owning organization only, as for connecting.
  const admin = requireOwnerPermission(guard.value, 'admin', 'Only the owning organization can pair Extensions');
  if (!admin.ok) return admin.response;
  if (!params.installationId) return json({ error: 'Missing installation id' }, 400);
  try {
    const issuer = await pairExtensionIssuer({
      ownerOrgId: guard.value.owner_org_id,
      siteId: guard.value.site.id,
      installationId: params.installationId,
      actorId: guard.value.session.userId,
    });
    return json({ issuer });
  } catch (error) {
    if (error instanceof ExtensionRegistryError) return json({ error: error.message }, error.status);
    logError('request_error', error);
    return json({ error: 'Issuer pairing failed' }, 500);
  }
};
