// Custom-domain lifecycle tools. Wrap the four /api/v1/sites/{id}/domain/*
// routes so an agent can read, attach, poll, or remove a
// custom domain through MCP. Admin-only on the server side; site-scoped
// keys are implicitly admin, org-scoped keys forward the share's
// permission.
//
// State machine recap (see docs/domain-lifecycle-plan.md):
//
//   no domain   ──add_domain──▶  pending
//   pending     ──poll_domain──▶ pending | verified | failed
//   any state   ──remove_domain──▶ no domain
//
// `production_url` on the site response (list_sites / read_site) only
// reflects the custom domain when status === 'live'. Until then,
// agents should send users to the fallback URL.

import { z } from 'zod';
import { ok, withErrorBoundary, type ToolDef } from './helpers.js';

export const domainTools: ToolDef[] = [
  {
    name: 'onboard_publishing_domain_zone', noSite: true,
    description: 'Organization-admin DNS onboarding for a site owned by that organization. Create a zone in its Hosting Group account, start a Cloudflare DNS scan, review the discovered records against current public DNS and existing zone records, then apply a reviewed plan as DNS only. Nameservers are returned for the human registrar step; never changed automatically. A scan is incomplete: confirm the full old-provider inventory, especially MX/SPF/DKIM/DMARC, before applying. Existing conflicting records are never replaced. Only pending zones can import records; active zones use normal domain management.',
    inputSchema: { site_id: z.string(), zone_name: z.string(), action: z.enum(['create_zone', 'scan_dns', 'review_dns', 'apply_dns']), plan_revision: z.string().optional(), confirm_inventory: z.boolean().optional() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/domain-onboarding', args))),
  },
  {
    name: 'guide_publishing_domain_change',
    description: 'Guide a site domain move. The prepare, approve and rollback actions publish the site or switch its live traffic, so they need the publish capability on the site on top of admin permission (403 capability_required otherwise); the other actions need admin permission. Start with check: returns hosting, zone, nameserver, certificate, permission, publishing, redirect capacity, candidate_noindex and candidate checks, current phase, next action and an explicit switch summary. candidate_noindex blocks prepare and approve while site settings, the last publication or the candidate tell search engines not to index or follow the site (next_action resolve_noindex): the temporary address is already blocked from indexing by Typeroll, so prepare with confirm_disable_noindex: true to turn it off and build an indexable candidate in one step, or pass allow_noindex_launch: true to launch hidden on purpose. A check pages_domain_elsewhere:<host> means another Cloudflare Pages project in the hosting account already has the future website host as a custom domain (details.attached_project names it): Cloudflare would refuse to attach it, so remove it from that project first; can_prepare is false until then, and a prepare that still meets it fails with pages_domain_attached_elsewhere instead of a general provider error. Saving future hosts is inert. Prepare republishes the last public content on main with the new origins, replacing the current site before DNS changes; newer unpublished CMS edits are excluded. Later normal publications retain the new origins. While the prepared candidate waits for approval and Cloudflare has not validated its hosts, check re-reads the Pages custom domains and DNS (read only, at most once a minute), so its checks and next_action are current; next_action refresh means the candidate still waits for Cloudflare: call action refresh to re-read now (no build, no DNS change) or check again later. On a live site, next_action refresh with the check stale_preparation means the site still stores an earlier domain change that asks for an approval and is not its live publication: action refresh removes it (no build, publication or DNS change; the answer has stale_preparation.cleared and candidate_id, and repeating it is harmless), and the next publication that goes live removes it too. A domain change that is the live publication is kept (cleared false, kept current_publication), with the DNS records it lists. Refresh answers 409 domain_rollback_available while the last traffic switch can still be rolled back, 409 publication_in_progress while a publication runs and 409 domain_revision_conflict when revision or candidate_id is not the stored one. A check with status info asks for nothing: website_record_not_proxied:<host> says that the live website record is DNS only, so the zone\'s rules do not act on the host; no action is required unless you want Cloudflare\'s proxy features, and it never blocks an action. Approve also re-reads a pending preparation before it decides. Approve changes DNS for the same main artifact without another build. Adding redirect hosts preserves the main artifact. Approve requires explicit user approval of the switch summary and any validation interruption. Automatic DNS is journaled and rolled back after a failed check or the agreed deadline; later external edits require manual attention. Rollback requests restoration through the serialized publication chain. After go-live, Typeroll re-checks who serves the website and redirect hosts at about 2, 10 and 30 minutes; next_action remove_other_host (with traffic_live false and a serving check) means another provider answers the host, typically a previous host\'s Cloudflare for SaaS hostname that outranks the customer\'s DNS: remove the domain from that host\'s dashboard, then check again. Live website hosts are then checked daily. A switch goes live when the website host\'s Cloudflare Pages custom domain is active, or when the host already answers its home page with this publication\'s X-Typeroll-Publication (Cloudflare\'s API status can lag minutes behind; recorded as job pages_domain.served_at). Such a host first waits up to 3 minutes for Cloudflare to report the address active, in the phase activating <host>, because browsers cannot connect over HTTPS while the certificate of a new custom domain is issued; a job that finishes without that confirmation says so in verification_message. Otherwise it fails with pages_domain_not_active at the validation deadline (validation_timeout_minutes, default 30) and automatic DNS is restored. A host that serves the publication is never rolled back at the deadline. Before approval, a check previous_host_saas:<host> (host_checks warning previous_host_saas_hostname, also in switch_summary.previous_host) means the current host (for example Kinsta) still holds the domain as a Cloudflare for SaaS hostname, which blocks Pages validation: tell the user to remove the domain there right before or right after the switch, inside the validation window. After go-live, next_action retry_validation (check pages_domain:<host>, traffic_live false) means the Pages custom domain is not active (pending or deactivated, visitors typically get HTTP 522): make sure the previous host released the domain, then call action retry_validation. It is idempotent: it re-checks the host and asks Cloudflare to retry validation (never a DNS change), at most once a minute. Previous website addresses (such as the temporary sites address) get a 301 through one Single Redirect rule per new website host in their zone; check reports host_checks warnings redirect_rule_quota (the zone\'s rule quota is full, Free plan: 10) or redirect_permission_missing with a remedy before approval. A refused write never blocks or rolls back the switch: the old address keeps noindex, previous_hosts records the issue code, and next_action repair_previous_host_redirects re-creates missing redirects without a build or DNS change once the remedy is applied (idempotent; safe to repeat). The www counterpart of the website host (example.com for www.example.com, and the other way round) redirects to it by default without being listed in redirect_hosts: check lists it as www_redirect:<host> and in implicit_redirects (source "default"); the next normal publication of the live site, or repair_previous_host_redirects, adds it to the same Single Redirect rule without a build or DNS change. A counterpart that serves something else is never taken over (warning www_redirect_host_in_use); save with www_redirect: false to opt out. When redirects exceed the Cloudflare Pages limits after expansion, redirect_capacity details.bulk_redirects is the overflow count, computed as prepare computes it from the last publication (generated media path, media forward and removed page redirects included), and check bulk_redirects_need_proxied_record explains that Cloudflare Bulk Redirects act only on proxied traffic: details.record proxied (proxied now), proxied_at_cutover (automatic DNS: the approved switch creates the proxied record; preparing does not need it proxied while it still serves the old website) or owner_must_proxy (status external: with external DNS, whoever switches must create the record proxied; the switch does not go live while it is DNS only, bulk_redirect_record_not_proxied). details.blocker { code, message, next_step } is what prepare would refuse with now. External DNS remains the caller’s responsibility. check also returns host_plan and one host_decision:<host> check per host of the domain: a host that answers today without a decision blocks prepare and approve (host_decision_required) until it is a redirect host or listed in excluded_hosts with a reason. After an approved switch every host is asked for /, /sitemap.xml, /robots.txt, /wp-login.php and a random address over https and http: the website host must answer from Typeroll and each redirect host with a 301 to it; if another server still answers at the deadline the switch fails with host_not_served_by_platform and the DNS of every switched host is restored together.',
    inputSchema: {
      action: z.enum(['check', 'preview', 'save', 'prepare', 'refresh', 'approve', 'rollback', 'retry_validation', 'repair_previous_host_redirects']),
      revision: z.string().optional(), candidate_id: z.string().optional(),
      website_host: z.string().nullable().optional(), media_host: z.string().nullable().optional(), media_path_prefix: z.string().optional(),
      redirect_hosts: z.array(z.string()).max(4).optional(), dns_mode: z.enum(['automatic', 'external']).optional(),
      excluded_hosts: z.array(z.object({ host: z.string(), reason: z.string().max(200) })).optional().describe('For save: hosts of the domain left out of the switch on purpose, each with the reason it stays where it is. The whole list is replaced; omit to keep the saved one. See host_plan in check.'),
      www_redirect: z.boolean().optional().describe('For save: false stops the default redirect of the www counterpart (example.com ↔ www.example.com) to the website host; true restores it. Omit to keep the saved value.'),
      confirm_rebuild: z.boolean().optional(), accept_validation_window: z.boolean().optional(),
      validation_timeout_minutes: z.number().int().min(5).max(45).optional().describe('For approve: minutes after the traffic change within which the website host must go live before automatic DNS is restored. Default 30.'),
      confirm_disable_noindex: z.boolean().optional().describe('For prepare: Turn off sitewide_noindex and sitewide_nofollow (and remove noindex from a robots meta tag in scripts_head) in the site settings and build the candidate indexable for the new website host in the same step, without a separate publication. Use this after the user confirms the site should be found by search engines; it satisfies the candidate_noindex blocker.'),
      allow_noindex_launch: z.boolean().optional().describe('For prepare and approve: set only when Search engines are told to skip this site (sitewide_noindex, sitewide_nofollow or a robots noindex meta in scripts_head) and you deliberately want to launch it hidden. Without it, a site with authored noindex is rejected with candidate_noindex. Typeroll already blocks indexing of the temporary address, so sitewide_noindex is not needed during migration; normally turn it off and publish instead.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'publishing/domain-guide', args))),
  },
  {
    name: 'read_organization_publishing_connections', noSite: true,
    description: 'Read the Organization\'s GitHub and Cloudflare publishing connections: status, revision (needed to change or disconnect), account identity, media_ready, media migration, github_setup (app_configured, encryption_available) and connect_urls. Requires an organization API key; never returns credentials. GitHub sign-in/App installation and Cloudflare OAuth need a person in a browser: give the user the matching connect_urls link (an organization owner or admin completes it), then read again. When GitHub is not connected, call diagnose_organization_github_connection to learn why and who must act; for Cloudflare, call diagnose_organization_cloudflare_connection. cloudflare_permissions lists, per Hosting Group, the optional capabilities of its Cloudflare connection (analytics_provisioning, analytics_reports, redirect_rules, bulk_redirects, transport_compression) with status available, approval_required, not_offered, unknown (API token) or connection_required, the exact missing_scopes, and permission_update: one "Approve update" at connect_url that an owner or admin approves once for every connection of the Organization using that Cloudflare account. Read it before update_app (Analytics) or set_publishing_domains (redirect_hosts). cloudflare.permission_issue (from Core 0.3.130) is null, or a permission a build engine or media transfer setup found missing on the Default connection: missing_permissions [workers_scripts_write] (Workers Scripts: Edit), checked_at, source, http_status, auth_method, message and action approve_permissions (an owner or admin selects Approve in Cloudflare at connect_urls.cloudflare and signs in once; it replaces an API token too and keeps hosting, media and R2 keys) or rotate_api_token (only when cloudflare_setup.available is false: the owner replaces the token, with that permission, under Rotate API and R2 keys there).',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('publishing/connections'))),
  },
  {
    name: 'disconnect_organization_publishing_provider', noSite: true,
    description: 'Disconnect the Organization\'s GitHub or Cloudflare publishing connection at the revision from read_organization_publishing_connections. Erases stored credentials; does not delete repositories, buckets, media, DNS or published sites, but publishing through that provider stops until reconnected. To use a different GitHub account, no disconnect is needed: an owner or admin selects Change in the browser, and confirms the switch when published sites use the current account; existing repositories are not moved. A GitHub account another Organization uses is never offered. Requires an organization API key and the user\'s explicit go-ahead.',
    inputSchema: { provider: z.enum(['github', 'cloudflare']), revision: z.string(), hosting_group_id: z.string().optional().describe('Omit for the organization (Default) connection.') },
    handler: withErrorBoundary(async ({ provider, ...body }, { client }) => ok(await client.rootDelete(`publishing/connections/${provider}`, body))),
  },
  {
    name: 'connect_organization_cloudflare', noSite: true,
    description: 'Connect the Organization\'s default Cloudflare account without a browser, using a customer Cloudflare API token plus R2 access keys for an existing private bucket. Verifies the account, Pages access and the bucket before saving; credentials are encrypted and never returned. Requires an organization API key and the current revision. Reconnecting must keep the same account and bucket. An account another Organization already uses cannot be joined with an API key (claimed_by_other_organization): an owner or admin of that Organization connects it in the browser and confirms sharing it; the bucket must not be another Organization\'s. For additional Hosting Groups use connect_hosting_group.',
    inputSchema: {
      revision: z.string(), account_id: z.string().regex(/^[a-f0-9]{32}$/), bucket: z.string(),
      api_token: z.string(), access_key_id: z.string(), secret_access_key: z.string(),
    },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/connections/cloudflare', { ...args, action: 'connect' }))),
  },
  {
    name: 'prepare_organization_media_storage', noSite: true,
    description: 'Create or reuse the Organization\'s private and public R2 media buckets in the connected Cloudflare account and configure upload CORS and lifecycle rules. Run after Cloudflare is connected and before save_organization_media_access. Requires an organization API key and the current Cloudflare revision. Idempotent.',
    inputSchema: { revision: z.string() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/connections/cloudflare', { ...args, action: 'prepare_media' }))),
  },
  {
    name: 'save_organization_media_access', noSite: true,
    description: 'Save and verify the Cloudflare R2 Access Key ID and Secret Access Key for the prepared media buckets (not the Cloudflare API token). Marks media storage ready, which imports require. The first activation moves existing media site by site; new keys for ready storage resume only stopped site migrations. Requires an organization API key and the current Cloudflare revision. Keys are encrypted and never returned.',
    inputSchema: { revision: z.string(), access_key_id: z.string(), secret_access_key: z.string() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/connections/cloudflare', { ...args, action: 'save_media' }))),
  },
  {
    name: 'check_organization_github_permissions', noSite: true,
    description: 'Check live GitHub build permissions (Actions and Workflows) of an already connected GitHub account without disconnecting or reconnecting. Requires an organization API key. Distinguishes an update the organization owner can approve from permissions Typeroll has not requested yet. Returns the existing installation approval URL only when actionable; does not enable a build engine. For a GitHub connection that is missing or failing, use diagnose_organization_github_connection.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('publishing/github-permissions'))),
  },
  {
    name: 'diagnose_organization_github_connection', noSite: true,
    description: 'Explain why the Organization\'s GitHub publishing connection is or is not working and who must do what next. Returns the Organization\'s state: diagnosis.outcome (connected, needs_attention, choose, action_required, waiting_on_owner, sign_in_required, retryable_error or unavailable), blockers, and the saved installation once connected. A person\'s unfinished attempt and their GitHub accounts stay in their own browser session. Each blocker has a code, who must act (you = the person connecting, github_owner, publisher = operator of this Typeroll installation, typeroll_admin), a message and one action: a github.com or documentation link, or a browser step (sign_in, install, retry, confirm_account_change) completed at connect_url. Read only, except recheck: true re-checks a connected installation (suspension, repository access, permissions) with the App\'s own authority. Only select repositories is supported: diagnosis.repository_access lists the three ways to give access on GitHub\'s installation page (placeholder, existing, all), each with a label, one-line summary and instruction; a repository_not_selected blocker names the existing repositories to select. An API key cannot sign in to GitHub; relay the message and link to the user. Requires an organization API key; never returns credentials.',
    inputSchema: { recheck: z.boolean().optional().describe('Re-check the connected installation with the publisher App before answering.') },
    handler: withErrorBoundary(async ({ recheck }, { client }) => ok(await client.rootGet(`publishing/github-diagnosis${recheck ? '?recheck=true' : ''}`))),
  },
  {
    name: 'diagnose_organization_cloudflare_connection', noSite: true,
    description: 'Explain why a Cloudflare hosting connection (the Organization\'s Default Hosting Group, or hosting_group_id from list_hosting_groups) is or is not working and who must do what next. Returns the Organization\'s state: diagnosis.outcome (connected, needs_attention, choose, action_required, sign_in_pending, sign_in_required, retryable_error or unavailable), blockers, and the saved account once connected. A person\'s unfinished sign-in and the Cloudflare accounts they authorized stay in their own browser session. Each blocker has a code (for example oauth_cancelled, permissions_missing with missing_permissions, pages_access_denied, account_choice_expired, locked_to_account), who must act (you = the person connecting, cloudflare_account_admin, organization_admin = owner or admin of the Organization that already uses a shared account, publisher = operator of this Typeroll installation, typeroll_admin), a message and one action: a dash.cloudflare.com or documentation link, or a browser step (sign_in, retry) completed at connect_url. Read only, except recheck: true re-verifies a saved connection (authorization renewal, account access, Cloudflare Pages access, granted permissions) with its own authorization. An API key cannot sign in to Cloudflare; relay the message and link to the user. `permissions` reports the connection\'s optional capabilities (analytics_provisioning, analytics_reports, redirect_rules, bulk_redirects, transport_compression), their missing_scopes and the single permission_update next step; approving it enables Analytics for no Site. Requires an organization API key; never returns credentials.',
    inputSchema: {
      hosting_group_id: z.string().optional().describe('Omit for the organization (Default) connection.'),
      recheck: z.boolean().optional().describe('Re-verify a saved connection before answering.'),
    },
    handler: withErrorBoundary(async ({ hosting_group_id, recheck }, { client }) => {
      const query = new URLSearchParams({ ...(hosting_group_id ? { hosting_group: hosting_group_id } : {}), ...(recheck ? { recheck: 'true' } : {}) }).toString();
      return ok(await client.rootGet(`publishing/cloudflare-diagnosis${query ? `?${query}` : ''}`));
    }),
  },
  {
    name: 'setup_organization_build_engine', noSite: true,
    description: 'Prepare or update the organization Cloudflare or GitHub build engine and start its isolated execution and artifact-transfer check. Use the selected provider’s engine revision. Setup does not change the organization’s default provider. Requires an organization API key and current revision. Keeps site repositories, branches and Hosting Groups separate. Read the engine status until verification finishes. A 409 build_settings_changed means the revision moved (every check, setup, verification and automatic update rotates it): retry once with body.details.current_revision.',
    inputSchema: { revision: z.string(), provider: z.enum(['cloudflare', 'github']).optional() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/builds', { ...args, action: 'setup' }))),
  },
  {
    name: 'read_organization_build_engine', noSite: true,
    description: 'Read the selected provider, saved Cloudflare and GitHub build engines, and active jobs for the organization (each with job_id, site_id, kind and status: queued, running, or publishing while a built publication uploads and verifies; image preparation jobs are media-…). A queued job also has queue (the same object as get_deploy_status build_progress.queue: waiting_for_provider while the provider has not started a runner yet, waiting_for_other_builds while other jobs in this organization go first) and phase, its message; queueing is normal, do not retrigger. A job stays listed until its deploy reaches a final status, except a domain switch that is built and verified and only waits for DNS approval: it is listed under awaiting_approval, uses no build capacity, and does not block other sites from publishing. selection.auto_update says whether outdated engines are updated by the next publication (set_organization_build_auto_update); local_builds { enabled, sites, fallback_ms } says which Sites local build agents build (set_organization_local_builds, list_organization_build_agents), an active job has runner { type: agent, agent_id, name } while a build agent runs it, and a queued job kept for a build agent has queue.state waiting_for_build_agent with fallback_at, when the cloud engine builds it instead; each engine (and the selected one at the top level) has node_version (the Node.js version its builds run on) and required_node_version (the one this Typeroll builds with), update_available (boolean) and update_reason: engine_source_changed (older code than this Typeroll; publishing still works) or capability_missing (publishing is blocked until the engine is updated), else null. With selection.auto_update on, the next publication applies the update first; otherwise an organization admin updates it with setup_organization_build_engine when no build is running. A ready GitHub engine whose generated runner repository or build workflow was deleted on GitHub reads as setup_required with issue runner_repo_missing or runner_workflow_missing (checked with GitHub at most once a minute); setup_organization_build_engine with provider github recreates it. After a failed update the restored engine is ready with issue build_engine_update_failed (cause_code, failed_at); check_organization_build_access keeps it while update_available is true. A Cloudflare permission denial carries issue.next_action: rotate_api_token (an API token connection; Workers Builds also refuses account-owned tokens with HTTP 401, code 12006, so a user API token is needed) or approve_permissions (OAuth). cloudflare_permission_issue is the same object as cloudflare.permission_issue in read_organization_publishing_connections. Requires an organization API key; REST: GET /api/v1/publishing/builds. No provider credentials are returned.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('publishing/builds'))),
  },
  {
    name: 'check_organization_build_access', noSite: true,
    description: 'Check setup and qualification using the existing organization connection for the chosen provider. Omit provider for Cloudflare compatibility. Requires the current revision and an organization API key. Returns precise permission or qualification requirements; does not enable builds or change hosting. For GitHub it also confirms the generated runner repository and its .github/workflows/build.yml still exist: one deleted on GitHub is reported as state setup_required with issue runner_repo_missing or runner_workflow_missing, and setup_organization_build_engine with provider github recreates it.',
    inputSchema: { revision: z.string(), provider: z.enum(['cloudflare', 'github']).optional() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/builds', args))),
  },
  {
    name: 'select_organization_build_provider', noSite: true,
    description: 'Select a verified Cloudflare or GitHub engine for new publications. Requires an organization API key and selection.revision from read_organization_build_engine. Existing builds retain their provider, source and version.',
    inputSchema: { provider: z.enum(['cloudflare', 'github']), revision: z.string() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/builds', { ...args, action: 'select' }))),
  },
  {
    name: 'set_organization_build_auto_update', noSite: true,
    description: 'Turn automatic build engine updates on or off for the organization (Cloudflare and GitHub engines). When on, the next publication that finds an outdated engine updates it and runs its verification build before building the site; if verification fails the previous engine is restored and the publication continues on it. A build that fails in a way the newer engine is known to fix (for example a sandbox mount the provider stopped allowing) is updated and built once more. Each publication reports what it did in engine_update. On for organizations whose first engine was set up from Core 0.2.156; existing organizations opt in here. Requires an organization API key and selection.revision from read_organization_build_engine; REST: POST /api/v1/publishing/builds with action auto_update.',
    inputSchema: { enabled: z.boolean(), revision: z.string() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/builds', { ...args, action: 'auto_update' }))),
  },
  {
    name: 'set_organization_local_builds', noSite: true,
    description: 'Choose which Sites the organization’s local build agents (the Typeroll Build Agent app on members’ own computers) build, and how long a queued build waits for one. enabled turns local builds on or off; sites is "all" or a list of this organization’s Site ids; fallback_ms (15000–600000, default 60000) is how long a queued build of an enabled Site waits for a ready agent before the organization’s cloud build engine builds it. Omitted fields keep their value. A step an agent already started is never cancelled. The current settings are local_builds in read_organization_build_engine. Requires an organization API key and selection.revision from read_organization_build_engine (a stale revision is refused with build_settings_changed and details.current_revision); REST: POST /api/v1/publishing/builds with action local_builds.',
    inputSchema: { revision: z.string(), enabled: z.boolean().optional(), sites: z.union([z.literal('all'), z.array(z.string()).max(500)]).optional(), fallback_ms: z.number().int().min(15000).max(600000).optional() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/builds', { ...args, action: 'local_builds' }))),
  },
  {
    name: 'list_organization_build_agents', noSite: true,
    description: 'List the organization’s local build agents: name, platform, concurrency, scope (organization or one Site), status (online, busy, offline, deactivated or revoked; online means a heartbeat in the last 30 seconds), last_heartbeat_at, current_work (Site, step kind, stage, progress 0–1) and who approved it, plus local_builds. Never returns agent secrets. Agents are registered only from the Typeroll Build Agent app with an owner’s or admin’s approval. Requires an organization API key; REST: GET /api/v1/publishing/build-agents.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('publishing/build-agents'))),
  },
  {
    name: 'set_organization_build_agent_active', noSite: true,
    description: 'Deactivate a local build agent (active: false) or activate it again (active: true). A deactivated agent gets no builds, and a build it is running stops and starts again on another agent or the cloud build engine. Its sign-in is kept, so activating it needs no new sign-in; a revoked agent answers 409 build_agent_revoked. Requires an organization API key and agent_id from list_organization_build_agents; REST: POST /api/v1/publishing/build-agents/{agent_id}.',
    inputSchema: { agent_id: z.string().regex(/^ba[a-f0-9]{24}$/), active: z.boolean() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost(`publishing/build-agents/${args.agent_id}`, { active: args.active }))),
  },
  {
    name: 'revoke_organization_build_agent', noSite: true,
    description: 'Revoke a local build agent and the sign-in it was registered with. It stops at its next request; a build it already started keeps its lease until it ends or expires, and queued builds go to another agent or the cloud build engine. Cannot be undone: the person signs in again from the app to register the computer anew. Requires an organization API key and agent_id from list_organization_build_agents; REST: DELETE /api/v1/publishing/build-agents/{agent_id}.',
    inputSchema: { agent_id: z.string().regex(/^ba[a-f0-9]{24}$/) },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootDelete(`publishing/build-agents/${args.agent_id}`))),
  },
  {
    name: 'cancel_organization_build', noSite: true,
    description: 'Cancel an active GitHub build using its key from active_jobs. Requires an organization API key. Revokes the attempt before requesting provider cancellation; it cannot publish afterward. Completed builds cannot be cancelled here.',
    inputSchema: { key: z.string() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/builds', { ...args, action: 'cancel' }))),
  },
  {
    name: 'list_hosting_groups',
    noSite: true,
    description: 'List organization Hosting Groups, site address bases and safe hosting connection status. Requires an organization API key. Media and GitHub remain shared.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('publishing/hosting-groups'))),
  },
  {
    name: 'save_hosting_group',
    noSite: true,
    description: 'Create a Hosting Group, or update its name, site address base and DNS mode using its current id and revision. Requires an organization API key. Does not move existing sites, media, or traffic. Connect the hosting account in Publishing.',
    inputSchema: { id: z.string().optional(), revision: z.string().optional(), name: z.string(), sites_domain: z.string().nullable(), dns_mode: z.enum(['automatic', 'external']) },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/hosting-groups', args))),
  },
  {
    name: 'connect_hosting_group',
    noSite: true,
    description: 'Connect or disconnect an additional Hosting Group using a customer Cloudflare API token. Requires an organization API key and the current connection revision from list_hosting_groups. Default uses organization Publishing. No R2 access is required for the hosting token. A Cloudflare account another Organization already uses cannot be joined with an API key (claimed_by_other_organization); disconnect removes only this group\'s use of a shared account. Credentials are encrypted and never returned.',
    inputSchema: { action: z.enum(['connect', 'disconnect']), hosting_group_id: z.string(), revision: z.string(), account_id: z.string().optional(), api_token: z.string().optional() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/hosting-groups', args))),
  },
  {
    name: 'read_site_hosting_group',
    description: 'Read the selected site Hosting Group and eligible organization groups. Omitted legacy assignments resolve to Default. A caller that reaches the site through a share sees only the selected group.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'publishing/hosting-group'))),
  },
  {
    name: 'set_site_hosting_group',
    description: 'Select the Hosting Group for an unpublished site. Requires site admin permission in the organization that owns the site (a share, however privileged, is refused) and previous_group_id from read_site_hosting_group. Published sites or active builds require a hosting migration and are rejected with hosting_migration_required: use guide_site_hosting_migration.',
    inputSchema: { hosting_group_id: z.string(), previous_group_id: z.string() },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.put(siteId, 'publishing/hosting-group', args))),
  },
  {
    name: 'guide_site_hosting_migration',
    description: 'Move an already published site to another Hosting Group whose Cloudflare account differs, without rebuilding it. (To another Organization: create_site_transfer with move_domain: true; such a move is refused here with site_transfer_move.) Requires site admin permission in the organization that owns the site; approve and rollback switch which account serves the live site, so they also need the publish capability on the site (403 capability_required otherwise). Start with check and hosting_group_id: returns blockers for that target only (for example artifact_unavailable when the live build output is older than 7 days: publish once more with current Core, reviewing it with get_publication_impact first; apex_zone_in_other_account; zone_shared_with_other_sites; bulk_redirects_unsupported; for zone_moves dnssec_enabled, ds_record_present, dnssec_unverified or registrar_move_ineligible), warnings (analytics_stays_in_old_account; previous_hosts_stay_on_old_project: the site\'s previous addresses, such as its old generated address, are not moved and keep serving the copied publication from the old project until cleanup; previous_host_redirect_permission_missing or another previous_host_* code when such an address has no 301 and why), suggested_mode and the steps. Every response has migration (state copying, preparing, ready, armed, switching, validating, live, cleaning, completed, attention, failed or cancelled), one next_action and next_step, and next_run_at: when Typeroll next advances the migration by itself (null while it waits for the owner or has ended). Reading the status (check) resumes a migration whose scheduled step went missing. start (hosting_group_id, mode) copies the exact built output of the live publication to a new Pages project in the target account and verifies it against the live publication\'s static checks; nothing changes for visitors and nothing is registered on the new project before approval. mode dns_switch keeps the zone where it is and switches the one reviewed record; mode zone_moves creates the zone pending in the target account: create_zone (adopts a zone already pending there; refusals are recorded on the migration: target_zone_limit when the account has too many pending zones, with details.pending_zones; zone_create_rate_limited, retryable after details.retry_after_seconds; zone_create_permission_required; target_zone_not_visible), review_dns (returns the exact record plan, its plan_digest and manual: what does not move, such as rules that are not Typeroll\'s, page rules, Workers routes, Email Routing, managed records and zone settings), apply_dns (plan_digest, and acknowledge_manual_items: true when manual is not empty). approve needs confirm_live_domains: true after the owner approved; dns_switch also needs accept_validation_window: true; zone_moves needs accept_activation_gap: true when activation_gap lists anything: a step Cloudflare refuses until the zone is active (after_activation), or edge_certificate, the redirect hosts and other proxied hosts that have no certificate for 15 minutes to 24 hours after activation unless an advanced certificate was ordered in the new account first. zone_moves then waits in armed without polling: after the owner changed the nameservers at the registrar, call expect_activation (checks for up to a day) or check_activation (one check now). A domain registered with Cloudflare Registrar (check warns cloudflare_registrar_move, or blocks registrar_move_ineligible) is moved between Cloudflare accounts instead: start the move in the current account, accept it in the target account within 5 days (Cloudflare\'s dashboard only; then a 30-day transfer lock, so treat it as final), and call expect_activation after accepting; check_activation says which account holds the registration (activation.last.registrar). Leave DNSSEC off until the migration has committed. Records already in a pending target zone are reviewed too: identical ones are kept, others are listed in manual (they go live with the zone), clashing ones make apply_dns refuse. Typeroll commits the site to the new Hosting Group only after proving who serves it: the new project\'s custom domain is active, DNS points at it, the host serves the same publication and redirect hosts still redirect. A dns_switch that is not proven by validation_timeout_minutes restores the previous record and returns to ready with validation_timeout, even if the new project serves by then (a proof after the deadline does not count); approve again to switch. rollback (confirm_live_domains) is possible until cleanup and refused while a publication runs; for zone_moves it first needs the nameservers moved back (zone_move_back_required). Once live the site publishes to the new account again. cleanup (confirm_live_domains) proves serving again, detaches the domain from the old project, proves again, then removes the old project and the stored receipt copy, and checks each previous address: redirected ones keep their 301, ones that no longer answer are retired, ones still served are listed in leftovers; leftovers lists what stays (for example the old Web Analytics site). Until then publications accept the old project\'s noindex on previous addresses. finish (confirm_live_domains) ends a committed migration without cleanup and keeps the old project. cancel removes the new project before anything switched, and is refused with target_project_in_use while live DNS points at that project or the site\'s publication or Hosting Group uses it (target_project_unverified when DNS cannot be read): restore first (rollback, or point the record back), nothing is removed; retry repeats a failed step or resumes a stopped one, and after a dns_switch refused with dns_revision_conflict (the record changed after review) it reviews the record again, which then needs a new approve. Domain changes and site deletion wait while a migration is open, and publishing waits until it is live and during cleanup (hosting_migration_in_progress).',
    inputSchema: {
      action: z.enum(['check', 'start', 'create_zone', 'review_dns', 'apply_dns', 'approve', 'expect_activation', 'check_activation', 'rollback', 'cleanup', 'finish', 'cancel', 'retry']),
      hosting_group_id: z.string().optional().describe('For check and start: the target Hosting Group from list_hosting_groups.'),
      mode: z.enum(['dns_switch', 'zone_moves']).optional().describe('For check and start. Omit on check to get suggested_mode.'),
      migration_id: z.string().optional().describe('Optional: refuse the action if the current migration is another one.'),
      plan_digest: z.string().optional().describe('For apply_dns: the digest of the reviewed plan from review_dns.'),
      acknowledge_manual_items: z.boolean().optional().describe('For apply_dns: true after the owner accepted to set up the plan\'s manual items in the new account.'),
      confirm_live_domains: z.boolean().optional().describe('For approve, rollback, cleanup and finish: true only after the owner approved this exact step.'),
      accept_validation_window: z.boolean().optional().describe('For approve with dns_switch: accept that the host may not answer until Cloudflare validates it for the new project.'),
      accept_activation_gap: z.boolean().optional().describe('For approve with zone_moves when activation_gap is not empty: true after the owner accepted every item in it.'),
      validation_timeout_minutes: z.number().int().min(5).max(45).optional(),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'publishing/hosting-migration', args))),
  },
  {
    name: 'list_organization_publishing_domains',
    noSite: true,
    description: 'List Cloudflare domains visible in the organization’s connected account, including activation, DNS hosting status and domain_access. Refresh this read to discover new domains; approval_required identifies missing OAuth consent without disconnecting the account. Requires an organization API key. Read only.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('publishing/zones'))),
  },
  {
    name: 'configure_organization_publishing_domains',
    noSite: true,
    description: 'Configure organization media and site subdomains using an active domain in the connected Cloudflare account. Attaches the media host to R2 and creates its DNS record; site media is not touched. Site/version addresses are created at deployment. Requires an organization API key and the current revision. Does not replace existing DNS destinations or existing media hosts. Read organization publishing domains afterward to check HTTPS activation.',
    inputSchema: { revision: z.string(), zone_id: z.string(), media_subdomain: z.string().describe('Short label, for example media.'), sites_subdomain: z.string().describe('Short label, for example sites.') },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/domains', args))),
  },
  {
    name: 'prepare_publishing_domain_change',
    description: 'Publish for the new domain shortly before changing DNS, using only the last successfully published snapshot. This replaces main at the current or temporary address; it does not create a separate preview branch. Publish intended edits normally at the current or temporary address first. Newer unpublished CMS changes are excluded. Normal publication remains available and keeps these embedded domain addresses while DNS is pending. It refreshes the receipt for the same main site; no second preparation is needed. Requires the current domain revision. Poll read_publishing_domains for certificate and DNS requirements, then explicitly approve the verified cutover. Because it publishes, it needs the publish capability on the site on top of admin permission (403 capability_required otherwise). With redirect overflow for Cloudflare Bulk Redirects it checks Bulk Redirect permissions, that the new website host is in an active zone of the hosting account and the account\'s list configuration, but not that the host\'s record is proxied yet: the job records bulk_redirect_record { host, zone, status proxied_at_cutover, records, count, dns_mode }, and the proxy is enforced at the switch. A failure is in job.failure { code, stage, message, next_step, retry_after_fix, details } (get_deploy_status).',
    inputSchema: {
      revision: z.string(),
      confirm_disable_noindex: z.boolean().optional().describe('Turn off sitewide_noindex and sitewide_nofollow (and remove noindex from a robots meta tag in scripts_head) in the site settings and build the candidate indexable for the new website host in the same step, without a separate publication. Use this after the user confirms the site should be found by search engines; it satisfies the candidate_noindex blocker.'),
      allow_noindex_launch: z.boolean().optional().describe('Set only when Search engines are told to skip this site (sitewide_noindex, sitewide_nofollow or a robots noindex meta in scripts_head) and you deliberately want to launch it hidden. Without it, a site with authored noindex is rejected with candidate_noindex. Typeroll already blocks indexing of the temporary address, so sitewide_noindex is not needed during migration; normally turn it off and publish instead.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'publishing/prepare', args))),
  },
  {
    name: 'read_organization_media_migration',
    noSite: true,
    description: 'Read progress and actionable failures while original media moves to the organization Cloudflare account: overall state, ok and updated_at, each site (state, ok, counts, error, updated_at) and failed_media for files that could not be copied and were set aside. state is queued | running | failed | complete | complete_with_failures. complete_with_failures means the migration finished but set files aside: it is not success, and ok is true only for complete with failed_files 0. failed_media lists every set-aside file, 100 per call in site and media order (site_id, media_id, filename, source_url without its query, source_host, code, message, at, transient); failed_media_total counts them all and failed_media_next, when not null, is the failed_after value for the next page. transient: true means the copy failed for a passing reason (for example media_transfer_resources_exceeded, a 5xx or a timeout) after the automatic retries at 1, 5, 15, 30 and 60 minutes, so a retry may succeed; other codes (a refused source, an integrity failure) need the file fixed or deleted. Then call retry_organization_media_migration. Requires an organization API key.',
    inputSchema: { failed_after: z.string().optional().describe('failed_media_next from the previous call, to read the next page of failed_media.') },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootGet(`publishing/media-migration${args.failed_after ? `?failed_after=${encodeURIComponent(args.failed_after)}` : ''}`))),
  },
  {
    name: 'retry_organization_media_migration',
    noSite: true,
    description: 'Resume verified media migration after fixing account or R2 setup. Restarts only failed site migrations and stopped jobs, giving set-aside files fresh attempts; completed sites are not touched. Source files remain readable; pointer changes require matching hashes. Set prepare_transfer to set up or recheck the transfer worker in the organization Cloudflare account: it redeploys the Worker, recreating one that was deleted in Cloudflare. Run it when an upload, finalize or import answers media_transfer_worker_missing, then retry that request. Requires an organization API key.',
    inputSchema: { prepare_transfer: z.boolean().optional() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('publishing/media-migration', args.prepare_transfer ? { action: 'prepare_transfer', recheck: true } : {}))),
  },
  {
    name: 'read_publishing_readiness',
    description: 'Check required publishing connections, storage and domains for the selected site. Returns actionable setup requirements. Every publication needs the Organization\'s own R2 media storage (media_storage_required), also for a site without media; a media host (media_domain_required) only when the site has media. Editing, uploads and temporary previews remain available before publishing is configured: uploads then stay in the installation\'s draft storage, with no time limit and no guarantee that they are kept permanently.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'publishing'))),
  },
  {
    name: 'approve_publishing_domain_cutover',
    description: 'Approve switching DNS to the current verified main publication, without another Git push, build or upload. Read the latest candidate_id; older receipts are rejected. Read publishing domains first and review DNS requirements, certificate readiness and redirect_preparations. A preparation that still waits for Cloudflare is read again before the approval decides, so a domain Cloudflare activated meanwhile is not refused on stale data. Existing traffic is preserved until validation succeeds. With automatic DNS, redirect hosts switch after the website host: Typeroll ensures their zone redirect rule, then changes their reviewed record to a proxied placeholder. The publication goes live only after every redirect host answers 301 to the website host with the same path and query. When preparation.validation_blocker.resolution is accept_validation_window (set from the facts: HTTP validation, or no method yet while the domain initializes, and existing address records that do not point at the project), Cloudflare can validate the website host only after its one existing record points at Pages: approving with accept_validation_window: true lets Typeroll change that record, and the host does not answer until Cloudflare validates it (Cloudflare does not document how long; previous_records holds the rollback). Get the user\'s explicit go-ahead for that window and choose a quiet time. The website host goes live when its Cloudflare Pages custom domain is active, or as soon as the host answers its home page with this publication\'s X-Typeroll-Publication while Cloudflare\'s API still reports pending (recorded as pages_domain.served_at; the job then waits up to 3 minutes in the phase activating <host> for the address to become active): Typeroll retries validation right after the traffic change and while it is pending or deactivated, and a domain that is blocked, or not active and not serving the publication by the deadline (validation_timeout_minutes, default 30), fails the switch with pages_domain_not_active (automatic DNS is restored). If host_checks warns previous_host_saas_hostname, the user must remove the domain from the previous host right before or right after approving. External DNS management remains the caller’s responsibility. Because it switches live traffic, it needs the publish capability on the site on top of admin permission (403 capability_required otherwise).',
    inputSchema: {
      revision: z.string(), candidate_id: z.string(),
      validation_timeout_minutes: z.number().int().min(5).max(45).optional().describe('Minutes after the traffic change within which the website host must go live before automatic DNS is restored. Default 30.'),
      accept_validation_window: z.boolean().optional().describe('Accept the interruption until Cloudflare validates the website host after its single reviewed record changes. Only valid when preparation.validation_blocker.resolution is accept_validation_window.'),
      allow_noindex_launch: z.boolean().optional().describe('Set only when Search engines are told to skip this site (sitewide_noindex, sitewide_nofollow or a robots noindex meta in scripts_head) and you deliberately want to launch it hidden. Without it, a site with authored noindex is rejected with candidate_noindex. Typeroll already blocks indexing of the temporary address, so sitewide_noindex is not needed during migration; normally turn it off and publish instead.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'publishing/cutover', args))),
  },
  {
    name: 'read_publishing_domains',
    description: 'Read the desired and active website, redirect and media hosts, retained media aliases, DNS management mode and domain configuration revision. host_checks lists each future host with its Cloudflare zone and structured blockers and warnings (code, host, message), for example apex_zone_required (an apex such as example.com needs an active Cloudflare zone in the hosting account), zone_not_active (the zone is pending until its nameservers change) or redirect_zone_required. Resolve blockers before preparing. host_checks.notes, when present, are facts about the live site that ask for nothing (severity info): website_record_not_proxied (with records) means the live website record is DNS only with DNS managed by Typeroll, so the zone\'s rules do not act on the host; no action is required unless you want Cloudflare\'s proxy features. preparation and redirect_preparations hold DNS records, the zone redirect rule and certificate state after preparation; while the prepared candidate waits for approval and Cloudflare has not validated it, this read re-reads them from Cloudflare first (read only, at most once a minute; preparation_checked_at). Saving intent does not switch traffic. published identifies the addresses embedded in main, separately from active (verified traffic). Saving desired hosts is inert. prepare_publishing_domain_change explicitly replaces main with the new origins; later normal publication retains them and refreshes the DNS approval receipt. candidate.sitewide_noindex describes the frozen candidate, not current settings. Prepare and approve reject an authored noindex launch with candidate_noindex unless allow_noindex_launch is true. serving_check reports read-only follow-up checks about 2, 10 and 30 minutes after the website host went live: status pending, serving, inconclusive (a transport or edge error, never an alarm), other_host (issue code domain_served_by_other_host, with observed.provider_hint and remedy) or other_publication (domain_serving_other_publication). Checks continue daily while the host is live. serving_check.pages_domain is the latest read of the website host\'s Cloudflare Pages custom domain (status, validation, retried_at); serving_check.pages_issue (code pages_domain_not_active, with status, remedy and retryable) stands while it is not active, for example deactivated after a previous host\'s Cloudflare for SaaS hostname blocked validation. Checks retry validation automatically when the host points at the Pages project; to retry now, call guide_publishing_domain_change with action retry_validation. host_checks warning previous_host_saas_hostname means the current host still holds the domain as a Cloudflare for SaaS hostname: remove it there around the switch. An alarm stands until a later check succeeds; reads re-check it. Inconclusive reads never raise or clear an alarm. Typeroll never changes DNS or rolls back because of it. www_redirect (default true) and implicit_redirect_hosts in desired and active list the www counterpart of the website host (example.com for www.example.com, and the other way round), which redirects 301 to it by default without being listed in redirect_hosts; never send implicit_redirect_hosts back. implicit_redirects reports it with source "default" and status planned, verified, pending or warning (issue code and remedy, also as host_checks warnings), for example www_redirect_host_in_use (the counterpart serves something else; Typeroll never takes it over), www_redirect_record_missing, www_redirect_external_dns, redirect_rule_quota or redirect_permission_missing. While a switch to a new website host is ahead, host_checks warning bulk_redirects_need_proxied_record says that redirect overflow becomes Cloudflare Bulk Redirects, which act only on proxied traffic: bulk_redirects { count, source, dns_mode, record (proxied; proxied_at_cutover: the approved automatic switch proxies it; owner_must_proxy: with external DNS, create the website record proxied when switching), blocker { code, message, next_step } or null }. host_checks.plan lists every host of the domain that answers today (the zone apex, www and every alias that leads where they lead) with its decision: website, redirect, media, previous, excluded (with reason) or undecided. Before a change of the website or redirect hosts, each undecided host is a blocker host_decision_required: add it to redirect_hosts (it then switches in the same approval and is restored together with the website host if the switch fails) or to excluded_hosts with a reason.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'publishing/domains'))),
  },
  {
    name: 'set_publishing_domains',
    description: 'Save future website, redirect and media hosts before preparing a deployment. Normal trigger_deploy continues updating the current or temporary address, even while future hosts await validation. Shortly before changing DNS, explicitly call prepare_publishing_domain_change to publish the last published snapshot again with these hosts. That explicit publication replaces main before DNS changes. Later normal publications retain its new origins and refresh the DNS approval receipt; no second build is needed to switch DNS. Requires the current revision from read_publishing_domains. This does not publish content or change traffic DNS. Choose external DNS when your agent manages Cloudflare independently. redirect_hosts (for example www.example.com when example.com is the website host) answer 301 to the website host, keeping path and query, through a Single Redirect rule in the host\'s Cloudflare zone; they are switched and verified with the website. The www counterpart of website_host redirects to it by default and does not need to be listed; the next publication of the live site creates its redirect rule (never DNS) when the counterpart is unused by anything else. Set www_redirect false to opt out. The response includes host_checks: resolve its blockers before preparing.',
    inputSchema: {
      revision: z.string(), website_host: z.string().nullable(), media_host: z.string().nullable().describe('Optional site media host, such as media.<site domain>, so image addresses do not show the organization media domain. Its domain must be in the organization\'s connected Cloudflare account. Null uses the organization\'s shared media host.'),
      confirm_rebuild: z.boolean().optional().describe('Legacy input; Core 0.2.116+ does not require confirmation to save inert future addresses.'),
      media_path_prefix: z.string().optional().describe('Empty on a separate media host; /media when using the website host.'),
      redirect_hosts: z.array(z.string()).max(4).optional().describe('Additional hostnames that redirect permanently to website_host. The www counterpart (www.example.com for example.com, and the other way round) redirects by default and need not be listed. Omit or send [] for none.'),
      excluded_hosts: z.array(z.object({ host: z.string(), reason: z.string().max(200) })).optional().describe('Hosts of the domain that answer today and are left out of the switch on purpose, each with the reason, for example [{ host: "shop.example.com", reason: "Serves the webshop" }]. An excluded host gets no default redirect. The whole list is replaced; omit to keep the saved one, send [] to clear it.'),
      www_redirect: z.boolean().optional().describe('Default true: the www counterpart of website_host redirects to it. Send false only when the counterpart is used for something else; omit to keep the saved value.'),
      dns_mode: z.enum(['automatic', 'external']),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.put(siteId, 'publishing/domains', args))),
  },
  {
    name: 'release_publishing_domain',
    description: 'Release a custom domain that this customer-publishing site no longer serves, when the domain moved to another site, account or host and the site can no longer publish to clear it (a stale domain blocks archive_site and delete_site with domain_serving). Fail closed: fresh read-only checks at call time must prove that the website host does not serve this site (another host answers, a Typeroll publication this site\'s publication history proves foreign, or the host conclusively resolves to nothing: NXDOMAIN or no address from two public DNS-over-HTTPS resolvers, or its readable Cloudflare zone has no record, wildcard or delegation for it and one resolver agrees; a failed lookup stays inconclusive; an HTTP 401, 403 or 429 without a recognised provider counts as inconclusive), that no redirect or previous address serves one of its publications and each custom one answered (or provably does not resolve; previous addresses a hosting migration retired are not held), that no custom host the site holds is a custom domain of any Cloudflare Pages project it published to (domain or project missing, read through a working connection), and that no publication of the site is queued, running or waiting. Otherwise it refuses with 409 and details.evidence: domain_release_inconclusive (a host could not be checked), domain_still_serving_site, domain_release_unproven (another publication answers but the history cannot prove it is foreign), pages_domain_attached, pages_domain_unreadable, publication_in_progress or domain_cutover_in_progress. While it writes, it holds the site\'s publication target like a publication does. If a step fails after the settings were released (503 domain_release_incomplete), call it again: it finishes that release. Hosted sites are refused with domain_release_hosted_site: use remove_domain. Call with dry_run true first to see the evidence and the hosts it would clear, then with confirm_website_host set to the website host. The release is datastore-only: it clears the site\'s domain, domain_status and domain_verified_at, resets its domain settings (website, redirect and media hosts, aliases, previous hosts, preparations and serving checks) so it publishes at its generated address again, releases its host claims and runtime origins for those hosts, and records the previous values (release_id). It never changes DNS, Pages domains, zones or redirect rules at Cloudflare and never touches another site. Requires an admin key of the organization that OWNS the site, like archive_site; allowed on an archived site. Confirm with the user before releasing.',
    inputSchema: {
      confirm_website_host: z.string().optional().describe('The website host being released, for example example.com. Required unless dry_run is true; a dry run returns it in evidence.website_hosts.'),
      dry_run: z.boolean().optional().describe('Run the checks and report what would be released, without changing anything.'),
      reason: z.string().max(500).optional().describe('Why the domain is released; kept in the release record.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'publishing/domains/release', args))),
  },
  {
    name: 'read_organization_publishing_domains',
    noSite: true,
    description: 'Read the organization site address base, shared media host, live Cloudflare media-domain status and setup instructions. This read does not modify DNS. Requires an organization API key; site keys cannot access organization publishing settings.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('publishing/domains'))),
  },
  {
    name: 'set_organization_publishing_domains',
    noSite: true,
    description: 'Save separate organization hostnames: sites_domain for site and version addresses, media_host for shared media. Requires an organization API key and current settings revision. Automatic DNS mode queues media setup; external mode leaves DNS to you. Does not change nameservers or replace an existing media host.',
    inputSchema: { revision: z.string(), sites_domain: z.string().nullable().optional(), media_host: z.string().nullable().optional(),
      default_domain: z.string().nullable().optional().describe('Legacy shorthand for both hostnames; prefer sites_domain and media_host.'), dns_mode: z.enum(['automatic', 'external']) },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPut('publishing/domains', args))),
  },
  {
    name: 'read_domain',
    description:
      "Read the current state of the site's custom domain. Returns " +
      '`{ hostname, status, dns_target, verified_at, failure_reason, requirements, notes, alias }` ' +
      "or `null` when no domain is attached. Status is one of 'pending' " +
      "(DNS not yet verified), 'verified' (DNS + cert OK, awaiting customer " +
      "activation), 'live' (production URL is now the custom domain), " +
      "'failed' (Cloudflare returned an error — see failure_reason). " +
      "`requirements` lists the DNS records to add, each `{ phase, type, name, content, status }`: " +
      "phase 'validation' proves ownership (for example a TXT record), 'traffic' routes visitors; " +
      "status 'required' still has to be added, 'configured' was found. A pending domain with required " +
      "records is waiting for them, not failing: show the user exactly these records and the `notes`. " +
      "`alias` carries the same fields for the other hostname of an apex/www pair. " +
      "Older servers omit requirements and notes; then point a CNAME at dns_target.",
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => {
      const res = await client.get(siteId, 'domain');
      return ok(res);
    }),
  },
  {
    name: 'add_domain',
    description:
      "Attach a custom domain to this site. The site MUST NOT already have " +
      "a domain set — remove the existing one first. Declaring the domain " +
      "makes it canonical immediately and queues a production deploy by " +
      "default; point DNS only after that deploy. Returns the domain state as " +
      "read_domain does: add the DNS records in `requirements` (or a CNAME to dns_target when none are listed). " +
      "Use `poll_domain` to observe DNS/SSL verification. There is no separate " +
      "activation step in the current domain-first workflow.",
    inputSchema: {
      hostname: z
        .string()
        .describe('Hostname to attach, e.g. "www.example.com". Leading https:// and trailing slashes are stripped.'),
      prefer: z
        .enum(['apex', 'www'])
        .optional()
        .describe('Canonical host for an apex/www pair. Defaults to apex.'),
      auto_deploy: z
        .boolean()
        .optional()
        .describe('Default true. Publish the canonical/sitemap change before DNS cutover. Publishing needs the publish capability (admin permission holds it unless an external access provider grants capabilities); without it the call is refused with capability_required and nothing changes. Pass false to declare the domain without publishing.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.post(siteId, 'domain', args);
      return ok(res);
    }),
  },
  {
    name: 'poll_domain',
    description:
      "Ask Cloudflare for the current state of the attached domain and " +
      "update the site doc accordingly. Idempotent — call after DNS " +
      "changes propagate. Returns the new state; status may have advanced " +
      "from 'pending' to 'verified' or 'failed'. While pending, `requirements` " +
      "shows which DNS records are still required and which were found.",
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => {
      const res = await client.post(siteId, 'domain/poll');
      return ok(res);
    }),
  },
  {
    name: 'activate_domain',
    description:
      "Legacy compatibility tool; new workflows should not call it. A declared " +
      "domain is already canonical and becomes visitable when DNS verifies. " +
      "For legacy records only, this changes the stored verified state to live. " +
      "Precondition: status must be 'verified' (or already 'live' — idempotent). " +
      "By default it also enqueues a production deploy; the " +
      "response includes `deploy.job_id` you can poll. Pass " +
      "`auto_deploy: false` to skip that compatibility deploy. Activation launches " +
      "the site on the domain and switches its live traffic, so it needs the publish " +
      "capability on the site on top of admin permission, with or without the deploy.",
    inputSchema: {
      auto_deploy: z
        .boolean()
        .optional()
        .describe('Default true. Enqueue a production deploy after activation so canonical URLs update. Activation needs the publish capability either way; without it the call is refused with capability_required and nothing changes.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const res = await client.post(siteId, 'domain/activate', args);
      return ok(res);
    }),
  },
  {
    name: 'remove_domain',
    description:
      "Detach the custom domain from this site and clear it from the site doc. " +
      "Use this when the customer wants to start over with a different " +
      "hostname or move the site to a different domain provider. Taking the site " +
      "off its domain changes what is live, so it needs the publish capability on " +
      "the site on top of admin permission (403 capability_required otherwise).",
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => {
      const res = await client.del(siteId, 'domain');
      return ok(res);
    }),
  },
];
