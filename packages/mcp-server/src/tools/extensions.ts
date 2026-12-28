import { z } from 'zod';
import { ok, withErrorBoundary, versionParam, type ToolDef } from './helpers.js';

export const extensionTools: ToolDef[] = [
  {
    name: 'call_extension_admin',
    description: 'Call an enabled app’s approved admin API using the current site administrator identity. Read that installed app’s guide first for supported paths and effects. GET reads; POST can change app settings. No deployment is queued by Core. Ordinary admin credentials only; installation credentials cannot delegate. Tokens stay server-side.',
    inputSchema: {
      installation_id: z.string().min(1), page_id: z.string().min(1),
      path: z.string().describe('Operation below the approved native API base, from the installed app guide. Starts with a slash, for example /admin/jobs.'),
      method: z.enum(['GET', 'POST']), query: z.record(z.string(), z.string()).optional(), body: z.record(z.string(), z.unknown()).optional(),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { installation_id, ...operation } = args;
      return ok(await client.post(siteId, `extensions/${encodeURIComponent(installation_id)}/admin-request`, operation));
    }),
  },
  {
    name: 'list_extension_installations',
    description:
      'List the site\'s installed Extensions, including installation ids, manifests, config schemas, and masked current config. Each entry also has requested_permissions (every permission the current release asks for, with description, the app\'s reason, optional, sensitive and granted) and connection (connected, reconnect_needed, failed, not_connected, or manual for an app without auth.provisioning_url). Read this before updating installation config. That whole answer needs admin permission. Below admin the answer is reduced to what the portal\'s sidebar shows: the enabled apps with a page you may open, each as { id, extension_id, name, developer: { name }, status, pages }. `pages` [{ id, label, icon?, minimum_permission, native }] lists the admin pages you may open with launch_extension_admin_page, on both answers. A site member gets 403.',
    inputSchema: { version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      return ok(await client.get(siteId, 'extensions', { version: args.version }));
    }),
  },
  {
    name: 'read_extension_installation',
    description:
      'Read one Extension installation, its manifest config schema, and its masked current config, with requested_permissions (granted or not, optional, sensitive) and connection as in list_extension_installations. Secret values are never returned. Admin permission required.',
    inputSchema: {
      version: versionParam,
      installation_id: z.string().min(1).describe('Installation id returned by list_extension_installations.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      return ok(await client.get(siteId, `extensions/${encodeURIComponent(args.installation_id)}`, { version: args.version }));
    }),
  },
  {
    name: 'activate_extension_release',
    description: 'Explicitly activate a pending migration release for this site only. First read_extension_installation and review pending_activation_manifest, configuration and app migration instructions. Changes the app API\'s runtime selection immediately, but published pages keep calling the version they were built with until the next publication activates: run trigger_deploy with dry_run: true first, then publish soon after, since the live site can break in between. Never queues publication itself. Refused with 409 form_targets_undeclared and affected_forms when a form posts to an endpoint the new release does not declare (its publication would fail); install a release that declares it, change the form target, or repeat with confirm_form_targets: true. Existing permissions remain unless granted_scopes is explicitly supplied; to change permissions without changing the release use set_extension_permissions. Admin permission required.',
    inputSchema: {
      installation_id: z.string().min(1),
      version: z.string().min(1).describe('Pending published release to activate.'),
      config: z.record(z.string(), z.unknown()).optional(),
      granted_scopes: z.array(z.string()).optional(),
      confirm_form_targets: z.boolean().optional().describe('Activate although the forms listed in affected_forms post to endpoints this release does not declare.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { installation_id, ...patch } = args;
      return ok(await client.patch(siteId, `extensions/${encodeURIComponent(installation_id)}`, patch));
    }),
  },
  {
    name: 'set_extension_permissions',
    description: 'Change which of the requested permissions an installed Extension holds, for example to approve an optional permission a newer release added, or to revoke one. First read_extension_installation: requested_permissions lists each scope with its description, the app\'s reason, whether it is optional and sensitive, and whether it is granted. Pass the full granted_scopes list (what it has plus what the user approved; leaving a scope out revokes it); every scope must be requested by the current release. Get the user\'s approval for each added scope. With an app that declares auth.provisioning_url, a new credential that carries the grant is delivered to the provider in the same call and reported as credential_provisioning { status: "connected" | "failed" | "not_required", code?, detail? }: on "failed" the grant is saved but the app cannot use an added scope until connect_extension succeeds. Revoking takes effect at once. Does not deploy. Adding a scope or reconnecting needs the owning organization\'s admin permission; pass reconnect: false to only narrow the grant from a share.',
    inputSchema: {
      installation_id: z.string().min(1),
      granted_scopes: z.array(z.string()).describe('The complete list of scopes the installation should hold afterwards.'),
      reconnect: z.boolean().optional().describe('Deliver a new credential to the provider after saving. Defaults to true.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      return ok(await client.patch(siteId, `extensions/${encodeURIComponent(args.installation_id)}`, { granted_scopes: args.granted_scopes, reconnect: args.reconnect !== false }));
    }),
  },
  {
    name: 'update_extension_installation_config',
    description:
      'Update schema-defined config for an installed Extension. Call read_extension_installation first and send only keys declared by manifest.config_schema: a key no release declares is refused with 400 extension_config_unknown_key and nothing is saved; a key only a newer release declares is not saved and is reported in warnings (settings_not_in_installed_release). Omitted fields preserve their current values, including masked secrets. This can update public content such as consent text, policy-link text, and policy URLs. Public fields are versioned; private configuration and credentials can only change on main. A deploy of the selected version is queued by default (main: production, other versions: staging); pass deploy:false only when batching changes and deploy later. Admin permission required.',
    inputSchema: {
      version: versionParam,
      installation_id: z.string().min(1).describe('Installation id returned by list_extension_installations.'),
      config: z.record(z.string(), z.unknown()).describe('Config keys and values declared by the installation manifest config schema.'),
      deploy: z.boolean().optional().describe('Queue a deploy of the selected site version after saving. Defaults to true.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const updated = await client.patch<Record<string, unknown>>(
        siteId,
        `extensions/${encodeURIComponent(args.installation_id)}`,
        { config: args.config },
        { version: args.version },
      );
      if (args.deploy === false) return ok(updated);
      try {
        const deploy = await client.post<Record<string, unknown>>(
          siteId,
          'deploy',
          { environment: args.version && args.version !== 'main' ? 'staging' : 'production', ...(args.version ? { version: args.version } : {}) },
        );
        return ok({ ...updated, deploy });
      } catch (error) {
        throw new Error(
          `Extension configuration was saved, but the deploy could not be queued: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }),
  },
  {
    name: 'install_extension',
    description:
      'Install an Extension release on this site, as the portal\'s install action does. Pass the Extension id and a published release (developer organizations may also install their own draft or review releases on their own sites). granted_scopes must be a subset of the manifest\'s requested permissions — grant only what the user approved. A permission the manifest marks optional is never granted on install: one that is passed is left out and named in warnings (optional_scopes_not_granted); approve it afterwards with set_extension_permissions. config must satisfy manifest.config_schema, and a key it does not declare is refused with 400 extension_config_unknown_key; secret values are encrypted and never returned. Does not deploy: trigger_deploy afterwards to publish provisioned components. When the manifest declares auth.provisioning_url, Typeroll also connects the installation to its provider and reports `credential_provisioning` { status: "connected" | "failed", error? }; on failure, fix the cause and call connect_extension. Admin permission required.',
    inputSchema: {
      extension_id: z.string().min(1),
      version: z.string().min(1).describe('Release of the Extension to install, for example 1.2.0 (see read_developer_extension or the catalog). Not the site version such as main.'),
      granted_scopes: z.array(z.string()).optional().describe('Approved scopes; defaults to none.'),
      config: z.record(z.string(), z.unknown()).optional(),
      developer_org_id: z.string().optional().describe('Organization that publishes the Extension. Defaults to the key\'s own organization.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      return ok(await client.post(siteId, 'extensions', args));
    }),
  },
  {
    name: 'set_extension_installation_status',
    description:
      'Enable or disable an installed Extension on this site. Disabling removes its components from the public snapshot and editor until re-enabled; page instances are kept. Changes apply immediately to previews; deploy to publish. Admin permission required.',
    inputSchema: {
      installation_id: z.string().min(1),
      status: z.enum(['enabled', 'disabled']),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      return ok(await client.patch(siteId, `extensions/${encodeURIComponent(args.installation_id)}`, { status: args.status }));
    }),
  },
  {
    name: 'uninstall_extension',
    description:
      'Uninstall an Extension from this site: revokes the installation and all its server credentials and removes its block definitions. Existing page blocks remain as unavailable placeholders. Not reversible except by installing again (a new installation id). Get explicit user approval. Admin permission required.',
    inputSchema: { installation_id: z.string().min(1) },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      return ok(await client.del(siteId, `extensions/${encodeURIComponent(args.installation_id)}`));
    }),
  },
  {
    name: 'pair_extension_issuer',
    description:
      'Pair this Typeroll instance\'s token issuer with the Extension provider (manifest auth.pairing_url), the portal\'s "secure connection" action. Contacts the provider. Returns the trusted issuer record. Admin permission required.',
    inputSchema: { installation_id: z.string().min(1) },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      return ok(await client.post(siteId, `extensions/${encodeURIComponent(args.installation_id)}/pair`));
    }),
  },
  {
    name: 'connect_extension',
    description:
      'Connect an installed Extension to its provider (manifest auth.provisioning_url): Typeroll issues a new installation credential and delivers it to the provider directly, so no secret passes through this conversation. install_extension already does this and reports it as `credential_provisioning`; call this to reconnect, e.g. when that failed, when read_extension_installation shows connection.status failed, not_connected or reconnect_needed, or after the granted scopes changed. Previous credentials stay valid for five minutes once the provider confirms. Returns { status: "connected", credential_prefix }; a refused delivery answers 502 with code credential_provisioning_failed and provisioning { code, http_status?, detail }. Owner-organization admin permission required.',
    inputSchema: { installation_id: z.string().min(1) },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      return ok(await client.post(siteId, `extensions/${encodeURIComponent(args.installation_id)}/connect`));
    }),
  },
  {
    name: 'read_extension_diagnostics',
    description:
      'Read an installation\'s diagnostics: status, health, release resolution, credential metadata (no secrets), the latest audit events and lifecycle event deliveries, and declared URL context inputs. Admin permission required.',
    inputSchema: { installation_id: z.string().min(1) },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      return ok(await client.get(siteId, `extensions/${encodeURIComponent(args.installation_id)}/diagnostics`));
    }),
  },
  {
    name: 'list_extension_variants',
    description:
      'List the variants of an installed app contract component (render_mode contract_component) as { variants: [{ id, label }], source }. The app defines them and their settings; a block instance stores only the variant id in its `variant` field (default `standard`) and changing a variant in the app is live on every page that uses it. Without a declared variants call the list is [{ id: "standard" }]. Fails with 502 when the app does not answer. Read permission is enough.',
    inputSchema: {
      installation_id: z.string().min(1),
      component_id: z.string().min(1).describe('Component id from the installation manifest (frontend.components[].id).'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      return ok(await client.get(siteId, `extensions/${encodeURIComponent(args.installation_id)}/variants`, { component_id: args.component_id }));
    }),
  },
  {
    name: 'launch_extension_admin_page',
    description:
      'Issue a single-use, short-lived launch grant for one of the Extension\'s admin pages (manifest admin.pages), as opening the page in the portal does. Returns { launch_url, method, form, expires_at }: a browser tool must POST the `form` fields to launch_url before expires_at. The provider sees the caller as api-key:{prefix}. Treat the code as a credential. For approved native pages prefer call_extension_admin. The page\'s minimum_permission applies, as in the portal: a page that asks for read opens for someone who only reads the Site, one that asks for write for an editor. list_extension_installations names the pages you may open (`pages`).',
    inputSchema: {
      installation_id: z.string().min(1),
      page_id: z.string().min(1).describe('Admin page id from the installation manifest.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      return ok(await client.post(siteId, `extensions/${encodeURIComponent(args.installation_id)}/launch`, { page_id: args.page_id }));
    }),
  },
];

const ext = (id: string) => `extensions/${encodeURIComponent(id)}`;

/** Extension developer tools — the `typeroll extension` CLI's API. They act on
 *  the key's own organization, not on a site, and need an
 *  organization-scoped key (a site key gets 403). */
export const developerExtensionTools: ToolDef[] = [
  {
    name: 'list_developer_extensions', noSite: true,
    description: 'List Extensions registered by your organization (developer side). Requires an organization API key.',
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.developer('GET', 'extensions'))),
  },
  {
    name: 'read_developer_extension', noSite: true,
    description: 'Read one of your organization\'s Extensions with all saved releases and their status (draft, review, published, deprecated, revoked). extension.developer_org_id is the value of the developer_org_id claim in every token Typeroll issues for its installations: provider backends must require it in addition to aud. id_reservation is reserved, unreserved (a registration that predates reservations; any update claims it) or held_by_other (another developer organization holds this id). Requires an organization API key.',
    inputSchema: { extension_id: z.string().min(1) },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.developer('GET', ext(args.extension_id)))),
  },
  {
    name: 'update_developer_extension', noSite: true,
    description: 'Update an Extension\'s name, status (active/suspended), distribution (only while every release is a draft), trusted origins or private allow-lists. Each list replaces the saved one: allowed_org_ids allows every Site of those Organizations; allowed_site_ids entries are "<organization-id>/<site-id>" for a Site of another Organization, while a bare site id only matches a Site of your own developer Organization. Requires an organization API key.',
    inputSchema: {
      extension_id: z.string().min(1),
      name: z.string().optional(),
      status: z.enum(['active', 'suspended']).optional(),
      distribution: z.enum(['private', 'unlisted', 'public']).optional(),
      trusted_origins: z.array(z.string()).optional(),
      allowed_org_ids: z.array(z.string()).optional().describe('Organization ids whose every Site may install this private Extension. Replaces the saved list.'),
      allowed_site_ids: z.array(z.string().max(257)).max(500).optional().describe('Sites that may install this private Extension, replacing the saved list: "<organization-id>/<site-id>" for another Organization\'s Site, or a bare site id for a Site of your own developer Organization.'),
    },
    handler: withErrorBoundary(async (args, { client }) => {
      const { extension_id, ...patch } = args;
      return ok(await client.developer('PATCH', ext(extension_id), patch));
    }),
  },
  {
    name: 'save_extension_version', noSite: true,
    description: 'Save (create or replace) a draft release from a full Extension manifest. Published releases are immutable; bump manifest.version instead. Validate locally with `typeroll extension validate` first. Requires an organization API key.',
    inputSchema: {
      extension_id: z.string().min(1),
      manifest: z.record(z.string(), z.unknown()).describe('Complete manifest; its id must equal extension_id.'),
    },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.developer('POST', `${ext(args.extension_id)}/versions`, { manifest: args.manifest }))),
  },
  {
    name: 'publish_extension_version', noSite: true,
    description: 'Publish a saved release after verifying its asset digests. Private releases become installable for allowed organizations and sites; public releases enter review before catalog discovery. Installations follow compatible published releases automatically, so get user approval. Requires an organization API key.',
    inputSchema: { extension_id: z.string().min(1), version: z.string().min(1) },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.developer('POST', `${ext(args.extension_id)}/versions/${encodeURIComponent(args.version)}/publish`))),
  },
  {
    name: 'set_extension_version_lifecycle', noSite: true,
    description: 'Deprecate or revoke a release. Revoking stops installations from resolving to it. Requires an organization API key.',
    inputSchema: {
      extension_id: z.string().min(1),
      version: z.string().min(1),
      status: z.enum(['deprecated', 'revoked']),
      reason: z.string().optional(),
    },
    handler: withErrorBoundary(async (args, { client }) => {
      const { extension_id, version, ...body } = args;
      return ok(await client.developer('PATCH', `${ext(extension_id)}/versions/${encodeURIComponent(version)}`, body));
    }),
  },
  {
    name: 'list_developer_extension_installations', noSite: true,
    description: 'List operational metadata (status, versions, health; never config) for your Extension\'s installations on one customer site. Requires an organization API key and the customer\'s organization and site ids.',
    inputSchema: { extension_id: z.string().min(1), owner_org_id: z.string().min(1), site_id: z.string().min(1) },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.developer('GET', `${ext(args.extension_id)}/installations`, undefined, {
      owner_org_id: args.owner_org_id, site_id: args.site_id,
    }))),
  },
];
