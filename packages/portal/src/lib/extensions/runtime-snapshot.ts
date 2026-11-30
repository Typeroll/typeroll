import {
  EXTENSION_HOST_PROTOCOL_VERSION,
  EXTENSION_RUNTIME_VERSION,
  paths,
  type ExtensionInstallation,
  type ExtensionRuntimeSnapshot,
  type Form,
  type PublicExtensionComponent,
} from '@typeroll/shared';
import { getStore } from '../datastore';
import { assertSiteAppAccess, OrganizationAccessError } from '../organization-access';
import { formEmbedInfo, POW_BITS } from '../forms-signing';
import { extensionBlockTypeId, provisionExtensionBlocks } from './provision';
import { resolveExtensionVersion } from './resolution';
import { buildExtensionConfig } from './config';
import { versionedExtensionInstallation } from './version-config';

function assetBase(extensionId: string, version: string, componentId: string): string {
  const safe = (value: string) => value.replace(/[^A-Za-z0-9_.-]+/g, '-');
  return `/_assets/extensions/${safe(extensionId)}/${safe(version)}/${safe(componentId)}`;
}

export async function buildExtensionRuntimeSnapshot(
  orgId: string,
  siteId: string,
  options: { reconcileBlocks?: boolean; strict?: boolean; versionId?: string } = {},
): Promise<ExtensionRuntimeSnapshot> {
  const store = getStore();
  const installations = await store.listDocs<ExtensionInstallation>(paths.extensionInstallations(orgId, siteId));
  let appsAllowed = true;
  if (installations.length) {
    try { await assertSiteAppAccess(orgId, siteId); }
    catch (error) { if (error instanceof OrganizationAccessError) appsAllowed = false; else throw error; }
  }
  const publicInstallations: ExtensionRuntimeSnapshot['installations'] = [];
  // A Core submit token is the public capability to post to a form. A form
  // bound to an app installation (`target`) receives its submissions at that
  // provider's endpoint, never through Core, so no manifest binding may obtain
  // a Core token for it — including one declared by a different Extension.
  const appBoundForms = new Map<string, boolean>();
  const isAppBoundForm = async (formId: string): Promise<boolean> => {
    if (!appBoundForms.has(formId)) {
      const form = await store.getDoc<Form>(`${paths.forms(orgId, siteId)}/${formId}`);
      appBoundForms.set(formId, Boolean(form?.target));
    }
    return appBoundForms.get(formId)!;
  };
  for (const installation of installations) {
    if (!appsAllowed) continue;
    if (installation.status !== 'enabled') continue;
    const version = (await resolveExtensionVersion(installation)).version;
    if (!version) {
      if (options.strict) throw new Error('An enabled Extension has no compatible published release');
      console.warn(`Skipping Extension ${installation.extension_id}: no compatible published release is available`);
      continue;
    }
    try {
      if (options.reconcileBlocks !== false) await provisionExtensionBlocks(orgId, siteId, installation, version.manifest, true);
    } catch {
      console.warn(`Could not reconcile editor blocks for Extension ${installation.extension_id}`);
    }
    const effective = await versionedExtensionInstallation(installation, version.manifest.config_schema, options.versionId);
    const config = buildExtensionConfig(version.manifest.config_schema, {}, effective);
    if (typeof config === 'string') throw new Error('An enabled Extension has invalid configuration for its published release');
    const handoffGranted = installation.granted_scopes.includes('page_handoff:read');
    const submittableForms = new Set<string>();
    if (installation.granted_scopes.includes('forms:submit')) {
      for (const component of version.manifest.frontend?.components ?? []) {
        for (const binding of component.form_bindings ?? []) {
          if (!await isAppBoundForm(binding.form_id)) submittableForms.add(binding.form_id);
        }
      }
    }
    const components: PublicExtensionComponent[] = (version.manifest.frontend?.components ?? []).map(({ page_handoff, ...component }) => {
      const base = assetBase(installation.extension_id, version.version, component.id);
      const resolvedFormBindings = Object.fromEntries(
        (component.form_bindings ?? []).filter((binding) => submittableForms.has(binding.form_id)).map((binding) => {
          const embed = formEmbedInfo(orgId, siteId, binding.form_id);
          return [binding.id, {
            ...binding,
            submit_url: embed.submit_url,
            submit_token: embed.submit_token,
            pow_bits: embed.submit_token ? POW_BITS : 0,
          }];
        }),
      );
      return {
        ...component,
        block_type_id: extensionBlockTypeId(installation.id, component.id),
        // The browser host only offers context.handoff to a component whose
        // declaration the site administrator approved with the scope.
        ...(page_handoff === true && handoffGranted ? { page_handoff: true } : {}),
        ...(Object.keys(resolvedFormBindings).length > 0
          ? { resolved_form_bindings: resolvedFormBindings }
          : {}),
        ...(component.render_mode === 'bundled_component'
          ? {
              local_script_url: `${base}/index.js`,
              ...(('style_url' in component.entry && component.entry.style_url) ? { local_style_url: `${base}/index.css` } : {}),
            }
          : {}),
      };
    });
    publicInstallations.push({
      installation_id: installation.id,
      extension_id: installation.extension_id,
      version: version.version,
      // Contract components import entry.module_url, the contract's stable address: no per-release paths.
      ...(version.manifest.contract !== undefined ? { contract: version.manifest.contract } : {}),
      public_config: config.public_config,
      ...(version.manifest.api
        ? {
            api: {
              base_url: version.manifest.api.base_url,
              routes: version.manifest.api.routes,
              authentication: version.manifest.api.authentication ?? 'signed_installation',
              ...((version.manifest.api.authentication ?? 'signed_installation') === 'signed_installation'
                ? { token_url: publicExtensionTokenUrl(orgId, siteId, installation.id) }
                : {}),
            },
          }
        : {}),
      components,
    });
  }
  return {
    runtime_version: EXTENSION_RUNTIME_VERSION,
    protocol_version: EXTENSION_HOST_PROTOCOL_VERSION,
    installations: publicInstallations,
  };
}

function publicExtensionTokenUrl(orgId: string, siteId: string, installationId: string): string {
  const issuer = (process.env.PORTAL_PUBLIC_URL ?? '').replace(/\/$/, '');
  if (!issuer) throw new Error('PORTAL_PUBLIC_URL is required for a signed Extension API');
  return `${issuer}/api/extensions/public-token/${encodeURIComponent(orgId)}/${encodeURIComponent(siteId)}/${encodeURIComponent(installationId)}`;
}
