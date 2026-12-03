---
title: Organization, Access and Workflow Tools
description: Manage API keys, site sharing, invites, workflows and new sites through MCP or the authenticated API, with the same permissions as the portal.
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

| Action                     | MCP tool                      | API route below `/api/v1`                | Permission        |
| -------------------------- | ----------------------------- | ---------------------------------------- | ----------------- |
| List a Site's keys         | `list_api_keys`               | `GET /sites/{site}/api-keys`             | Admin on the Site |
| Revoke a site key          | `revoke_api_key`              | `DELETE /sites/{site}/api-keys/{key_id}` | Admin on the Site |
| List organization keys     | `list_organization_api_keys`  | `GET /organization/api-keys`             | Organization key  |
| Revoke an organization key | `revoke_organization_api_key` | `DELETE /organization/api-keys/{key_id}` | Organization key  |

New API keys are created only in the portal (**Site settings → API keys** or
**Organization settings → API keys**), where the token is shown once to the
person creating it. Organization keys are created, listed and revoked in the
portal by organization owners and admins only, also in Organizations that do not
enforce member roles. The API and MCP do not create keys, so a secret never lands
in an agent's conversation, a tool log or a chat history; `POST` to these routes
returns `403` saying where to create one. Lists return metadata only: id, name,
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

## Invite people to the Organization

`create_organization_invite` (`POST /api/v1/organization/invites`, body
`{ "ttl_days": 14, "max_uses": 3, "email": "person@example.com", "role": "builder" }`,
every field optional) returns the invite `id`, a signed `invite_url` and its `expires_at`.
The lifetime is 1–30 days, 7 by default. `max_uses` (1–50, default 1) lets
several people use one link, and `email` accepts only a person signed in with
that address. The invited person opens the link, signs in and joins with
`role`: `editor` (the default), `builder` or `admin`, never `owner`. The same
options work for a portal invite.

`list_organization_invites` (`GET /api/v1/organization/invites`) lists the
invites, newest first, with their `id`, `state` (`active`, `used`, `expired` or
`revoked`), `email`, `created_by`, `created_at`, `expires_at`, `max_uses`,
`used_count` and `revoked_at`, never the link. `revoke_organization_invite`
(`DELETE /api/v1/organization/invites/{invite_id}`) stops a link immediately;
people who already joined keep their membership. All three need an organization
key; a site-scoped key gets `403`.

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
with an organization key:

| Start                   | MCP tool                  | API route below `/api/v1`        | Body                                                           |
| ----------------------- | ------------------------- | -------------------------------- | -------------------------------------------------------------- |
| Blank Site              | `create_site`             | `POST /sites`                    | `name`, optional `id`, `domain`, `language`                    |
| From a template or Site | `create_site`             | `POST /sites`                    | `name`, `from`, optional `options`, `id`, `domain`, `language` |
| Migrate from WordPress  | `create_site_and_migrate` | `POST /sites/create-and-migrate` | `name`, `wp_url`, optional `helper_api_key`, `id`, `language`  |
| Plan a new site with AI | `create_site_and_plan`    | `POST /sites/create-and-plan`    | `name`, `business_description`, optional `id`, `language`      |

These are the only accepted fields: any other field is refused with `400` and
code `unknown_field`, naming it. What a start from a template or another Site
copies is described in
[Start a site from a template or another site](../settings/#start-a-site-from-a-template-or-another-site). `id` and `language` work as in
[`create_site`](../settings/#create_site): without `id` the Site id is the
kebab-case name, and a taken `id` answers `409` `site_id_taken`; `language` is a
BCP 47 tag that sets `<html lang>`, by default `en`.

The two workflow starts return `201` with `site` and `workflow`; follow the run
with `get_workflow` on the new Site. A migration start checks import storage
before anything is created. An AI plan start checks that the Organization's own
AI key covers new Sites (a key and site access **All sites**); otherwise it
returns `403` with code `ai_not_enabled` and creates nothing.

## Built-in AI assistant

The portal's AI chat uses the Organization's own Anthropic API key on the Sites
an owner or admin chooses. MCP and the API never depend on it.

| Action               | MCP tool                          | API route below `/api/v1`          | Permission       |
| -------------------- | --------------------------------- | ---------------------------------- | ---------------- |
| Read status          | `read_organization_ai_settings`   | `GET /organization/ai`             | Organization key |
| Add or replace a key | `set_organization_ai_key`         | `PUT /organization/ai/key`         | Organization key |
| Remove the key       | `remove_organization_ai_key`      | `DELETE /organization/ai/key`      | Organization key |
| Choose Sites         | `set_organization_ai_site_access` | `PUT /organization/ai/site-access` | Organization key |

A personal connection needs an Organization where the person is an owner or
admin. The key is verified with Anthropic before it is stored and is never
returned; prefer entering it in the portal. Details and error codes are in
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

| Action                                    | MCP tool                  | Permission       |
| ----------------------------------------- | ------------------------- | ---------------- |
| List groups and their connection status   | `list_hosting_groups`     | Organization key |
| Create or rename a group                  | `save_hosting_group`      | Organization key |
| Connect or disconnect a group's account   | `connect_hosting_group`   | Organization key |
| Read a Site's group and eligible groups   | `read_site_hosting_group` | Site key         |
| Move an unpublished Site to another group | `set_site_hosting_group`  | Site admin       |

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
  instead and is rejected.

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
  `provider` checks Cloudflare.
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

In development for the next Core release. The Typeroll Build Agent app builds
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
- **OAuth sign-in** to GitHub and Cloudflare, which is bound to the person and
  browser that start it.
