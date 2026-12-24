import type { APIRoute } from 'astro';
import { paths, type ExtensionInstallation, type ExtensionScope } from '@typeroll/shared';
import { json } from '../../../../../lib/access';
import { apiError, isApiSiteOwner, requireApiKey, withApiIdentity } from '../../../../../lib/api-auth';
import { versionedExtensionInstallation } from '../../../../../lib/extensions/version-config';
import { maskExtensionConfig } from '../../../../../lib/extensions/config';
import { ExtensionRegistryError, installExtension } from '../../../../../lib/extensions/registry';
import { getStore } from '../../../../../lib/datastore';
import { resolveExtensionVersion } from '../../../../../lib/extensions/resolution';
import { readInstallationReview } from '../../../../../lib/extensions/installation-review';
import { apiSiteAuthority, granterCapabilities } from '../../../../../lib/site-authority';
import { logError } from '../../../../../lib/runtime/error-log';

function canAdmin(permission: string): boolean {
  return permission === 'admin';
}

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  if (!canAdmin(guard.value.permission)) return withApiIdentity(guard.value, json({ error: 'Admin permission required' }, 403));
  const installations = await getStore().listDocs<ExtensionInstallation>(
    paths.extensionInstallations(guard.value.orgId, guard.value.siteId),
  );
  const safe = await Promise.all(installations.map(async (installation) => {
    const resolution = await resolveExtensionVersion(installation);
    const version = resolution.version;
    installation = await versionedExtensionInstallation(installation, version?.manifest.config_schema, guard.value.versionId);
    return {
      ...installation,
      private_config: undefined,
      secret_config_enc: undefined,
      initial_version: resolution.initial_version,
      current_version: resolution.resolved_version,
      automatically_updated: resolution.automatically_updated,
      release_resolution: resolution.reason ?? 'resolved',
      pending_activation_version: resolution.pending_activation_version,
      pending_activation_manifest: resolution.pending_activation_manifest,
      config: maskExtensionConfig(version?.manifest.config_schema, installation),
      manifest: version?.manifest,
      version_status: version?.status ?? 'missing',
      ...await readInstallationReview(installation, version?.manifest),
    };
  }));
  return withApiIdentity(guard.value, json({ extensions: safe }));
};

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  if (!canAdmin(guard.value.permission)) return withApiIdentity(guard.value, json({ error: 'Admin permission required' }, 403));
  // Installing connects the Extension with a credential stored under the
  // owner: the owning organization only, as for connecting and rotating.
  if (!await isApiSiteOwner(guard.value)) return apiError('Only the owning organization can install Extensions', 403, guard.value);
  if (guard.value.versionId !== 'main') return withApiIdentity(guard.value, json({ error: 'Install Extensions on main.' }, 400));
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return withApiIdentity(guard.value, json({ error: 'Invalid JSON body' }, 400));
  // A site key is given one site, not the organization collection, and cannot grant an Extension more than it reaches.
  const siteKey = !guard.value.personalUserId && guard.value.tokenSiteId !== null;
  if (siteKey && Array.isArray(body.granted_scopes) && body.granted_scopes.some((scope) => String(scope).startsWith('collection:'))) {
    return apiError('A site API key cannot grant the organization collection scopes. Use an organization API key or install in the portal.', 403, guard.value, { code: 'collection_scope_not_grantable' });
  }
  try {
    const { warnings, ...installation } = await installExtension({
      developerOrgId: String(body.developer_org_id ?? guard.value.tokenOrgId),
      ownerOrgId: guard.value.orgId,
      siteId: guard.value.siteId,
      actorId: `api:${guard.value.keyPrefix}`,
      extensionId: String(body.extension_id ?? ''),
      version: String(body.version ?? ''),
      grantedScopes: Array.isArray(body.granted_scopes) ? body.granted_scopes.map(String) as ExtensionScope[] : [],
      config: body.config && typeof body.config === 'object' && !Array.isArray(body.config)
        ? body.config as Record<string, unknown>
        : {},
      // Scopes reaching forms or publishing need the installer to hold them (lib/extensions/scope-capabilities.ts).
      granterCapabilities: granterCapabilities(apiSiteAuthority(guard.value)),
    });
    return withApiIdentity(guard.value, json({ installation: { ...installation, private_config: undefined, secret_config_enc: undefined }, ...(warnings ? { warnings } : {}) }, 201));
  } catch (error) {
    if (error instanceof ExtensionRegistryError) return withApiIdentity(guard.value, json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...error.details }, error.status));
    logError('request_error', error);
    return withApiIdentity(guard.value, json({ error: 'Failed to install Extension' }, 500));
  }
};
