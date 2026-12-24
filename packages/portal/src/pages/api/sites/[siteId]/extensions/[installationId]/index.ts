import type { APIRoute } from 'astro';
import { paths, type ExtensionInstallation, type ExtensionScope } from '@typeroll/shared';
import { json, requirePermission, requireSiteAccess, resolveRequestedVersion, unknownVersionResponse } from '../../../../../../lib/access';
import { getStore } from '../../../../../../lib/datastore';
import { versionedExtensionInstallation } from '../../../../../../lib/extensions/version-config';
import { maskExtensionConfig } from '../../../../../../lib/extensions/config';
import { resolveExtensionVersion } from '../../../../../../lib/extensions/resolution';
import { readInstallationReview } from '../../../../../../lib/extensions/installation-review';
import { reconnectAfterGrant } from '../../../../../../lib/extensions/credential-provisioning';
import { granterCapabilities } from '../../../../../../lib/site-authority';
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
  return getStore().getDoc<ExtensionInstallation>(paths.extensionInstallation(ownerOrgId, siteId, installationId));
}

export const GET: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const admin = requirePermission(guard.value, 'admin');
  if (!admin.ok) return admin.response;
  const selected = await resolveRequestedVersion(guard.value.owner_org_id, guard.value.site.id,
    new URL(request.url).searchParams.get('version') ?? guard.value.versionId);
  if (!selected.ok) return unknownVersionResponse(selected.requested);
  let installation = await load(guard.value.owner_org_id, guard.value.site.id, params.installationId);
  if (!installation) return json({ error: 'Installation not found' }, 404);
  const resolution = await resolveExtensionVersion(installation);
  const version = resolution.version;
  installation = await versionedExtensionInstallation(installation, version?.manifest.config_schema, selected.versionId);
  return json({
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
    config: maskExtensionConfig(version?.manifest.config_schema, installation),
    manifest: version?.manifest,
    ...await readInstallationReview(installation, version?.manifest),
  });
};

export const PATCH: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const admin = requirePermission(guard.value, 'admin');
  if (!admin.ok) return admin.response;
  const selected = await resolveRequestedVersion(guard.value.owner_org_id, guard.value.site.id,
    new URL(request.url).searchParams.get('version') ?? guard.value.versionId);
  if (!selected.ok) return unknownVersionResponse(selected.requested);
  if (!params.installationId) return json({ error: 'Missing installationId' }, 400);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return json({ error: 'Invalid JSON body' }, 400);
  // A share may narrow or configure an installation, not widen it.
  if (!guard.value.is_owner && await installationChangeWidens({ ownerOrgId: guard.value.owner_org_id, siteId: guard.value.site.id, installationId: params.installationId, body })) {
    return json({ error: 'Only the owning organization can enable an Extension, change its release or grant it more permissions', code: 'owner_organization_required' }, 403);
  }
  // `reconnect: true` delivers a new credential after the change, as connecting does: the owning organization only.
  const reconnect = body.reconnect === true;
  if (reconnect && !guard.value.is_owner) return json({ error: 'Only the owning organization can connect Extensions', code: 'owner_organization_required' }, 403);
  try {
    if (selected.versionId !== 'main' && body.status !== undefined) throw new ExtensionRegistryError('Manage installation status on main.');
    if (selected.versionId !== 'main' && reconnect) throw new ExtensionRegistryError('Reconnect an Extension on main.');
    if (body.status === 'enabled' || body.status === 'disabled') {
      await setExtensionInstallationStatus({
        ownerOrgId: guard.value.owner_org_id,
        siteId: guard.value.site.id,
        installationId: params.installationId,
        actorId: guard.value.session.userId,
        status: body.status,
      });
    }
    const { warnings, ...installation } = await updateExtensionInstallation({
      siteVersionId: selected.versionId,
      ownerOrgId: guard.value.owner_org_id,
      siteId: guard.value.site.id,
      installationId: params.installationId,
      actorId: guard.value.session.userId,
      version: typeof body.version === 'string' ? body.version : undefined,
      grantedScopes: Array.isArray(body.granted_scopes) ? body.granted_scopes.map(String) as ExtensionScope[] : undefined,
      config: body.config && typeof body.config === 'object' && !Array.isArray(body.config)
        ? body.config as Record<string, unknown>
        : undefined,
      confirmFormTargets: body.confirm_form_targets === true,
      // Changing the scopes grants them again, as this person (lib/extensions/scope-capabilities.ts).
      granterCapabilities: granterCapabilities(guard.value),
    });
    // The change is saved; a delivery that fails is reported beside it, not instead of it.
    const credential_provisioning = reconnect ? await reconnectAfterGrant({
      ownerOrgId: guard.value.owner_org_id, siteId: guard.value.site.id, installationId: params.installationId, actorId: guard.value.session.userId,
    }) : undefined;
    return json({
      installation: { ...installation, private_config: undefined, secret_config_enc: undefined },
      ...(credential_provisioning ? { credential_provisioning } : {}),
      ...(warnings ? { warnings } : {}),
    });
  } catch (error) {
    if (error instanceof ExtensionRegistryError) return json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...error.details }, error.status);
    logError('request_error', error);
    return json({ error: 'Failed to update Extension installation' }, 500);
  }
};

export const DELETE: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const admin = requirePermission(guard.value, 'admin');
  if (!admin.ok) return admin.response;
  const selected = await resolveRequestedVersion(guard.value.owner_org_id, guard.value.site.id,
    new URL(request.url).searchParams.get('version') ?? guard.value.versionId);
  if (!selected.ok) return unknownVersionResponse(selected.requested);
  if (!params.installationId) return json({ error: 'Missing installationId' }, 400);
  if (selected.versionId !== 'main') return json({ error: 'Uninstall Extensions on main.' }, 400);
  try {
    await uninstallExtension({
      ownerOrgId: guard.value.owner_org_id,
      siteId: guard.value.site.id,
      installationId: params.installationId,
      actorId: guard.value.session.userId,
    });
    return json({ ok: true });
  } catch (error) {
    if (error instanceof ExtensionRegistryError) return json({ error: error.message }, error.status);
    logError('request_error', error);
    return json({ error: 'Failed to uninstall Extension' }, 500);
  }
};
