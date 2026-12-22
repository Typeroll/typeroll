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
/** Forwarding also lasts this long after the source's deployment stopped serving the site (cached pages still post). */
export const SITE_TRANSFER_FORWARDING_RELEASE_MARGIN_DAYS = 7;
/** Exports of form submissions the source keeps after an `export_then_delete` transfer. */
export const SITE_TRANSFER_EXPORT_RETENTION_DAYS = 90;
/** The complete backup of the site taken before anything moves; deleted automatically afterwards. */
export const SITE_TRANSFER_BACKUP_RETENTION_DAYS = 30;
/** How often a completed transfer looks again at what is left in the source (waiting for the target, retries). */
export const SITE_TRANSFER_UPKEEP_INTERVAL_HOURS = 6;
/** How soon the platform continues an executing transfer by itself after a slice (no one has to keep calling continue). */
export const SITE_TRANSFER_CONTINUE_SECONDS = 30;

export type SiteTransferStatus = 'pending' | 'executing' | 'completed' | 'declined' | 'cancelled' | 'expired';
export const SITE_TRANSFER_TERMINAL: readonly SiteTransferStatus[] = ['completed', 'declined', 'cancelled', 'expired'];
export const isTerminalSiteTransfer = (status: SiteTransferStatus): boolean => SITE_TRANSFER_TERMINAL.includes(status);

/** What happens to the form submissions the site already holds. */
export type SiteTransferSubmissions = 'follow' | 'export_then_delete';
export const SITE_TRANSFER_SUBMISSION_CHOICES: readonly SiteTransferSubmissions[] = ['follow', 'export_then_delete'];
export const isSiteTransferSubmissions = (value: unknown): value is SiteTransferSubmissions =>
  typeof value === 'string' && (SITE_TRANSFER_SUBMISSION_CHOICES as readonly string[]).includes(value);

/**
 * The execution steps, in order. Each is recorded on the transfer when done,
 * so a retry continues. Backup → copy → verify → remove: nothing in either
 * Organization changes before the backup is verified (`backup`), nothing in
 * the source changes before the target is verified (`verify`), and nothing
 * irreversible happens before `revoke_access`. Until then the transfer can be
 * cancelled: the target's copy is deleted and the source unfrozen.
 */
export const SITE_TRANSFER_STEPS = [
  // Only a transfer with `move_domain`: the receiver's account serves the domain before the site is frozen.
  'move_domain', 'freeze', 'drain', 'backup', 'export_submissions', 'copy_documents', 'copy_media', 'write_site',
  'write_indexes', 'verify', 'revoke_access', 'remove_source', 'finalize', 'unfreeze', 'hooks',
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
  /** The site's live domain moves to the receiver's hosting account as part of the transfer. */
  move_domain?: boolean;
  status: 'ready' | 'blocked';
  moves: SiteTransferItem[];
  stays: SiteTransferItem[];
  revoked: SiteTransferItem[];
  needs_reconnect: SiteTransferItem[];
  /** What the backup taken before the move holds, how long it is kept and who can download it. */
  backup: SiteTransferItem[];
  /** What is removed from this Organization afterwards, and when. */
  removed_from_source: SiteTransferItem[];
  /** People who keep access as site members, with their roles. */
  members: Array<{ user_id: string; email: string; role: string }>;
  /** Documents per site collection; informational, not part of the digest (content keeps changing). */
  documents: { total: number; collections: Record<string, number> };
  blockers: SiteTransferBlocker[];
  digest: string;
  message: string;
}

export interface SiteTransferExecution {
  /** `rollback` while a cancelled transfer is being undone. */
  step: SiteTransferStep | 'rollback' | 'done';
  done: SiteTransferStep[];
  /** Position within the current step (a document path or storage key), so a retry continues there. */
  cursor?: string | null;
  /** The source site's store object id, kept by the target. Null when the store has no site objects. */
  uid?: string | null;
  counts: { copied: number; removed: number; media_objects: number; media_records: number; exported: number; reconciled?: number };
  /** Short facts about what the execution did, shown to both parties. */
  notes: string[];
  runs: number;
  lease_id?: string | null;
  lease_until?: number;
  started_at: string;
  updated_at: string;
  /** The last refusal that stopped a run (a publication still running, storage unreachable…). */
  waiting?: { code: string; message: string; at: string } | null;
  /** When the transfer passed the point of no return (`revoke_access` started); it cannot be cancelled after this. */
  committed_at?: string | null;
}

/** The Organization R2 buckets holding files of the site, found after the freeze from every media and font record. */
export interface SiteTransferMediaSources {
  storages: Array<{ account_id: string; bucket: string }>;
  /** Media and font records stored in an Organization bucket. */
  records: number;
  /** Their files outside the site's private prefix (`private/media/{media_id}/`), copied one by one. */
  keys_outside_prefix: number;
  scanned_at: string;
}

/** The complete backup of the site, taken while it is frozen and before anything moves. */
export interface SiteTransferBackup {
  status: 'in_progress' | 'verified' | 'failed' | 'deleting' | 'deleted';
  /** Where the backup's files are: the source Organization's R2, the platform's private bucket, or the datastore. */
  storage: 'organization_r2' | 'draft_r2' | 'datastore';
  /** Documents of the site (the site document and everything beneath it: all versions, settings, forms, submissions, members…). */
  documents: number;
  collections: Record<string, number>;
  /** Media files copied byte for byte from the site's storage prefixes. */
  media_objects: number;
  media_bytes: number;
  parts: number;
  bytes: number;
  /** sha256 over the parts' sha256, once every part was read back and matched. */
  digest: string | null;
  attempt: number;
  created_at: string;
  verified_at?: string | null;
  expires_at: string;
  deleted_at?: string | null;
  /** Files a record names that were not in the source's storage when the backup was taken (nothing to copy). */
  missing_in_source?: string[];
  problems: string[];
}

export interface SiteTransferVerificationCollection { source: number; target: number; matched: number; mismatched: number; missing: number }

/** The comparison of source and target before anything is removed from the source. */
export interface SiteTransferVerification {
  status: 'in_progress' | 'passed' | 'failed';
  attempt: number;
  started_at: string;
  finished_at?: string | null;
  /** Per site collection: documents in the source, in the target, and how many matched after the transfer's own rewrites. */
  collections: Record<string, SiteTransferVerificationCollection>;
  site_document: 'matched' | 'missing' | 'mismatched' | null;
  media: { checked: boolean; source_objects: number; matched: number; missing: number; size_mismatch: number; records_checked?: number; note?: string | null };
  submissions: { choice: SiteTransferSubmissions; source: number; target: number; exported: number | null; ok: boolean | null };
  members: { source: number; target: number; via_organization: number; ok: boolean | null };
  forwarding: { forms_checked: number; ok: boolean | null; note?: string | null };
  /** The first problems found (at most 25), each with the document or object it concerns. */
  problems: Array<{ kind: string; path?: string; message: string }>;
}

/** When a leftover in the source is removed. */
export type SiteTransferCleanupPhase = 'after_verification' | 'after_target_serves' | 'after_forwarding' | 'after_retention';
export type SiteTransferCleanupStatus = 'pending' | 'waiting' | 'removed' | 'remaining' | 'not_applicable';

export interface SiteTransferCleanupItem {
  kind: 'source_documents' | 'private_media' | 'public_media' | 'pages_project' | 'git_repository' | 'domain_host_claims' | 'bulk_redirects' | 'forwarding_alias' | 'backup';
  name?: string | null;
  phase: SiteTransferCleanupPhase;
  status: SiteTransferCleanupStatus;
  message: string;
  /** What a person has to do when Typeroll cannot remove it (status `remaining`). */
  instruction?: string | null;
  attempts: number;
  updated_at: string;
}

/** What the transfer removes from the source Organization once the target is verified, and when. */
export interface SiteTransferCleanup {
  /** `clean` only when every item is removed or does not apply. */
  status: 'in_progress' | 'waiting_for_target' | 'remaining' | 'clean';
  items: SiteTransferCleanupItem[];
  /** Recorded at verification, before the source site document goes: what exactly to remove. */
  plan: {
    media_id: string | null;
    private_media: { account_id: string; bucket: string } | null;
    public_media: { account_id: string; bucket: string } | null;
    pages_project: { account_id: string; project: string; hosting_group_id: string; dns_mode: 'automatic' | 'external'; hosts: string[]; labels: string[] } | null;
    git_repository: { owner: string; name: string; installation_id: string | null } | null;
    /** The source's hosting connection was disconnected at verification: look for the generated project again on each run. */
    pages_recheck?: { hosting_group_id: string } | null;
    /** The custom domain the source served live; serving resources wait until the target serves it. */
    live_custom_host: string | null;
    /** Every custom host the source served (website, redirect and media hosts); serving resources wait until the target serves all of them. */
    served_hosts?: string[];
    /** What the live check of `confirm_domain_moved` compares against: the source's own publications and Pages projects. */
    release_snapshot?: Record<string, unknown> | null;
    published: boolean;
    /** The source site's domain configuration, for purging cached copies of its public media. */
    site_domains?: Record<string, unknown> | null;
  };
  /** The source confirmed its custom domain no longer points at its hosting (it moved outside Typeroll). */
  domain_moved_confirmed?: { at: string; actor: SiteTransferActor; detail?: string | null } | null;
  /** When the source's serving resources may go: the target published, and serves the custom domain (or the source confirmed it moved). */
  serving_released: { at: string; reason: 'target_serves' | 'confirmed'; actor?: SiteTransferActor | null; detail?: string | null } | null;
  /** Progress of a removal that takes several calls (the Pages project). */
  progress?: Record<string, unknown>;
  next_run_at: string | null;
  updated_at: string;
}

/** How the receiver's hosting account serves the site, recorded when the domain move was proven and handed over. */
export interface SiteTransferDomainResult {
  mode: 'zone_moves' | 'dns_switch';
  website_host: string;
  redirect_hosts: string[];
  www_redirect: boolean;
  /** How the receiver manages the hosts' DNS from now on: `external` when their zone is not in its own account. */
  dns_mode: 'automatic' | 'external';
  zone_name: string | null;
  hosting_group_id: string;
  account_id: string;
  project: string;
  deployment_id: string;
  /** The copied publication both accounts served at the hand-over; cleanup waits for another one. */
  publication_id: string;
  /** What the pages now online read besides the site itself, until the receiver has published it. */
  media?: SiteTransferDomainMedia | null;
  /** The sender's project, which gives the site's hosts up before it is removed. */
  source: { hosting_group_id: string; account_id: string; project: string };
  proven_at: string;
}

/** The site's own media hosts after a domain move, and where its live files are written. */
export interface SiteTransferDomainMedia {
  /** Media hosts of the site's own. `moved`: the receiver's storage serves them now; otherwise they stay with the sender. */
  hosts: Array<{ host: string; rooted: boolean }>;
  moved: boolean;
  /** `media/<media_id>` in every bucket. */
  prefix: string;
  /** The site's media host setting, when it moved. */
  media_host: string | null;
  media_path_prefix: string;
  /** Hosts of earlier publications that moved too. */
  aliases: Array<{ website_host: string | null; media_host: string | null; media_path_prefix: string }>;
  source: { account_id: string; bucket: string } | null;
  target: { account_id: string; bucket: string } | null;
  /** Where the live files of the pages now online are; null when the site has none that can change. */
  live: { base_url: string; host: string; org_id: string; account_id: string; bucket: string; key_prefix: string } | null;
}

/** The domain move of a transfer with `move_domain`. Its progress is the site's hosting migration, whose id is the transfer's. */
export interface SiteTransferDomainMove {
  hosting_group_id: string;
  mode: 'zone_moves' | 'dns_switch';
  /** An owner of the sender approved the hand-over. Cleared when a hand-over is cancelled before it commits. */
  hand_over?: { at: string; actor: SiteTransferActor } | null;
  result?: SiteTransferDomainResult | null;
  /** The site's hosts given up by the sender's project, after the receiver's own publication was served. */
  detached?: string[];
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
  /** The domain moves first (step `move_domain`), the site afterwards. */
  move_domain?: boolean;
  domain?: SiteTransferDomainMove | null;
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
  backup?: SiteTransferBackup | null;
  verification?: SiteTransferVerification | null;
  cleanup?: SiteTransferCleanup | null;
  completed_at?: string | null;
  /** Found after the freeze: the source buckets the files are copied from. */
  media_sources?: SiteTransferMediaSources | null;
  /** Someone asked to cancel the executing transfer; the next run rolls it back. */
  cancel_requested?: { at: string; actor: SiteTransferActor; reason?: string | null } | null;
  /** Form posts received while the site was frozen, kept and then delivered to where the site is. */
  held_posts?: { held: number; delivered: number; failed: number } | null;
  /**
   * Runs that failed in a row (reset by one that makes progress). After the
   * point of no return, a failure that persists (SITE_TRANSFER_ATTENTION_ATTEMPTS
   * runs, or one that cannot succeed by retrying) needs an operator, and the
   * operator API and both parties see it. Ordinary failures keep being retried;
   * a deployment hook's `decision_required` is not retried until someone
   * continues the transfer. `message` and `decisions` are stored in full;
   * shorten them only for display.
   */
  attention?: { code: string; message: string; since: string; attempts: number; needs_operator: boolean; decisions?: SiteTransferHookDecision[] | null } | null;
  /** Mail to the target's owners and administrators when the transfer was proposed. */
  notification?: { sent: number; status: 'sent' | 'not_configured' | 'failed' | 'none' } | null;
}

/** Failed runs in a row after which a transfer past the point of no return needs an operator. */
export const SITE_TRANSFER_ATTENTION_ATTEMPTS = 5;

/**
 * One decision a deployment's site transfer hook needs before it can finish
 * (lib/site-transfer/hooks.ts). `hook` is the registered hook's name, set by
 * Core; the rest is the hook's own, stored and shown unshortened.
 */
export interface SiteTransferHookDecision {
  hook: string;
  /** Stable, machine-readable, chosen by the hook (for example `binding_conflict`). */
  code: string;
  /** What has to be decided, in full. */
  message: string;
  installation_id?: string | null;
  extension_id?: string | null;
  details?: Record<string, unknown> | null;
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
  /** `retired`: forwarding ended; the id stays reserved in the source, holding no data. */
  kind: 'incoming' | 'forwarding' | 'retired';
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
  /**
   * Forwarding only: what the source's deployment still serves, so the source
   * keeps owning it (Bulk Redirect entries, domain host claims) after its site
   * document is gone, until the target serves the site.
   */
  serving?: { domain_config: Record<string, unknown> | null; version_ids: string[]; site_label: string | null } | null;
  /** Forwarding only: when the target took over what the source served (or the source confirmed it moved). */
  serving_released_at?: string | null;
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
  /** The backup taken before the move: one record per part (documents or a media file), kept in the source Organization. */
  backupParts: (orgId: string, transferId: string) => `organizations/${orgId}/site_transfer_backups/${transferId}/parts`,
  backupPart: (orgId: string, transferId: string, part: string) => `organizations/${orgId}/site_transfer_backups/${transferId}/parts/${part}`,
  /** Storage key prefix of the backup's files in R2. */
  backupKeyPrefix: (transferId: string) => `private/site-transfer-backups/${transferId}/`,
  /** The source of the scheduled upkeep of a transfer (cleanup in the source, backup expiry). */
  upkeep: (orgId: string, transferId: string) => `organizations/${orgId}/site_transfer_upkeep/${transferId}`,
  /** The source of the scheduled continuation of an executing transfer. */
  run: (orgId: string, transferId: string) => `organizations/${orgId}/site_transfer_run/${transferId}`,
  /** Per copied file: its key, size and the sha256 of the bytes sent to the target. */
  copiedObjects: (transferId: string) => `site_transfers/${transferId}/copied_objects`,
  /** Form posts received while the site was frozen. */
  heldPosts: (transferId: string) => `site_transfers/${transferId}/held_posts`,
};

export interface SiteTransferAuditEntry {
  transfer_id: string;
  event: 'created' | 'accepted' | 'declined' | 'cancelled' | 'expired' | 'step' | 'completed' | 'refused' | 'operator_executed'
    | 'backup_verified' | 'backup_failed' | 'verified' | 'verification_failed' | 'serving_released' | 'cleanup' | 'backup_deleted'
    | 'domain_step' | 'inventory_confirmed' | 'hand_over_cancelled' | 'reconciled' | 'cancel_requested' | 'rolled_back' | 'held_posts_delivered' | 'needs_operator';
  step?: SiteTransferStep | null;
  actor?: SiteTransferActor | null;
  detail?: string | null;
  at: string;
  delete_at: string;
}

/** How long transfer audit records are kept. */
export const SITE_TRANSFER_AUDIT_RETENTION_DAYS = 730;
