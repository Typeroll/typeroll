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
import { adminPageSummary, openableAdminPages } from '../../../../../lib/extensions/admin-pages';
import { assertSiteAppAccess, OrganizationAccessError } from '../../../../../lib/organization-access';

function canAdmin(permission: string): boolean {
  return permission === 'admin';
}

// GET /api/v1/sites/{siteId}/extensions
//
// A Site administrator reads every installation whole: manifest, masked
// config, release resolution and review. Anyone else who reaches the Site's
// apps reads only what the portal's sidebar shows them: the enabled apps with
// at least one admin page their permission opens, each as { id, extension_id,
// name, developer: { name }, status, pages }. `pages` lists the pages the
// caller may open (lib/extensions/admin-pages.ts) on both shapes, so a client
// reads one field whatever the role. Configuration, scopes, credentials and
// install details never reach a caller below admin. Site members reach no
// apps (the site guard refuses them) and an installation credential reads the
// list only with admin authority, as before.
export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const installations = await getStore().listDocs<ExtensionInstallation>(
    paths.extensionInstallations(ctx.orgId, ctx.siteId),
  );
  if (!canAdmin(ctx.permission)) {
    if (ctx.extensionIdentity) return withApiIdentity(ctx, json({ error: 'Admin permission required' }, 403));
    // Opening a page asks this too (issueExtensionLaunchGrant): without app access nothing can be opened.
    const apps = await assertSiteAppAccess(ctx.orgId, ctx.siteId).then(() => true, error => {
      if (error instanceof OrganizationAccessError) return false;
      throw error;
    });
    const openable = apps ? await Promise.all(installations.map(async (installation) => {
      const manifest = installation.status === 'enabled' ? (await resolveExtensionVersion(installation)).version?.manifest : undefined;
      const pages = openableAdminPages(installation, manifest, ctx.permission);
      return manifest && pages.length ? [{
        id: installation.id, extension_id: installation.extension_id, name: manifest.name,
        developer: { name: manifest.developer.name }, status: installation.status, pages: pages.map(adminPageSummary),
      }] : [];
    })) : [];
    return withApiIdentity(ctx, json({ extensions: openable.flat() }));
  }
  const safe = await Promise.all(installations.map(async (installation) => {
    const resolution = await resolveExtensionVersion(installation);
    const version = resolution.version;
    const pages = openableAdminPages(installation, version?.manifest, ctx.permission).map(adminPageSummary);
    installation = await versionedExtensionInstallation(installation, version?.manifest.config_schema, ctx.versionId);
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
      pages,
      ...await readInstallationReview(installation, version?.manifest),
    };
  }));
  return withApiIdentity(ctx, json({ extensions: safe }));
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
