// Bearer-authenticated extension installation management. This mirrors the
// portal's session-authenticated installation route so automation can update
// schema-defined installation config without a browser session.

import type { APIRoute } from 'astro';
import { paths, type ExtensionInstallation, type ExtensionScope } from '@typeroll/shared';
import { json } from '../../../../../../lib/access';
import { apiError, apiResponse, isApiSiteOwner, requireApiKey, withApiIdentity } from '../../../../../../lib/api-auth';
import { getStore } from '../../../../../../lib/datastore';
import { versionedExtensionInstallation } from '../../../../../../lib/extensions/version-config';
import { maskExtensionConfig } from '../../../../../../lib/extensions/config';
import { resolveExtensionVersion } from '../../../../../../lib/extensions/resolution';
import { readInstallationReview } from '../../../../../../lib/extensions/installation-review';
import { reconnectAfterGrant } from '../../../../../../lib/extensions/credential-provisioning';
import { apiSiteAuthority, granterCapabilities } from '../../../../../../lib/site-authority';
import {
  ExtensionRegistryError,
  setExtensionInstallationStatus,
  uninstallExtension,
  updateExtensionInstallation,
  installationChangeWidens,
} from '../../../../../../lib/extensions/registry';
import { logError } from '../../../../../../lib/runtime/error-log';

async function load(ownerOrgId: string, siteId: string, installationId: string | undefined) {
  if (!installationId) return null;
  return getStore().getDoc<ExtensionInstallation>(
    paths.extensionInstallation(ownerOrgId, siteId, installationId),
  );
}

async function safeInstallation(installation: ExtensionInstallation, siteVersionId = 'main') {
  const resolution = await resolveExtensionVersion(installation);
  installation = await versionedExtensionInstallation(installation, resolution.version?.manifest.config_schema, siteVersionId);
  return {
    installation: {
      ...installation,
      private_config: undefined,
      secret_config_enc: undefined,
      initial_version: resolution.initial_version,
      current_version: resolution.resolved_version,
      automatically_updated: resolution.automatically_updated,
      release_resolution: resolution.reason ?? 'resolved',
      pending_activation_version: resolution.pending_activation_version,
      pending_activation_manifest: resolution.pending_activation_manifest,
    },
    config: maskExtensionConfig(resolution.version?.manifest.config_schema, installation),
    manifest: resolution.version?.manifest,
    ...await readInstallationReview(installation, resolution.version?.manifest),
    // Extension public config and provisioned component definitions are
    // materialized into the static build snapshot. Keep publishing explicit,
    // but make the required follow-up machine-readable for API/MCP clients.
    affects_build: true,
    redeploy_required: true,
  };
}

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  if (guard.value.permission !== 'admin') return withApiIdentity(guard.value, json({ error: 'Admin permission required' }, 403));
  const installation = await load(guard.value.orgId, guard.value.siteId, params.installationId);
  if (!installation) return withApiIdentity(guard.value, json({ error: 'Installation not found' }, 404));
  return withApiIdentity(guard.value, json(await safeInstallation(installation, guard.value.versionId)));
};

export const PATCH: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  if (guard.value.permission !== 'admin') return withApiIdentity(guard.value, json({ error: 'Admin permission required' }, 403));
  if (!params.installationId) return withApiIdentity(guard.value, json({ error: 'Missing installationId' }, 400));
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return withApiIdentity(guard.value, json({ error: 'Invalid JSON body' }, 400));
  // A caller that is not the owning organization may narrow or configure an installation, not widen it.
  if (!await isApiSiteOwner(guard.value) && await installationChangeWidens({ ownerOrgId: guard.value.orgId, siteId: guard.value.siteId, installationId: params.installationId, body })) {
    return apiError('Only the owning organization can enable an Extension, change its release or grant it more permissions', 403, guard.value, { code: 'owner_organization_required' });
  }
  // `reconnect: true` delivers a new credential after the change, as POST …/connect does: the owning organization only.
  const reconnect = body.reconnect === true;
  if (reconnect && (guard.value.extensionIdentity || !await isApiSiteOwner(guard.value))) {
    return apiError('Only the owning organization can connect Extensions', 403, guard.value, { code: 'owner_organization_required' });
  }

  try {
    if (guard.value.versionId !== 'main' && body.status !== undefined) throw new ExtensionRegistryError('Manage installation status on main.');
    if (guard.value.versionId !== 'main' && reconnect) throw new ExtensionRegistryError('Reconnect an Extension on main.');
    if (body.status === 'enabled' || body.status === 'disabled') {
      await setExtensionInstallationStatus({
        ownerOrgId: guard.value.orgId,
        siteId: guard.value.siteId,
        installationId: params.installationId,
        actorId: `api:${guard.value.keyPrefix}`,
        status: body.status,
      });
    }
    const { warnings, ...installation } = await updateExtensionInstallation({
      siteVersionId: guard.value.versionId,
      ownerOrgId: guard.value.orgId,
      siteId: guard.value.siteId,
      installationId: params.installationId,
      actorId: `api:${guard.value.keyPrefix}`,
      version: typeof body.version === 'string' ? body.version : undefined,
      grantedScopes: Array.isArray(body.granted_scopes)
        ? body.granted_scopes.map(String) as ExtensionScope[]
        : undefined,
      config: body.config && typeof body.config === 'object' && !Array.isArray(body.config)
        ? body.config as Record<string, unknown>
        : undefined,
      confirmFormTargets: body.confirm_form_targets === true,
      // Changing the scopes grants them again, as this caller (lib/extensions/scope-capabilities.ts).
      granterCapabilities: granterCapabilities(apiSiteAuthority(guard.value)),
    });
    // The change is saved; a delivery that fails is reported beside it, not instead of it.
    const credential_provisioning = reconnect ? await reconnectAfterGrant({
      ownerOrgId: guard.value.orgId, siteId: guard.value.siteId, installationId: params.installationId, actorId: `api:${guard.value.keyPrefix}`,
    }) : undefined;
    // Read again: the delivery records its outcome on the installation.
    const saved = reconnect ? await load(guard.value.orgId, guard.value.siteId, params.installationId) ?? installation : installation;
    return withApiIdentity(guard.value, json({
      ...await safeInstallation(saved, guard.value.versionId),
      ...(credential_provisioning ? { credential_provisioning } : {}),
      ...(warnings ? { warnings } : {}),
    }));
  } catch (error) {
    if (error instanceof ExtensionRegistryError) return withApiIdentity(guard.value, json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...error.details }, error.status));
    logError('request_error', error);
    return withApiIdentity(guard.value, json({ error: 'Failed to update Extension installation' }, 500));
  }
};

// Uninstall: revokes the installation and its credentials and removes its
// provisioned block definitions. Page instances stay as unavailable
// placeholders, as in the portal. Publishing stays explicit.
export const DELETE: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  if (guard.value.permission !== 'admin' || guard.value.extensionIdentity) {
    return withApiIdentity(guard.value, json({ error: 'Admin permission required' }, 403));
  }
  if (!params.installationId) return withApiIdentity(guard.value, json({ error: 'Missing installationId' }, 400));
  if (guard.value.versionId !== 'main') return withApiIdentity(guard.value, json({ error: 'Uninstall Extensions on main.' }, 400));
  try {
    await uninstallExtension({
      ownerOrgId: guard.value.orgId,
      siteId: guard.value.siteId,
      installationId: params.installationId,
      actorId: `api:${guard.value.keyPrefix}`,
    });
    return apiResponse(guard.value, { ok: true, affects_build: true, redeploy_required: true });
  } catch (error) {
    if (error instanceof ExtensionRegistryError) return withApiIdentity(guard.value, json({ error: error.message }, error.status));
    logError('request_error', error);
    return withApiIdentity(guard.value, json({ error: 'Failed to uninstall Extension' }, 500));
  }
};
