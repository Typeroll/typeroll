// Records, errors, audit and authority of site transfers (see service.ts).

import { randomUUID } from 'node:crypto';
import {
  SITE_TRANSFER_AUDIT_RETENTION_DAYS, isTerminalSiteTransfer, paths, roleCanManageOrganization, siteTransferPaths,
  type Member, type MemberRole, type SiteTransfer, type SiteTransferActor, type SiteTransferAuditEntry, type SiteTransferStatus,
} from '@typeroll/shared';
import { getStore } from '../datastore';
import { isIdSegment } from '../id-segment';
import { AccessProviderFailure, accessDecisions } from '../access-provider';

export type StoredTransfer = SiteTransfer & { id: string };

export class SiteTransferError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly details?: Record<string, unknown>) { super(message); }
}

/** A refusal as `{ status, body }`, or null for an unexpected error. */
export function siteTransferFailure(error: unknown): { status: number; body: { error: string; code: string; details?: Record<string, unknown> } } | null {
  if (!(error instanceof SiteTransferError)) return null;
  return { status: error.status, body: { error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) } };
}

const TRANSFER_ID = /^[a-f0-9-]{36}$/;

export async function readTransfer(transferId: unknown): Promise<StoredTransfer> {
  if (typeof transferId !== 'string' || !TRANSFER_ID.test(transferId)) throw new SiteTransferError('Transfer not found', 404, 'site_transfer_not_found');
  const transfer = await getStore().getDoc<SiteTransfer>(siteTransferPaths.transfer(transferId));
  if (!transfer) throw new SiteTransferError('Transfer not found', 404, 'site_transfer_not_found');
  return transfer;
}

export const newTransferId = () => randomUUID();

/** A pending transfer past its expiry reads as expired, whether or not anyone has written that yet. */
export function effectiveStatus(transfer: Pick<SiteTransfer, 'status' | 'expires_at'>, now = Date.now()): SiteTransferStatus {
  if (transfer.status === 'pending' && !(Date.parse(transfer.expires_at) > now)) return 'expired';
  return transfer.status;
}

export const isOpen = (status: SiteTransferStatus) => !isTerminalSiteTransfer(status);

/** Which side of a transfer an Organization is on, or null. */
export function sideOf(transfer: Pick<SiteTransfer, 'source_org_id' | 'target_org_id'>, orgId: string): 'source' | 'target' | null {
  if (transfer.source_org_id === orgId) return 'source';
  if (transfer.target_org_id === orgId) return 'target';
  return null;
}

/** Record one event in the audit trail of each Organization involved. */
export async function recordTransferAudit(orgIds: string[], entry: Omit<SiteTransferAuditEntry, 'at' | 'delete_at'>, now = Date.now()): Promise<void> {
  const at = new Date(now).toISOString();
  const deleteAt = new Date(now + SITE_TRANSFER_AUDIT_RETENTION_DAYS * 86_400_000).toISOString();
  // Sortable ids: newest last by time, unique by suffix.
  const id = `${now.toString(36).padStart(10, '0')}-${randomUUID().slice(0, 8)}`;
  await Promise.all([...new Set(orgIds)].map(orgId => getStore().setDoc(siteTransferPaths.auditEntry(orgId, id), { ...entry, at, delete_at: deleteAt } as unknown as Record<string, unknown>)));
}

export async function listTransferAudit(orgId: string, transferId: string): Promise<Array<Omit<SiteTransferAuditEntry, 'delete_at'> & { id: string }>> {
  const entries = await getStore().listDocs<SiteTransferAuditEntry>(siteTransferPaths.audit(orgId), { filters: [{ field: 'transfer_id', op: '==', value: transferId }] });
  return entries.sort((a, b) => a.id.localeCompare(b.id)).map(({ delete_at: _deleteAt, ...entry }) => { void _deleteAt; return entry; });
}

/** The live role of a person in an Organization, or null. */
export async function liveRole(orgId: string, userId: string): Promise<MemberRole | null> {
  if (!isIdSegment(orgId) || !isIdSegment(userId)) return null;
  // With an external access provider the role is the provider's (lib/access-provider).
  if (!accessDecisions().managesMembership) {
    return await getStore().getDoc(paths.org(orgId)) ? accessDecisions().organizationRole(userId, orgId) : null;
  }
  const [org, member] = await Promise.all([getStore().getDoc(paths.org(orgId)), getStore().getDoc<Member>(`${paths.members(orgId)}/${userId}`)]);
  return org && member ? member.role : null;
}

/** The person must hold one of `roles` in the Organization right now; a platform administrator never passes here. */
export async function assertMemberRole(actor: SiteTransferActor, orgId: string, roles: 'owner' | 'manager', refusal: string): Promise<void> {
  if (actor.kind !== 'org_member') throw new SiteTransferError(refusal, 403, 'site_transfer_permission');
  const role = await liveRole(orgId, actor.id);
  const allowed = roles === 'owner' ? role === 'owner' : role !== null && roleCanManageOrganization(role);
  if (!allowed) throw new SiteTransferError(refusal, 403, 'site_transfer_permission');
}

/**
 * The people who work in an Organization (a role in the Organization itself), by user id and by email: a site
 * member among them keeps access through that role, so a transfer into it drops the site membership. Core's
 * member records, or with an external access provider the provider's people (lib/access-provider), with email
 * addresses from this deployment's accounts. A provider that cannot answer stops the step with a retryable
 * refusal; the answer is never taken from Core's switched-off member records.
 */
export async function organizationPeopleIndex(orgId: string): Promise<{ users: Set<string>; emails: Set<string> }> {
  let people: Awaited<ReturnType<ReturnType<typeof accessDecisions>['organizationPeople']>>;
  try {
    people = await accessDecisions().organizationPeople(orgId);
  } catch (error) {
    if (error instanceof AccessProviderFailure) throw accessProviderRefusal(error);
    throw error;
  }
  return {
    users: new Set(people.map(person => person.user_id)),
    emails: new Set(people.map(person => (person.email ?? '').trim().toLowerCase()).filter(Boolean)),
  };
}

/** An access provider failure as a transfer refusal: nothing was decided, and the step runs again. */
export function accessProviderRefusal(error: AccessProviderFailure): SiteTransferError {
  return new SiteTransferError(error.message, error.status, error.code, { retryable: true });
}

export async function organizationExists(orgId: unknown): Promise<{ id: string; name: string } | null> {
  if (typeof orgId !== 'string' || !isIdSegment(orgId)) return null;
  const org = await getStore().getDoc<{ name?: string }>(paths.org(orgId));
  return org ? { id: orgId, name: org.name || orgId } : null;
}

/** What either party sees of a transfer. */
export function transferView(transfer: StoredTransfer, viewerOrg: string | null, now = Date.now()) {
  const status = effectiveStatus(transfer, now);
  return {
    id: transfer.id,
    status,
    direction: viewerOrg ? sideOf(transfer, viewerOrg) === 'source' ? 'outgoing' : 'incoming' : null,
    source: { organization_id: transfer.source_org_id, site_id: transfer.source_site_id, site_name: transfer.source_site_name },
    target: { organization_id: transfer.target_org_id, organization_name: transfer.target_org_name, site_id: transfer.target_site_id ?? null, hosting_group_id: transfer.target_hosting_group_id ?? null },
    submissions: transfer.submissions,
    ...(transfer.move_domain ? { move_domain: true, domain: transfer.domain ?? null } : {}),
    digest: transfer.digest,
    inventory: transfer.inventory,
    created_at: transfer.created_at,
    created_by: transfer.created_by,
    expires_at: transfer.expires_at,
    accepted_at: transfer.accepted_at ?? null,
    accepted_by: transfer.accepted_by ?? null,
    closed_at: transfer.closed_at ?? null,
    closed_by: transfer.closed_by ?? null,
    close_reason: transfer.close_reason ?? null,
    operator: transfer.operator ?? null,
    execution: transfer.execution ? {
      step: transfer.execution.step, done: transfer.execution.done, counts: transfer.execution.counts, notes: transfer.execution.notes,
      runs: transfer.execution.runs, started_at: transfer.execution.started_at, updated_at: transfer.execution.updated_at, waiting: transfer.execution.waiting ?? null,
      committed_at: transfer.execution.committed_at ?? null,
    } : null,
    /** An executing transfer can be cancelled until it commits (revoke_access). */
    cancellable: transfer.status === 'executing' && !transfer.execution?.committed_at && !transfer.cancel_requested,
    cancel_requested: transfer.cancel_requested ?? null,
    held_posts: transfer.held_posts ?? null,
    attention: transfer.attention ?? null,
    media_sources: transfer.media_sources ?? null,
    completed_at: transfer.completed_at ?? null,
    notification: transfer.notification ?? null,
    backup: transfer.backup ? {
      ...transfer.backup,
      // Only the source downloads it, and only a verified one; the target sees what it holds.
      download: viewerOrg === null || sideOf(transfer, viewerOrg) === 'source'
        ? transfer.backup.status === 'verified' && Date.parse(transfer.backup.expires_at) > now
        : false,
      // Submissions that moved with the site are personal data now kept by the target: in the backup, owners of the source only.
      submissions_owner_only: transfer.submissions === 'follow',
    } : null,
    verification: transfer.verification ?? null,
    cleanup: transfer.cleanup ? {
      status: transfer.cleanup.status,
      items: transfer.cleanup.items,
      live_custom_host: transfer.cleanup.plan.live_custom_host,
      served_hosts: transfer.cleanup.plan.served_hosts ?? (transfer.cleanup.plan.live_custom_host ? [transfer.cleanup.plan.live_custom_host] : []),
      serving_released: transfer.cleanup.serving_released ?? null,
      domain_moved_confirmed: transfer.cleanup.domain_moved_confirmed ?? null,
      next_run_at: transfer.cleanup.next_run_at ?? null,
      updated_at: transfer.cleanup.updated_at,
    } : null,
  };
}
export type SiteTransferView = ReturnType<typeof transferView>;

/**
 * The site was deleted in its Organization: a transfer still waiting for the
 * receiver ends with it, so a later site with the same id is never accepted
 * in its place. A transfer under way cannot meet this (a frozen site is not
 * deleted).
 */
export async function cancelTransferOfDeletedSite(orgId: string, siteId: string, actor: SiteTransferActor, now = Date.now()): Promise<void> {
  const store = getStore();
  const activePath = siteTransferPaths.active(orgId, siteId);
  const active = await store.getDoc<{ transfer_id?: string }>(activePath);
  if (!active?.transfer_id) return;
  const reason = 'The site was deleted in the sending Organization.';
  const closed = await store.compareAndUpdateDoc<SiteTransfer>(siteTransferPaths.transfer(active.transfer_id), current => current.status === 'pending',
    { status: 'cancelled', closed_at: new Date(now).toISOString(), closed_by: actor, close_reason: reason });
  if (closed) {
    await store.deleteDoc(activePath);
    await recordTransferAudit([closed.source_org_id, closed.target_org_id], { transfer_id: closed.id, event: 'cancelled', actor, detail: reason }, now);
  } else {
    const transfer = await store.getDoc<SiteTransfer>(siteTransferPaths.transfer(active.transfer_id));
    if (!transfer || isTerminalSiteTransfer(transfer.status)) await store.deleteDoc(activePath);
  }
}
