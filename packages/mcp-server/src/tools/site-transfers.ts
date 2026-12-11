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
  'What moves: content, versions, media (files in the sending Organization\'s own R2 storage are copied into the receiving Organization\'s), forms, apps and their settings, site members with their roles, and a hosted site\'s hosting. What stays with the sender: its published deployment and custom domain (the old address keeps serving until the receiver publishes and moves the domain, and already published forms, analytics and app pages keep working meanwhile), Git repository, publishing connections and history. What is revoked: site API keys, shares, links and the site\'s DNS management. Pending site invites are sent again by the receiver.';

export const siteTransferTools: ToolDef[] = [
  {
    name: 'get_site_transfer_inventory',
    description: `Step 1 of transferring this site to another Organization. Writes nothing. Returns what the transfer moves, keeps with this Organization, revokes and asks the receiver to connect again (moves, stays, revoked, needs_reconnect), the site members who keep access, \`blockers\` (target_not_found, same_organization, transfer_pending, site_archived, domain_release_unfinished, source_media_storage_unavailable…), a \`digest\` of all of it and \`confirm\` — exactly what create_site_transfer needs. ${WHAT_MOVES} Requires an owner of the Organization that owns the site, through their own MCP connection or personal API token (403 owner_authority_required otherwise). Show the inventory to the owner and get their explicit confirmation naming the site, the receiving Organization and the submissions choice before create_site_transfer.`,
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
    description: 'One site transfer as this Organization sees it: the inventory and digest both parties confirm, whether the site still matches it (inventory_changed, current_blockers), for the receiver what it must settle before accepting (`requirements`: whether the site id is free or a suggested new one, Hosting Groups, whether media must be copied and whether its media storage is connected) and the exact `accept` request, progress while executing (execution.step, counts, notes, waiting), and the audit trail of both sides. Same authority as list_site_transfers.',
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
    description: 'Run the next bounded part of an accepted site transfer. Answers 202 while it is under way (call again), 200 when completed, and a 409 or 503 with `retryable: true` when it waits (for example publication_in_progress while a publication of the site runs): nothing is lost, call again later. Either Organization\'s owners or administrators, through a personal connection.',
    inputSchema: { transfer_id: transferId },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost(`organization/site-transfers/${encodeURIComponent(args.transfer_id)}/continue`, {}))),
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
