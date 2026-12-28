// Site transfers between Organizations: propose, review, accept, decline,
// cancel and continue. One implementation for the portal, the public API
// (/api/v1), MCP (which calls the API) and the platform operator.
//
//   - An owner of the source Organization proposes a transfer against the
//     inventory it read (inventory.ts), confirmed by its digest, and chooses
//     what happens to existing form submissions.
//   - An owner or administrator of the target Organization accepts the same
//     inventory: the digest it was shown must still be the site's digest.
//     When the site's id is taken in the target, accepting needs a new id.
//   - Either party cancels (the target declines) before execution. A pending
//     transfer expires after SITE_TRANSFER_TTL_DAYS. An executing transfer can
//     be cancelled by either party until it commits (revoke_access): it is
//     rolled back (execute.ts), and the source keeps the site.
//   - Accepting starts execution (execute.ts), which then continues by
//     itself (scheduled work); either party can run the next part sooner.
//     Continuing a completed transfer runs its upkeep (upkeep.ts): what is
//     due in the source is removed and what remains is reported again. The
//     source confirms when its custom domain moved elsewhere.
//   - A platform administrator may view, cancel (as the parties can), continue,
//     and execute on both parties' approval outside Typeroll or an
//     authority's decision, with a reason and evidence, audited in both
//     Organizations (operator-api/site-transfers.ts).

import { fallBack } from '../runtime/error-log';
import {
  SITE_TRANSFER_TTL_DAYS, isSiteTransferSubmissions, paths, roleCanManageOrganization, siteTransferPaths,
  type Site, type SiteTransfer, type SiteTransferActor, type SiteTransferExecution, type SiteTransferHold,
  type SiteTransferInventory, type SiteTransferOperatorAuthority, type SiteTransferSubmissions,
} from '@typeroll/shared';
import { getStore } from '../datastore';
import { accessDecisions } from '../access-provider';
import { isIdSegment } from '../id-segment';
import { parseNewSiteId } from '../site-create-input';
import { ownerPath } from '../store/sharded-store';
import { getHostingGroup, listHostingGroups } from '../publishing/hosting-groups';
import { connectionSummary, getConnection, ConnectionError } from '../publishing/connections';
import type { SiteMemberActor } from '../site-members';
import {
  SiteTransferError, assertMemberRole, effectiveStatus, isOpen, listTransferAudit, liveRole, newTransferId, organizationExists, readTransfer,
  recordTransferAudit, sideOf, transferView, type StoredTransfer,
} from './core';
import { buildTransferInventory } from './inventory';
import { requestSiteTransferCancel, runSiteTransfer, type RunOptions, type SiteTransferOutcome } from './execute';
import { confirmDomainMoved, runSiteTransferUpkeep, servedHosts } from './upkeep';
import { cancelDomainMove, domainModeOf, domainMovePreflight } from './domain-move';

const DAY = 86_400_000;
const REASON_MAX = 500;

const reasonOf = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, REASON_MAX) : '';

function body(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SiteTransferError('Invalid JSON body', 400, 'invalid_body');
  return value as Record<string, unknown>;
}

function submissionsOf(value: unknown): SiteTransferSubmissions {
  if (!isSiteTransferSubmissions(value)) throw new SiteTransferError('submissions must be "follow" (existing form submissions move with the site) or "export_then_delete" (they are exported for this Organization, then deleted)', 400, 'invalid_submissions');
  return value;
}

function targetOrgOf(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || !isIdSegment(value.trim())) throw new SiteTransferError('target_organization_id is required: the id of the receiving Organization', 400, 'invalid_target_organization');
  return value.trim();
}

/** `move_domain`: absent or false keeps today's transfer, where the domain stays with the sender. */
function moveDomainOf(value: unknown): boolean {
  if (value === undefined || value === null || value === '' || value === false || value === 'false') return false;
  if (value === true || value === 'true') return true;
  throw new SiteTransferError('move_domain must be true (the live domain moves to the receiver with the site) or false.', 400, 'invalid_move_domain');
}

/**
 * The site's inventory for a proposed transfer, with exactly what to send to propose it.
 *
 * A transfer may be proposed to an Organization the proposer is not in, by its id, so this answer must not tell
 * such a person whether an id names an Organization, nor what it is called: reading it writes nothing, is not
 * recorded and reaches nobody. Unless `viewer` works in the target (or is the platform operator), the inventory
 * is the one an existing target would get, with the id in place of the name and `target_organization_verified:
 * false`, whether the id exists or not. The digest does not depend on the target's name or existence, so the
 * proposal it confirms is checked for real by createSiteTransfer, which answers `target_not_found` then; a
 * proposal that goes through is recorded for both Organizations and tells the target's owners.
 */
export async function readSiteTransferInventory(input: {
  orgId: string; site: Site & { id: string }; query: { target_organization_id?: unknown; submissions?: unknown; move_domain?: unknown }; confirmPath: string;
  /** Who reads it: a person (their membership of the target decides what is shown) or the platform operator. Absent: nobody the target is shown to. */
  viewer?: { userId: string } | 'operator';
}): Promise<SiteTransferInventory & { confirm?: unknown; target_organization_verified: boolean }> {
  const targetOrgId = targetOrgOf(input.query.target_organization_id);
  const submissions = submissionsOf(input.query.submissions ?? 'follow');
  const found = await organizationExists(targetOrgId);
  const verified = input.viewer === 'operator' || targetOrgId === input.orgId
    || (found !== null && !!input.viewer && await liveRole(targetOrgId, input.viewer.userId) !== null);
  const target = verified ? found : { id: targetOrgId, name: targetOrgId };
  const moveDomain = moveDomainOf(input.query.move_domain);
  const { inventory } = await buildTransferInventory({ orgId: input.orgId, site: input.site, target, targetOrgId, submissions, moveDomain });
  return {
    ...inventory,
    target_organization_verified: verified,
    ...(verified || inventory.blockers.length ? {} : { message: `${inventory.message} The receiving Organization is checked when the transfer is proposed: this answer is the same whether or not "${targetOrgId}" names one, and its name is shown only to its members.` }),
    ...(inventory.blockers.length ? {} : { confirm: { method: 'POST', path: input.confirmPath, body: { target_organization_id: targetOrgId, submissions, ...(moveDomain ? { move_domain: true } : {}), confirm_digest: inventory.digest } } }),
  };
}

async function claimActive(orgId: string, siteId: string, transferId: string): Promise<void> {
  const store = getStore();
  const path = siteTransferPaths.active(orgId, siteId);
  if (await store.createDocIfMissing(path, { transfer_id: transferId })) return;
  const current = await store.getDoc<{ transfer_id: string }>(path);
  if (current?.transfer_id === transferId) return;
  const open = current ? await store.getDoc<SiteTransfer>(siteTransferPaths.transfer(current.transfer_id)) : null;
  if (open && isOpen(effectiveStatus(open))) throw new SiteTransferError('This site already has an open transfer. Cancel it before proposing another.', 409, 'transfer_pending', { transfer_id: current!.transfer_id });
  const { id: _id, ...expected } = current ?? {};
  void _id;
  if (!await store.compareAndReplaceDoc(path, current ? expected : null, { transfer_id: transferId })) throw new SiteTransferError('Another transfer of this site was proposed at the same time.', 409, 'transfer_pending');
}

async function releaseActive(transfer: StoredTransfer): Promise<void> {
  const path = siteTransferPaths.active(transfer.source_org_id, transfer.source_site_id);
  const current = await getStore().getDoc<{ transfer_id: string }>(path);
  if (current?.transfer_id === transfer.id) await getStore().deleteDoc(path);
}

/** Owners and administrators of an Organization, to tell about an incoming transfer: Core's members, or an external provider's. */
async function managers(orgId: string): Promise<Array<{ email: string; user_id: string }>> {
  return (await accessDecisions().organizationPeople(orgId))
    .filter((person): person is typeof person & { email: string } => !!person.role && roleCanManageOrganization(person.role) && typeof person.email === 'string' && person.email.includes('@'));
}

async function notifyTarget(transfer: StoredTransfer): Promise<SiteTransfer['notification']> {
  const recipients = await managers(transfer.target_org_id);
  if (!recipients.length) return { sent: 0, status: 'none' };
  const { isAccountMailConfigured, sendAccountMail, siteTransferMail } = await import('../identity/account-mail');
  const { restrictRecipients } = await import('../email/recipient-policy');
  const { mailLanguage } = await import('../mail-language');
  const source = await organizationExists(transfer.source_org_id);
  // Each manager reads it in their own language, else in that of the person who proposed the transfer.
  const proposer = transfer.created_by?.kind === 'org_member' ? transfer.created_by.id : null;
  const base = (process.env.PORTAL_PUBLIC_URL ?? '').replace(/\/$/, '');
  let sent = 0, failed = false;
  for (const member of recipients.slice(0, 20)) {
    if (!restrictRecipients({ to: member.email }).message) continue;
    try {
      await sendAccountMail(siteTransferMail(member.email, {
        siteName: transfer.source_site_name, fromOrganization: source?.name ?? transfer.source_org_id, toOrganization: transfer.target_org_name,
        url: transfer.move_domain ? `${base}/app/settings/transfers/${encodeURIComponent(transfer.id)}` : `${base}/app/settings/transfers?transfer=${encodeURIComponent(transfer.id)}`, expiresAt: transfer.expires_at,
      }, await mailLanguage({ recipientUserId: member.user_id, senderUserId: proposer })));
      sent++;
    } catch (error) {
      failed = true;
      console.error('[site-transfer] mail failed:', error instanceof Error ? error.message : 'unknown error');
    }
  }
  return { sent, status: failed ? 'failed' : isAccountMailConfigured() ? 'sent' : 'not_configured' };
}

/**
 * Propose a transfer. `actor` must be an owner of the source Organization
 * (re-checked here); an operator-created proposal passes `operator`.
 */
export async function createSiteTransfer(input: {
  orgId: string; site: Site & { id: string }; actor: SiteTransferActor; body: unknown; now?: number; operator?: SiteTransferOperatorAuthority;
  inviteActor?: SiteMemberActor | null; run?: Omit<RunOptions, 'inviteActor' | 'viewerOrg'>;
}): Promise<SiteTransferOutcome> {
  const now = input.now ?? Date.now();
  if (!input.operator) await assertMemberRole(input.actor, input.orgId, 'owner', 'Only an owner of the Organization that owns the site can transfer it.');
  const request = body(input.body);
  const targetOrgId = targetOrgOf(request.target_organization_id);
  const submissions = submissionsOf(request.submissions);
  const moveDomain = moveDomainOf(request.move_domain);
  if (moveDomain && input.operator) throw new SiteTransferError('A platform administrator cannot move a site with its domain: the switch and the hand-over need an owner of the sending Organization. Nothing was changed.', 409, 'site_transfer_domain_needs_owner');
  // One person who runs both Organizations decides once, on the same inventory and digest.
  const acceptNow = request.accept === true;
  if (acceptNow) {
    if (input.operator) throw new SiteTransferError('Only a member of both Organizations can propose and accept at once.', 403, 'site_transfer_permission');
    await assertMemberRole(input.actor, targetOrgId, 'manager', 'To propose and accept at once you must also be an owner or administrator of the receiving Organization. Leave accept out, and let them accept.');
  }
  const target = await organizationExists(targetOrgId);
  const transferId = newTransferId();
  const { inventory } = await buildTransferInventory({ orgId: input.orgId, site: input.site, target, targetOrgId, submissions, transferId, moveDomain });
  if (inventory.blockers.length) {
    throw new SiteTransferError('This site cannot be transferred yet. Nothing was changed.', 409, 'site_transfer_blocked', { blockers: inventory.blockers });
  }
  if (!input.operator) {
    if (typeof request.confirm_digest !== 'string') throw new SiteTransferError('confirm_digest is required: read the inventory (GET /api/v1/sites/{siteId}/transfer?target_organization_id=…&submissions=…) and send its digest. Nothing was changed.', 400, 'confirm_digest_required');
    if (request.confirm_digest !== inventory.digest) throw new SiteTransferError('The site changed since the inventory was read, or the digest belongs to another inventory. Nothing was changed. Read the inventory again and confirm it with the owner.', 409, 'site_transfer_digest_stale', { digest: inventory.digest });
  }
  await claimActive(input.orgId, input.site.id, transferId);
  const record: SiteTransfer = {
    schema_version: 1, status: 'pending',
    source_org_id: input.orgId, source_site_id: input.site.id, source_site_name: input.site.name || input.site.id,
    target_org_id: targetOrgId, target_org_name: target!.name, target_site_id: null, target_hosting_group_id: null,
    submissions, ...(moveDomain ? { move_domain: true, domain: null } : {}), digest: inventory.digest, inventory,
    created_at: new Date(now).toISOString(), created_by: input.actor, expires_at: new Date(now + SITE_TRANSFER_TTL_DAYS * DAY).toISOString(),
    operator: input.operator ?? null, execution: null,
  };
  await getStore().setDoc(siteTransferPaths.transfer(transferId), record as unknown as Record<string, unknown>);
  const reason = reasonOf(request.reason);
  await recordTransferAudit([input.orgId, targetOrgId], { transfer_id: transferId, event: 'created', actor: input.actor, detail: reason || null }, now);
  const stored = { ...record, id: transferId };
  if (acceptNow) {
    try {
      const accepted = await acceptSiteTransfer({ transferId, orgId: targetOrgId, actor: input.actor, now, inviteActor: input.inviteActor ?? null, run: input.run,
        body: { confirm_digest: inventory.digest, new_site_id: request.new_site_id, hosting_group_id: request.hosting_group_id, domain_mode: request.domain_mode } });
      return { ...accepted, status: accepted.status === 200 ? 201 : accepted.status };
    } catch (error) {
      // Nothing was accepted: the proposal made for it goes too, so the person can correct the choice and try again.
      const current = await readTransfer(transferId);
      if (current.status === 'pending') await close(current, 'cancelled', input.actor, 'It could not be accepted.', now).catch(fallBack('service/createSiteTransfer/close', null));
      throw error;
    }
  }
  // The target is told either way: an operator's proposal still waits for its acceptance.
  stored.notification = await notifyTarget(stored).catch(fallBack('service/createSiteTransfer/notifyTarget', { sent: 0, status: 'failed' as const }));
  await getStore().updateDoc(siteTransferPaths.transfer(transferId), { notification: stored.notification });
  return {
    status: 201,
    body: {
      status: 'pending', transfer: transferView(stored, input.orgId, now),
      message: `The transfer was proposed to ${target!.name}. Nothing has moved: an owner or administrator of ${target!.name} must accept the same inventory within ${SITE_TRANSFER_TTL_DAYS} days.`,
    },
  };
}

/** Transfers an Organization sends or receives, newest first. The caller authorizes the Organization. */
export async function listSiteTransfers(orgId: string, options: { direction?: unknown; status?: unknown; now?: number } = {}) {
  const now = options.now ?? Date.now();
  const store = getStore();
  const direction = options.direction === 'incoming' || options.direction === 'outgoing' ? options.direction : null;
  const [outgoing, incoming] = await Promise.all([
    direction === 'incoming' ? [] : store.listDocs<SiteTransfer>(siteTransferPaths.transfers(), { filters: [{ field: 'source_org_id', op: '==', value: orgId }] }),
    direction === 'outgoing' ? [] : store.listDocs<SiteTransfer>(siteTransferPaths.transfers(), { filters: [{ field: 'target_org_id', op: '==', value: orgId }] }),
  ]);
  return [...outgoing, ...incoming]
    .map(transfer => transferView(transfer, orgId, now))
    .filter(view => typeof options.status !== 'string' || view.status === options.status)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** What the target still has to settle before accepting. */
async function targetRequirements(transfer: StoredTransfer, desiredId: string, uid: string | null) {
  const store = getStore();
  const sites = await store.listDocs<Site>(paths.sites(transfer.target_org_id));
  const ids = new Set(sites.map(site => site.id));
  const hold = await store.getDoc<SiteTransferHold>(siteTransferPaths.hold(transfer.target_org_id, desiredId));
  const owner = await store.getDoc<{ uid?: string }>(ownerPath(transfer.target_org_id, desiredId));
  const idTaken = ids.has(desiredId) || Boolean(hold && hold.transfer_id !== transfer.id) || Boolean(owner?.uid && owner.uid !== uid);
  let suggestion = `${transfer.source_site_id}-2`;
  for (let n = 2; ids.has(suggestion) && n < 100; n++) suggestion = `${transfer.source_site_id}-${n}`;
  const connection = await getConnection(transfer.target_org_id, 'cloudflare');
  return { idTaken, suggestion, targetMediaReady: connectionSummary(connection).media_ready };
}

/** One transfer as one party sees it, with whether the site still matches the inventory. */
export async function getSiteTransfer(transferId: string, orgId: string, options: { now?: number } = {}) {
  const transfer = await readTransfer(transferId);
  if (!sideOf(transfer, orgId)) throw new SiteTransferError('Transfer not found', 404, 'site_transfer_not_found');
  return describeTransfer(transfer, orgId, options.now);
}

async function describeTransfer(transfer: StoredTransfer, orgId: string | null, now = Date.now()) {
  const view = transferView(transfer, orgId, now);
  const audit = await listTransferAudit(orgId ?? transfer.source_org_id, transfer.id).catch(fallBack('service/describeTransfer/listTransferAudit', []));
  if (view.status !== 'pending') return { ...view, audit };
  const site = await getStore().getDoc<Site>(paths.site(transfer.source_org_id, transfer.source_site_id));
  if (!site) return { ...view, audit, current_digest: null, inventory_changed: true };
  const { inventory, facts } = await buildTransferInventory({
    orgId: transfer.source_org_id, site, target: await organizationExists(transfer.target_org_id), targetOrgId: transfer.target_org_id, submissions: transfer.submissions, transferId: transfer.id, moveDomain: transfer.move_domain,
  });
  const out: Record<string, unknown> = { ...view, audit, current_digest: inventory.digest, inventory_changed: inventory.digest !== transfer.digest, current_blockers: inventory.blockers };
  if (orgId === transfer.target_org_id) {
    const owner = await getStore().getDoc<{ uid?: string }>(ownerPath(transfer.source_org_id, transfer.source_site_id));
    const requirements = await targetRequirements(transfer, transfer.source_site_id, owner?.uid ?? null);
    const groups = await listHostingGroups(transfer.target_org_id).catch(fallBack('service/describeTransfer/listHostingGroups', []));
    out.requirements = {
      site_id: transfer.source_site_id,
      site_id_available: !requirements.idTaken,
      ...(requirements.idTaken ? { suggested_site_id: requirements.suggestion } : {}),
      hosting_groups: groups.map(group => ({ id: group.id, name: group.name })),
      media_copy_needed: facts.organizationStorageRecords > 0,
      target_media_storage_ready: requirements.targetMediaReady,
      ...(transfer.move_domain ? { hosting_group_required: true } : {}),
    };
    out.accept = { method: 'POST', path: `/api/v1/organization/site-transfers/${transfer.id}/accept`, body: { confirm_digest: transfer.digest, ...(transfer.move_domain ? { hosting_group_id: groups[0]?.id ?? 'default' } : {}), ...(requirements.idTaken ? { new_site_id: requirements.suggestion } : {}) } };
  }
  return out;
}

async function persistExpiry(transfer: StoredTransfer, now: number): Promise<void> {
  if (transfer.status !== 'pending' || effectiveStatus(transfer, now) !== 'expired') return;
  const won = await getStore().compareAndUpdateDoc<SiteTransfer>(siteTransferPaths.transfer(transfer.id), current => current.status === 'pending',
    { status: 'expired', closed_at: new Date(now).toISOString() });
  if (won) {
    await releaseActive(transfer);
    await recordTransferAudit([transfer.source_org_id, transfer.target_org_id], { transfer_id: transfer.id, event: 'expired' }, now);
  }
}

/**
 * Accept a pending transfer and start executing it, or continue one this
 * Organization already accepted. `actor` must be an owner or administrator
 * of the target (re-checked here) unless `operator` executes it.
 */
export async function acceptSiteTransfer(input: {
  transferId: string; orgId: string; actor: SiteTransferActor; body: unknown; now?: number;
  operator?: SiteTransferOperatorAuthority; inviteActor?: SiteMemberActor | null; run?: Omit<RunOptions, 'inviteActor' | 'viewerOrg'>;
}): Promise<SiteTransferOutcome> {
  const now = input.now ?? Date.now();
  const transfer = await readTransfer(input.transferId);
  if (transfer.target_org_id !== input.orgId) throw new SiteTransferError('Transfer not found', 404, 'site_transfer_not_found');
  if (!input.operator) await assertMemberRole(input.actor, input.orgId, 'manager', 'Only an owner or administrator of the receiving Organization can accept a transfer.');
  const request = body(input.body ?? {});
  if (transfer.move_domain && input.operator) throw new SiteTransferError('A platform administrator cannot accept a transfer that moves the live domain: its switch and hand-over need the parties themselves. Nothing was changed.', 409, 'site_transfer_domain_needs_owner');
  if (transfer.status === 'executing' || transfer.status === 'completed') {
    return runSiteTransfer(transfer.id, { ...input.run, viewerOrg: input.orgId, inviteActor: input.inviteActor ?? null });
  }
  const status = effectiveStatus(transfer, now);
  if (status === 'expired') {
    await persistExpiry(transfer, now);
    throw new SiteTransferError('This transfer expired. Ask the source Organization to propose it again.', 409, 'site_transfer_expired');
  }
  if (status !== 'pending') throw new SiteTransferError(`This transfer is ${status}.`, 409, `site_transfer_${status}`);

  if (!input.operator) {
    if (typeof request.confirm_digest !== 'string') throw new SiteTransferError('confirm_digest is required: read the transfer (GET /api/v1/organization/site-transfers/{id}) and send its digest. Nothing was changed.', 400, 'confirm_digest_required');
    if (request.confirm_digest !== transfer.digest) throw new SiteTransferError('The digest does not match this transfer\'s inventory. Nothing was changed.', 409, 'site_transfer_digest_mismatch');
  }
  const site = await getStore().getDoc<Site>(paths.site(transfer.source_org_id, transfer.source_site_id));
  if (!site) throw new SiteTransferError('The site no longer exists in the source Organization.', 409, 'site_not_found');
  const target = await organizationExists(transfer.target_org_id);
  if (!target) throw new SiteTransferError('The receiving Organization no longer exists.', 409, 'target_not_found');
  const { inventory, facts } = await buildTransferInventory({ orgId: transfer.source_org_id, site, target, targetOrgId: transfer.target_org_id, submissions: transfer.submissions, transferId: transfer.id, moveDomain: transfer.move_domain });
  if (inventory.blockers.length) throw new SiteTransferError('The transfer cannot start right now. Nothing was changed.', 409, 'site_transfer_blocked', { blockers: inventory.blockers });
  // The operator too: both parties approved exactly this inventory, not whatever the site holds now.
  if (inventory.digest !== transfer.digest) {
    throw new SiteTransferError('The site changed since the transfer was proposed (people, keys, shares, apps, domain or the lists differ). Nothing was changed. Ask the source Organization to cancel and propose it again.', 409, 'site_transfer_inventory_changed', { proposed_digest: transfer.digest, current_digest: inventory.digest });
  }

  let siteId = transfer.source_site_id;
  if (request.new_site_id !== undefined && request.new_site_id !== null && request.new_site_id !== '') {
    const parsed = parseNewSiteId(request.new_site_id);
    if ('error' in parsed && parsed.error) throw new SiteTransferError(`new_site_id: ${parsed.error}`, 400, 'invalid_site_id');
    siteId = (parsed as { id: string }).id;
  }
  let hostingGroupId: string | null = null;
  if (request.hosting_group_id !== undefined && request.hosting_group_id !== null && request.hosting_group_id !== '') {
    try { hostingGroupId = (await getHostingGroup(transfer.target_org_id, String(request.hosting_group_id))).id; }
    catch (error) { if (error instanceof ConnectionError) throw new SiteTransferError('hosting_group_id: there is no such Hosting Group in the receiving Organization.', 400, 'hosting_group_not_found'); throw error; }
  }
  const owner = await getStore().getDoc<{ uid?: string }>(ownerPath(transfer.source_org_id, transfer.source_site_id));
  const uid = typeof owner?.uid === 'string' ? owner.uid : null;
  const requirements = await targetRequirements(transfer, siteId, uid);
  if (requirements.idTaken) {
    throw new SiteTransferError(`The receiving Organization already has (or had) a site "${siteId}". Accept with another id in new_site_id.`, 409, 'site_id_taken', { site_id: siteId, suggested_site_id: requirements.suggestion });
  }
  if (facts.organizationStorageRecords > 0 && !requirements.targetMediaReady) {
    throw new SiteTransferError(`${facts.organizationStorageRecords} files of the site must be copied into the receiving Organization's own R2 storage, which is not connected yet. Connect Cloudflare media storage in Publishing first.`, 409, 'target_media_storage_required');
  }

  // The domain move's own requirements (accounts, zone, artifact…) before anything is reserved or approved.
  if (transfer.move_domain && hostingGroupId === null) throw new SiteTransferError('Choose the Hosting Group that receives the site and its domain (hosting_group_id).', 400, 'hosting_group_required');
  const domain = transfer.move_domain ? await domainMovePreflight(transfer, siteId, hostingGroupId!, domainModeOf(request.domain_mode)) : null;

  // Reserve the id in the target before anything else: site creation there refuses a held id.
  // What this call creates it also removes when the accept does not go through,
  // and nothing another accept of the same transfer created.
  const store = getStore();
  const holdPath = siteTransferPaths.hold(transfer.target_org_id, siteId);
  const targetOwner = ownerPath(transfer.target_org_id, siteId);
  const created = { hold: false, owner: false };
  const rollback = async () => {
    const fresh = await store.getDoc<SiteTransfer>(siteTransferPaths.transfer(transfer.id));
    if ((fresh?.status === 'executing' || fresh?.status === 'completed') && fresh.target_site_id === siteId) return;
    if (created.owner) await store.deleteDoc(targetOwner);
    if (created.hold) await store.deleteDoc(holdPath);
  };
  const hold: SiteTransferHold = { kind: 'incoming', transfer_id: transfer.id, org_id: transfer.target_org_id, site_id: siteId, created_at: new Date(now).toISOString() };
  created.hold = await store.createDocIfMissing(holdPath, hold as unknown as Record<string, unknown>);
  if (!created.hold) {
    const existing = await store.getDoc<SiteTransferHold>(holdPath);
    if (existing?.transfer_id !== transfer.id) throw new SiteTransferError(`The id "${siteId}" is held in the receiving Organization. Accept with another id in new_site_id.`, 409, 'site_id_taken', { site_id: siteId });
  }
  // The target's ownership row names the source's store object, so the documents can be rewritten in place.
  if (uid) {
    created.owner = await store.createDocIfMissing(targetOwner, { uid, org: transfer.target_org_id, site: siteId, transfer_id: transfer.id });
    if (!created.owner) {
      const existing = await store.getDoc<{ uid?: string }>(targetOwner);
      if (existing?.uid !== uid) {
        await rollback();
        throw new SiteTransferError(`The id "${siteId}" was used before in the receiving Organization. Accept with another id in new_site_id.`, 409, 'site_id_taken', { site_id: siteId, suggested_site_id: requirements.suggestion });
      }
    }
  }
  // A site created there between the check above and the hold (site creation
  // checks the hold again after it wrote the site, so one of the two sees the other).
  const raced = await store.getDoc<Site>(paths.site(transfer.target_org_id, siteId));
  if (raced && raced.transfer?.id !== transfer.id) {
    await rollback();
    throw new SiteTransferError(`The receiving Organization created a site "${siteId}" meanwhile. Accept with another id in new_site_id.`, 409, 'site_id_taken', { site_id: siteId, suggested_site_id: requirements.suggestion });
  }
  const at = new Date(now).toISOString();
  const execution: SiteTransferExecution = {
    step: domain ? 'move_domain' : 'freeze', done: [], cursor: null, uid, counts: { copied: 0, removed: 0, media_objects: 0, media_records: 0, exported: 0 },
    notes: [], runs: 0, lease_id: null, lease_until: 0, started_at: at, updated_at: at, waiting: null,
  };
  const won = await store.compareAndUpdateDoc<SiteTransfer>(siteTransferPaths.transfer(transfer.id), current => current.status === 'pending' && current.digest === transfer.digest, {
    status: 'executing', accepted_at: at, accepted_by: input.actor, target_site_id: siteId, target_hosting_group_id: hostingGroupId,
    source_storage: facts.organizationStorageRecords > 0 ? facts.sourceStorage : null, execution, ...(domain ? { domain } : {}),
    ...(input.operator ? { operator: input.operator } : {}),
  });
  if (!won) {
    await rollback();
    throw new SiteTransferError('The transfer changed while it was being accepted (cancelled, declined or expired). Nothing was moved.', 409, 'site_transfer_changed');
  }
  await recordTransferAudit([transfer.source_org_id, transfer.target_org_id], {
    transfer_id: transfer.id, event: input.operator ? 'operator_executed' : 'accepted', actor: input.actor,
    detail: input.operator ? `${input.operator.reason} (evidence: ${input.operator.evidence.kind} ${input.operator.evidence.reference})` : (siteId !== transfer.source_site_id ? `New site id: ${siteId}` : null),
  }, now);
  return runSiteTransfer(transfer.id, { ...input.run, viewerOrg: input.orgId, inviteActor: input.inviteActor ?? null });
}

/** Continue an executing transfer; either party, or the operator. */
export async function continueSiteTransfer(input: { transferId: string; orgId: string | null; actor: SiteTransferActor; inviteActor?: SiteMemberActor | null; run?: Omit<RunOptions, 'inviteActor' | 'viewerOrg'> }): Promise<SiteTransferOutcome> {
  const transfer = await readTransfer(input.transferId);
  if (input.orgId !== null) {
    if (!sideOf(transfer, input.orgId)) throw new SiteTransferError('Transfer not found', 404, 'site_transfer_not_found');
    await assertMemberRole(input.actor, input.orgId, 'manager', 'Only owners and administrators of the two Organizations can continue a transfer.');
  }
  if (transfer.status === 'completed') {
    const fresh = await runSiteTransferUpkeep(transfer.id);
    return { status: 200, body: { status: 'completed', transfer: transferView(fresh, input.orgId), message: cleanupMessage(fresh) } };
  }
  if (transfer.status === 'cancelled') {
    const fresh = await runSiteTransferUpkeep(transfer.id);
    return { status: 200, body: { status: 'cancelled', transfer: transferView(fresh, input.orgId), message: 'The transfer was cancelled; nothing of the site moved.' } };
  }
  // Pending invites are sent by the target's people only.
  const inviteActor = input.orgId === transfer.target_org_id ? input.inviteActor ?? null : null;
  return runSiteTransfer(transfer.id, { ...input.run, viewerOrg: input.orgId, inviteActor });
}

function cleanupMessage(transfer: StoredTransfer): string {
  const cleanup = transfer.cleanup;
  if (!cleanup) return 'The transfer has finished.';
  const remaining = cleanup.items.filter(item => item.status === 'remaining');
  switch (cleanup.status) {
    case 'clean': return 'The transfer has finished and nothing of the site is left in the source Organization.';
    case 'remaining': return `The transfer has finished. ${remaining.length} item${remaining.length === 1 ? '' : 's'} could not be removed from the source Organization; each says what to do. Typeroll keeps trying.`;
    case 'waiting_for_target': return 'The transfer has finished. What still serves the published site stays in the source Organization until the target serves the site; then it is removed.';
    default: return 'The transfer has finished. Typeroll is removing what is left in the source Organization.';
  }
}

/**
 * The source's custom domain no longer points at its own hosting (it moved
 * to another provider, or was given up): what served it can go once the
 * target has published. Owners and administrators of the source, or the operator.
 */
export async function confirmSiteTransferDomainMoved(input: { transferId: string; orgId: string | null; actor: SiteTransferActor; body?: unknown; now?: number; operator?: boolean }): Promise<SiteTransferOutcome> {
  const transfer = await readTransfer(input.transferId);
  if (!input.operator) {
    if (input.orgId === null || sideOf(transfer, input.orgId) !== 'source') throw new SiteTransferError('Only the sending Organization confirms that its domain moved.', input.orgId && sideOf(transfer, input.orgId) ? 403 : 404, input.orgId && sideOf(transfer, input.orgId) ? 'site_transfer_permission' : 'site_transfer_not_found');
    await assertMemberRole(input.actor, input.orgId, 'manager', 'Only owners and administrators of the sending Organization can confirm that the domain moved.');
  }
  const value = (input.body ?? {}) as Record<string, unknown>;
  const hosts = transfer.cleanup ? servedHosts(transfer.cleanup) : [];
  const host = hosts[0] ?? null;
  if (value.confirm !== true || (host && value.domain !== host)) {
    throw new SiteTransferError(`Confirm with { "confirm": true, "domain": "${host ?? ''}" } once ${hosts.length > 1 ? `${hosts.join(', ')} no longer point` : 'the domain no longer points'} at this Organization's deployment. Typeroll checks that live first. Its Pages project and repository are deleted once the target has published.`, 400, 'confirmation_required', { domain: host, hosts });
  }
  const now = input.now ?? Date.now();
  await confirmDomainMoved(transfer, input.actor, reasonOf(value.reason) || null, now);
  await recordTransferAudit([transfer.source_org_id, transfer.target_org_id], { transfer_id: transfer.id, event: 'serving_released', actor: input.actor, detail: `${hosts.join(', ')} confirmed as moved and checked live${reasonOf(value.reason) ? `: ${reasonOf(value.reason)}` : '.'}` }, now);
  const fresh = await runSiteTransferUpkeep(transfer.id, { now });
  return { status: 200, body: { status: 'completed', transfer: transferView(fresh, input.orgId, now), message: cleanupMessage(fresh) } };
}

async function close(transfer: StoredTransfer, status: 'declined' | 'cancelled', actor: SiteTransferActor, reason: string, now: number): Promise<SiteTransferOutcome> {
  const current = effectiveStatus(transfer, now);
  if (current === 'expired') { await persistExpiry(transfer, now); throw new SiteTransferError('This transfer already expired.', 409, 'site_transfer_expired'); }
  if (current !== 'pending') {
    throw new SiteTransferError(current === 'executing' ? 'This transfer is executing; only either Organization can cancel it, not decline it.' : `This transfer is already ${current}.`, 409, `site_transfer_${current}`);
  }
  const won = await getStore().compareAndUpdateDoc<SiteTransfer>(siteTransferPaths.transfer(transfer.id), value => value.status === 'pending',
    { status, closed_at: new Date(now).toISOString(), closed_by: actor, close_reason: reason || null });
  if (!won) throw new SiteTransferError('The transfer changed meanwhile. Read it again.', 409, 'site_transfer_changed');
  await releaseActive(transfer);
  await recordTransferAudit([transfer.source_org_id, transfer.target_org_id], { transfer_id: transfer.id, event: status, actor, detail: reason || null }, now);
  const fresh = await readTransfer(transfer.id);
  return { status: 200, body: { status, transfer: transferView(fresh, null, now), message: status === 'declined' ? 'The transfer was declined. Nothing moved.' : 'The transfer was cancelled. Nothing moved.' } };
}

export async function declineSiteTransfer(input: { transferId: string; orgId: string; actor: SiteTransferActor; body?: unknown; now?: number }): Promise<SiteTransferOutcome> {
  const transfer = await readTransfer(input.transferId);
  if (transfer.target_org_id !== input.orgId) throw new SiteTransferError('Transfer not found', 404, 'site_transfer_not_found');
  await assertMemberRole(input.actor, input.orgId, 'manager', 'Only an owner or administrator of the receiving Organization can decline a transfer.');
  return close(transfer, 'declined', input.actor, reasonOf((input.body as Record<string, unknown> | undefined)?.reason), input.now ?? Date.now());
}

/**
 * Cancel: an owner or administrator of either Organization, or (with
 * `operator`) the platform. Before execution it closes the proposal; while it
 * executes, until it commits, the transfer is rolled back (the target's copy
 * deleted, the source unfrozen, held form posts delivered to the source).
 */
export async function cancelSiteTransfer(input: { transferId: string; orgId: string | null; actor: SiteTransferActor; body?: unknown; now?: number; operator?: boolean }): Promise<SiteTransferOutcome> {
  const transfer = await readTransfer(input.transferId);
  if (!input.operator) {
    if (input.orgId === null || !sideOf(transfer, input.orgId)) throw new SiteTransferError('Transfer not found', 404, 'site_transfer_not_found');
    await assertMemberRole(input.actor, input.orgId, 'manager', 'Only owners and administrators of the two Organizations can cancel a transfer.');
  }
  const reason = reasonOf((input.body as Record<string, unknown> | undefined)?.reason);
  if (input.operator && !reason) throw new SiteTransferError('A reason is required.', 400, 'reason_required');
  const now = input.now ?? Date.now();
  if (transfer.status === 'executing') {
    // Before the cancellation is recorded: it is refused while visitors may reach the receiver's project.
    if (transfer.domain && !transfer.domain.hand_over) await cancelDomainMove(transfer);
    await requestSiteTransferCancel(transfer.id, input.actor, reason || null, now);
    const outcome = await runSiteTransfer(transfer.id, { viewerOrg: input.orgId });
    // The cancellation is recorded either way: a run under way now rolls back on its next slice.
    if (outcome.status === 409 && outcome.body.code === 'site_transfer_running') {
      return { status: 202, body: { status: 'cancelling', transfer: transferView(await readTransfer(transfer.id), input.orgId), message: 'The transfer is being cancelled. A run of it is under way; Typeroll rolls it back right after.' } };
    }
    return outcome;
  }
  return close(transfer, 'cancelled', input.actor, reason, now);
}

/** For the operator: a transfer with its audit, whichever Organization asks. */
export async function describeSiteTransferForOperator(transferId: string) {
  return describeTransfer(await readTransfer(transferId), null);
}
