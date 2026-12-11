// Site transfer: moving a site from one Organization to another.
//
// Two parties approve: an owner of the source Organization proposes the
// transfer against an inventory (what moves, what stays, what is revoked and
// what has to be connected again), and an owner or administrator of the
// target Organization accepts the same inventory. Execution then runs in
// bounded, resumable steps while the site is frozen. The portal
// implementation is packages/portal/src/lib/site-transfer/.

import type { MemberRole, Site } from './types.js';

/** Pending transfers expire after this many days without a decision. */
export const SITE_TRANSFER_TTL_DAYS = 14;
/**
 * After the target first publishes the site, forms and analytics in pages the
 * source still serves keep reaching the site for this many days.
 */
export const SITE_TRANSFER_FORWARDING_GRACE_DAYS = 30;
/** Exports of form submissions the source keeps after an `export_then_delete` transfer. */
export const SITE_TRANSFER_EXPORT_RETENTION_DAYS = 90;

export type SiteTransferStatus = 'pending' | 'executing' | 'completed' | 'declined' | 'cancelled' | 'expired';
export const SITE_TRANSFER_TERMINAL: readonly SiteTransferStatus[] = ['completed', 'declined', 'cancelled', 'expired'];
export const isTerminalSiteTransfer = (status: SiteTransferStatus): boolean => SITE_TRANSFER_TERMINAL.includes(status);

/** What happens to the form submissions the site already holds. */
export type SiteTransferSubmissions = 'follow' | 'export_then_delete';
export const SITE_TRANSFER_SUBMISSION_CHOICES: readonly SiteTransferSubmissions[] = ['follow', 'export_then_delete'];
export const isSiteTransferSubmissions = (value: unknown): value is SiteTransferSubmissions =>
  typeof value === 'string' && (SITE_TRANSFER_SUBMISSION_CHOICES as readonly string[]).includes(value);

/** The execution steps, in order. Each is recorded on the transfer when done, so a retry continues. */
export const SITE_TRANSFER_STEPS = [
  'freeze', 'drain', 'export_submissions', 'revoke_access', 'copy_documents', 'remove_source',
  'copy_media', 'write_site', 'write_indexes', 'finalize', 'hooks', 'unfreeze',
] as const;
export type SiteTransferStep = typeof SITE_TRANSFER_STEPS[number];

/** Who decided. A platform administrator acts only with a reason and evidence. */
export interface SiteTransferActor {
  kind: 'org_member' | 'platform_admin';
  id: string;
  email?: string | null;
  role?: MemberRole | null;
  via: 'portal' | 'api' | 'operator';
}

/** Why a platform administrator executed a transfer neither party accepted in Typeroll. */
export interface SiteTransferOperatorAuthority {
  operator_id: string;
  operator_email?: string | null;
  reason: string;
  evidence: {
    /** Both parties approved outside Typeroll, or an authority (court, registry…) decided. */
    kind: 'both_parties_approval' | 'authority_decision';
    /** Where the evidence is kept: a ticket, a document id, a case number. */
    reference: string;
    note?: string | null;
  };
}

export interface SiteTransferItem {
  kind: string;
  name?: string;
  count?: number;
  message: string;
}

export interface SiteTransferBlocker { code: string; message: string; details?: Record<string, unknown> }

/** What a transfer moves, keeps with the source, revokes, and needs connected again. */
export interface SiteTransferInventory {
  site: string;
  site_name: string;
  organization_id: string;
  target_organization_id: string;
  target_organization_name: string;
  submissions: SiteTransferSubmissions;
  status: 'ready' | 'blocked';
  moves: SiteTransferItem[];
  stays: SiteTransferItem[];
  revoked: SiteTransferItem[];
  needs_reconnect: SiteTransferItem[];
  /** People who keep access as site members, with their roles. */
  members: Array<{ user_id: string; email: string; role: string }>;
  /** Documents per site collection; informational, not part of the digest (content keeps changing). */
  documents: { total: number; collections: Record<string, number> };
  blockers: SiteTransferBlocker[];
  digest: string;
  message: string;
}

export interface SiteTransferExecution {
  step: SiteTransferStep | 'done';
  done: SiteTransferStep[];
  /** Position within the current step (a document path or storage key), so a retry continues there. */
  cursor?: string | null;
  /** The source site's store object id, kept by the target. Null when the store has no site objects. */
  uid?: string | null;
  counts: { copied: number; removed: number; media_objects: number; media_records: number; exported: number };
  /** Short facts about what the execution did, shown to both parties. */
  notes: string[];
  runs: number;
  lease_id?: string | null;
  lease_until?: number;
  started_at: string;
  updated_at: string;
  /** The last refusal that stopped a run (a publication still running, storage unreachable…). */
  waiting?: { code: string; message: string; at: string } | null;
}

export interface SiteTransfer {
  schema_version: 1;
  status: SiteTransferStatus;
  source_org_id: string;
  source_site_id: string;
  source_site_name: string;
  target_org_id: string;
  target_org_name: string;
  /** Chosen when accepted; the source id unless it is taken in the target. */
  target_site_id?: string | null;
  /** The target Hosting Group, chosen when accepted. */
  target_hosting_group_id?: string | null;
  /** The source's own R2 bucket holding files of the site, found when accepted; null when no file needs a copy. */
  source_storage?: { account_id: string; bucket: string } | null;
  submissions: SiteTransferSubmissions;
  /** The inventory the source confirmed, and its digest. The target accepts the same digest. */
  digest: string;
  inventory: SiteTransferInventory;
  created_at: string;
  created_by: SiteTransferActor;
  expires_at: string;
  accepted_at?: string | null;
  accepted_by?: SiteTransferActor | null;
  closed_at?: string | null;
  closed_by?: SiteTransferActor | null;
  close_reason?: string | null;
  /** Set when a platform administrator executed the transfer. */
  operator?: SiteTransferOperatorAuthority | null;
  execution?: SiteTransferExecution | null;
  completed_at?: string | null;
  /** Mail to the target's owners and administrators when the transfer was proposed. */
  notification?: { sent: number; status: 'sent' | 'not_configured' | 'failed' | 'none' } | null;
}

/** Set on the site while a transfer executes. Writes, publishing and public form posts wait. */
export interface SiteTransferMarker {
  id: string;
  status: 'executing';
  started_at: string;
}

/**
 * A site id held in one Organization because of a transfer: `incoming` while
 * a transfer writes the site there; `forwarding` after a site left, so tokens
 * in pages the source still serves (forms, analytics, app runtime) reach it.
 */
export interface SiteTransferHold {
  kind: 'incoming' | 'forwarding';
  transfer_id: string;
  org_id: string;
  site_id: string;
  created_at: string;
  /** Forwarding only: where the site is now. */
  to_org_id?: string;
  to_site_id?: string;
  /** Forwarding only: the hosts pages of the source served, accepted as origins of forwarded requests. */
  previous_hosts?: string[];
  completed_at?: string;
  /** Forwarding only: when forwarding ends; set once the target has published. */
  retire_after?: string | null;
}

export const SITE_TRANSFER_FROZEN_MESSAGE =
  'This site is being transferred to another Organization. Changes and publishing wait until the transfer has finished.';

export function siteTransferFrozen(site: Pick<Site, 'transfer'> | null | undefined): boolean {
  return site?.transfer?.status === 'executing';
}

export const siteTransferPaths = {
  transfers: () => 'site_transfers',
  transfer: (transferId: string) => `site_transfers/${transferId}`,
  /** One open transfer per site: the id of the pending or executing one. */
  active: (orgId: string, siteId: string) => `site_transfer_active/${orgId}:${siteId}`,
  hold: (orgId: string, siteId: string) => `site_transfer_holds/${orgId}:${siteId}`,
  /** Each event, recorded in both Organizations. */
  audit: (orgId: string) => `organizations/${orgId}/site_transfer_audit`,
  auditEntry: (orgId: string, entryId: string) => `organizations/${orgId}/site_transfer_audit/${entryId}`,
  /** The export of form submissions the source keeps (`export_then_delete`). */
  exportDoc: (orgId: string, transferId: string) => `organizations/${orgId}/site_transfer_exports/${transferId}`,
  exportParts: (orgId: string, transferId: string) => `organizations/${orgId}/site_transfer_exports/${transferId}/parts`,
  exportPart: (orgId: string, transferId: string, part: string) => `organizations/${orgId}/site_transfer_exports/${transferId}/parts/${part}`,
};

export interface SiteTransferAuditEntry {
  transfer_id: string;
  event: 'created' | 'accepted' | 'declined' | 'cancelled' | 'expired' | 'step' | 'completed' | 'refused' | 'operator_executed';
  step?: SiteTransferStep | null;
  actor?: SiteTransferActor | null;
  detail?: string | null;
  at: string;
  delete_at: string;
}

/** How long transfer audit records are kept. */
export const SITE_TRANSFER_AUDIT_RETENTION_DAYS = 730;
