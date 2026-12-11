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

const WHAT_MOVES =
  'Order: a complete backup of the site (every document and media file, read back and checked) before anything moves; the copy; a verification of the receiver\'s copy against the sender\'s; only then removal from the sender. What moves: content, versions, media (files in the sending Organization\'s own R2 storage are copied into the receiving Organization\'s), forms, apps and their settings, site members with their roles, and a hosted site\'s hosting. What the sender keeps for a while: the backup (30 days, downloadable by its owners and administrators), and what serves its published site — deployment, Git repository, public files, custom domain — until the receiver serves the site (published, and serving the custom domain or the sender confirmed it moved); then Typeroll removes them. Already published forms, analytics and app pages keep working until 30 days after the receiver first publishes. Publishing connections stay with the sender. What is revoked: site API keys, shares, links and the site\'s DNS management. Pending site invites are sent again by the receiver.';

export const siteTransferTools: ToolDef[] = [
  {
    name: 'get_site_transfer_inventory',
    description: `Step 1 of transferring this site to another Organization. Writes nothing. Returns what the transfer moves, keeps with this Organization, revokes and asks the receiver to connect again (moves, stays, revoked, needs_reconnect), what the backup holds and how long it is kept (backup), what is removed from this Organization afterwards and when (removed_from_source), the site members who keep access, \`blockers\` (target_not_found, same_organization, transfer_pending, site_archived, domain_release_unfinished, source_media_storage_unavailable…), a \`digest\` of all of it and \`confirm\` — exactly what create_site_transfer needs. ${WHAT_MOVES} Requires an owner of the Organization that owns the site, through their own MCP connection or personal API token (403 owner_authority_required otherwise). Show the inventory to the owner and get their explicit confirmation naming the site, the receiving Organization and the submissions choice before create_site_transfer.`,
    inputSchema: {
      target_organization_id: z.string().min(1).describe('The receiving Organization\'s id (its slug, as list_organizations shows it to its members; ask the receiver for it).'),
      submissions: submissions.optional(),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, 'transfer', definedFields(args) as Record<string, string | undefined>))),
  },
  {
    name: 'create_site_transfer',
    description: 'Step 2: propose transferring this site to another Organization. Nothing moves yet: owners and administrators of the receiving Organization are emailed and must accept the same inventory within 14 days (accept_site_transfer); until then either side can cancel (cancel_site_transfer). Send the inventory\'s `confirm.body` unchanged; a changed site answers 409 site_transfer_digest_stale (read the inventory again and re-confirm), a blocked one 409 site_transfer_blocked, an open transfer of the site 409 site_transfer_blocked with transfer_pending. Call only after the owner explicitly confirmed the inventory in the conversation. Same authority as get_site_transfer_inventory.',
    inputSchema: {
      target_organization_id: z.string().min(1).describe('From the inventory\'s confirm.body.'),
      submissions,
      confirm_digest: z.string().min(1).describe('The inventory digest the owner confirmed. From the inventory\'s confirm.body.'),
      reason: z.string().max(500).optional().describe('A note for the receiver and the audit.'),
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
    description: 'One site transfer as this Organization sees it: the inventory and digest both parties confirm, whether the site still matches it (inventory_changed, current_blockers), for the receiver what it must settle before accepting (`requirements`: whether the site id is free or a suggested new one, Hosting Groups, whether media must be copied and whether its media storage is connected) and the exact `accept` request, progress while executing (execution.step, counts, notes, waiting), the backup taken before anything moved (backup: status, documents, media_objects, digest, expires_at; download true for the sender), the verification report (verification: status passed/failed, per-collection counts, media, submissions, members, forwarding, problems), the removal from the sender (cleanup: status in_progress/waiting_for_target/remaining/clean and items, each with its status and, when remaining, an instruction to pass on), and the audit trail of both sides. Same authority as list_site_transfers.',
    inputSchema: { transfer_id: transferId },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootGet(`organization/site-transfers/${encodeURIComponent(args.transfer_id)}`))),
  },
  {
    name: 'accept_site_transfer',
    noSite: true,
    description: `Accept an incoming site transfer and move the site into this Organization. Irreversible once it starts: the site is frozen (no edits, no publishing) while it moves and cannot be cancelled. Call get_site_transfer first, show the receiving owner or administrator the inventory and the requirements, and accept only after their explicit confirmation. Send the transfer's \`digest\` as confirm_digest (409 site_transfer_digest_mismatch otherwise; 409 site_transfer_inventory_changed when the site changed since the proposal: the sender must cancel and propose again). When the site id is taken here (409 site_id_taken with suggested_site_id), accept with new_site_id. When files must be copied and this Organization's media storage is not connected, 409 target_media_storage_required. HTTP 202 means it is under way: call continue_site_transfer until it answers 200 completed (409 publication_in_progress waits for a running publication of the site; continue later). ${WHAT_MOVES} Owners and administrators of the receiving Organization, through a personal connection.`,
    inputSchema: {
      transfer_id: transferId,
      confirm_digest: z.string().min(1).describe('The transfer\'s digest, from get_site_transfer, as confirmed by the person accepting.'),
      new_site_id: z.string().min(1).max(64).optional().describe('The site\'s id in this Organization, when its own id is taken here.'),
      hosting_group_id: z.string().min(1).optional().describe('Hosting Group for a hosted site (default: the Organization\'s default group). From get_site_transfer → requirements.hosting_groups.'),
    },
    handler: withErrorBoundary(async (args, { client }) => {
      const { transfer_id: id, ...body } = args;
      return ok(await client.rootPost(`organization/site-transfers/${encodeURIComponent(id)}/accept`, definedFields(body)));
    }),
  },
  {
    name: 'continue_site_transfer',
    noSite: true,
    description: 'Run the next bounded part of an accepted site transfer. Answers 202 while it is under way (call again), 200 when completed, and a 409 or 503 with `retryable: true` when it waits (for example publication_in_progress while a publication of the site runs): nothing is lost, call again later. 409 site_transfer_backup_failed: the backup did not read back (nothing moved; continuing takes it again). 409 site_transfer_verification_failed or source_changed_after_verification: the receiver\'s copy did not match, nothing was removed from the sender, and continuing copies and verifies again — report `details.problems` if it repeats. On a completed transfer it runs the removal from the sender again and answers 200 with the cleanup; tell the sender about items with status remaining and their instruction. Either Organization\'s owners or administrators, through a personal connection.',
    inputSchema: { transfer_id: transferId },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost(`organization/site-transfers/${encodeURIComponent(args.transfer_id)}/continue`, {}))),
  },
  {
    name: 'get_site_transfer_backup',
    noSite: true,
    description: 'The manifest of the backup a site transfer took of the site before anything moved (format typeroll-site-transfer-backup/1): status, documents and media files, their parts with bytes and sha256, the digest and expires_at (30 days after it was taken; then it is deleted). The download itself is GET /api/v1/organization/site-transfers/{transfer_id}/backup?format=zip (or ?part=<id>), which the person fetches with their own credentials or from the portal\'s Transfers page. The sending Organization\'s owners and administrators only (403 for the receiver, which sees the summary in get_site_transfer).',
    inputSchema: { transfer_id: transferId },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootGet(`organization/site-transfers/${encodeURIComponent(args.transfer_id)}/backup`))),
  },
  {
    name: 'confirm_site_transfer_domain_moved',
    noSite: true,
    description: 'After a completed transfer, for the sending Organization: confirm that its custom domain (get_site_transfer → cleanup.live_custom_host) no longer points at its own deployment — it moved to another host, or was given up. Then the deployment, Git repository and public files that served it are removed as soon as the receiver has published the site (without this, they wait until the receiver serves the domain itself). Only after the sender\'s owner or administrator confirmed it in the conversation, naming the domain. Answers 200 with the cleanup.',
    inputSchema: {
      transfer_id: transferId,
      domain: z.string().min(1).describe('The custom domain, exactly as cleanup.live_custom_host names it.'),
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
    description: 'Cancel a pending site transfer, outgoing or incoming, before it starts. Nothing moves. Once accepted it executes and cannot be cancelled (409 site_transfer_executing): continue it instead. Owners and administrators of either Organization.',
    inputSchema: { transfer_id: transferId, reason: z.string().max(500).optional() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost(`organization/site-transfers/${encodeURIComponent(args.transfer_id)}/cancel`, definedFields({ reason: args.reason })))),
  },
];
