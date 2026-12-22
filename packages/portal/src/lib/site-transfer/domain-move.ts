// The domain move of a site transfer with `move_domain`.
//
// The live domain moves to the receiving Organization's hosting account before
// the site does. The work is the site's hosting migration
// (lib/publishing/hosting-migration.ts) with its target in the receiver: the
// exact live output is copied there and checked, the domain's zone moves (or,
// for a subdomain, its one DNS record is switched), and the receiver's account
// is proven to serve. Only then does an owner of the sender hand the site over,
// and the ordinary transfer runs (execute.ts). Until the hand-over the site is
// the sender's, unfrozen; if the move is given up, nothing of it has moved.
//
// This file decides who may do what, and connects the two records. The
// migration has the transfer's id, so an interrupted start finds it again.
//
//   an owner of the sender                approve, rollback, hand_over: what
//                                         visitors of the live domain meet
//   an owner or administrator of the      create_zone, review_dns, apply_dns:
//   receiver                              written in its hosting account;
//                                         confirm_inventory
//   either side's owners/administrators   check, expect_activation,
//                                         check_activation, retry
//
// Roles are read in the Organization that must decide, whichever Organization
// the person has selected, so one person who runs both can take every step.

import { randomUUID } from 'node:crypto';
import { paths, siteTransferPaths, type Site, type SiteTransferActor, type SiteTransferDomainMove, type SiteTransferDomainResult } from '@typeroll/shared';
import { fallBack } from '../runtime/error-log';
import { getStore } from '../datastore';
import type { SiteMemberActor } from '../site-members';
import { ConnectionError } from '../publishing/connections';
import { ProviderError } from '../publishing/providers.mjs';
import { adoptSiteDomains, getSiteDomains } from '../publishing/domain-config';
import { checkHostingMigration, hostingMigrationAction, hostingMigrationView, proveTransferMigration, readHostingMigration, removeMigrationReceipt, setHandOver, startTransferMigration,
  type HostingMigration, type MoveTarget } from '../publishing/hosting-migration';
import { isOpenMigration } from '../publishing/hosting-migration-guard';
import { SiteTransferError, assertMemberRole, liveRole, organizationExists, readTransfer, recordTransferAudit, sideOf, transferView, type StoredTransfer } from './core';
import { buildTransferInventory } from './inventory';
import type { SiteTransferOutcome } from './execute';
import type { TransferIds } from './transform';

type Decider = 'sender_owner' | 'receiver_manager' | 'either_manager';

/** Who decides each action. */
export const DOMAIN_MOVE_ACTIONS: Readonly<Record<string, Decider>> = {
  check: 'either_manager', expect_activation: 'either_manager', check_activation: 'either_manager', retry: 'either_manager',
  create_zone: 'receiver_manager', review_dns: 'receiver_manager', apply_dns: 'receiver_manager', confirm_inventory: 'receiver_manager',
  approve: 'sender_owner', rollback: 'sender_owner', hand_over: 'sender_owner',
};

const target = (transfer: Pick<StoredTransfer, 'id' | 'target_org_id' | 'target_site_id'>, siteId = transfer.target_site_id!): MoveTarget =>
  ({ transfer_id: transfer.id, org_id: transfer.target_org_id, site_id: siteId });

/** A hosting refusal as a transfer refusal: the same code, message and details. */
function refusal(error: unknown): unknown {
  if (error instanceof ConnectionError) return new SiteTransferError(error.message, error.status, error.code ?? 'domain_move_refused', { ...(error.details ?? {}), retryable: error.status >= 500 });
  if (error instanceof ProviderError) return new SiteTransferError(`Cloudflare answered HTTP ${error.status}${error.codes.length ? ` (code ${error.codes.join(', ')})` : ''}. Nothing more was changed; try again.`, 502, 'provider_unavailable', { retryable: true });
  return error;
}
async function hosting<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (error) { throw refusal(error); }
}

/** What moving the domain into this Hosting Group needs. Read-only. */
export function checkDomainMove(transfer: StoredTransfer, siteId: string, hostingGroupId: string) {
  return hosting(async () => {
    const { facts: _facts, receipt: _receipt, hits: _hits, ...check } = await checkHostingMigration(transfer.source_org_id, transfer.source_site_id, { hosting_group_id: hostingGroupId }, { forStart: true, target: target(transfer, siteId) });
    return check;
  });
}

/** Refuse an acceptance whose domain cannot move, with every reason; otherwise the domain record to save. */
export async function domainMovePreflight(transfer: StoredTransfer, siteId: string, hostingGroupId: string): Promise<SiteTransferDomainMove> {
  const check = await checkDomainMove(transfer, siteId, hostingGroupId);
  if (check.blockers.length || !check.mode) {
    throw new SiteTransferError(`The domain cannot move yet. Nothing was changed. ${check.blockers[0]?.message ?? 'Typeroll could not decide how the domain moves.'}`, 409, 'site_transfer_domain_blocked', { blockers: check.blockers });
  }
  return { hosting_group_id: hostingGroupId, mode: check.mode, hand_over: null, result: null };
}

/**
 * The executor's step: start the migration once, then wait until the hand-over
 * is approved. True when the site may be frozen and moved.
 */
export async function moveDomainStep(transfer: StoredTransfer): Promise<boolean> {
  const move = transfer.domain;
  if (!move) throw new SiteTransferError('The transfer has no domain move to run.', 409, 'site_transfer_without_domain', { retryable: false });
  const org = transfer.source_org_id, site = transfer.source_site_id;
  if (!move.hand_over) {
    await hosting(() => startTransferMigration(org, site, { hosting_group_id: move.hosting_group_id, mode: move.mode }, target(transfer)));
    return false;
  }
  // Approved with a fresh proof (handOver): the transfer owns the migration from here.
  await hosting(async () => removeMigrationReceipt(await setHandOver(org, site, transfer.id, true)));
  return true;
}

/** The hand-over was cancelled: the migration waits as `proven` again. */
export async function resumeDomainMove(transfer: StoredTransfer): Promise<void> {
  await hosting(() => setHandOver(transfer.source_org_id, transfer.source_site_id, transfer.id, false));
}

/** Undo a domain move that has not switched anything, before the transfer is cancelled. Refuses while visitors may reach the receiver's project. */
export async function cancelDomainMove(transfer: StoredTransfer): Promise<void> {
  const org = transfer.source_org_id, site = transfer.source_site_id;
  const record = await readHostingMigration(org, site, transfer.id);
  if (!record) {
    // A start that stopped between the site's marker and the record left only the marker.
    await getStore().compareAndUpdateDoc<Site>(paths.site(org, site), current => current.hosting_migration?.id === transfer.id, { hosting_migration: null });
    return;
  }
  if (!isOpenMigration({ id: record.id, state: record.state, updated_at: record.updated_at })) return;
  if (!['copying', 'preparing', 'ready', 'armed', 'failed'].includes(record.state)) {
    throw new SiteTransferError(`${record.source.website_host} may already be served by the receiving account, so the transfer cannot be cancelled yet. An owner of the sender rolls the domain back first (rollback in guide_site_transfer_domain), then cancel again.`, 409, 'site_transfer_domain_moved', { state: record.state, next_action: 'rollback', retryable: false });
  }
  await hosting(() => hostingMigrationAction(org, site, { action: 'cancel' }, { transfer: transfer.id }));
}

/** The receiver's domain settings for the domain its account already serves; written with its site document. */
export async function writeTargetDomains(ids: TransferIds, result: SiteTransferDomainResult, now: number): Promise<void> {
  await adoptSiteDomains(ids.toOrg, ids.toSite, {
    revision: randomUUID(), hosts: { website_host: result.website_host, media_host: null, media_path_prefix: '', ...(result.redirect_hosts.length ? { redirect_hosts: result.redirect_hosts } : {}) },
    dns_mode: result.dns_mode, www_redirect: result.www_redirect,
  }, now);
}

async function mayAct(actor: SiteTransferActor, transfer: StoredTransfer, decider: Decider): Promise<boolean> {
  const allowed = async (org: string, roles: 'owner' | 'manager') => {
    if (actor.kind !== 'org_member') return false;
    const role = await liveRole(org, actor.id);
    return role === 'owner' || (roles === 'manager' && role === 'admin');
  };
  if (decider === 'sender_owner') return allowed(transfer.source_org_id, 'owner');
  if (decider === 'receiver_manager') return allowed(transfer.target_org_id, 'manager');
  return await allowed(transfer.source_org_id, 'manager') || allowed(transfer.target_org_id, 'manager');
}

async function assertDecider(actor: SiteTransferActor, transfer: StoredTransfer, action: string): Promise<void> {
  const decider = DOMAIN_MOVE_ACTIONS[action]!;
  if (decider === 'sender_owner') return assertMemberRole(actor, transfer.source_org_id, 'owner', 'Only an owner of the sending Organization decides what happens to the live domain.');
  if (decider === 'receiver_manager') return assertMemberRole(actor, transfer.target_org_id, 'manager', `Only an owner or administrator of ${transfer.target_org_name} can do this: it is done in their hosting account.`);
  if (!await mayAct(actor, transfer, decider)) throw new SiteTransferError('Only owners and administrators of the two Organizations can continue the domain move.', 403, 'site_transfer_permission');
}

/** The status every caller gets: the migration, its one next step, who decides it and whether this person may. */
async function view(transfer: StoredTransfer, orgId: string, actor: SiteTransferActor, state: ReturnType<typeof hostingMigrationView>, extra: Record<string, unknown> = {}) {
  let { next_action, next_step } = state;
  if (transfer.status === 'completed') { next_action = 'none'; next_step = transfer.cleanup?.serving_released ? 'The site and its domain belong to the receiving Organization.' : 'The site and its domain belong to the receiving Organization. It publishes the site once; then the sender’s old deployment is removed.'; }
  else if (transfer.status === 'executing' && transfer.domain?.hand_over) { next_action = 'wait'; next_step = 'The site is moving to the receiving Organization. Its domain is already served there.'; }
  else if (transfer.status !== 'executing') { next_action = 'none'; next_step = `The transfer is ${transfer.status}. The domain did not move.`; }
  const inventory = next_action === 'hand_over' ? await currentInventory(transfer) : null;
  const changed = inventory && inventory.digest !== transfer.digest;
  if (changed) {
    next_action = 'confirm_inventory';
    next_step = 'The site changed since the transfer was accepted (people, keys, shares, apps or files). The receiver reads the new inventory and confirms it (confirm_inventory with confirm_digest); then the sender hands the site over.';
  }
  const decider = DOMAIN_MOVE_ACTIONS[next_action] ?? null;
  const roles = await Promise.all((['sender_owner', 'receiver_manager'] as const).map(async item => [item, await mayAct(actor, transfer, item)] as const));
  return {
    ...state, next_action, next_step,
    transfer: transferView(transfer, orgId),
    /** Who decides the next step, and whether the person asking may. */
    decided_by: decider, you_decide: decider ? await mayAct(actor, transfer, decider) : false, your_roles: Object.fromEntries(roles),
    ...(changed ? { current_inventory: inventory } : {}),
    ...extra,
  };
}

async function currentInventory(transfer: StoredTransfer) {
  const site = await getStore().getDoc<Site>(paths.site(transfer.source_org_id, transfer.source_site_id));
  if (!site) throw new SiteTransferError('The site no longer exists in the sending Organization.', 409, 'site_not_found');
  return (await buildTransferInventory({ orgId: transfer.source_org_id, site, target: await organizationExists(transfer.target_org_id), targetOrgId: transfer.target_org_id,
    submissions: transfer.submissions, transferId: transfer.id, moveDomain: true })).inventory;
}

const AUDITED = new Set(['create_zone', 'apply_dns', 'approve', 'expect_activation', 'rollback']);

/** One action of the domain move; without an action, its status. */
export async function domainMoveAction(input: { transferId: string; orgId: string; actor: SiteTransferActor; body: unknown; inviteActor?: SiteMemberActor | null; now?: number }): Promise<SiteTransferOutcome> {
  const transfer = await readTransfer(input.transferId);
  if (!sideOf(transfer, input.orgId)) throw new SiteTransferError('Transfer not found', 404, 'site_transfer_not_found');
  if (!transfer.move_domain) throw new SiteTransferError('This transfer leaves the domain with the sender. Cancel it and propose it again with move_domain: true to take the domain along.', 409, 'site_transfer_without_domain');
  const body = input.body && typeof input.body === 'object' && !Array.isArray(input.body) ? input.body as Record<string, unknown> : {};
  const action = typeof body.action === 'string' && body.action ? body.action : 'check';
  if (!Object.hasOwn(DOMAIN_MOVE_ACTIONS, action)) {
    throw new SiteTransferError(action === 'cancel' ? 'Cancel the transfer itself (cancel_site_transfer); that ends its domain move too.' : `Choose ${Object.keys(DOMAIN_MOVE_ACTIONS).join(', ')}.`, 400, 'invalid_domain_move_action');
  }
  await assertDecider(input.actor, transfer, action);

  if (transfer.status === 'pending') {
    if (action !== 'check') throw new SiteTransferError('The receiver has not accepted the transfer yet. Nothing of the domain has moved.', 409, 'site_transfer_pending');
    const group = typeof body.hosting_group_id === 'string' && body.hosting_group_id ? body.hosting_group_id : null;
    const siteId = typeof body.new_site_id === 'string' && body.new_site_id ? body.new_site_id : transfer.source_site_id;
    // The receiver's own accounts are its business until it has accepted: only its people check a Hosting Group.
    if (group) await assertDecider(input.actor, transfer, 'create_zone');
    const check = group ? await checkDomainMove(transfer, siteId, group) : null;
    return { status: 200, body: { migration: null, next_run_at: null, transfer: transferView(transfer, input.orgId), decided_by: 'receiver_manager', you_decide: await mayAct(input.actor, transfer, 'receiver_manager'),
      next_action: check && !check.ready ? 'resolve_blockers' : 'accept', next_step: check && !check.ready ? check.blockers[0]!.message : 'The receiver chooses a Hosting Group and accepts the transfer (accept_site_transfer with hosting_group_id).', ...(check ? { check } : {}) } };
  }

  const org = transfer.source_org_id, site = transfer.source_site_id;
  const moving = transfer.status === 'executing' && transfer.execution?.step === 'move_domain' && !transfer.domain?.hand_over && !transfer.cancel_requested;
  if (action === 'check') {
    if (!moving) return { status: 200, body: await view(transfer, input.orgId, input.actor, hostingMigrationView(await readHostingMigration(org, site, transfer.id))) };
    // Reading the status also starts a migration whose start was interrupted, and one that lost its next run.
    const record = await readHostingMigration(org, site, transfer.id);
    const state = record ? await hosting(() => hostingMigrationAction(org, site, { action: 'check' }, { transfer: transfer.id }))
      : await hosting(() => startTransferMigration(org, site, { hosting_group_id: transfer.domain!.hosting_group_id, mode: transfer.domain!.mode }, target(transfer)));
    return { status: 200, body: await view(transfer, input.orgId, input.actor, state as ReturnType<typeof hostingMigrationView>) };
  }
  if (!moving) {
    throw new SiteTransferError(transfer.status === 'executing' ? 'The site is already being handed over or the transfer is being cancelled. Read its status.' : `This transfer is ${transfer.status}.`, 409, 'site_transfer_domain_closed');
  }
  if (action === 'confirm_inventory') return confirmInventory(transfer, input, body);
  if (action === 'hand_over') return handOver(transfer, input, body);
  const result = await hosting(() => hostingMigrationAction(org, site, { ...body, action, migration_id: transfer.id }, { transfer: transfer.id }));
  if (AUDITED.has(action)) {
    await recordTransferAudit([transfer.source_org_id, transfer.target_org_id], { transfer_id: transfer.id, event: 'domain_step', actor: input.actor,
      detail: `${action}${action === 'approve' && body.accept_activation_gap === true ? ` (accepted: ${((result as { migration?: HostingMigration | null }).migration?.activation_gap ?? []).map(item => `${item.code} ${item.hosts.join(', ')}`).join('; ') || 'nothing listed'})` : ''}` }, input.now);
  }
  return { status: 200, body: await view(await readTransfer(transfer.id), input.orgId, input.actor, result as ReturnType<typeof hostingMigrationView>) };
}

/** The receiver accepts what changed since it accepted the transfer. */
async function confirmInventory(transfer: StoredTransfer, input: { orgId: string; actor: SiteTransferActor; now?: number }, body: Record<string, unknown>): Promise<SiteTransferOutcome> {
  const inventory = await currentInventory(transfer);
  if (inventory.blockers.length) throw new SiteTransferError('The site cannot be handed over right now. Nothing was changed.', 409, 'site_transfer_blocked', { blockers: inventory.blockers });
  if (body.confirm_digest !== inventory.digest) throw new SiteTransferError('confirm_digest must be the digest of the inventory as it is now. Read it again and show it to the person who confirms. Nothing was changed.', 409, 'site_transfer_digest_stale', { digest: inventory.digest });
  const won = await getStore().compareAndUpdateDoc<StoredTransfer>(siteTransferPaths.transfer(transfer.id), current => current.status === 'executing' && current.digest === transfer.digest && !current.domain?.hand_over,
    { digest: inventory.digest, inventory });
  if (!won) throw new SiteTransferError('The transfer changed meanwhile. Read it again.', 409, 'site_transfer_changed');
  await recordTransferAudit([transfer.source_org_id, transfer.target_org_id], { transfer_id: transfer.id, event: 'inventory_confirmed', actor: input.actor, detail: inventory.digest }, input.now);
  return { status: 200, body: await view(await readTransfer(transfer.id), input.orgId, input.actor, hostingMigrationView(await readHostingMigration(transfer.source_org_id, transfer.source_site_id, transfer.id))) };
}

/**
 * The end of the way back for the site: an owner of the sender approves it,
 * the receiver's account is proven to serve now, and the inventory is still
 * the one both sides approved. Then the transfer runs by itself.
 */
async function handOver(transfer: StoredTransfer, input: { orgId: string; actor: SiteTransferActor; inviteActor?: SiteMemberActor | null; now?: number }, body: Record<string, unknown>): Promise<SiteTransferOutcome> {
  if (body.confirm_live_domains !== true) throw new SiteTransferError('Handing the site over ends the rollback of the move once access is revoked. Repeat with confirm_live_domains: true after an owner of the sender approved it.', 409, 'live_domain_confirmation_required');
  const org = transfer.source_org_id, site = transfer.source_site_id;
  const inventory = await currentInventory(transfer);
  if (inventory.blockers.length) throw new SiteTransferError('The site cannot be handed over right now. Nothing was changed.', 409, 'site_transfer_blocked', { blockers: inventory.blockers });
  if (inventory.digest !== transfer.digest) {
    throw new SiteTransferError('The site changed since the transfer was accepted (people, keys, shares, apps or files). Nothing was changed. The receiver confirms the new inventory first (confirm_inventory).', 409, 'site_transfer_inventory_changed', { accepted_digest: transfer.digest, current_digest: inventory.digest, next_action: 'confirm_inventory' });
  }
  const proof = await hosting(() => proveTransferMigration(org, site, transfer.id));
  if (!proof.ok) {
    throw new SiteTransferError(`Typeroll could not prove now that the receiving account serves the site, so nothing was moved: ${proof.items.filter(item => item.required && !item.ok).map(item => item.message).join(' ')}`, 409, 'who_serves_unproven', { proof: proof.items, retryable: true });
  }
  const at = new Date(input.now ?? Date.now()).toISOString();
  const domain: SiteTransferDomainMove = { ...transfer.domain!, hand_over: { at, actor: input.actor }, result: await movedDomain(transfer, proof.record, at) };
  const won = await getStore().compareAndUpdateDoc<StoredTransfer>(siteTransferPaths.transfer(transfer.id),
    current => current.status === 'executing' && current.execution?.step === 'move_domain' && !current.domain?.hand_over && !current.cancel_requested && current.digest === transfer.digest, { domain });
  if (!won) throw new SiteTransferError('The transfer changed meanwhile. Read it again.', 409, 'site_transfer_changed');
  await recordTransferAudit([transfer.source_org_id, transfer.target_org_id], { transfer_id: transfer.id, event: 'domain_step', actor: input.actor, detail: `hand_over: ${domain.result!.website_host} is served by project ${domain.result!.project} of the receiver.` }, input.now);
  const { runSiteTransfer, scheduleSiteTransferRun } = await import('./execute');
  // Scheduled before the first part runs, so an interruption here cannot leave the approved hand-over standing.
  await scheduleSiteTransferRun(transfer, (input.now ?? Date.now()) + 60_000).catch(fallBack('domain-move/handOver/scheduleSiteTransferRun', undefined));
  // Pending invites are sent again by the receiver's people only.
  const receiver = await liveRole(transfer.target_org_id, input.actor.id);
  return runSiteTransfer(transfer.id, { viewerOrg: input.orgId, inviteActor: receiver === 'owner' || receiver === 'admin' ? input.inviteActor ?? null : null });
}

/** What the receiver's site needs to know about the domain its account serves. */
async function movedDomain(transfer: StoredTransfer, record: HostingMigration, provenAt: string): Promise<SiteTransferDomainResult> {
  const config = await getSiteDomains(transfer.source_org_id, transfer.source_site_id);
  const website = record.hosts.find(host => host.role === 'website');
  return {
    mode: record.mode, website_host: record.source.website_host, redirect_hosts: record.source.redirect_hosts, www_redirect: config.www_redirect !== false,
    // The receiver manages DNS itself only when the zone is in its own account now.
    dns_mode: record.mode === 'zone_moves' || website?.zone_org_id === transfer.target_org_id ? 'automatic' : 'external',
    zone_name: record.zone?.name ?? website?.zone_name ?? null,
    hosting_group_id: record.target.hosting_group_id, account_id: record.target.account_id, project: record.target.project, deployment_id: record.target.deployment_id!,
    publication_id: record.source.publication_id, source: { hosting_group_id: record.source.hosting_group_id, account_id: record.source.account_id, project: record.source.project }, proven_at: provenAt,
  };
}
