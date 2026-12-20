import type { APIRoute } from 'astro';
import { contractClaim } from '../../../../../../../lib/extensions/contract-claim';
import { effectiveExtensionScopes, paths, type ExtensionInstallation } from '@typeroll/shared';
import { requireApiKey, apiError, apiResponse } from '../../../../../../../lib/api-auth';
import { getStore } from '../../../../../../../lib/datastore';
import { approvedNativeAdmin } from '../../../../../../../lib/extensions/native-admin';
import { resolveExtensionVersion } from '../../../../../../../lib/extensions/resolution';
import { adminProofBinding, extensionIssuer, signDelegatedExtensionToken } from '../../../../../../../lib/extensions/auth';
import { adminDestination, adminRequestBody, requestApprovedAdmin, type AdminRequest } from '../../../../../../../lib/extensions/admin-request';
import { logError } from '../../../../../../../lib/runtime/error-log';

/** The app's own admin API, with the same approved release and identity as the portal. */
export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission !== 'admin' || ctx.extensionIdentity) return apiError('Site administrator access is required', 403);
  if (!params.installationId) return apiError('Installation is required', 400);
  const installation = await getStore().getDoc<ExtensionInstallation>(paths.extensionInstallation(ctx.orgId, ctx.siteId, params.installationId));
  if (!installation || installation.status !== 'enabled') return apiError('App unavailable', 404);
  const version = (await resolveExtensionVersion(installation)).version;
  const input = await request.json().catch(() => null) as AdminRequest | null;
  const page = version?.manifest.admin?.pages.find(item => item.id === input?.page_id);
  if (!version || !page?.native || !await approvedNativeAdmin(installation, version)) return apiError('This app release is not approved for portal integration', 403);
  let url: URL;
  try { url = adminDestination(page.native.api_base_url, input!); }
  catch (error) { return apiError(error instanceof Error ? error.message : 'Invalid app request', 400); }
  // Serialize once: the proof covers exactly the bytes that are forwarded.
  const appRequest: AdminRequest = { ...input!, bodyJson: adminRequestBody(input!) };
  const signed = signDelegatedExtensionToken({ token_use: 'portal_admin', page_id: page.id, version: version.version,
    aud: installation.extension_id, sub: `api-key:${ctx.keyPrefix}`, org_id: ctx.orgId, site_id: ctx.siteId,
    developer_org_id: installation.developer_org_id, ...contractClaim(installation), installation_id: installation.id, permission: ctx.permission, scopes: effectiveExtensionScopes(installation.granted_scopes, ctx.permission),
    ...adminProofBinding(appRequest.method, url, appRequest.bodyJson) });
  try {
    const result = await requestApprovedAdmin(url, appRequest, signed.token, extensionIssuer());
    const response = apiResponse(ctx, result.data, result.status);
    response.headers.set('Cache-Control', 'private, no-store'); return response;
  } catch (error) { logError('request_error', error); return apiError('The approved app endpoint could not complete this request. Read its status before retrying a write.', 502); }
};
