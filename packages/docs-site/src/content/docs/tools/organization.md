---
title: Organization, Access and Workflow Tools
description: Manage API keys, site sharing, invites, site members, workflows and new sites through MCP or the authenticated API, with the same permissions as the portal.
---

Organization administration in the portal is also available to agents and
scripts. Each MCP tool below wraps one authenticated API route and applies the
same permission check as the corresponding portal screen. A key never creates
a key or a share that reaches further than the key itself.

Two kinds of key are involved. A **site key** reaches one Site with admin
permission. An **organization key** acts for the Organization: admin on every
Site it owns, and the share's permission on Sites shared into it. Routes below
`/api/v1/organization/` and `/api/v1/publishing/` need an organization key; a
site key gets `403`.

## Organizations you belong to

`list_organizations` lists the Organizations you belong to and your role in
each. Site work starts with `list_sites` and, on a personal connection,
`select_site`. Organization administration always takes an explicit
`organization_id`.

## API keys

| Action                     | MCP tool                        | API route below `/api/v1`                | Permission                  |
| -------------------------- | ------------------------------- | ---------------------------------------- | --------------------------- |
| List a Site's keys         | `list_api_keys`                 | `GET /sites/{site}/api-keys`             | Admin on the Site           |
| Revoke a site key          | `revoke_api_key`                | `DELETE /sites/{site}/api-keys/{key_id}` | Admin on the Site           |
| List organization keys     | `list_organization_api_keys`    | `GET /organization/api-keys`             | Organization key            |
| Create an organization key | `get_organization_api_key_link` | In the portal; the tool returns the page | Organization owner or admin |
| Revoke an organization key | `revoke_organization_api_key`   | `DELETE /organization/api-keys/{key_id}` | Organization key            |

New API keys are created only in the portal (**Site settings → API keys** or
**Organization settings → API keys**), where the token is shown once to the
person creating it. Organization keys are created, listed and revoked in the
portal by organization owners and admins only, also in Organizations that do not
enforce member roles. The API and MCP do not create keys, so a secret never lands
in an agent's conversation, a tool log or a chat history; `POST` to these routes
returns `403` with code `create_key_in_portal` and the page in `details.create_url`.
The lists return the same `create_url`. It opens the form for a new key, with the
name that `get_organization_api_key_link` suggests. A link to organization keys
names its Organization: opened while another one is active, the page asks the
person to switch first. Lists return metadata only: id, name,
creator, creation, last use and revocation, and need admin permission on the
Site because they name people and addresses. The last-use address is the
visitor's address as Cloudflare reports it to the portal Worker; a
client-supplied `X-Forwarded-For` value is not stored.

Site keys are created only by the Organization that owns the Site. An
administrator of an Organization the Site is shared with can list its keys
through the API and MCP but not create one: a site key is stored with the
Site, not with the share, and would otherwise outlive it. The recipient's list
omits `created_by` and `last_used_ip`, which belong to the owning Organization.
A recipient can revoke only keys created outside the owning Organization;
revoking one of the owner's keys returns `403`. Use an organization key to
reach shared Sites. Site keys a recipient created before this rule are revoked
when its share is revoked or lowered below admin, and cannot archive, restore
or purge the Site, or share it.

A site key can revoke keys for its own Site only. Revoking a key stops it
authenticating immediately, including the key making the call. Revoked keys
stay listed for audit.

## Share a Site with another Organization

| Action            | MCP tool            | API route below `/api/v1`                |
| ----------------- | ------------------- | ---------------------------------------- |
| List shares       | `list_site_shares`  | `GET /sites/{site}/shares`               |
| Share the Site    | `share_site`        | `POST /sites/{site}/shares`              |
| Change permission | `update_site_share` | `PATCH /sites/{site}/shares/{share_id}`  |
| Revoke a share    | `revoke_site_share` | `DELETE /sites/{site}/shares/{share_id}` |

All four need admin permission on the Site, as in the portal. Sharing the Site,
changing a share and revoking one also require the Organization that owns the
Site: a recipient cannot pass on or change access it was given, however much
access its share grants. Extension installation credentials cannot manage
shares or keys. `share_site`
takes `org_id` or `org_slug`, an optional `permission` (`read`, `write` — the
default — or `admin`) and an optional `label`. An Organization can hold one
active share per Site; change it with `update_site_share` instead of sharing
again (`409`). A Site cannot be shared with its own Organization. Revoking ends
access for the recipient and its keys immediately; the record stays listed with
`revoked_at`.

### The recipient accepts first

A new share is an offer. It is `pending` and gives the recipient Organization
no access, in the portal, through its API keys or through MCP, until an owner
or administrator there accepts it. The recipient can also decline; that ends
the share, and it can decline a share it accepted earlier to leave the Site.
The sharing Organization sees where each share stands: every share in
`GET /sites/{site}/shares` has a `state` of `pending`, `accepted`, `declined`
or `revoked`, and **Site settings › Sharing** shows the same. Shares made
before acceptance existed stay in effect and are listed as `accepted`.

In the portal, an offered Site appears on the recipient's dashboard under
**Sites offered to your organization**, with the sharing Organization's name
and id, the Site's name and id and the permission, and **Accept** and
**Decline** for owners and administrators. Check the Organization id before
accepting: names are chosen by the sharing side.

| Action                           | API route below `/api/v1`                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------------------------- |
| List accepted and pending shares | `GET /organization/shared-sites`                                                                        |
| Accept or decline a share        | `POST /organization/shared-sites/{share_id}` with `{ "action": "accept" }` or `{ "action": "decline" }` |

Both need an Organization API key of the recipient, or a personal connection
of an owner or administrator there with `Typeroll-Organization`; a Site key is
refused. `pending_shares` lists `id`, `site_id`, `site_name`, `owner_org_id`,
`owner_org_name`, `permission` and `created_at`. These two routes have no MCP
tool yet.

A Site id is unique within an Organization, not across them, so your
Organization can reach more than one Site with the same id: its own and one
shared with it, or Sites of two Organizations that both share theirs.
Accepting such a share works, and the answer carries `same_site_id` with the
other owning `organizations` and how to open this one.

- A Site of your own Organization is the one an id opens, unless the request
  names another owner.
- Without a Site of your own, an id that names Sites of several Organizations
  answers `409` `site_owner_ambiguous` with the owning `organizations`.
- Name the owner with the `Typeroll-Organization` header. In the portal, open
  the Site from the dashboard: its cards name the owner where ids collide, the
  choice is kept for that Site id in your browser, and a page that cannot tell
  which Site is meant sends you to the dashboard to choose.

Naming an owner only selects among Sites you already reach; it gives no
access.

## Invite people to the Organization

`create_organization_invite` (`POST /api/v1/organization/invites`, body
`{ "ttl_days": 14, "max_uses": 3, "email": "person@example.com", "role": "builder" }`,
every field optional) returns the invite `id`, a signed `invite_url` and its `expires_at`.
The lifetime is 1–30 days, 7 by default. `max_uses` (1–50, default 1) lets
several people use one link, and `email` accepts only a person signed in with
that address. The invited person opens the link (`/join/organization?invite=…`;
older `/onboarding?invite=…` links still work), which names the Organization,
the role and the invited address, signs in and chooses **Join organization**
to join with `role`: `editor` (the default), `builder` or `admin`, never
`owner`. Nothing is used up until they join. The same options work for a
portal invite.

`list_organization_invites` (`GET /api/v1/organization/invites`) lists the
invites, newest first, with their `id`, `state` (`active`, `used`, `expired` or
`revoked`), `email`, `created_by`, `created_at`, `expires_at`, `max_uses`,
`used_count` and `revoked_at`, never the link. `revoke_organization_invite`
(`DELETE /api/v1/organization/invites/{invite_id}`) stops a link immediately;
people who already joined keep their membership. All three need an organization
key; a site-scoped key gets `403`.

An organization key cannot create an invite, to the Organization or to one of
its Sites, while the Organization has no member (its last member deleted their
account): the answer is `409 organization_without_members`. Otherwise the key
would let whoever holds it make themselves its administrator. The key keeps
working for everything else, and the installation's operator adds an owner
first.

Every invite is stored by the portal and is **single use** unless `max_uses`
says otherwise: once it is used up, the link stops working, and a person who
was removed from the Organization cannot use the same link to come back.
Someone who is already a member can open it without using it up. In the
portal, organization owners and admins create invites
(`POST /api/orgs/invite/generate`, with the same options and `ttlDays` for the
lifetime), list them with `GET /api/orgs/invite` and revoke one with
`DELETE /api/orgs/invite/{invite_id}`.

Invite links created before stored invites were introduced are no longer
accepted, because they could not be revoked. Create a new invite instead.

## Manage members

`list_organization_members` (`GET /api/v1/organization/members`) lists the
members with their `id`, `email`, `display_name`, `role` (`owner`, `admin`,
`builder` or `editor`) and `joined_at`. `update_organization_member_role`
(`PATCH /api/v1/organization/members/{member_id}`, body `{ "role": "builder" }`)
changes a role and `remove_organization_member`
(`DELETE /api/v1/organization/members/{member_id}`) removes a member. They need
an organization API key, which acts as an administrator, or a personal
connection of an owner or administrator; a site-scoped key gets `403`. Only an
owner makes someone an owner or changes or removes an owner (`403
owner_required`), and the last owner can be neither demoted nor removed (`409
last_owner`). In the portal the same routes are
`GET /api/orgs/{org_id}/members` and `PATCH` or `DELETE
/api/orgs/{org_id}/members/{member_id}`. See
[Teams and roles](../../guides/teams-and-roles/#roles) for what each role may do.

**Self-hosting:** invites are signed with a key derived from
`FORMS_HMAC_SECRET` and use `PORTAL_PUBLIC_URL` for the link. Without the
secret the route returns `503`.

## Invite people to one Site

[Site members](../../guides/teams-and-roles/#site-members) work on one Site
without joining its Organization. Each has a role (`viewer`, `editor` or
`builder`) and any of the capabilities `publish`, `dns` and `forms`.

| Action                             | MCP tool                         | API route below `/api/v1`                        |
| ---------------------------------- | -------------------------------- | ------------------------------------------------ |
| List members and invites           | `list_site_members`              | `GET /sites/{site}/members`                      |
| Invite a person                    | `invite_site_member`             | `POST /sites/{site}/members/invites`             |
| Email an invite again              | `resend_site_member_invite`      | `POST /sites/{site}/members/invites/{id}/resend` |
| Withdraw an invite                 | `revoke_site_member_invite`      | `DELETE /sites/{site}/members/invites/{id}`      |
| Change role or capabilities        | `update_site_member`             | `PATCH /sites/{site}/members/{user_id}`          |
| Remove a member, or leave          | `remove_site_member`             | `DELETE /sites/{site}/members/{user_id}`         |
| Read the access history            | `read_site_member_audit`         | `GET /sites/{site}/members/audit`                |
| See who is limited to some content | `list_site_content_access`       | `GET /sites/{site}/content-access`               |
| Choose someone's content types     | `set_site_content_access`        | `PUT /sites/{site}/content-access/{user_id}`     |
| Site members of every Site         | `list_organization_site_members` | `GET /organization/site-members`                 |

All of them need an organization API key of the Organization that owns the
Site, or a personal connection of one of its owners or administrators. Site API
keys, shares (even with admin permission), Builders, Editors, site members and
Extension credentials get `403 site_member_permission`. The one exception: a
site member's own personal connection may remove its own `user_id`, which is
how they leave the Site.
`list_organization_site_members` works on the Organization named by
`Typeroll-Organization` (or the key's Organization).

**Invite.** `invite_site_member` sends
`{ "email": "anna@example.com", "role": "editor", "capabilities": ["publish"], "ttl_days": 14, "send_email": true }`.
Only `email` is required; `role` defaults to `editor`, `capabilities` to none,
`ttl_days` to 7 (1–30) and `send_email` to `true`. The answer is `201`
`{ invite, invite_url, mail }`. `invite_url` is the `/join/site?invite=…`
link; `mail` says what happened to the email:

| `mail`           | Meaning                                                                      |
| ---------------- | ---------------------------------------------------------------------------- |
| `sent`           | Typeroll sent the invitation from its platform address                       |
| `not_sent`       | `send_email` was `false`; send `invite_url` yourself                         |
| `not_configured` | The installation has no account email configured; send `invite_url` yourself |
| `withheld`       | The installation's recipient policy holds mail to this address back          |
| `failed`         | Sending failed; send `invite_url` yourself or resend later                   |

`content_types`, only with the role `editor`, limits the person to those
content types, such as `["news"]`: they create, change, delete and (with
`publish`) publish pages of these types and read the rest. Leave it out, or
send `null`, for all content.

An invite is bound to its email address and used once. A Site holds at most 50
active invites, and an Organization sends at most 60 invites and resends per
hour. `resend_site_member_invite` mails the same link of an active invite again
and answers like an invite. `revoke_site_member_invite` answers `{ invite }`
with `state: "revoked"`; the link stops working at once.

**Lists.** `list_site_members` answers
`{ members: [{ user_id, email, display_name, role, capabilities, added_at, added_by, updated_at }], invites: [{ id, email, role, capabilities, state, created_by, created_at, expires_at, revoked_at, used_at }] }`,
where `state` is `active`, `used`, `expired` or `revoked`.
`list_organization_site_members` answers
`{ people: [{ user_id, email, display_name, sites: [{ site_id, site_name, role, capabilities, added_at }] }], invites: [...] }`
with the active invites of every Site, each with its `site_id` and `site_name`.

**Change and remove.** `update_site_member` sends
`{ role?, capabilities?, content_types? }`,
at least one of them; `capabilities` replaces the whole list. It answers
`{ member }`. `remove_site_member` answers `{ removed: true, user_id }`. Both
take effect on the person's next request, in the portal, the API and MCP.

**Content types.** `list_site_content_access` answers
`{ managed_by, content_types: [{ id, label }], people: [{ user_id, name, content_types }] }`:
the types that can be chosen and the limited people only. `managed_by` is
`core`, or `provider` while an
[external access provider](../../guides/self-hosting/#external-access-provider)
decides access. `set_site_content_access` sends `{ "content_types": ["news"] }`
and answers `{ person }`. With a provider it works for people the provider
limits, and needs a personal connection of an owner or administrator. To lift
the limit, send `content_types: null` to `update_site_member`, or change the
person's role at the provider.

A limited person's write to anything else answers `403`
`content_type_not_allowed`. Publishing answers `409`
`publication_outside_content_types` with what else is waiting. See
[Only some content](../../guides/teams-and-roles/#only-some-content).

**Access history.** `read_site_member_audit` answers `{ entries: [...] }`,
newest first, 100 by default (`?limit=` 1–500). Each entry has `id`, `action`
(`invite_created`, `invite_resent`, `invite_revoked`, `invite_accepted`,
`member_updated`, `member_removed`, `member_left`, `content_types_changed` or
`access_group_moved`, with
`from_group` and `to_group`, see [Access groups](#access-groups)), `actor`
`{ kind, id, email }` (`kind`: `org_member`, `org_key`, `platform_admin`, `system` or
`site_member`), `via` (`portal`, `api` or `operator`), `target_user_id`,
`target_email`, `invite_id`, `before` and `after` (`{ role, capabilities }`),
`reason` (set for a Typeroll Cloud platform administrator) and `at`. Entries
are kept for two years (730 days) and then deleted.

**Refusals.** Errors carry `error` and `code`:

| Status | `code`                                                                                                                                                                                                                                                                                                                      |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | `invalid_email`, `invalid_role`, `invalid_capabilities`, `invalid_ttl`, `empty_change`                                                                                                                                                                                                                                      |
| `403`  | `site_member_permission`                                                                                                                                                                                                                                                                                                    |
| `404`  | `not_found`, `invite_not_found`, `member_not_found`                                                                                                                                                                                                                                                                         |
| `409`  | `already_org_member` (they reach the Site through their role already), `already_site_member`, `invite_exists` (resend or revoke it), `invite_limit`, `invite_not_active`, `site_archived`, `invite_conflict`, `member_conflict`, `organization_without_members` (an organization key, while the Organization has no member) |
| `429`  | `invite_rate_limited`                                                                                                                                                                                                                                                                                                       |
| `503`  | `invites_not_configured`                                                                                                                                                                                                                                                                                                    |

On an archived Site, inviting and changing are refused with `409`; removing a
member and leaving still work.

**Accepting** happens in the portal: the person signs in with the invited,
confirmed address and opens the link. The portal route is
`POST /api/site-invites/accept` with `{ token }` (the token or the whole link).
It refuses another address with `403 invite_email_mismatch`, a used invite with
`400 invite_used`, a withdrawn or expired one with `400 invite_invalid`, a
member of the owning Organization with `409 already_org_member`, and a second
Site with the same id as a Site the person was invited to by another
Organization with `409 site_id_conflict`.

In the portal the same rules apply to `GET /api/sites/{site}/members`,
`POST /api/sites/{site}/members/invites`,
`POST /api/sites/{site}/members/invites/{id}/resend`,
`DELETE /api/sites/{site}/members/invites/{id}`,
`PATCH` and `DELETE /api/sites/{site}/members/{user_id}`,
`GET /api/sites/{site}/members/audit` and
`GET /api/orgs/{org_id}/site-members`.

**Self-hosting:** site invites are signed with a key derived from
`FORMS_HMAC_SECRET` and link to `PORTAL_PUBLIC_URL`. Without the secret,
inviting returns `503 invites_not_configured`. Invitation email goes through
the portal's account email; without it, `mail` is `not_configured`.

### What a site member's connection can do

A site member's personal connection (OAuth MCP or a personal API token) reaches
only the Sites they were invited to. `list_sites` and `GET /api/v1/sites` report
`access: "site_member"`, `site_role` and `capabilities` for each, and
`select_site` returns the same fields. Tools that need a capability check it
instead of the permission level: `trigger_deploy`,
`retry_deploy_verification` and `retry_publication_upload` need `publish`; `list_form_submissions`,
`read_form_submission`, `export_form_submissions`, `set_form_submission_spam`
and `delete_form_submission` need `forms`; the [DNS record](../../publishing/dns-records/#mcp-and-rest-api)
tools need `dns`. `publish` and `dns`
replace the admin permission those tools otherwise need, so a Viewer or Editor
with `publish` publishes; `forms` comes on top of the permission, so deleting a
submission also needs the Editor or Builder role.
`prepare_publishing_domain_change`, `approve_publishing_domain_cutover`,
`remove_domain` and the legacy `activate_domain` (and the `prepare`, `approve`
and `rollback` actions of `guide_publishing_domain_change`, and the `approve`
and `rollback` actions of `guide_site_hosting_migration`) need `publish` on top
of admin permission, because they publish the site or change what is live. Without the capability the
tool answers `This tool requires the publish capability on the site.` (or the
capability it needs), and the API answers `403 capability_required`, naming the
capability. Parts of a Site a site member never reaches, such as
API keys, sharing, apps and Extensions, the built-in AI assistant and
workflows, answer `403 site_member_not_allowed`.

## Access groups

With an [external access provider](../../guides/self-hosting/#external-access-provider)
(Typeroll Cloud with Pulsello, for example), a Site belongs to one **access
group** of its Organization, and the group decides who reaches the Site and what
they may do there. A provider may call the level by its own name (with Pulsello:
a **workspace**); the answers carry that word as `label`, and fields and tools
keep saying `access_group`. To give people access to one
Site only, put the Site in a group of its own and add them to that group at the
provider. Without a provider there is one group, the Organization's default, and
nothing to choose.

| Task                                    | MCP tool                                        | API route below `/api/v1`         |
| --------------------------------------- | ----------------------------------------------- | --------------------------------- |
| List the groups you can create Sites in | `list_access_groups`                            | `GET /organization/access-groups` |
| Read a Site's group and where it can go | `get_site_access_group`                         | `GET /sites/{site}/access-group`  |
| Move a Site to another group            | `move_site_access_group`                        | `POST /sites/{site}/access-group` |
| Create a Site in a group                | `create_site` and the `create_site_and_*` tools | `access_group` in the body        |

In the portal: the group a person works in is shown in the sidebar between the
Organization and the Site; the **New site** page shows the group the Site is
created in, and **Site settings › Access & AI** moves a Site. Each is named
with the provider's word.

**List.** `list_access_groups` answers
`{ managed_by, label: { singular, plural }, groups: [{ id, name, default, internal, can_create_sites, can_move_sites }] }`,
the default first. `label` is what people call an access group here, in lower
case: the provider's word (`workspace`, `workspaces`), otherwise `access group`.
Use it when you talk to the user. `managed_by` is `core` without a provider (one group, the
default, with `id: null`) and `provider` with one: your groups as the provider
answers them. It needs an Organization API key or a personal connection of an
owner or administrator, or of another member who may create a Site in the
Organization; any other member gets `403` `site_create_not_allowed`. An
Organization API key carries no person to ask and sees only the default group.

**Create in a group.** Pass a group with `can_create_sites` as `access_group`
(`null` is the default group). You must hold the provider's
`typeroll.site.create` there as an internal member. Without `access_group` the
Site joins your default group, else the first you may create Sites in, as
before.

**Read.** `get_site_access_group` answers
`{ managed_by, access_group: { id, name, default }, can_move, targets, moves }`:
`access_group.id` is what the Site stores (`null`: it names none, so it is in
the default group), `targets` the groups you may move it to, and `moves` its
latest moves (`from_group`, `to_group`, `actor`, `via`, `reason`, `at`).

**Move.** `move_site_access_group` sends `{ access_group, reason? }`
(`access_group: null` moves the Site back to the default group). It needs admin
permission on the Site and, with a provider, administrator rights
(`typeroll.site.admin`, or the Organization role `owner` or `admin`) in both the
current and the new group. Typeroll asks the provider again at the time of the
move rather than using the answer it keeps for 30 seconds. The answer is
`{ moved, from_group, to_group, access_group, audit_id }`; moving a Site to the
group it is in answers `moved: false`. Each move is recorded in the Site's
access history (`read_site_member_audit`, action `access_group_moved` with
`from_group` and `to_group`).

What a move changes:

- The people of the new group reach the Site from their next request, in the
  portal, the API and MCP; those who reached it only through the old group lose
  it. Typeroll keeps each person's groups for at most 30 seconds from when it
  asked the provider, never which group a Site is in, so there is nothing else
  to wait for.
- Stored site members, site invitations, shares and API keys stay as they are.
  With a provider they decide nothing; without one the group decides nothing.
  A Site API key keeps the capabilities it was created with: revoke and
  recreate it if the people of the new group should not have them.
- The published site does not change.

Without a provider the only move is back to the default group, for a Site that
still names a group of a provider that is no longer bound.

**Refusals.** Errors carry `error` and `code`:

| Status | `code`                                                                                                                                                                                                                                                                               |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `400`  | `invalid_access_group`, `unknown_field`                                                                                                                                                                                                                                              |
| `403`  | `access_group_move_not_allowed` (`details.group`: `current` or `target`), `site_create_not_allowed`, `access_group_requires_person` (an Organization or Site API key while a provider is bound), `owner_organization_required` (a share or a site member), `insufficient_permission` |
| `404`  | `access_group_unknown` (not one of your groups, or no groups without a provider)                                                                                                                                                                                                     |
| `409`  | `access_group_changed` (the Site moved meanwhile: read it again), `site_transfer_in_progress`; an archived Site answers `409` without a code                                                                                                                                         |
| `503`  | `access_provider_unavailable`: the provider did not answer and nothing moved; try again                                                                                                                                                                                              |

In the portal the same rules apply to `GET` and `POST /api/sites/{site}/access-group`.

## Transfer a Site to another Organization

A Site moves to another Organization when an owner of the Organization that
owns it proposes the transfer (`get_site_transfer_inventory` and
`create_site_transfer`, see [Settings tools](../settings/#get_site_transfer_inventory--create_site_transfer))
and an owner or administrator of the receiving Organization accepts the same
inventory. Typeroll backs the Site up, copies it, verifies the copy and only
then removes it from the sender. See [Transfer a site](../../guides/transfer-a-site/)
for what moves, stays and is revoked, what the backup holds and what is
removed from the sender when.

| Action                                   | MCP tool                             | API route below `/api/v1`                                                |
| ---------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------ |
| List incoming and outgoing transfers     | `list_site_transfers`                | `GET /organization/site-transfers?direction=&status=`                    |
| Read one, with requirements and history  | `get_site_transfer`                  | `GET /organization/site-transfers/{id}`                                  |
| Accept (receiver)                        | `accept_site_transfer`               | `POST /organization/site-transfers/{id}/accept`                          |
| Every step of a move with the domain     | `guide_site_transfer_domain`         | `GET`, `POST /organization/site-transfers/{id}/domain`                   |
| Continue a move under way now (optional) | `continue_site_transfer`             | `POST /organization/site-transfers/{id}/continue`                        |
| Decline (receiver)                       | `decline_site_transfer`              | `POST /organization/site-transfers/{id}/decline`                         |
| Cancel (either side)                     | `cancel_site_transfer`               | `POST /organization/site-transfers/{id}/cancel`                          |
| Download exported submissions (sender)   | —                                    | `GET /organization/site-transfers/{id}/submissions-export`               |
| Backup manifest or download (sender)     | `get_site_transfer_backup`           | `GET /organization/site-transfers/{id}/backup` (`?format=zip`, `?part=`) |
| Confirm the custom domains moved         | `confirm_site_transfer_domain_moved` | `POST /organization/site-transfers/{id}/confirm_domain_moved`            |

All of them need a personal connection (MCP or a personal API token) of an
owner or administrator of the Organization named by `Typeroll-Organization`;
organization API keys get `403 personal_connection_required`, builders and
editors `403 site_transfer_permission`. Each answers with the transfer as that
Organization sees it.

**Accept.** `get_site_transfer` returns the transfer's `digest`, whether the
Site still matches it (`inventory_changed`, `current_blockers`), and for the
receiver `requirements` (`site_id_available` and a `suggested_site_id`,
`hosting_groups`, `media_copy_needed`, `target_media_storage_ready`) with the
exact `accept` request. `accept_site_transfer` sends
`{ "confirm_digest": "sha256:…", "new_site_id": "shop-2", "hosting_group_id": "…" }`
(the last two only when needed). It answers 200 `completed`, or 202
`executing` for a Site that moves in several parts. Typeroll continues it by
itself; `continue_site_transfer` runs the next part sooner. A 409 or 503 with
`retryable: true` (for example `publication_in_progress` while a publication
of the Site runs, or `form_post_in_progress` while a form post that started
before the freeze is stored) loses nothing. `domain_cutover_pending` means a
publication waits for the approval of a domain change: the Site is not frozen
and the sender approves or cancels the change first; `hosting_migration_in_progress`
means the Site is moving to another hosting account, and the transfer waits
unfrozen until that is completed or cancelled. While it moves,
`execution` shows the step, `committed_at` once access was revoked,
`cancellable`, `cancel_requested` and `held_posts` (form posts kept during the
move, delivered and refused). `attention` counts runs that failed in a row
(`code`, `message`, `attempts`, `since`); `needs_operator` is true once a transfer past
the point of no return has failed five runs in a row, while Typeroll keeps retrying.
`site_transfer_decision_required` means the deployment's own step needs a
decision: `needs_operator` is true at once, `attention.decisions` lists each
decision in full (`hook`, `code`, `message`, `installation_id`, `extension_id`,
`details`), and Typeroll does not retry until the transfer is continued. The refusals are listed in
[Transfer a site](../../guides/transfer-a-site/#answers).

**With the domain.** A transfer proposed with `move_domain: true` moves the live
domain to the receiver's Cloudflare account before the Site.
`guide_site_transfer_domain` takes `transfer_id` and `action` (`check`,
`create_zone`, `review_dns`, `apply_dns`, `approve`, `expect_activation`,
`check_activation`, `rollback`, `retry`, `confirm_inventory`, `hand_over`), and as
the action needs `hosting_group_id`, `domain_mode`, `plan_digest`, `acknowledge_manual_items`,
`confirm_live_domains`, `accept_activation_gap`, `accept_validation_window`,
`validation_timeout_minutes` and `confirm_digest`. Every answer names the one
`next_action`, who decides it (`decided_by`) and whether the connected person may
(`you_decide`). `approve`, `rollback` and `hand_over` need an owner of the sender
and `confirm_live_domains: true`. See
[Move a site with its domain](../../guides/move-a-site-with-its-domain/).

**Cancel.** `cancel_site_transfer` ends a pending transfer. An executing one
can be cancelled until access is revoked after the verification: it answers
202 `cancelling` while the receiver's copy is removed and the site unfrozen
with the sender, then 200 `cancelled`; later it answers 409
`site_transfer_committed`.

**Backup, verification, removal.** The transfer carries `backup` (status,
documents, media files, digest, `expires_at` 30 days after the transfer
completed or was cancelled; `download` is true for the sender once the backup
is verified; `submissions_owner_only` when the submissions in it are for the
sender's owners only), `verification` (status `passed` or
`failed`, per-collection counts, media, submissions, members, forwarding and
the first problems) and, once completed, `cleanup`: its `status`
(`in_progress`, `waiting_for_target`, `remaining` or `clean`), the
`served_hosts` the receiver must serve before what served them is removed,
and one item per
leftover in the sender, each with `status` and, when `remaining`, an
`instruction` for the sender. `continue_site_transfer` on a completed transfer
tries the removal again. `confirm_site_transfer_domain_moved` sends
`{ "confirm": true, "domain": "<cleanup.served_hosts[0]>", "reason": "…" }`
when the sender's custom domains moved elsewhere. Typeroll checks this live
and refuses while any of them still reaches the sender's deployment (409
`domain_still_serving_site`).

## Workflows

Server-side workflows run in the background on one Site. The same runs appear
under **Workflows** in the portal.

| Action                     | MCP tool           | API route below `/api/v1`                            | Permission        |
| -------------------------- | ------------------ | ---------------------------------------------------- | ----------------- |
| List types and recent runs | `list_workflows`   | `GET /sites/{site}/workflows`                        | Read              |
| Start a workflow           | `start_workflow`   | `POST /sites/{site}/workflows`                       | Write (see below) |
| Read status and results    | `get_workflow`     | `GET /sites/{site}/workflows/{workflow_id}`          | Read              |
| Approve a review gate      | `approve_workflow` | `POST /sites/{site}/workflows/{workflow_id}/approve` | Write             |
| Cancel a run               | `cancel_workflow`  | `POST /sites/{site}/workflows/{workflow_id}/cancel`  | Write (see below) |

`start_workflow` takes `type` and an optional `config` with the same fields as
the portal form, and returns `workflow_id` with `202`:

| Type                                                            | Config                                                                |
| --------------------------------------------------------------- | --------------------------------------------------------------------- |
| `migration`                                                     | `wp_url`, optional `helper_api_key`                                   |
| `site_planning`                                                 | `business_description`                                                |
| `content_generation`                                            | `topic`, optional `tone` and `audience`                               |
| `content_improvement`                                           | optional `limit`                                                      |
| `url_parity`                                                    | optional `target_origin`, `source_origin`, `check_source`, `statuses` |
| `rebuild_deploy`                                                | `environment`: `staging` or `production`                              |
| `seo_audit`, `link_check`, `performance_audit`, `schema_markup` | none                                                                  |

`site_planning`, `content_generation`, `content_improvement` and
`schema_markup` call the model with the Organization's own Anthropic key and
need AI access for the Site. Without it the run fails: `get_workflow` returns
`status: "failed"`, `failure_code: "ai_not_enabled"` and a `failure_reason`
saying the AI assistant is not enabled for this site. (Earlier Core versions
report only `failure_reason`, and their `schema_markup` completes with every
page skipped.) `seo_audit` still returns its issue list without AI
prioritization. See [Built-in AI assistant](#built-in-ai-assistant).

Your own agent does not need that key. The MCP tool descriptions tell an agent
that meets `ai_not_enabled` to do the same work itself instead of retrying:

| Workflow                                 | What your agent does instead                                                              |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| `site_planning` / `create_site_and_plan` | Plans the pages with the [new-site recipe](../../skills/tr-new-site/), with your approval |
| `content_generation`                     | Writes the page as a draft with the `tr-content-write` recipe                             |
| `content_improvement`                    | Rewrites the weakest published pages as drafts for review (`tr-content-write`)            |
| `schema_markup`                          | Adds structured data with the [structured data tools](../pages/#structured-data-tools)    |

`rebuild_deploy` publishes the Site and therefore needs admin permission, like
every other deploy route. `migration` needs the Organization's verified import
storage and returns `409 import_storage_required` until it is ready. Add
`?version={id}` (MCP: `version`) to run content workflows against a branch.

Poll `get_workflow` until `status` leaves `pending`/`running`. Migration, site
planning and URL parity stop at `paused_for_review` with `review_message` and
`review_data`. Show them to the person and approve only with their consent;
approving a run in any other status returns `409`. Status responses never
include internal step state, and credential fields such as `helper_api_key` are
masked.

### Run status

A run is `pending`, `running`, `paused_for_review` (waiting for your approval),
`completed`, `failed` or `cancelled`. A failed run has a `failure_reason` and,
when the cause is known, a stable `failure_code`.

Runs execute in short chunks of at most about a minute, each in a request of
its own on the portal's durable queue, and record `heartbeat_at` while they
work, about every 30 seconds. A long step that works through many items (a URL
parity check, a link check, a performance audit, a WordPress import) saves
its progress after every chunk: the results gathered so far and where to
continue. When the portal restarts, for example during a deploy, the queue
delivers the interrupted chunk again and the run continues from its saved
progress, without checking any URL twice. A read (`get_workflow`,
`list_workflows`, the API or the portal) that finds a `running` run without a
heartbeat for more than 3 minutes resumes it the same way, up to 3 times in a
row. Only a run that still makes no progress is marked `failed` with
`failure_code: "workflow_interrupted"` and a reason saying that it stopped
making progress: start a new run then. Work saved before it stopped stays
saved. Runs paused for review are never closed this way.

`cancel_workflow` (`POST …/cancel`) stops a `pending`, `running` or
`paused_for_review` run and records it as `cancelled`. A step already in
progress may finish its current work, but nothing more is recorded, and changes
it saved stay. Cancelling needs the same permission as starting that type, and
a finished run returns `409`.

## Create a Site with its first workflow

The portal's **New site** page offers four starts. All four are available
with an organization key, and with a personal connection of anyone who may
create a Site on that page:

| Start                   | MCP tool                  | API route below `/api/v1`        | Body                                                                           |
| ----------------------- | ------------------------- | -------------------------------- | ------------------------------------------------------------------------------ |
| Blank Site              | `create_site`             | `POST /sites`                    | `name`, optional `id`, `domain`, `language`, `access_group`                    |
| From a template or Site | `create_site`             | `POST /sites`                    | `name`, `from`, optional `options`, `id`, `domain`, `language`, `access_group` |
| Migrate from WordPress  | `create_site_and_migrate` | `POST /sites/create-and-migrate` | `name`, `wp_url`, optional `helper_api_key`, `id`, `language`, `access_group`  |
| Plan a new site with AI | `create_site_and_plan`    | `POST /sites/create-and-plan`    | `name`, `business_description`, optional `id`, `language`, `access_group`      |

These are the only accepted fields: any other field is refused with `400` and
code `unknown_field`, naming it. What a start from a template or another Site
copies is described in
[Start a site from a template or another site](../settings/#start-a-site-from-a-template-or-another-site). `id` and `language` work as in
[`create_site`](../settings/#create_site): without `id` the Site id is the
kebab-case name, and a taken `id` answers `409` `site_id_taken`; `language` is a
BCP 47 tag that sets `<html lang>`, by default `en`. `access_group` chooses the
[access group](#access-groups) the new Site joins.

A personal connection follows the portal's rule for creating a Site. Without
an external access provider every member of the Organization may; with one,
the person needs a role in the Organization and the provider's
`typeroll.site.create` in a group as an internal member, and anyone else gets
`403` `site_create_not_allowed`. A member who is not an owner or administrator
starts from another Site only when they may open it, and from the collection
only with design rights, as in the portal (`404` `site_source_not_found`
otherwise).

The two workflow starts return `201` with `site` and `workflow`; follow the run
with `get_workflow` on the new Site. A migration start checks import storage
before anything is created. An AI plan start checks that the Organization's own
AI key covers new Sites (a key and site access **All sites**); otherwise it
returns `403` with code `ai_not_enabled` and creates nothing.

## Built-in AI assistant

The portal's AI chat uses the Organization's own Anthropic API key on the Sites
an owner or admin chooses. MCP and the API never depend on it.

| Action                     | MCP tool                              | API route below `/api/v1`                          | Permission       |
| -------------------------- | ------------------------------------- | -------------------------------------------------- | ---------------- |
| Read status                | `read_organization_ai_settings`       | `GET /organization/ai`                             | Organization key |
| Add or replace a key       | `set_organization_ai_key`             | `PUT /organization/ai/key`                         | Organization key |
| Remove the key             | `remove_organization_ai_key`          | `DELETE /organization/ai/key`                      | Organization key |
| Choose Sites               | `set_organization_ai_site_access`     | `PUT /organization/ai/site-access`                 | Organization key |
| Set the second check       | `set_organization_ai_review`          | `PUT /organization/ai/review`                      | Organization key |
| Choose the models          | `set_organization_ai_models`          | `PUT /organization/ai/models`                      | Organization key |
| Add another provider's key | `set_organization_ai_provider_key`    | `PUT /organization/ai/providers/{provider}/key`    | Organization key |
| Remove it                  | `remove_organization_ai_provider_key` | `DELETE /organization/ai/providers/{provider}/key` | Organization key |
| Read usage and cost        | `read_organization_ai_usage`          | `GET /organization/ai/usage`                       | Organization key |

A personal connection needs an Organization where the person is an owner or
admin. The key is verified with Anthropic before it is stored and is never
returned; prefer entering it in the portal. The second check
(`review_changes`, on by default) lets a small model read the assistant's
changes once per message that changed something, on the Organization's key; it
never edits or blocks. `set_organization_ai_models` chooses a model family
for the assistant (`assistant`) and for the second check (`review`) by the
family id that `read_organization_ai_settings` lists (for example
`claude-sonnet` or `gpt-sol`); the families come from the model catalog of the
installed Core release, the newest model of the family is used, and a newer
model arrives with a Core release. A family of another provider needs that
provider's key first (`set_organization_ai_provider_key`, for example
`openai`).
`read_organization_ai_usage` returns what the keys have cost in the last 30
days (`period: "30d"`, the default) or a calendar month (`YYYY-MM`, UTC): the
total and the cost per Site, key, purpose and model, as an estimate in US
dollars from list prices.
Details and error codes are in
[Set up the built-in AI assistant](../../guides/ai-assistant/).

## Publishing connections

GitHub and Cloudflare connection status, disconnecting, connecting Cloudflare
with a customer API token, and finishing media storage are described in
[Connect your accounts](../../guides/customer-publishing/#api-and-mcp).
OAuth sign-in and GitHub App installation remain browser steps:
`read_organization_publishing_connections` returns `connect_urls` for the person
who completes them.

When GitHub is not connected, `diagnose_organization_github_connection`
(`GET /publishing/github-diagnosis`) explains why: the organization's outcome
and each blocker with who must act (`you`, `github_owner`, `publisher` or
`typeroll_admin`) and one action, plus the saved installation once connected. A
person's unfinished attempt and their GitHub accounts stay in their GitHub card.
Relay the message and link to the person; sign-in, installation and account
changes happen at `connect_url`. `recheck: true` re-checks a connected installation with
the App's own access. Every code is explained in
[GitHub connection troubleshooting](../../guides/github-troubleshooting/).

When Cloudflare is not connected, `diagnose_organization_cloudflare_connection`
(`GET /publishing/cloudflare-diagnosis`) explains why for the Organization's
connection or, with `hosting_group_id`, a Hosting Group: the outcome and each
blocker with who must act (`you`, `cloudflare_account_admin`,
`organization_admin`, `publisher` or `typeroll_admin`) and one action, plus the
saved account once connected. An organization API key cannot join a Cloudflare
account another Organization already uses (`claimed_by_other_organization`): an
owner or admin of that Organization connects it in a browser and confirms
sharing it. A
person's unfinished sign-in and the accounts they authorized stay in their
Cloudflare card. `recheck: true` re-verifies a saved connection with its own
authorization. Its `permissions` (and `cloudflare_permissions` in
`read_organization_publishing_connections`) report the optional capabilities
`analytics_provisioning`, `analytics_reports` and `redirect_rules` with their
missing scopes and the one **Approve update** that adds them; see
[Cloudflare permissions](../../guides/customer-publishing/#cloudflare-permissions). Every code is explained in
[Cloudflare connection troubleshooting](../../guides/cloudflare-troubleshooting/).

## Hosting Groups

A Hosting Group is a Cloudflare account and site address base that Sites
publish to. Every Organization has a Default group that uses the Organization's
own Publishing connection. Media storage and GitHub stay shared across groups.
See [Connect your accounts](../../guides/customer-publishing/).

| Action                                    | MCP tool                       | Permission       |
| ----------------------------------------- | ------------------------------ | ---------------- |
| List groups and their connection status   | `list_hosting_groups`          | Organization key |
| Create or rename a group                  | `save_hosting_group`           | Organization key |
| Connect or disconnect a group's account   | `connect_hosting_group`        | Organization key |
| Read a Site's group and eligible groups   | `read_site_hosting_group`      | Site key         |
| Move an unpublished Site to another group | `set_site_hosting_group`       | Site admin       |
| Move a published Site to another group    | `guide_site_hosting_migration` | Site admin       |

- `save_hosting_group` takes `name`, `sites_domain` and `dns_mode`, plus `id`
  and `revision` when updating. It does not move existing Sites, media or
  traffic.
- `connect_hosting_group` takes `action`, `hosting_group_id` and the `revision`
  from `list_hosting_groups`, plus `account_id` and `api_token` when connecting.
  The hosting token needs no R2 access. Credentials are encrypted and never
  returned. A Cloudflare account another Organization already uses cannot be
  joined with an API key (`claimed_by_other_organization`).
- `read_site_hosting_group` lists the owning Organization's groups only to
  that Organization. A caller that reaches the Site through a share sees only
  the Site's selected group.
- `set_site_hosting_group` takes `hosting_group_id` and the
  `previous_group_id` from `read_site_hosting_group`. It needs site admin
  permission in the Organization that owns the Site; a caller that reaches the
  Site through a share is refused with 403, however privileged the share. A
  published Site, or one with an active build, needs a hosting migration
  instead and is rejected with `hosting_migration_required`, which names
  `guide_site_hosting_migration`.
- `guide_site_hosting_migration` moves a published Site to another Hosting
  Group's Cloudflare account without rebuilding it. It takes `action` (`check`,
  `start`, `create_zone`, `review_dns`, `apply_dns`, `approve`,
  `expect_activation`, `check_activation`, `rollback`, `cleanup`, `finish`,
  `cancel`, `retry`), and as the action needs `hosting_group_id`, `mode`
  (`dns_switch` or `zone_moves`), `migration_id`, `plan_digest`,
  `acknowledge_manual_items`, `confirm_live_domains`,
  `accept_validation_window`, `accept_activation_gap` and
  `validation_timeout_minutes`. Every response names the single `next_action`.
  Steps that affect the live site need `confirm_live_domains: true` after the
  owner approved them. See
  [Move a site to another hosting account](../../guides/move-a-site-to-another-hosting-account/).

## Build engines

Publications are built by an organization build engine in the Organization's
own Cloudflare or GitHub account. Read its state with
`read_organization_build_engine`; every change below takes the `revision` from
that read and needs an organization key.

| Action                                         | MCP tool                                |
| ---------------------------------------------- | --------------------------------------- |
| Prepare or update an engine and verify it      | `setup_organization_build_engine`       |
| Check permissions and qualification            | `check_organization_build_access`       |
| Check GitHub Actions and Workflows permissions | `check_organization_github_permissions` |
| Choose the engine for new publications         | `select_organization_build_provider`    |
| Keep the build engine updated automatically    | `set_organization_build_auto_update`    |
| Cancel an active GitHub build                  | `cancel_organization_build`             |

- `setup_organization_build_engine` prepares the selected provider's engine and
  starts an isolated execution and artifact-transfer check. It does not change
  the default provider. Read the engine status until verification finishes.
- `check_organization_build_access` returns the exact permissions or
  qualification steps still missing. It does not enable builds. Omitting
  `provider` checks Cloudflare. For GitHub it also confirms the generated runner
  repository and its build workflow still exist: if either was deleted on
  GitHub, the engine shows `setup_required` with `runner_repo_missing` or
  `runner_workflow_missing`, and `setup_organization_build_engine` with
  `provider: "github"` recreates it. `read_organization_build_engine` reports
  the same, checking GitHub at most once a minute.
- `check_organization_github_permissions` checks a connected GitHub account
  without reconnecting. It tells an update the owner can approve apart from
  permissions Typeroll has not requested yet. For a missing or failing
  connection use `diagnose_organization_github_connection`.
- `select_organization_build_provider` switches new publications to a verified
  engine. Builds already started keep their provider, source and version.
- `set_organization_build_auto_update` turns automatic engine updates on or off
  (`enabled`, plus `selection.revision` from `read_organization_build_engine`).
  When on, the next publication that finds an outdated Cloudflare or GitHub
  engine updates it and runs its verification build before building the site.
  If verification fails, the previous engine is restored and the publication
  continues on it. A build that fails in a way the newer engine is known to fix
  is updated and built once more. The deploy status reports what happened in
  `engine_update`. New organizations start with it on; existing ones opt in.
- `cancel_organization_build` cancels an active GitHub build by its `key` from
  `active_jobs`. The attempt can no longer publish. Completed builds cannot be
  cancelled.

### Local builds and build agents

Available from Core 0.3.80. The Typeroll Build Agent app builds
publications on a person's own computer, with the cloud engine as fallback.
See [Build on your own computer](../../guides/build-on-your-own-computer/).
These tools need an organization API key, or a personal connection, of an
Organization owner or admin.

| Action                                             | MCP tool                              | API route below `/api/v1`                    |
| -------------------------------------------------- | ------------------------------------- | -------------------------------------------- |
| Turn local builds on or off and choose their Sites | `set_organization_local_builds`       | `POST /publishing/builds` (`local_builds`)   |
| List build agents and their state                  | `list_organization_build_agents`      | `GET /publishing/build-agents`               |
| Read one build agent                               |                                       | `GET /publishing/build-agents/{agent_id}`    |
| Deactivate or activate a build agent               | `set_organization_build_agent_active` | `POST /publishing/build-agents/{agent_id}`   |
| Revoke a build agent                               | `revoke_organization_build_agent`     | `DELETE /publishing/build-agents/{agent_id}` |

- `read_organization_build_engine` (`GET /api/v1/publishing/builds`) returns
  the settings in `local_builds`: `{ enabled, sites, fallback_ms }`. `sites` is
  `"all"` or a list of Site ids; `fallback_ms` is 15000 to 600000 (default
  60000). Each active job has `runner`: null for the cloud engine, or
  `{ type: "agent", agent_id, name }` while an agent builds it. A step kept for
  agents has `queue.state` `waiting_for_build_agent` with `fallback_at`.
- `set_organization_local_builds` takes `revision` (`selection.revision`) and
  any of `enabled`, `sites` and `fallback_ms`; omitted fields keep their value.
  A stale revision answers `409 build_settings_changed` with
  `details.current_revision`. Invalid settings answer `400 local_builds_invalid`,
  and a Site outside the Organization `400 local_builds_unknown_site`.
- `list_organization_build_agents` returns
  `{ agents, local_builds, online_window_ms }`. Each agent has its `id`,
  `name`, `platform`, `arch`, `app_version`, `concurrency`, `scope`
  (Organization or one Site),
  `status` (`online`, `busy`, `offline`, `deactivated` or `revoked`),
  `last_heartbeat_at`, free slots, container engine, `current_work`,
  `deactivated_at` and, once revoked, `revoked_reason` (`revoked`,
  `grant_revoked` or `role_removed`). An agent's sign-in has no time limit. No secrets are returned.
- `set_organization_build_agent_active` takes `agent_id` and `active` and
  returns `{ agent }`. A deactivated agent gets no builds and stops the ones it
  runs, which start again on another agent or the cloud engine. Its sign-in is
  kept. A revoked agent answers `409 build_agent_revoked`.
- `revoke_organization_build_agent` takes `agent_id` and returns
  `{ revoked: true, agent }`. It also revokes the agent's sign-in; the agent
  stops at its next request.

## Analytics across Sites

| Action                          | MCP tool                      | API route below `/api/v1`      | Permission       |
| ------------------------------- | ----------------------------- | ------------------------------ | ---------------- |
| List Sites with Analytics state | `list_organization_analytics` | `GET /organization/analytics`  | Organization key |
| Turn Analytics on or off        | `set_organization_analytics`  | `POST /organization/analytics` | Organization key |

Approving Cloudflare permissions enables Analytics for no Site. Changes apply
only to the listed Sites, each as `update_app` would, with one result per Site.
Details are in [Analytics](../../apps/analytics/#choose-sites-across-the-organization).

## What stays in the portal

- **Creating an Organization.** An Organization is owned by a signed-in person,
  and an API key belongs to exactly one Organization, so a key cannot create or
  own another one.
- **Joining an Organization and switching between Organizations.** Both act on
  a person's sign-in session. Agents create the invite; the person redeems it.
  The same holds for a site invite.
- **OAuth sign-in** to GitHub and Cloudflare, which is bound to the person and
  browser that start it.
