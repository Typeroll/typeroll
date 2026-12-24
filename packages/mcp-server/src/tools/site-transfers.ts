// Site transfer tools — move a site from one Organization to another. Two
// parties decide: an owner of the Organization that owns the site proposes
// the transfer against an inventory, and an owner or administrator of the
// receiving Organization accepts the same inventory. They wrap
// /api/v1/sites/{siteId}/transfer and /api/v1/organization/site-transfers,
// which enforce the same rules as the portal (lib/site-transfer).

import { z } from 'zod';
import { ok, withErrorBoundary, type ToolDef } from './helpers.js';
import { definedFields } from './sites.js';

const transferId = z.string().regex(/^[0-9a-f-]{36}$/).describe('Transfer id from create_site_transfer or list_site_transfers.');
const submissions = z.enum(['follow', 'export_then_delete']).describe('What happens to the site\'s existing form submissions: "follow" moves them with the site; "export_then_delete" exports them for the sending Organization (download from get_site_transfer → submissions_export) and deletes them before the site moves. The sender chooses.');

const moveDomain = z.boolean().optional().describe('true: the site\'s live domain moves to the receiver\'s Cloudflare account as part of the transfer, before the site itself (guide_site_transfer_domain runs those steps). Omitted or false: the domain stays with the sender. Part of the digest, so read the inventory with the same value.');

const WHAT_MOVES =
  'Order: a complete backup of the site (every document and media file, read back and checked) before anything moves; the copy; a verification of the receiver\'s copy against the sender\'s; only then removal from the sender. What moves: content, versions, media (files in the sending Organization\'s own R2 storage are copied into the receiving Organization\'s), forms, apps and their settings, site members with their roles, and a hosted site\'s hosting. While it moves the site is frozen; Typeroll continues the transfer by itself, and form posts to the published site are kept and delivered to the receiver afterwards (to the sender when the transfer is cancelled). Either side can cancel until the receiver\'s copy is verified and access is revoked. What the sender keeps for a while: the backup (30 days after the transfer completes or is cancelled, downloadable by its owners and administrators once verified; with "follow", the form submissions in it by its owners only), and what serves its published site — deployment, Git repository, public files, custom domains — until the receiver serves every custom domain of the site (or the sender confirmed, checked live, that they moved); then Typeroll removes them. Already published forms, analytics and app pages keep working while the sender\'s deployment serves them, and until the later of 30 days after the receiver first publishes and 7 days after that deployment was released. Publishing connections stay with the sender. What is revoked: site API keys, shares, links and the site\'s DNS management. Pending site invites are sent again by the receiver.';

export const siteTransferTools: ToolDef[] = [
  {
    name: 'get_site_transfer_inventory',
    description: `Step 1 of transferring this site to another Organization. Writes nothing. Returns what the transfer moves, keeps with this Organization, revokes and asks the receiver to connect again (moves, stays, revoked, needs_reconnect), what the backup holds and how long it is kept (backup), what is removed from this Organization afterwards and when (removed_from_source), the site members who keep access, \`blockers\` (same_organization, transfer_pending, site_archived, domain_release_unfinished, source_media_storage_unavailable, domain_cutover_pending — a publication waits for the approval of a domain change: approve or cancel it first; hosting_migration_in_progress — the site is moving to another hosting account: finish, roll back or cancel that first (guide_site_hosting_migration)…), a \`digest\` of all of it and \`confirm\` — exactly what create_site_transfer needs. ${WHAT_MOVES} Requires an owner of the Organization that owns the site, through their own MCP connection or personal API token (403 owner_authority_required otherwise). The receiving Organization is not checked here unless the caller works in it: the answer has \`target_organization_verified: false\` and the id in place of its name, the same whether or not the id names an Organization; create_site_transfer checks it. Show the inventory to the owner and get their explicit confirmation naming the site, the receiving Organization and the submissions choice before create_site_transfer.`,
    inputSchema: {
      target_organization_id: z.string().min(1).describe('The receiving Organization\'s id (its slug, as list_organizations shows it to its members; ask the receiver for it).'),
      submissions: submissions.optional(),
      move_domain: moveDomain,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { move_domain: move, ...query } = args;
      return ok(await client.get(siteId, 'transfer', { ...definedFields(query) as Record<string, string | undefined>, ...(move ? { move_domain: 'true' } : {}) }));
    }),
  },
  {
    name: 'create_site_transfer',
    description: 'Step 2: propose transferring this site to another Organization. Nothing moves yet: owners and administrators of the receiving Organization are emailed and must accept the same inventory within 14 days (accept_site_transfer); either side can cancel (cancel_site_transfer) until the receiver\'s copy is verified. Send the inventory\'s `confirm.body` unchanged; a changed site answers 409 site_transfer_digest_stale (read the inventory again and re-confirm), a blocked one 409 site_transfer_blocked (target_not_found when target_organization_id names no Organization: ask the receiver for the id), an open transfer of the site 409 site_transfer_blocked with transfer_pending. Call only after the owner explicitly confirmed the inventory in the conversation. With move_domain: true the live domain moves first and the site last: after acceptance continue with guide_site_transfer_domain. accept: true also accepts it, when the same person is an owner of this Organization and an owner or administrator of the receiving one (403 site_transfer_permission otherwise): one explicit approval of the same inventory and digest for both; it needs hosting_group_id when move_domain is true, and answers like accept_site_transfer. If it cannot be accepted, the proposal is closed again and nothing moved. Same authority as get_site_transfer_inventory.',
    inputSchema: {
      target_organization_id: z.string().min(1).describe('From the inventory\'s confirm.body.'),
      submissions,
      confirm_digest: z.string().min(1).describe('The inventory digest the owner confirmed. From the inventory\'s confirm.body.'),
      reason: z.string().max(500).optional().describe('A note for the receiver and the audit.'),
      move_domain: moveDomain,
      accept: z.boolean().optional().describe('true only when the person runs both Organizations and approved the move for both.'),
      hosting_group_id: z.string().min(1).optional().describe('With accept: the Hosting Group of the receiving Organization.'),
      domain_mode: z.enum(['zone_moves', 'dns_switch']).optional().describe('With accept and move_domain: how the domain moves, when the person chose (guide_site_transfer_domain → check.modes). Left out, Typeroll proposes one.'),
      new_site_id: z.string().min(1).max(64).optional().describe('With accept: the site\'s id in the receiving Organization, when its own id is taken there.'),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'transfer', definedFields(args)))),
  },
  {
    name: 'list_site_transfers',
    noSite: true,
    description: 'Site transfers the Organization sends (outgoing) or receives (incoming), newest first, with status (pending, executing, completed, declined, cancelled, expired), both parties, the inventory and progress. Owners and administrators, through a personal connection; organization API keys are refused (personal_connection_required).',
    inputSchema: {
      direction: z.enum(['incoming', 'outgoing']).optional(),
      status: z.enum(['pending', 'executing', 'completed', 'declined', 'cancelled', 'expired']).optional(),
    },
    handler: withErrorBoundary(async (args, { client }) => {
      const query = new URLSearchParams(definedFields(args) as Record<string, string>).toString();
      return ok(await client.rootGet(`organization/site-transfers${query ? `?${query}` : ''}`));
    }),
  },
  {
    name: 'get_site_transfer',
    noSite: true,
    description: 'One site transfer as this Organization sees it: the inventory and digest both parties confirm, whether the site still matches it (inventory_changed, current_blockers), for the receiver what it must settle before accepting (`requirements`: whether the site id is free or a suggested new one, Hosting Groups, whether media must be copied and whether its media storage is connected) and the exact `accept` request, progress while executing (execution.step, counts, notes, waiting, committed_at; cancellable and cancel_requested; held_posts: form posts held while the site moved and how many were delivered or refused), the backup taken before anything moved (backup: status, documents, media_objects, digest, expires_at; download true for the sender once verified; submissions_owner_only), the verification report (verification: status passed/failed, per-collection counts, media, submissions, members, forwarding, problems), the removal from the sender (cleanup: status in_progress/waiting_for_target/remaining/clean, served_hosts and items, each with its status and, when remaining, an instruction to pass on), and the audit trail of both sides. Same authority as list_site_transfers.',
    inputSchema: { transfer_id: transferId },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootGet(`organization/site-transfers/${encodeURIComponent(args.transfer_id)}`))),
  },
  {
    name: 'accept_site_transfer',
    noSite: true,
    description: `Accept an incoming site transfer and move the site into this Organization. The site is frozen (no edits, no publishing) while it moves; it can be cancelled (cancel_site_transfer) until this Organization's copy is verified and access is revoked, and after that it finishes. Call get_site_transfer first, show the receiving owner or administrator the inventory and the requirements, and accept only after their explicit confirmation. Send the transfer's \`digest\` as confirm_digest (409 site_transfer_digest_mismatch otherwise; 409 site_transfer_inventory_changed when the site changed since the proposal: the sender must cancel and propose again). When the site id is taken here (409 site_id_taken with suggested_site_id), accept with new_site_id. When files must be copied and this Organization's media storage is not connected, 409 target_media_storage_required. HTTP 202 means it is under way: Typeroll continues it by itself; continue_site_transfer runs the next part sooner (409 publication_in_progress waits for a running publication of the site; 409 domain_cutover_pending: a publication waits for the approval of a domain change, which the sender approves or cancels first; the site is not frozen meanwhile; hosting_migration_in_progress: the site is moving to another hosting account, which the sender finishes or cancels first). ${WHAT_MOVES} A transfer with move_domain answers 200 executing with step move_domain: the site is not frozen yet and guide_site_transfer_domain continues; when the domain cannot move, 409 site_transfer_domain_blocked lists every reason in details.blockers and nothing changed. Owners and administrators of the receiving Organization, through a personal connection.`,
    inputSchema: {
      transfer_id: transferId,
      confirm_digest: z.string().min(1).describe('The transfer\'s digest, from get_site_transfer, as confirmed by the person accepting.'),
      new_site_id: z.string().min(1).max(64).optional().describe('The site\'s id in this Organization, when its own id is taken here.'),
      hosting_group_id: z.string().min(1).optional().describe('The Hosting Group that receives the site (default: the Organization\'s default group). Required when the transfer has move_domain: its Cloudflare account receives the domain. From get_site_transfer → requirements.hosting_groups; check it first with guide_site_transfer_domain.'),
      domain_mode: z.enum(['zone_moves', 'dns_switch']).optional().describe('With move_domain: how the domain moves, when the person chose (guide_site_transfer_domain → check.modes). Left out, Typeroll proposes one.'),
    },
    handler: withErrorBoundary(async (args, { client }) => {
      const { transfer_id: id, ...body } = args;
      return ok(await client.rootPost(`organization/site-transfers/${encodeURIComponent(id)}/accept`, definedFields(body)));
    }),
  },
  {
    name: 'guide_site_transfer_domain',
    noSite: true,
    description: 'Every step of the domain in a site transfer with move_domain: the live domain moves to the receiving Organization\'s Cloudflare account first, and the site is handed over last. Until the receiving account is proven to serve, the sender\'s deployment serves every visitor. Every answer has migration (state copying, preparing, ready, armed, switching, validating, proven, handing_over, attention, failed or cancelled), one next_action with next_step, decided_by (sender_owner, receiver_manager or either_manager), you_decide (whether the connected person may take it) and rollback_available. check reads the status and changes nothing; before acceptance the receiver adds hosting_group_id to see mode, blockers, warnings and steps for that Hosting Group. mode is proposed for you: zone_moves for a zone apex; for a subdomain dns_switch (one DNS record changes, the zone stays), or zone_moves when the site has a media host of its own in the zone (media_hosts) and nothing else uses the zone. When check.modes has both true, ask the receiver and pass domain_mode to check and to accept_site_transfer: with dns_switch the media host stays with the sender (media_host_stays). A media host that moves (such as media.example.com) is served by the receiver\'s media storage, so blockers name what that needs: target_media_storage_required, source_media_storage_unavailable, media_account_mismatch, organization_media_host_in_zone, media_prefix_in_use. Its images and files are copied after the deployment (step media), and everything that updates without publishing (snippets, live lists, app files such as .ics) is written to both storages until the hand-over. For zone_moves the receiver runs create_zone (adopts a zone already pending; Cloudflare\'s limit answers target_zone_limit), review_dns (returns the record plan, its digest, missing: reviewed records the new zone does not hold, and manual: what is not copied) and apply_dns (plan_digest, and acknowledge_manual_items: true once a person takes care of manual). approve needs an owner of the sender and confirm_live_domains: true; for zone_moves also accept_activation_gap: true after you showed that person every item of activation_gap: what visitors may meet between the zone\'s activation and the moment Cloudflare has finished it (validate_pages_domain; edge_certificate: redirect hosts such as www have no certificate for 15 minutes to 24 hours unless an advanced certificate was ordered in the new account first; validate_media_domain and attach_media_domain: images, live lists and files on the site\'s own media host may be missing until Cloudflare has confirmed it in the new account; attach_pages_domain; copy_rules). approve reads both zones again: target_zone_records_missing or dns_revision_conflict send you back to review_dns, and nothing is approved. If the list grew it answers activation_gap_acceptance_required again: show the new list. For dns_switch approve needs accept_validation_window: true, and accept_activation_gap: true when activation_gap lists media_host_stays, and Typeroll restores the record if the site is not proven in time. After approve the zone waits in armed. Only people can move the domain: for Cloudflare Registrar the sender starts the move in the Cloudflare dashboard (Domain Registration → Manage domains → the domain → Configuration) and the receiver accepts it within 5 days; there is no API for it, and Cloudflare locks the domain for 30 days, so treat it as final. Otherwise the nameservers in zone.target_name_servers are set at the registrar. Then expect_activation (checks for up to a day) or check_activation (once). pending_zone_expires_at is when Cloudflare deletes a zone that was not activated. proven means the receiving account serves the same publication. hand_over (owner of the sender, confirm_live_domains: true) proves it again and starts the transfer: backup, copy, verification, removal from the sender; follow it with get_site_transfer. When people, keys, apps, shares or files changed since acceptance it answers site_transfer_inventory_changed: the receiver reads current_inventory and sends confirm_inventory with its digest as confirm_digest. rollback (owner of the sender, confirm_live_domains: true) withdraws the approval or restores the old hosting; once a zone is active it first needs the domain or its nameservers moved back (zone_move_back_required). retry repeats a failed step. To end the move use cancel_site_transfer: it is refused with site_transfer_domain_moved while visitors may already reach the new account (roll back first); during the hand-over, until access is revoked, it returns the content to the sender and leaves the domain proven. After completion tell the receiver to publish the site once: until its own publication answers on the domain, images on a shared or staying media host come from the sender\'s storage, and the sender\'s deployment and files are kept. The receiver\'s live saves reach the pages online also before that. Ask the person who decides before approve, rollback and hand_over, naming the domain. Publishing the site waits during the move (hosting_migration_in_progress); editing does not. Owners and administrators of either Organization, through a personal connection.',
    inputSchema: {
      transfer_id: transferId,
      action: z.enum(['check', 'create_zone', 'review_dns', 'apply_dns', 'approve', 'expect_activation', 'check_activation', 'rollback', 'retry', 'confirm_inventory', 'hand_over']).default('check'),
      hosting_group_id: z.string().optional().describe('For check before acceptance, by the receiver: the Hosting Group to check.'),
      domain_mode: z.enum(['zone_moves', 'dns_switch']).optional().describe('For check before acceptance: read what this way needs instead of the proposed one.'),
      plan_digest: z.string().optional().describe('For apply_dns: the digest of the plan review_dns returned.'),
      acknowledge_manual_items: z.boolean().optional().describe('For apply_dns: true after a person of the receiver took on what the plan lists as manual.'),
      confirm_live_domains: z.boolean().optional().describe('For approve, rollback and hand_over: true only after an owner of the sender approved this exact step, naming the domain.'),
      accept_activation_gap: z.boolean().optional().describe('For approve: true after that owner accepted every item of activation_gap.'),
      accept_validation_window: z.boolean().optional().describe('For approve with dns_switch: true after that owner accepted that the host may not answer for a short time.'),
      validation_timeout_minutes: z.number().int().min(5).max(45).optional().describe('For approve: how long the proof may take (default 15).'),
      confirm_digest: z.string().optional().describe('For confirm_inventory: current_inventory.digest, as the receiver\'s owner or administrator confirmed it.'),
    },
    handler: withErrorBoundary(async (args, { client }) => {
      const { transfer_id: id, hosting_group_id: group, domain_mode: mode, ...body } = args;
      const route = `organization/site-transfers/${encodeURIComponent(id)}/domain`;
      return ok(body.action === 'check' ? await client.rootGet(`${route}${group ? `?${new URLSearchParams({ hosting_group_id: group, ...(mode ? { domain_mode: mode } : {}) })}` : ''}`) : await client.rootPost(route, definedFields(body)));
    }),
  },
  {
    name: 'continue_site_transfer',
    noSite: true,
    description: 'Run the next bounded part of an accepted site transfer now. Typeroll also continues it by itself, so this is optional. Answers 202 while it is under way (call again), 200 when completed (or cancelled, for a transfer being cancelled), and a 409 or 503 with `retryable: true` when it waits (for example publication_in_progress while a publication of the site runs, or form_post_in_progress for a few minutes): nothing is lost, call again later. 409 domain_cutover_pending: a publication waits for the approval of a domain change; the site was unfrozen and nothing moved; the sender approves or cancels the domain change, then the transfer continues by itself. hosting_migration_in_progress: a hosting migration of the site started; nothing moved and the site is not frozen; the transfer continues by itself once the migration is completed or cancelled. 409 site_transfer_not_frozen: before access was revoked the site stopped being frozen by this transfer; nothing moved, so cancel it and propose again. When `attention.needs_operator` is true, the transfer keeps failing after access was revoked: Typeroll keeps retrying and the platform\'s operators see it; tell the person. 409 site_transfer_decision_required: the platform\'s own step after the move needs a person to decide (listed in full under `attention.decisions`); the site is usable, Typeroll does not retry by itself, and the transfer is continued after the decision. 409 site_transfer_backup_failed: the backup did not read back (nothing moved; continuing takes it again). 409 site_transfer_verification_failed or source_changed_after_verification: the receiver\'s copy did not match (or a late change in the sender could not be brought over), nothing more was removed from the sender, and continuing copies and verifies again — report `details.problems` if it repeats. On a completed transfer it runs the removal from the sender again and answers 200 with the cleanup; tell the sender about items with status remaining and their instruction. Either Organization\'s owners or administrators, through a personal connection.',
    inputSchema: { transfer_id: transferId },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost(`organization/site-transfers/${encodeURIComponent(args.transfer_id)}/continue`, {}))),
  },
  {
    name: 'get_site_transfer_backup',
    noSite: true,
    description: 'The manifest of the backup a site transfer took of the site before anything moved (format typeroll-site-transfer-backup/1): status, documents and media files, their parts with bytes and sha256, the digest and expires_at (30 days after the transfer completed or was cancelled; then it is deleted). Only a verified backup can be downloaded (409 site_transfer_backup_failed otherwise). When the submissions follow the site, they are withheld from administrators (\`withheld\`; 403 site_transfer_backup_owner_only for their part): only owners download them. The download itself is GET /api/v1/organization/site-transfers/{transfer_id}/backup?format=zip (or ?part=<id>), which the person fetches with their own credentials or from the portal\'s Transfers page. The sending Organization\'s owners and administrators only (403 for the receiver, which sees the summary in get_site_transfer).',
    inputSchema: { transfer_id: transferId },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootGet(`organization/site-transfers/${encodeURIComponent(args.transfer_id)}/backup`))),
  },
  {
    name: 'confirm_site_transfer_domain_moved',
    noSite: true,
    description: 'After a completed transfer, for the sending Organization: confirm that its custom domains (get_site_transfer → cleanup.served_hosts) no longer point at its own deployment — they moved to another host, or were given up. Typeroll checks this live and refuses while any of them still reaches the deployment (409 with the host). Then the deployment, Git repository and public files that served it are removed as soon as the receiver has published the site (without this, they wait until the receiver serves the domain itself). Only after the sender\'s owner or administrator confirmed it in the conversation, naming the domain. Answers 200 with the cleanup.',
    inputSchema: {
      transfer_id: transferId,
      domain: z.string().min(1).describe('The first custom domain, exactly as cleanup.served_hosts[0] names it.'),
      reason: z.string().max(500).optional().describe('Where the domain went, for the audit.'),
    },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost(`organization/site-transfers/${encodeURIComponent(args.transfer_id)}/confirm_domain_moved`, definedFields({ confirm: true, domain: args.domain, reason: args.reason })))),
  },
  {
    name: 'decline_site_transfer',
    noSite: true,
    description: 'Decline an incoming site transfer before it starts. Nothing moves; the sender sees the reason. Owners and administrators of the receiving Organization.',
    inputSchema: { transfer_id: transferId, reason: z.string().max(500).optional() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost(`organization/site-transfers/${encodeURIComponent(args.transfer_id)}/decline`, definedFields({ reason: args.reason })))),
  },
  {
    name: 'cancel_site_transfer',
    noSite: true,
    description: 'Cancel a site transfer, outgoing or incoming. Pending: nothing moves. Executing (get_site_transfer → cancellable): the receiver\'s copy is removed, the site is unfrozen with the sender and form posts held meanwhile are delivered there; answers 202 cancelling while that runs (Typeroll finishes it by itself) and 200 cancelled. Once the receiver\'s copy is verified and access revoked it can no longer be cancelled (409 site_transfer_committed): it finishes. Only after the person confirmed it in the conversation. Owners and administrators of either Organization.',
    inputSchema: { transfer_id: transferId, reason: z.string().max(500).optional() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost(`organization/site-transfers/${encodeURIComponent(args.transfer_id)}/cancel`, definedFields({ reason: args.reason })))),
  },
];
