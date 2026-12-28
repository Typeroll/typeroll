// Access tools — API keys, cross-organization site sharing, organization
// invites and the Organization's own AI key for the portal assistant. Each
// wraps the authenticated public API with the same permission checks as the
// portal: a key never mints a key or a grant that reaches further than it
// does.

import { z } from 'zod';
import { ok, withErrorBoundary, type ToolDef } from './helpers.js';

const keyId = z.string().regex(/^[a-f0-9]{12}$/).describe('Key id (the 12-hex prefix) from list_api_keys / list_organization_api_keys.');
const inviteId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/).describe('Invite id from create_organization_invite or list_organization_invites.');
const memberId = z.string().regex(/^[A-Za-z0-9._:@-]{1,128}$/).describe('Member id from list_organization_members.');
const siteRole = z.enum(['viewer', 'editor', 'builder']);
const siteCapabilities = z.array(z.enum(['publish', 'dns', 'forms'])).max(3).describe('Extra authority on the Site: publish, dns (DNS records), forms (see and manage form submissions).');
const contentTypes = z.array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)).min(1).max(50);
const siteInviteId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/).describe('Invite id from list_site_members.');
const siteMemberId = z.string().regex(/^[A-Za-z0-9._:@-]{1,128}$/).describe('user_id from list_site_members.');
const SITE_ROLES =
  'Site roles: viewer (reads), editor (edits content), builder (content and the Site\'s design). Capabilities add publish, dns and forms. A site member never sees the organization, its other sites, members, billing, keys or settings.';
const ROLES =
  'Roles: owner (everything, including the organization itself), admin (members, publishing, domains, keys and design on every site), builder (structure, design, templates and the organization collection on every site; no members, billing or publishing connections) and editor (pages and content).';

const accessGroupId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/).describe('Access group id from list_access_groups or get_site_access_group (targets).');
const ACCESS_GROUPS =
  'Access groups come from an external access provider: a Site belongs to one group of its Organization, and the group decides who reaches the Site. The provider may call the level something else, such as a workspace: label { singular, plural } is that word, in lower case ("access group" without one). Use it when you talk to the user; fields and tools keep saying access_group. Without a provider (managed_by "core") there is only the default group (id null) and nothing to choose.';

export const accessTools: ToolDef[] = [
  {
    name: 'list_access_groups',
    noSite: true,
    description: 'List the access groups of the Organization you may create Sites in and move Sites between: { managed_by: "core" | "provider", label: { singular, plural }, groups: [{ id, name, default, internal, can_create_sites, can_move_sites }] }, the default first. ' + ACCESS_GROUPS + ' An Organization API key sees only the default group (it carries no person to ask). Requires an organization API key, or a personal connection of an owner, an administrator or another member who may create a Site in the Organization (403 site_create_not_allowed otherwise), like create_site. Pass a group with can_create_sites as access_group to create_site.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('organization/access-groups'))),
  },
  {
    name: 'get_site_access_group',
    description: 'Read which access group this Site is in and where you may move it: { managed_by, label, access_group: { id (null: the default group), name, default }, can_move, targets: [{ id, name, default, internal, can_create_sites, can_move_sites }], moves: [{ from_group, to_group, actor, via, reason, at }] } (the latest moves; read_site_member_audit has all). ' + ACCESS_GROUPS + ' The Organization that owns the Site only; shares and site members get 403 owner_organization_required.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'access-group'))),
  },
  {
    name: 'move_site_access_group',
    description: 'Move this Site to another access group of its Organization (access_group null: the default group), as in Site settings › Access & AI › Access group. The people of the new group reach the Site and those who reached it only through the old group lose it on their next request; stored site members, shares, invitations and API keys stay as they are (a Site API key keeps the capabilities it was created with), and the published site does not change. Needs admin on the Site and, with a provider, administrator rights (or the Organization role owner or admin) in both the current and the new group, asked from the provider again at the time of the move. Organization and Site API keys get 403 access_group_requires_person. Refusals: 403 access_group_move_not_allowed (details.group "current" or "target"), 404 access_group_unknown, 409 access_group_changed (moved meanwhile: read again), 503 access_provider_unavailable (nothing moved; retry). Answers { moved, from_group, to_group, access_group, audit_id }; moving to the group it is in answers moved false. Recorded in the Site\'s access history (read_site_member_audit, action access_group_moved). Confirm the group with the user first.',
    inputSchema: {
      access_group: accessGroupId.nullable().describe('The group to move the Site to (a target from get_site_access_group), or null for the Organization\'s default group.'),
      reason: z.string().max(500).optional().describe('Why the Site moves; kept in the access history.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'access-group', args))),
  },
  {
    name: 'list_api_keys',
    description: 'List this Site\'s site-scoped API keys: id (prefix), name, created_at/created_by, last_used_at/last_used_ip and revoked_at. Never returns secrets or hashes. Requires admin on the Site, as in Site settings → API keys. create_url is the portal page where the user creates a new key; its secret is shown only there. A caller that reaches the Site through a share gets the list without created_by and last_used_ip.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'api-keys'))),
  },
  {
    name: 'revoke_api_key',
    description: 'Revoke one of this Site\'s API keys (admin permission on the Site). It stops authenticating immediately and stays listed as revoked for audit. Revoking the key this connection uses ends the connection. A caller that reaches the Site through a share cannot revoke keys the owning organization created (403). Organization keys are revoked with revoke_organization_api_key.',
    inputSchema: { key_id: keyId },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.del(siteId, `api-keys/${encodeURIComponent(args.key_id)}`))),
  },
  {
    name: 'list_site_shares',
    description: 'List the organizations this Site is shared with, including revoked shares for audit: id, shared_with_org_id, permission (read | write | admin), label, created_at, revoked_at. Admin permission on the Site, as in the portal.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'shares'))),
  },
  {
    name: 'share_site',
    description: 'Share this Site with another Organization, identified by org_id or org_slug (admin permission on the Site). permission is read, write (default) or admin; a share never exceeds admin, which the caller already holds. One active share per Organization: change it with update_site_share. Confirm the recipient with the user first — it gives every member of that Organization access.',
    inputSchema: {
      org_id: z.string().optional().describe('Recipient Organization id.'),
      org_slug: z.string().optional().describe('Recipient Organization slug, if the id is not known.'),
      permission: z.enum(['read', 'write', 'admin']).optional(),
      label: z.string().max(200).optional().describe('Optional note shown in the sharing list.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'shares', args))),
  },
  {
    name: 'update_site_share',
    description: 'Change the permission (read | write | admin) and/or label of an active share of this Site (admin permission on the Site). Takes effect on the recipient\'s next request.',
    inputSchema: {
      share_id: z.string().describe('Share id from list_site_shares.'),
      permission: z.enum(['read', 'write', 'admin']).optional(),
      label: z.string().max(200).optional(),
    },
    handler: withErrorBoundary(async ({ share_id, ...patch }, { client, siteId }) => ok(await client.patch(siteId, `shares/${encodeURIComponent(share_id)}`, patch))),
  },
  {
    name: 'revoke_site_share',
    description: 'Revoke a share of this Site (admin permission on the Site). The recipient Organization and its keys lose access immediately; the record stays listed as revoked.',
    inputSchema: { share_id: z.string().describe('Share id from list_site_shares.') },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.del(siteId, `shares/${encodeURIComponent(args.share_id)}`))),
  },
  {
    name: 'list_site_members',
    description: 'List the people who have access to this Site only (site members, not members of its organization) and the Site\'s invites: members [{ user_id, email, display_name, role, capabilities, content_types (null: all content), added_at, added_by, updated_at }] and invites [{ id, email, role, capabilities, content_types, state (active | used | expired | revoked), created_by, created_at, expires_at }]. Owners and administrators of the organization that owns the Site, or its organization API key, as in Site settings → People. ' + SITE_ROLES,
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'members'))),
  },
  {
    name: 'invite_site_member',
    description: 'Invite a person by email to this one Site, without making them a member of the organization. They get an email from Typeroll with a link (used once, bound to the address, valid ttl_days 1–30, default 7), sign in or create an account and see only this Site. Returns invite_url too. Owners and administrators of the owning organization only. Confirm the email address, role and capabilities with the user first; never invite anyone the user did not name. ' + SITE_ROLES,
    inputSchema: {
      email: z.string().email().max(320),
      role: siteRole.optional().describe('Default editor.'),
      capabilities: siteCapabilities.optional(),
      content_types: contentTypes.nullable().optional().describe('With role editor: the only content types they may change, e.g. ["news"] (ids from list_content_types; "page" is ordinary pages). They read the rest. Absent or null: all content.'),
      ttl_days: z.number().int().min(1).max(30).optional(),
      send_email: z.boolean().optional().describe('Default true. False only returns the link.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'members/invites', args))),
  },
  {
    name: 'resend_site_member_invite',
    description: 'Email an active invite to this Site again (same link). Owners and administrators of the owning organization.',
    inputSchema: { invite_id: siteInviteId },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, `members/invites/${encodeURIComponent(args.invite_id)}/resend`, {}))),
  },
  {
    name: 'revoke_site_member_invite',
    description: 'Revoke an active invite to this Site; its link stops working at once. Owners and administrators of the owning organization.',
    inputSchema: { invite_id: siteInviteId },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.del(siteId, `members/invites/${encodeURIComponent(args.invite_id)}`))),
  },
  {
    name: 'update_site_member',
    description: 'Change a site member\'s role, capabilities and/or the content types they may change on this Site. capabilities and content_types replace the whole list. Takes effect on their next request. Owners and administrators of the owning organization. ' + SITE_ROLES,
    inputSchema: { user_id: siteMemberId, role: siteRole.optional(), capabilities: siteCapabilities.optional(),
      content_types: contentTypes.nullable().optional().describe('With role editor: the only content types they may change. null: all content (also needed when a limited editor gets another role).') },
    handler: withErrorBoundary(async ({ user_id, ...patch }, { client, siteId }) => ok(await client.patch(siteId, `members/${encodeURIComponent(user_id)}`, patch))),
  },
  {
    name: 'remove_site_member',
    description: 'Remove a site member from this Site; their access ends at once, in the portal, the API and MCP. Owners and administrators of the owning organization; a site member may remove themselves (leave).',
    inputSchema: { user_id: siteMemberId },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.del(siteId, `members/${encodeURIComponent(args.user_id)}`))),
  },
  {
    name: 'list_site_content_access',
    description: 'List the people who may change only some content types on this Site (for example only news) and the content types there are to choose from: { managed_by: "core" | "provider", content_types: [{ id, label }], people: [{ user_id, name, content_types }] }. An empty content_types list means that none is chosen yet, so the person only reads. Works also while members are managed outside Typeroll. A personal connection of an owner or administrator of the owning organization; with built-in access also its organization API key.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'content-access'))),
  },
  {
    name: 'set_site_content_access',
    description: 'Choose the only content types a limited person may change on this Site, replacing the earlier choice. They can create, change and delete pages of those types and upload images, and read the rest; with the publish capability they publish while nothing else has changed. Takes effect on their next request. With access managed outside Typeroll the person must already have a role limited to chosen content there (409 not_content_limited). Same callers as list_site_content_access. Confirm the person and the types with the user first.',
    inputSchema: { user_id: siteMemberId.describe('user_id from list_site_content_access.'), content_types: contentTypes.describe('Content type ids from list_site_content_access, e.g. ["news"].') },
    handler: withErrorBoundary(async ({ user_id, ...body }, { client, siteId }) => ok(await client.put(siteId, `content-access/${encodeURIComponent(user_id)}`, body))),
  },
  {
    name: 'read_site_member_audit',
    description: 'Who invited, changed and removed whom on this Site, and its moves between access groups (action access_group_moved with from_group and to_group), newest first (kept two years). Owners and administrators of the owning organization.',
    inputSchema: { limit: z.number().int().min(1).max(500).optional() },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `members/audit${args.limit ? `?limit=${args.limit}` : ''}`))),
  },
  {
    name: 'list_organization_site_members',
    noSite: true,
    description: 'Everyone who has access to one of the Organization\'s sites as a site member, grouped by person with their sites, roles and capabilities, and the active site invites. Owners and administrators (or an organization API key). Organization members are listed by list_organization_members.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('organization/site-members'))),
  },
  {
    name: 'list_organization_api_keys',
    noSite: true,
    description: 'List the Organization\'s organization-scoped API keys (metadata only, never secrets). Requires an organization API key; site-scoped keys get 403. Site-scoped keys are listed per Site with list_api_keys.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('organization/api-keys'))),
  },
  {
    name: 'get_organization_api_key_link',
    noSite: true,
    description: 'Create an organization API key: returns the portal page (create_url) with the form for a new key open. An owner or administrator of the Organization creates it there, confirms with their password or a recent sign-in, and stores the key where it will be used, such as a password manager. The secret is shown only to that person and never passes through this conversation; do not ask for it in chat. Afterwards list_organization_api_keys shows the key by name. Requires a connection to the Organization; site keys get 403.',
    inputSchema: { name: z.string().trim().min(1).max(80).optional().describe('Name to suggest in the form, such as the program that will use the key.') },
    handler: withErrorBoundary(async (args, { client }) => {
      const { create_url } = await client.rootGet('organization/api-keys') as { create_url: string };
      const url = new URL(create_url);
      if (args.name) url.searchParams.set('name', args.name);
      return ok({ create_url: url.href, created: false, message: 'Give the user this link. The key exists only after they have created it there.' });
    }),
  },
  {
    name: 'revoke_organization_api_key',
    noSite: true,
    description: 'Revoke an organization-scoped API key. Requires an organization API key. It stops authenticating immediately; revoking the key this connection uses ends the connection.',
    inputSchema: { key_id: keyId },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootDelete(`organization/api-keys/${encodeURIComponent(args.key_id)}`))),
  },
  {
    name: 'create_organization_invite',
    noSite: true,
    description: 'Create a signed invite link to the Organization (organization API key required). The invited person opens invite_url, signs in and joins with role (admin, builder or editor; default editor; never owner). The link works until expires_at (ttl_days 1–30, default 7) for max_uses people (1–50, default 1: single use); with email set, only a person signed in with that address can redeem it. Returns the invite id; list_organization_invites shows its state and revoke_organization_invite (or DELETE /api/v1/organization/invites/{id}) stops the link immediately. Send the link only to the person the user named.',
    inputSchema: {
      ttl_days: z.number().int().min(1).max(30).optional(),
      max_uses: z.number().int().min(1).max(50).optional().describe('How many people may redeem the link. Default 1 (single use).'),
      email: z.string().email().max(320).optional().describe('Bind the invite to this email address: only a person signed in with it can redeem the link.'),
      role: z.enum(['admin', 'builder', 'editor']).optional().describe('The role the person joins with. Default editor.'),
    },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('organization/invites', args))),
  },
  {
    name: 'list_organization_invites',
    noSite: true,
    description: 'List the Organization\'s invites, newest first, without their links: id, state (active | used | expired | revoked), role, email (when bound), created_by, created_at, expires_at, max_uses, used_count and revoked_at. Requires an organization API key; site-scoped keys get 403.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('organization/invites'))),
  },
  {
    name: 'revoke_organization_invite',
    noSite: true,
    description: 'Revoke an Organization invite by id (from create_organization_invite or list_organization_invites). Its link stops working immediately; people who already joined keep their membership. Requires an organization API key.',
    inputSchema: { invite_id: inviteId },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootDelete(`organization/invites/${encodeURIComponent(args.invite_id)}`))),
  },
  {
    name: 'list_organization_members',
    noSite: true,
    description: 'List the Organization\'s members: id, email, display_name, role and joined_at, owners first. ' + ROLES + ' Requires an organization API key, or a personal connection of an owner or administrator.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('organization/members'))),
  },
  {
    name: 'update_organization_member_role',
    noSite: true,
    description: 'Change a member\'s role (owner, admin, builder or editor). ' + ROLES + ' Only an owner (a personal connection of one) makes someone an owner or changes an owner\'s role; the last owner cannot be demoted (409 last_owner). An organization API key acts as an administrator. Confirm with the user first.',
    inputSchema: { member_id: memberId, role: z.enum(['owner', 'admin', 'builder', 'editor']) },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPatch(`organization/members/${encodeURIComponent(args.member_id)}`, { role: args.role }))),
  },
  {
    name: 'remove_organization_member',
    noSite: true,
    description: 'Remove a member from the Organization: their access to its sites ends at once. Only an owner removes an owner, and the last owner cannot be removed (409 last_owner). Confirm with the user first.',
    inputSchema: { member_id: memberId },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootDelete(`organization/members/${encodeURIComponent(args.member_id)}`))),
  },
  {
    name: 'read_organization_ai_settings',
    noSite: true,
    description: 'Read the Organization\'s built-in AI assistant settings: whether its own Anthropic API key is set (last four characters, verified_at, who set it and when — never the key), site_access ({ mode: "all" | "selected", site_ids }), review_changes (whether a second, small model reads the assistant\'s changes; on by default), models (the chosen model family of the assistant and of the second check with the model each stands for, and the families to choose from with their provider, whether that provider\'s key is set (available) and list prices in US dollars per million tokens), providers (other model providers a key can be added for, such as openai, with the last four characters when set) and every Site of the Organization with ai_enabled. The portal AI chat appears only on Sites with ai_enabled. This setting never limits MCP or the API: you can edit every Site you have access to. Requires an organization API key, or a personal connection in an Organization where the person is an owner or admin.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('organization/ai'))),
  },
  {
    name: 'read_organization_ai_usage',
    noSite: true,
    description: 'Read what the Organization\'s own AI keys have cost in a period: period "30d" (the last 30 days, the default) or a calendar month as YYYY-MM, both in UTC. Returns period (from and to, both included), periods (the last 30 days, then every month that has usage, newest first), total, sites (each Site with site_id, site_name and deleted for a Site removed since; site_id null is use that belongs to no Site), keys (each key by provider and last four characters, never the key, with current false for a key replaced since), purposes (assistant, check, images, workflow, site_planning) and models, each with requests, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd and unpriced_requests. cost_usd is an estimate in US dollars from the list price of the model at the time of use, not the provider\'s invoice; a request to a model without a list price (pictures) is counted in unpriced_requests and adds no cost. recorded_since is the first day there are figures for: nothing earlier is included. It covers the portal\'s built-in AI only, never MCP or the API, which use the agent\'s own model. Requires an organization API key, or a personal connection in an Organization where the person is an owner or admin.',
    inputSchema: { period: z.string().regex(/^(30d|\d{4}-(0[1-9]|1[0-2]))$/).optional().describe('"30d" (default) or a calendar month as YYYY-MM.') },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootGet(`organization/ai/usage${args.period ? `?period=${encodeURIComponent(args.period)}` : ''}`))),
  },
  {
    name: 'set_organization_ai_key',
    noSite: true,
    description: 'Add or replace the Organization\'s own Anthropic API key for the portal\'s built-in AI assistant. Typeroll checks the key with Anthropic before saving: a rejected key returns 422 ai_key_rejected and an unreachable Anthropic 502 ai_key_unverified, and nothing is stored. The key is stored encrypted and never returned. A first key enables no Sites; replacing a key keeps the Site choice, the second-check choice and the model choice. Only call this with a key the user gave you for this purpose and their explicit go-ahead; prefer that an owner or admin enters it in the portal (Organization settings → AI assistant) so it does not pass through this conversation. Never repeat the key back. Requires an organization API key.',
    inputSchema: { api_key: z.string().min(20).max(512).describe('The Anthropic API key (starts with sk-ant-).') },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPut('organization/ai/key', { api_key: args.api_key }))),
  },
  {
    name: 'remove_organization_ai_key',
    noSite: true,
    description: 'Remove the Organization\'s Anthropic API key. The portal AI chat disappears from every Site, and the Site choice, the second check and the model choice start over; MCP and the API are unaffected. Requires an organization API key and the user\'s explicit go-ahead.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootDelete('organization/ai/key'))),
  },
  {
    name: 'set_organization_ai_site_access',
    noSite: true,
    description: 'Choose which of the Organization\'s own Sites show the portal AI chat: mode "all" (every Site, including Sites created later) or mode "selected" with site_ids from read_organization_ai_settings (an empty list turns it off everywhere). A Site shared in from another Organization follows that owner\'s setting. Needs a key first (409 ai_key_required). Requires an organization API key.',
    inputSchema: {
      mode: z.enum(['all', 'selected']),
      site_ids: z.array(z.string()).max(1000).optional().describe('Required when mode is "selected".'),
    },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPut('organization/ai/site-access',
      args.mode === 'all' ? { mode: 'all' } : { mode: 'selected', site_ids: args.site_ids ?? [] }))),
  },
  {
    name: 'set_organization_ai_review',
    noSite: true,
    description: 'Switch the second check of the portal AI assistant\'s changes on or off for the Organization (on by default). When on, after a message whose run changed pages, blocks, templates or styles, a second, small model reads those changes against the rules for building on Typeroll and the Site\'s own guidance, and its remarks go back to the assistant once. It costs one small-model request on the Organization\'s own Anthropic key per message that changed something, and it never edits or blocks anything itself. It concerns only the portal\'s built-in assistant, never MCP or the API. Needs a key first (409 ai_key_required). Requires an organization API key.',
    inputSchema: {
      review_changes: z.boolean().describe('true: the second check runs. false: it does not.'),
    },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPut('organization/ai/review', { review_changes: args.review_changes }))),
  },
  {
    name: 'set_organization_ai_models',
    noSite: true,
    description: 'Choose the model family the portal AI assistant runs on, the family of its second check, or both, by the family id from read_organization_ai_settings (models.families: for example claude-sonnet, claude-haiku or gpt-sol). The families, the model each stands for and its list price come from the installed Core release, so read them first. Give at least one; a family not given keeps its choice. Nobody chooses a version: the newest model of the family that the installed Core release knows is used, and a newer model arrives with a Core release. A family runs on the key of its provider: one whose family has available false needs that provider\'s key first (409 ai_provider_key_required; set_organization_ai_provider_key). Usage is billed to the Organization\'s own key at that provider, so confirm a more expensive family with the user first. It concerns only the portal\'s built-in assistant, never MCP or the API. Needs an Anthropic key first (409 ai_key_required). Requires an organization API key.',
    inputSchema: {
      assistant: z.string().max(60).optional().describe('Model family id of the assistant.'),
      review: z.string().max(60).optional().describe('Model family id of the second check.'),
    },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPut('organization/ai/models', {
      ...(args.assistant ? { assistant: args.assistant } : {}),
      ...(args.review ? { review: args.review } : {}),
    }))),
  },
  {
    name: 'set_organization_ai_provider_key',
    noSite: true,
    description: 'Add or replace the Organization\'s own API key at another model provider (provider id from read_organization_ai_settings providers, for example openai), so that provider\'s model families can be chosen for the portal AI assistant and its second check. Typeroll checks the key with the provider before saving: a rejected key returns 422 ai_key_rejected and an unreachable provider 502 ai_key_unverified, and nothing is stored. The key is stored encrypted and never returned. The Anthropic key stays what switches AI on and which Sites have it (409 ai_key_required without it). Only call this with a key the user gave you for this purpose and their explicit go-ahead; prefer that an owner or admin enters it in the portal (Organization settings → AI assistant) so it does not pass through this conversation. Never repeat the key back. Requires an organization API key.',
    inputSchema: {
      provider: z.string().max(40).describe('Provider id, for example openai.'),
      api_key: z.string().min(20).max(512).describe('The API key at that provider.'),
    },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPut(`organization/ai/providers/${encodeURIComponent(String(args.provider))}/key`, { api_key: args.api_key }))),
  },
  {
    name: 'remove_organization_ai_provider_key',
    noSite: true,
    description: 'Remove the Organization\'s API key at another model provider (for example openai). A model family of that provider goes back to the default family; nothing else changes. Requires an organization API key and the user\'s explicit go-ahead.',
    inputSchema: { provider: z.string().max(40).describe('Provider id, for example openai.') },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootDelete(`organization/ai/providers/${encodeURIComponent(String(args.provider))}/key`))),
  },
];
