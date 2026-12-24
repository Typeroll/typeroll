import type { APIRoute } from 'astro';
import {
  paths,
  type ExtensionInstallation,
  type ExtensionScope,
  type TrustedExtensionIssuer,
} from '@typeroll/shared';
import { json, requireOwnerPermission, requirePermission, requireSiteAccess, resolveRequestedVersion, unknownVersionResponse } from '../../../../../lib/access';
import { getStore } from '../../../../../lib/datastore';
import { versionedExtensionInstallation } from '../../../../../lib/extensions/version-config';
import { maskExtensionConfig } from '../../../../../lib/extensions/config';
import { ExtensionRegistryError, installExtension } from '../../../../../lib/extensions/registry';
import { extensionBlockTypeId, provisionExtensionBlocks } from '../../../../../lib/extensions/provision';
import { extensionIssuer } from '../../../../../lib/extensions/auth';
import { trustedExtensionIssuerId } from '../../../../../lib/extensions/trust-pairing';
import { resolveExtensionVersion } from '../../../../../lib/extensions/resolution';
import { readInstallationReview } from '../../../../../lib/extensions/installation-review';
import { granterCapabilities } from '../../../../../lib/site-authority';
import { logError, logSkipped } from '../../../../../lib/runtime/error-log';

export const GET: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const admin = requirePermission(guard.value, 'admin');
  if (!admin.ok) return admin.response;
  const { owner_org_id, site } = guard.value;
  const selected = await resolveRequestedVersion(owner_org_id, site.id, new URL(request.url).searchParams.get('version') ?? guard.value.versionId);
  if (!selected.ok) return unknownVersionResponse(selected.requested);
  const installations = await getStore().listDocs<ExtensionInstallation>(paths.extensionInstallations(owner_org_id, site.id));
  const safe = await Promise.all(installations.map(async (installation) => {
    const resolution = await resolveExtensionVersion(installation);
    const version = resolution.version;
    installation = await versionedExtensionInstallation(installation, version?.manifest.config_schema, selected.versionId);
    if (version && installation.status === 'enabled') {
      try {
        await provisionExtensionBlocks(owner_org_id, site.id, installation, version.manifest, true);
      } catch (error) {
        logSkipped('api/sites/[siteId]/extensions/GET/provisionExtensionBlocks', error);
        // Installation diagnostics remain available even if derived editor
        // block definitions could not be reconciled during this request.
      }
    }
    let issuerTrust: Pick<TrustedExtensionIssuer, 'status' | 'paired_at'> | null = null;
    if (version?.manifest.auth?.pairing_url) {
      let issuer: string | null = null;
      try {
        issuer = extensionIssuer();
      } catch {
        // A partially configured self-hosted instance can still manage the
        // installation; the pairing action explains the missing issuer URL.
      }
      if (issuer) {
        const trusted = await getStore().getDoc<TrustedExtensionIssuer>(
          paths.trustedExtensionIssuer(
            installation.developer_org_id,
            installation.extension_id,
            trustedExtensionIssuerId(issuer),
          ),
        );
        if (trusted) issuerTrust = { status: trusted.status, paired_at: trusted.paired_at };
      }
    }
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
      components: (version?.manifest.frontend?.components ?? []).map((component) => ({
        id: component.id,
        label: component.label,
        block_type_id: extensionBlockTypeId(installation.id, component.id),
      })),
      issuer_trust: issuerTrust,
      version_status: version?.status ?? 'missing',
      ...await readInstallationReview(installation, version?.manifest),
    };
  }));
  // Granting a permission, enabling and connecting are for the owning organization; a share may narrow.
  return json({ extensions: safe, is_owner: guard.value.is_owner });
};

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  // Installing connects the Extension with a credential stored under the
  // owner: the owning organization only, as for connecting and rotating.
  const admin = requireOwnerPermission(guard.value, 'admin', 'Only the owning organization can install Extensions');
  if (!admin.ok) return admin.response;
  if (guard.value.versionId !== 'main') return json({ error: 'Install Extensions on main.' }, 400);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return json({ error: 'Invalid JSON body' }, 400);
  try {
    const { warnings, ...installation } = await installExtension({
      developerOrgId: String(body.developer_org_id ?? guard.value.owner_org_id),
      ownerOrgId: guard.value.owner_org_id,
      siteId: guard.value.site.id,
      actorId: guard.value.session.userId,
      extensionId: String(body.extension_id ?? ''),
      version: String(body.version ?? ''),
      grantedScopes: Array.isArray(body.granted_scopes) ? body.granted_scopes.map(String) as ExtensionScope[] : [],
      config: body.config && typeof body.config === 'object' && !Array.isArray(body.config)
        ? body.config as Record<string, unknown>
        : {},
      // Scopes reaching forms or publishing need the installer to hold them (lib/extensions/scope-capabilities.ts).
      granterCapabilities: granterCapabilities(guard.value),
    });
    return json({ installation: { ...installation, private_config: undefined, secret_config_enc: undefined }, ...(warnings ? { warnings } : {}) }, 201);
  } catch (error) {
    if (error instanceof ExtensionRegistryError) return json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...error.details }, error.status);
    logError('request_error', error);
    return json({ error: 'Failed to install Extension' }, 500);
  }
};
