import type { APIRoute } from 'astro';
import { contractClaim } from '../../../../../../lib/extensions/contract-claim';
import { effectiveExtensionScopes, paths, type ExtensionInstallation } from '@typeroll/shared';
import { json, requirePermission, requireSiteAccess } from '../../../../../../lib/access';
import { getStore } from '../../../../../../lib/datastore';
import { adminRequestTarget, signDelegatedExtensionToken, extensionIssuer, type AdminProofBinding } from '../../../../../../lib/extensions/auth';
import { approvedNativeAdmin } from '../../../../../../lib/extensions/native-admin';
import { appApiUrl } from '../../../../../../lib/extensions/native-admin-client';
import { resolveExtensionVersion } from '../../../../../../lib/extensions/resolution';

const APP_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * The single app request a proof is minted for. The browser names the path
 * relative to the approved API base; the claim is the path plus query the app
 * receives, resolved the same way the browser resolves its request URL.
 */
function requestBinding(value: unknown, apiBase: string): AdminProofBinding | null {
  if (!value || typeof value !== 'object') return null;
  const { method, path, body_sha256: bodySha256 } = value as Record<string, unknown>;
  if (typeof method !== 'string' || !APP_METHODS.has(method.toUpperCase()) || typeof path !== 'string' ||
    typeof bodySha256 !== 'string' || !/^[0-9a-f]{64}$/.test(bodySha256)) return null;
  try {
    return { method: method.toUpperCase(), path: adminRequestTarget(new URL(appApiUrl(apiBase, path))), body_sha256: bodySha256 };
  } catch { return null; }
}

export const POST: APIRoute = async ({ cookies, params, locals, request }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const body = await request.json().catch(() => null);
  if (typeof body?.page_id !== 'string' || !params.installationId) return json({ error: 'Page and installation are required' }, 400);
  const { owner_org_id: orgId, site, session, permission } = guard.value;
  const installation = await getStore().getDoc<ExtensionInstallation>(paths.extensionInstallation(orgId, site.id, params.installationId));
  if (!installation || installation.status !== 'enabled') return json({ error: 'App unavailable' }, 404);
  const version = (await resolveExtensionVersion(installation)).version;
  const page = version?.manifest.admin?.pages.find(p => p.id === body.page_id);
  if (!page?.native || !version || !await approvedNativeAdmin(installation, version)) return json({ error: 'This app release is not approved for portal integration' }, 403);
  const allowed = requirePermission(guard.value, page.minimum_permission);
  if (!allowed.ok) return allowed.response;
  // A proof covers exactly one app request. Without one, return only the app context.
  const binding = body.request === undefined ? undefined : requestBinding(body.request, page.native.api_base_url);
  if (binding === null) return json({ error: 'Supply the app request method, path and body SHA-256' }, 400);
  const signed = binding && signDelegatedExtensionToken({
    token_use: 'portal_admin', page_id: page.id, version: version.version,
    aud: installation.extension_id, sub: session.userId, org_id: orgId, site_id: site.id,
    developer_org_id: installation.developer_org_id, ...contractClaim(installation), installation_id: installation.id, permission, scopes: effectiveExtensionScopes(installation.granted_scopes, permission),
    ...binding,
  });
  const response = json({ ...(signed ? { token: signed.token, expires_at: signed.claims.exp * 1000 } : {}),
    issuer: extensionIssuer(), org_id: orgId, site_id: site.id, installation_id: installation.id,
    version: version.version, permission, native: page.native });
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
};
