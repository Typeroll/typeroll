// Executing an accepted site transfer: bounded, resumable, idempotent steps.
//
// One call does a bounded amount of work (a store-operation budget and a time
// budget, for Workers' request limits), records where it stopped on the
// transfer and answers 202. The platform continues by itself (scheduled work
// `site_transfer_run`, re-armed after every slice), so nobody has to keep the
// transfer going; continuing it by hand runs the next slice at once. A lease
// on the transfer keeps two runs from working at once, renewed after every
// file a long step copies. Every step can run again without harm: copies
// overwrite with the same data, deletions of what is gone do nothing, and the
// steps check what they find.
//
//   move_domain      only with `move_domain`: the live domain moves to the
//                    target's hosting account (domain-move.ts). It waits for
//                    people, so the site is not frozen and nothing is scheduled;
//   freeze           mark the source site: writes, publishing and media work
//                    wait; public form posts are held (held-posts.ts);
//   drain            wait while a publication is queued, running or waiting
//                    and while media work (migration, preparation) runs; then
//                    find every bucket the site's records name (media-sources.ts);
//   backup           a complete backup of the frozen site (backup.ts), read
//                    back and verified; nothing after it runs without one;
//   export_submissions  `export_then_delete`: export the submissions for the
//                    source before anything is removed;
//   copy_documents   copy every document beneath the site to the target path
//                    (same store object: the target's ownership row names the
//                    source's uid), rewriting organization and site ids;
//   copy_media       copy the site's files in the source's own R2 storage to
//                    the target's and point the target's records at them;
//   write_site       write the target's site document, still frozen;
//   write_indexes    member indexes for the target;
//   verify           compare the target with the source (verify.ts). A
//                    failure stops here, with nothing changed in the source,
//                    and the next run copies again; a pass records what to
//                    remove from the source (upkeep.ts);
//   revoke_access    the point of no return (a cancellation is refused from
//                    here): revoke site API keys and shares, drop the source's
//                    member indexes, upload links and media job records, and
//                    hand mail routes and unsubscribe links to the target;
//   remove_source    only after a passed verification: compare every source
//                    document with its target once more, then delete the
//                    source's documents. A document that changed after the
//                    verification is copied to the target again (with its
//                    files) and compared before it is deleted;
//   finalize         delete the source site document; the forwarding hold
//                    (tokens in pages the source still serves, and what that
//                    deployment still owns) is in place;
//   unfreeze         lift the freeze, deliver the held form posts, send
//                    pending invites again;
//   hooks            the site permissions of trusted developers' private apps
//                    follow the site (app-grants.ts), then the deployment
//                    hooks (hooks.ts), e.g. Cloud app bindings; the site is
//                    already usable when they run.
//
// Until revoke_access an owner or administrator of either Organization (or the
// operator) can cancel: the next run deletes the target's copy (documents,
// indexes, copied files), releases the holds, unfreezes the source and
// delivers the held form posts there.
//
// After completion the upkeep (upkeep.ts) removes the rest from the source:
// files right away, serving resources once the target serves the site.

import { fallBack, ignoreError, logSkipped } from '../runtime/error-log';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  SITE_TRANSFER_ATTENTION_ATTEMPTS, SITE_TRANSFER_BACKUP_RETENTION_DAYS, SITE_TRANSFER_CONTINUE_SECONDS, SITE_TRANSFER_STEPS, canonicalJson, paths, siteMemberIndexKey, siteTransferPaths,
  type DeployJob, type ExtensionInstallation, type Site, type SiteApiKey, type SiteMember, type SiteMemberInvite, type SiteShare,
  type SiteTransferActor, type SiteTransferBackup, type SiteTransferCleanup, type SiteTransferExecution, type SiteTransferHold, type SiteTransferMediaSources,
  type SiteTransferHookDecision, type SiteTransferStep, type SiteTransferVerification,
} from '@typeroll/shared';
import { getDocuments, getStore } from '../datastore';
import { revokeApiKey } from '../api-keys';
import { endShare } from '../shares';
import { findActiveDeploy } from '../deploy/in-flight';
import { forgetSiteMembers, resendSiteInvite, siteInviteState, type SiteMemberActor } from '../site-members';
import { ownerPath } from '../store/sharded-store';
import { buildTasksPath } from '../builds/queue';
import { forgetRenderCaches } from '../builds/render-cache';
import { generatedCloudflareNames } from '../publishing/cloudflare-account-claims';
import { getHostingGroup } from '../publishing/hosting-groups';
import { SiteTransferError, accessProviderRefusal, organizationPeopleIndex, readTransfer, recordTransferAudit, transferView, type StoredTransfer } from './core';
import { AccessProviderFailure, accessDecisions } from '../access-provider';
import { collectionHandling } from './registry';
import { relativePath, rewriteDocument, targetPath, targetSiteDocument, type TransferIds } from './transform';
import { rearmFormWork, type FormCache } from './form-work';
import { formWritesInFlight } from '../forms/write-fence';
import { copySiteMedia, countCopiedObjects, ensureRecordObjects, mediaClient, organizationStorage, type CopiedObject } from './media';
import { exportSubmissionsSlice, readSubmissionsExportHeader, reconcileSubmissionsExport } from './submissions-export';
import { runSiteTransferHooks, SiteTransferDecisionRequired, SITE_TRANSFER_DECISION_REQUIRED_CODE } from './hooks';
import { siteTransferHookRequirement } from './hook-requirement';
import { carryTrustedAppGrants } from './app-grants';
import { MAX_ALLOWED_SITE_IDS } from '../extensions/allowed-site-ids';
import { chunkedDestination } from '../packages/package-storage';
import { backupSlice, deleteBackupParts, newBackupSummary } from './backup';
import { compareContext, compareDocument, newVerification, reconciledTarget, verifySlice, type CompareContext } from './verify';
import { planSourceCleanup, runSiteTransferUpkeep, scheduleSiteTransferUpkeep } from './upkeep';
import { scanSourceStoragesPage, sameLocation, type BucketLocation } from './media-sources';
import { siteMediaWorkBusy } from '../media/site-media-work';
import { siteDomainConfigPath } from '../publishing/domain-config';
import { DOMAIN_CUTOVER_PENDING_MESSAGE, domainCutoverPending } from './cutover';
import { hostingMigrationRefusal, migrationBlocksTransfer } from '../publishing/hosting-migration-guard';
import { cancelDomainMove, moveDomainStep, refreshMovedLiveContent, resumeDomainMove, writeTargetDomains } from './domain-move';
import { deleteKeys, storageDeletesHeld } from '../net/s3-batch';

/** Store operations one call may spend before answering 202. */
export const SITE_TRANSFER_OPERATION_BUDGET = 400;
/** Wall time one call may spend before answering 202 (Workers request budget). */
export const SITE_TRANSFER_TIME_BUDGET_MS = 20_000;
const LEASE_MS = 90_000;
const PAGE = 200;

export interface SiteTransferOutcome { status: number; body: Record<string, unknown> }

export interface RunOptions {
  budget?: number;
  timeBudgetMs?: number;
  /** Who sends the pending invites again; null leaves that to the target (operator executions). */
  inviteActor?: SiteMemberActor | null;
  viewerOrg?: string | null;
  now?: () => number;
}

interface Run {
  transfer: StoredTransfer;
  lease: string;
  ids: TransferIds;
  execution: SiteTransferExecution;
  ops: number;
  budget: number;
  deadline: number;
  now: () => number;
  inviteActor: SiteMemberActor | null;
  /** The backup, verification and cleanup records and the source buckets, written with the progress. */
  state: { backup: SiteTransferBackup | null; verification: SiteTransferVerification | null; cleanup: SiteTransferCleanup | null; media_sources: SiteTransferMediaSources | null };
}

/** The source buckets found after the freeze (none until the drain has scanned the records). */
const sourcesOf = (run: Run): BucketLocation[] => run.state.media_sources?.storages ?? [];

const exhausted = (run: Run) => run.ops >= run.budget || run.now() >= run.deadline;

/** Why the site cannot be frozen and moved right now; null when nothing publishes. */
export async function publishingBusy(orgId: string, siteId: string): Promise<{ code: string; message: string; details?: Record<string, unknown> } | null> {
  const store = getStore();
  const [deploys, targets, slots, tasks] = await Promise.all([
    store.listDocs<DeployJob>(paths.deploys(orgId, siteId)),
    store.listDocs<{ job_id?: string | null }>(`${paths.site(orgId, siteId)}/publishing_targets`),
    store.listDocs<{ job_id?: string | null }>(`${paths.site(orgId, siteId)}/publishing_build_slots`),
    store.listDocs<{ status?: string; identity?: { site_id?: string } }>(buildTasksPath(orgId)).catch(fallBack('execute/publishingBusy/listDocs', [])),
  ]);
  const active = findActiveDeploy(deploys);
  if (active) return { code: 'publication_in_progress', message: 'A publication of this site is still running. The transfer continues once it has finished.', details: { job_id: active.id } };
  // A runner keeps the job on its target while it waits (lease 0): any job id is busy.
  const held = [...targets, ...slots].find(target => typeof target.job_id === 'string' && target.job_id);
  if (held) return { code: 'publication_in_progress', message: 'A publication of this site holds its publishing target. The transfer continues once it has finished.', details: { job_id: held.job_id } };
  const building = tasks.find(task => task.identity?.site_id === siteId && (task.status === 'queued' || task.status === 'running'));
  if (building) return { code: 'publication_in_progress', message: 'A build of this site is queued or running. The transfer continues once it has finished.', details: { build: building.id } };
  return null;
}

/** This run no longer holds the lease (it expired and another run took over): stop without writing. */
class LeaseLost extends Error {}

/**
 * Record progress, only while this run still holds the lease, and extend it.
 * `release` lifts the lease with the same write.
 */
async function save(run: Run, extra: Record<string, unknown> = {}, release = false): Promise<void> {
  run.execution.updated_at = new Date(run.now()).toISOString();
  run.execution.lease_id = release ? null : run.lease;
  run.execution.lease_until = release ? 0 : run.now() + LEASE_MS;
  const won = await getStore().compareAndUpdateDoc<StoredTransfer>(siteTransferPaths.transfer(run.transfer.id),
    current => current.execution?.lease_id === run.lease, { execution: run.execution, ...run.state, ...extra });
  if (!won) throw new LeaseLost();
}

/** Extend the lease without recording other progress (after each file a long step copies). */
async function renewLease(run: Run): Promise<void> {
  run.execution.lease_until = run.now() + LEASE_MS;
  const won = await getStore().compareAndUpdateDoc<StoredTransfer>(siteTransferPaths.transfer(run.transfer.id),
    current => current.execution?.lease_id === run.lease, { execution: run.execution });
  if (!won) throw new LeaseLost();
}

/**
 * Start a record afresh. The stores merge nested maps on update, so the
 * earlier attempt's record is cleared first; otherwise its counts would stay.
 */
async function resetState<K extends keyof Run['state']>(run: Run, key: K, value: Run['state'][K]): Promise<void> {
  run.state[key] = null;
  await save(run);
  run.state[key] = value;
}

const indexOfStep = (step: SiteTransferStep) => SITE_TRANSFER_STEPS.indexOf(step);

/**
 * Send the transfer back to copy again (and so to verify again); the source is
 * untouched. Never once the transfer is committed: removal may have begun, and
 * a partly removed source cannot be verified against again.
 */
function backToCopy(run: Run): void {
  if (run.execution.committed_at) {
    throw new SiteTransferError('The transfer is past the point where it can copy and verify again. Contact support with the transfer id.', 409, 'site_transfer_committed');
  }
  run.execution.step = 'copy_documents';
  run.execution.done = run.execution.done.filter(step => indexOfStep(step) < indexOfStep('copy_documents'));
  run.execution.cursor = null;
}

async function finishStep(run: Run, step: SiteTransferStep): Promise<void> {
  if (!run.execution.done.includes(step)) run.execution.done.push(step);
  const next = SITE_TRANSFER_STEPS[SITE_TRANSFER_STEPS.indexOf(step) + 1];
  run.execution.step = next ?? 'done';
  run.execution.cursor = null;
  run.execution.waiting = null;
  await save(run);
  await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: run.transfer.id, event: 'step', step }, run.now());
}

/** Every document path beneath the source site, one page after `after`. */
async function sourcePage(run: Run, after: string | null, limit: number): Promise<string[]> {
  const store = getStore();
  if (typeof store.listTree !== 'function') throw new SiteTransferError('This installation\'s datastore cannot list a site\'s documents.', 409, 'store_cannot_enumerate');
  return store.listTree(paths.site(run.ids.fromOrg, run.ids.fromSite), { ...(after ? { after } : {}), limit });
}

function handlingOf(run: Run, path: string): 'move' | 'history' | 'source' {
  const relative = relativePath(path, run.ids);
  const handling = collectionHandling(relative, run.transfer.submissions);
  if (handling === 'unknown') {
    throw new SiteTransferError(`The site holds documents this version of Typeroll does not know how to transfer (${relative.split('/')[0]}). Nothing more was moved; update Typeroll and continue the transfer.`, 409, 'unknown_collection', { collection: relative.split('/')[0] });
  }
  return handling;
}

// ── Steps ─────────────────────────────────────────────────────────────────

async function freeze(run: Run): Promise<boolean> {
  const store = getStore();
  const sitePath = paths.site(run.ids.fromOrg, run.ids.fromSite);
  const site = await store.getDoc<Site>(sitePath);
  if (!site) throw new SiteTransferError('The site no longer exists in the source Organization.', 409, 'site_not_found');
  if (site.transfer?.id === run.transfer.id) return true;
  if (site.transfer) throw new SiteTransferError('Another transfer of this site is executing.', 409, 'transfer_in_progress');
  if (await domainCutoverPending(run.ids.fromOrg, run.ids.fromSite)) {
    // Posts held while the site was frozen before (a drain that stepped back) reach it now.
    await deliverHeldPosts(run, { orgId: run.ids.fromOrg, siteId: run.ids.fromSite });
    throw new SiteTransferError(DOMAIN_CUTOVER_PENDING_MESSAGE, 409, 'domain_cutover_pending', { retryable: true });
  }
  // A hosting migration that started after the acceptance: nothing has moved, the transfer waits until it is completed or cancelled.
  const migrating = migrationBlocksTransfer(site.hosting_migration, run.transfer.id) ? hostingMigrationRefusal(site, 'transfer') : null;
  if (migrating) {
    await deliverHeldPosts(run, { orgId: run.ids.fromOrg, siteId: run.ids.fromSite });
    throw new SiteTransferError(migrating.message, 409, migrating.code, { ...migrating.details, retryable: true });
  }
  const marker = { id: run.transfer.id, status: 'executing' as const, started_at: new Date(run.now()).toISOString() };
  // The migration's start sets its marker only on a site without a transfer, so the two never both hold the site.
  const won = await store.compareAndUpdateDoc<Site>(sitePath, current => !current.transfer && !migrationBlocksTransfer(current.hosting_migration, run.transfer.id) && current.lifecycle?.status !== 'archived' && !current.lifecycle?.deletion, { transfer: marker });
  if (!won) throw new SiteTransferError('The site changed (archived, deleted, frozen or moving to another hosting account) while the transfer started. Nothing was moved.', 409, 'site_changed');
  run.ops += 2;
  return true;
}

/**
 * Before commit, the steps that read the source as the truth (the backup, the
 * copy, the verification) and the commit itself run only on a site this
 * transfer still freezes. A site that is no longer frozen (a step back from
 * the drain that was interrupted, or a marker removed by hand) is never
 * copied or committed: nothing has moved from it, so the transfer stops for
 * a person to cancel it.
 */
async function assertFrozen(run: Run): Promise<void> {
  if (run.execution.committed_at) return;
  const site = await getStore().getDoc<Site>(paths.site(run.ids.fromOrg, run.ids.fromSite));
  run.ops++;
  if (site?.transfer?.id === run.transfer.id && site.transfer.status === 'executing') return;
  throw new SiteTransferError('The site is no longer frozen by this transfer, so nothing more is copied or removed. Cancel the transfer (nothing moved from the site) and propose it again.', 409, 'site_transfer_not_frozen', { retryable: false });
}

/** Nothing publishes and no media work runs for the site. */
async function assertIdle(run: Run): Promise<void> {
  run.ops += 6;
  const busy = await publishingBusy(run.ids.fromOrg, run.ids.fromSite) ?? await siteMediaWorkBusy(run.ids.fromOrg, run.ids.fromSite, run.now());
  if (busy) throw new SiteTransferError(busy.message, 409, busy.code, { ...busy.details, retryable: true });
  // A form post that opened its write fence before the freeze may still write beneath the site.
  if (await formWritesInFlight(run.ids.fromOrg, run.ids.fromSite, run.now())) {
    throw new SiteTransferError('A form post to the site is still being stored. The transfer continues once it has finished (at most a few minutes).', 409, 'form_post_in_progress', { retryable: true });
  }
}

async function drain(run: Run): Promise<boolean> {
  if (!run.execution.cursor?.startsWith('scan:')) {
    // A publication that was running at the freeze and now waits for a domain
    // change's approval would wait for ever (a frozen site refuses the
    // approval): nothing has moved yet, so unfreeze and freeze again later.
    if (await domainCutoverPending(run.ids.fromOrg, run.ids.fromSite)) {
      // The step back is recorded before the site is unfrozen: a run that
      // stops in between finds the freeze step, which sees the site still
      // frozen by this transfer and comes back here.
      run.execution.step = 'freeze';
      run.execution.done = run.execution.done.filter(step => step !== 'freeze');
      run.execution.cursor = null;
      await save(run);
      await getStore().compareAndUpdateDoc<Site>(paths.site(run.ids.fromOrg, run.ids.fromSite), current => current.transfer?.id === run.transfer.id, { transfer: null });
      // Posts held while it was frozen reach the site now (the rest at the next refusal of the freeze).
      await deliverHeldPosts(run, { orgId: run.ids.fromOrg, siteId: run.ids.fromSite });
      throw new SiteTransferError(DOMAIN_CUTOVER_PENDING_MESSAGE, 409, 'domain_cutover_pending', { retryable: true });
    }
    await assertIdle(run);
    run.state.media_sources = { storages: [], records: 0, keys_outside_prefix: 0, scanned_at: '' };
    run.execution.cursor = 'scan:media:';
  }
  // Every bucket the site's records name, read now that nothing writes them.
  const site = await getStore().getDoc<Site>(paths.site(run.ids.fromOrg, run.ids.fromSite));
  const scan = run.state.media_sources!;
  for (;;) {
    const next = await scanSourceStoragesPage(run.ids.fromOrg, run.ids.fromSite, typeof site?.media_id === 'string' ? site.media_id : null, run.execution.cursor!.slice(5), scan);
    run.ops += 2;
    if (next === null) break;
    run.execution.cursor = `scan:${next}`;
    if (exhausted(run)) return false;
    await save(run);
  }
  scan.scanned_at = new Date(run.now()).toISOString();
  run.execution.cursor = null;
  await save(run, { source_storage: scan.storages[0] ?? null });
  return true;
}

async function exportSubmissions(run: Run): Promise<boolean> {
  if (run.transfer.submissions !== 'export_then_delete') return true;
  const slice = await exportSubmissionsSlice({
    transferId: run.transfer.id, orgId: run.ids.fromOrg, siteId: run.ids.fromSite, siteName: run.transfer.source_site_name,
    cursor: run.execution.cursor ?? null, budget: Math.max(1, run.budget - run.ops), now: run.now(),
  });
  run.ops += slice.operations;
  run.execution.counts.exported += slice.exported;
  run.execution.cursor = slice.cursor;
  return slice.done;
}

async function backup(run: Run): Promise<boolean> {
  if (run.state.backup?.status === 'verified') return true;
  const { fromOrg, fromSite } = run.ids;
  const site = await getStore().getDoc<Site>(paths.site(fromOrg, fromSite));
  if (!site) throw new SiteTransferError('The site no longer exists in the source Organization.', 409, 'site_not_found');
  if (!run.state.backup || run.state.backup.status === 'failed') {
    // A new attempt: remove what an earlier one wrote, so the parts are exactly this backup's.
    for (;;) {
      const cleared = await deleteBackupParts(fromOrg, run.transfer.id);
      run.ops += 5;
      if (cleared) break;
      if (exhausted(run)) return false;
    }
    const storage = (await chunkedDestination(fromOrg)).provider as SiteTransferBackup['storage'];
    await resetState(run, 'backup', newBackupSummary(run.now(), (run.state.backup?.attempt ?? 0) + 1, storage));
    run.execution.cursor = null;
  }
  const summary = run.state.backup!;
  for (;;) {
    const slice = await backupSlice({
      transferId: run.transfer.id, orgId: fromOrg, site, backup: summary, storages: sourcesOf(run),
      cursor: run.execution.cursor ?? null, budget: Math.max(1, run.budget - run.ops), now: run.now(),
      heartbeat: () => renewLease(run),
    });
    run.ops += Math.max(1, slice.operations);
    run.execution.cursor = slice.cursor;
    if (slice.cursor === null) {
      if (summary.status !== 'verified' || summary.problems.length) {
        summary.status = 'failed';
        await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: run.transfer.id, event: 'backup_failed', detail: summary.problems.slice(0, 5).join(' ') || null }, run.now());
        throw new SiteTransferError(`The backup could not be verified: ${summary.problems.slice(0, 3).join(' ')} Nothing has moved. Continue the transfer to take the backup again.`, 409, 'site_transfer_backup_failed', { retryable: true, problems: summary.problems.slice(0, 25) });
      }
      await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: run.transfer.id, event: 'backup_verified', detail: `${summary.documents} documents and ${summary.media_objects} media files, ${summary.bytes} bytes in ${summary.parts} parts (${summary.digest}). Kept until ${summary.expires_at.slice(0, 10)}.` }, run.now());
      return true;
    }
    if (exhausted(run)) return false;
    await save(run);
  }
}

/** Thrown when a cancellation was asked for before the transfer committed: the next run rolls back. */
class CancelRequested extends Error {}

/**
 * The point of no return: from here on nothing is undone, so a cancellation
 * asked for before this write wins and one asked for after it is refused.
 */
async function commit(run: Run): Promise<void> {
  if (run.execution.committed_at) return;
  run.execution.committed_at = new Date(run.now()).toISOString();
  run.execution.lease_until = run.now() + LEASE_MS;
  const won = await getStore().compareAndUpdateDoc<StoredTransfer>(siteTransferPaths.transfer(run.transfer.id),
    current => current.execution?.lease_id === run.lease && !current.cancel_requested, { execution: run.execution, ...run.state });
  if (won) return;
  run.execution.committed_at = null;
  const current = await readTransfer(run.transfer.id);
  if (current.cancel_requested) throw new CancelRequested();
  throw new LeaseLost();
}

async function revokeAccess(run: Run): Promise<boolean> {
  await commit(run);
  const store = getStore();
  const { fromOrg, fromSite, toOrg, toSite } = run.ids;
  const [keys, shares] = await Promise.all([
    store.listDocs<SiteApiKey>(paths.apiKeys(fromOrg, fromSite)),
    store.listDocs<SiteShare>(paths.shares(fromOrg, fromSite)),
  ]);
  for (const key of keys.filter(key => !key.revoked_at)) { await revokeApiKey(fromOrg, fromSite, key.id); run.ops += 3; }
  for (const share of shares) {
    // Unguarded: past the commit nothing may refuse, and a share from before a provider was bound still grants access.
    if (!share.revoked_at) await endShare(fromOrg, fromSite, share.id);
    else {
      const entry = await store.getDoc<SiteShare>(paths.sharesWithOrgEntry(share.shared_with_org_id, share.id));
      if (entry && entry.site_id === fromSite && entry.owner_org_id === fromOrg) await store.deleteDoc(paths.sharesWithOrgEntry(share.shared_with_org_id, share.id));
    }
    run.ops += 3;
  }
  // The source's discovery indexes of members and invites; the records move with the site.
  await forgetSiteMembers({ orgId: fromOrg, siteId: fromSite });
  // Upload links made for the site, and the source's media job records.
  const links = await store.listDocs<{ site_id?: string }>('media_upload_links', { filters: [{ field: 'org_id', op: '==', value: fromOrg }] });
  for (const link of links.filter(link => link.site_id === fromSite)) await store.deleteDoc(`media_upload_links/${link.id}`);
  const digest = createHash('sha256').update(`${fromOrg}\0${fromSite}`).digest('hex');
  await store.deleteDoc(`publishing_media_migrations/${digest}`);
  await store.deleteDoc(`media_preparations/${digest}`);
  run.ops += 6 + links.length;
  // Late provider events and unsubscribe links already sent reach the site where it is now.
  for (const collection of ['mail_delivery_routes', 'mail_queue_unsubscribe']) {
    const routes = await store.listDocs<{ orgId?: string; siteId?: string }>(collection, { filters: [{ field: 'orgId', op: '==', value: fromOrg }] });
    for (const route of routes.filter(route => route.siteId === fromSite)) { await store.updateDoc(`${collection}/${route.id}`, { orgId: toOrg, siteId: toSite }); run.ops++; }
    run.ops++;
  }
  return true;
}

async function assertTargetFree(run: Run): Promise<void> {
  const existing = await getStore().getDoc<Site>(paths.site(run.ids.toOrg, run.ids.toSite));
  if (existing && existing.transfer?.id !== run.transfer.id) {
    throw new SiteTransferError(`A site "${run.ids.toSite}" was created in the target Organization meanwhile. The transfer stopped before writing the site there; contact support to finish it under another id.`, 409, 'target_site_exists');
  }
}

async function copyDocuments(run: Run): Promise<boolean> {
  await assertTargetFree(run);
  const store = getStore();
  for (;;) {
    const limit = Math.max(1, Math.min(PAGE, run.budget - run.ops));
    const page = await sourcePage(run, run.execution.cursor ?? null, limit);
    run.ops += 1;
    const moved = page.map(path => ({ path, handling: handlingOf(run, path) })).filter(item => item.handling !== 'source');
    const docs = await getDocuments<Record<string, unknown>>(moved.map(item => item.path));
    run.ops += Math.ceil(moved.length / 64);
    const forms: FormCache = new Map();
    for (const [index, item] of moved.entries()) {
      const doc = docs[index];
      if (!doc) continue;
      const copy = rewriteDocument(doc, run.ids, item.handling as 'move' | 'history');
      await store.setDoc(targetPath(item.path, run.ids), copy);
      run.ops++;
      run.execution.counts.copied++;
      // Webhook retries and abandoned-partial checks continue with the target's copy.
      run.ops += await rearmFormWork({ from: { orgId: run.ids.fromOrg, siteId: run.ids.fromSite }, to: { orgId: run.ids.toOrg, siteId: run.ids.toSite }, relative: relativePath(item.path, run.ids), doc: copy, forms, now: run.now() });
    }
    if (page.length < limit) { run.execution.cursor = null; return true; }
    run.execution.cursor = page[page.length - 1]!;
    if (exhausted(run)) return false;
    await save(run);
  }
}

async function copyMedia(run: Run): Promise<boolean> {
  const site = await getStore().getDoc<Site>(paths.site(run.ids.fromOrg, run.ids.fromSite));
  for (;;) {
    const result = await copySiteMedia({
      transferId: run.transfer.id, fromOrg: run.ids.fromOrg, toOrg: run.ids.toOrg, toSite: run.ids.toSite, mediaId: site?.media_id ?? null,
      sources: sourcesOf(run), state: { cursor: run.execution.cursor ?? null }, budget: Math.max(1, run.budget - run.ops),
      heartbeat: () => renewLease(run),
    });
    run.ops += Math.max(1, result.operations);
    run.execution.counts.media_objects += result.objects;
    run.execution.counts.media_records += result.records;
    run.execution.cursor = result.cursor;
    if (result.done) {
      // From the copy records: a lost slice or a copy repeated after a failed verification counts each file once.
      run.execution.counts.media_objects = await countCopiedObjects(run.transfer.id);
      return true;
    }
    if (exhausted(run)) return false;
    await save(run);
  }
}

async function writeSite(run: Run): Promise<boolean> {
  await assertTargetFree(run);
  const store = getStore();
  const source = await store.getDoc<Site>(paths.site(run.ids.fromOrg, run.ids.fromSite));
  if (!source) {
    // Already past finalize in an earlier, interrupted run.
    if (await store.getDoc(paths.site(run.ids.toOrg, run.ids.toSite))) return true;
    throw new SiteTransferError('The source site document is missing.', 409, 'site_not_found');
  }
  const siblings = source.slug ? await store.listDocs<Site>(paths.sites(run.ids.toOrg)) : [];
  const dropSlug = siblings.some(other => other.id !== run.ids.toSite && other.slug === source.slug);
  const { site, notes } = targetSiteDocument(source, run.ids, {
    transferId: run.transfer.id, hostingGroupId: run.transfer.target_hosting_group_id ?? null, dropSlug, domain: run.transfer.domain?.result ?? null, now: new Date(run.now()).toISOString(),
  });
  await store.setDoc(paths.site(run.ids.toOrg, run.ids.toSite), site);
  if (run.transfer.domain?.result) run.ops += await writeTargetDomains(run.ids, run.transfer.domain.result, run.now());
  for (const note of notes) if (!run.execution.notes.includes(note)) run.execution.notes.push(note);
  run.ops += 4;
  return true;
}

async function writeIndexes(run: Run): Promise<boolean> {
  const store = getStore();
  const { toOrg, toSite } = run.ids;
  const [members, invites, people] = await Promise.all([
    store.listDocs<SiteMember>(paths.siteMembers(toOrg, toSite)),
    store.listDocs<SiteMemberInvite>(paths.siteMemberInvites(toOrg, toSite)),
    // Core's members, or an external access provider's people of the target (lib/access-provider).
    organizationPeopleIndex(toOrg),
  ]);
  const { users: orgUsers, emails: orgEmails } = people;
  for (const member of members) {
    // A member of the owning Organization is never also a site member there.
    if (orgUsers.has(member.id) || orgEmails.has(member.email.trim().toLowerCase())) {
      await store.deleteDoc(paths.siteMember(toOrg, toSite, member.id));
      const note = `${member.email} is a member of the target Organization and keeps access through that role instead of a site membership.`;
      if (!run.execution.notes.includes(note)) run.execution.notes.push(note);
      run.ops++;
      continue;
    }
    await indexMember(run, member);
  }
  const now = run.now();
  for (const invite of invites) {
    if (siteInviteState(invite, now) !== 'active') continue;
    if (orgEmails.has(invite.email.trim().toLowerCase())) {
      const { id: _id, ...record } = invite;
      void _id;
      await store.setDoc(paths.siteMemberInvite(toOrg, toSite, invite.id), { ...record, revoked_at: new Date(now).toISOString(), revoked_by: `site-transfer:${run.transfer.id}` });
      run.ops++;
      continue;
    }
    await store.setDoc(`${paths.orgSiteMemberIndex(toOrg)}/${siteMemberIndexKey('invite', toSite, invite.id)}`, { kind: 'invite', site_id: toSite, invite_id: invite.id, email: invite.email });
    run.ops++;
  }
  return true;
}

/** The target's indexes of one site member (a member the source added after the verification). */
async function indexMember(run: Run, member: SiteMember & { id: string }): Promise<void> {
  const store = getStore();
  const { toOrg, toSite } = run.ids;
  await store.setDoc(paths.userSiteMembershipsRoot(member.id), { schema_version: 1 });
  await store.setDoc(paths.userSiteMembership(member.id, toOrg, toSite), { owner_org_id: toOrg, site_id: toSite });
  await store.setDoc(paths.orgSiteMemberIndexEntry(toOrg, toSite, member.id), { kind: 'member', site_id: toSite, user_id: member.id, email: member.email, role: member.role });
  run.ops += 3;
}

/**
 * Bring the target up to date with source documents that changed after the
 * verification (a late background write): copy the changed document (and
 * the files of a changed media or font record) to the still frozen target
 * and compare again. Nothing of the source is deleted before its document
 * matches; a document that still differs stops the removal (retryable).
 */
async function reconcile(run: Run, ctx: CompareContext, page: string[]): Promise<void> {
  const moved = page.map(path => ({ path, handling: handlingOf(run, path) })).filter(item => item.handling !== 'source');
  if (!moved.length) return;
  const store = getStore();
  const [sources, targets] = await Promise.all([
    getDocuments<Record<string, unknown>>(moved.map(item => item.path)),
    getDocuments<Record<string, unknown>>(moved.map(item => targetPath(item.path, run.ids))),
  ]);
  run.ops += 2;
  const changed: string[] = [];
  let target: Awaited<ReturnType<typeof organizationStorage>> | undefined;
  for (const [index, item] of moved.entries()) {
    const source = sources[index];
    if (!source) continue;
    const relative = relativePath(item.path, run.ids);
    const handling = item.handling as 'move' | 'history';
    const result = compareDocument(ctx, relative, handling, source, targets[index] ?? null);
    if (result === 'matched' || result === 'absent_as_expected') continue;
    const top = relative.split('/')[0]!;
    if ((top === 'media' || top === 'fonts') && target === undefined) target = await organizationStorage(run.ids.toOrg);
    const next = reconciledTarget(ctx, relative, handling, source, targets[index] ?? null, target ?? null, sourcesOf(run));
    if ((top === 'media' || top === 'fonts') && relative.split('/').length === 2) {
      const files = await ensureRecordObjects({ transferId: run.transfer.id, fromOrg: run.ids.fromOrg, toOrg: run.ids.toOrg, collection: top as 'media' | 'fonts', record: source, sources: sourcesOf(run) });
      run.ops += 2 + files.copied;
      if (files.missing.length) {
        throw new SiteTransferError(`${relative} changed after the verification and names files the source's storage does not have (${files.missing.slice(0, 3).join(', ')}). Nothing more was removed.`, 409, 'source_changed_after_verification', { retryable: true, documents: [relative] });
      }
    }
    if (next === null) await store.deleteDoc(targetPath(item.path, run.ids));
    else await store.setDoc(targetPath(item.path, run.ids), next);
    if (next && top === 'site_members' && relative.split('/').length === 2) await indexMember(run, { ...(next as unknown as SiteMember), id: relative.split('/')[1]! });
    run.ops++;
    const again = compareDocument(ctx, relative, handling, source, next);
    if (again !== 'matched' && again !== 'absent_as_expected') {
      throw new SiteTransferError(`${relative} changed in the source after the verification and could not be brought up to date in the target. Nothing more was removed; continue the transfer to try again.`, 409, 'source_changed_after_verification', { retryable: true, documents: [relative] });
    }
    changed.push(relative);
  }
  if (!changed.length) return;
  run.execution.counts.reconciled = (run.execution.counts.reconciled ?? 0) + changed.length;
  await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: run.transfer.id, event: 'reconciled', detail: `Changed after the verification and copied to the target again: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}.` }, run.now());
}

/**
 * With `export_then_delete`: add to the export every submission the source
 * holds that it does not hold as it is now (one changed after the export).
 * Submissions stay with the source, so `reconcile` does not bring them over.
 */
async function reconcileExport(run: Run): Promise<void> {
  if (run.transfer.submissions !== 'export_then_delete') return;
  const added = await reconcileSubmissionsExport(run.ids.fromOrg, run.ids.fromSite, run.transfer.id, run.now());
  run.ops += 3;
  if (added) {
    await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: run.transfer.id, event: 'reconciled', detail: `${added} form submission(s) changed after the export and were added to it.` }, run.now());
  }
}

async function verify(run: Run): Promise<boolean> {
  const store = getStore();
  if (run.state.verification?.status === 'passed' && run.state.cleanup) return true;
  const source = await store.getDoc<Site>(paths.site(run.ids.fromOrg, run.ids.fromSite));
  if (!source) throw new SiteTransferError('The source site document is missing, so the target cannot be verified against it.', 409, 'site_not_found');
  const current = run.state.verification;
  if (!current || current.status !== 'in_progress') {
    // Nothing may have started publishing or working on the media since the drain.
    await assertIdle(run);
    await reconcileExport(run);
    await resetState(run, 'verification', newVerification(run.now(), (current?.attempt ?? 0) + 1, run.transfer.submissions));
    run.execution.cursor = null;
  }
  const report = run.state.verification!;
  for (;;) {
    if (report.status === 'in_progress') {
      const slice = await verifySlice({
        transferId: run.transfer.id, ids: run.ids, submissions: run.transfer.submissions, sources: sourcesOf(run), missingInSource: run.state.backup?.missing_in_source ?? [],
        report, cursor: run.execution.cursor ?? null, budget: Math.max(1, run.budget - run.ops), now: run.now(),
        forwardingHold: () => ensureForwardingHold(run, source),
      });
      run.ops += Math.max(1, slice.operations);
      run.execution.cursor = slice.cursor;
      if (slice.cursor !== null) {
        if (exhausted(run)) return false;
        await save(run);
        continue;
      }
    }
    if (report.status !== 'passed') {
      const problems = report.problems.slice(0, 3).map(problem => problem.message).join(' ');
      backToCopy(run);
      await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: run.transfer.id, event: 'verification_failed', detail: report.problems.slice(0, 5).map(problem => problem.message).join(' ') || null }, run.now());
      throw new SiteTransferError(`The target did not pass verification: ${problems || 'see the verification report.'} Nothing was removed from the source. Continue the transfer to copy again and verify anew.`, 409, 'site_transfer_verification_failed', { retryable: true, problems: report.problems.slice(0, 25) });
    }
    // What to remove from the source, read while it is all still there.
    const plan = await planSourceCleanup({ source_storage: sourcesOf(run)[0] ?? null, media_sources: run.state.media_sources }, run.ids, { ...source, id: run.ids.fromSite }, run.now());
    if (run.state.cleanup) await resetState(run, 'cleanup', plan);
    else run.state.cleanup = plan;
    await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: run.transfer.id, event: 'verified', detail: `Attempt ${report.attempt}: ${Object.values(report.collections).reduce((sum, counts) => sum + counts.matched, 0)} documents and ${report.media.matched} media files match.` }, run.now());
    return true;
  }
}

async function removeSource(run: Run): Promise<boolean> {
  // Never without a passed verification of exactly this copy.
  if (run.state.verification?.status !== 'passed') {
    backToCopy(run);
    throw new SiteTransferError('The target has not passed verification, so nothing is removed from the source. Continue the transfer to copy and verify.', 409, 'site_transfer_not_verified', { retryable: true });
  }
  if (run.transfer.submissions === 'export_then_delete' && !(await readSubmissionsExportHeader(run.ids.fromOrg, run.transfer.id))?.complete) {
    throw new SiteTransferError('The export of the form submissions is not complete, so nothing is removed from the source.', 409, 'submissions_export_incomplete');
  }
  const store = getStore();
  const ctx = await compareContext(run.ids, run.transfer.submissions);
  // First compare everything once more (bringing late changes over), before anything is deleted.
  let cursor = run.execution.cursor ?? 'check:';
  if (cursor === 'check:') { await assertIdle(run); await reconcileExport(run); }
  while (cursor.startsWith('check:')) {
    const limit = Math.max(1, Math.min(PAGE, Math.floor((run.budget - run.ops) / 2)));
    const page = await sourcePage(run, cursor.slice(6) || null, limit);
    run.ops++;
    await reconcile(run, ctx, page);
    cursor = page.length < limit ? 'delete:' : `check:${page[page.length - 1]}`;
    run.execution.cursor = cursor;
    if (cursor !== 'delete:') {
      if (exhausted(run)) return false;
      await save(run);
    }
  }
  for (;;) {
    const limit = Math.max(1, Math.min(PAGE, Math.floor((run.budget - run.ops) / 3)));
    // Always from the start: what is deleted is gone, and a document written meanwhile is found too.
    const page = await sourcePage(run, null, limit);
    run.ops++;
    if (!page.length) return true;
    await reconcile(run, ctx, page);
    for (const path of page) { await store.deleteDoc(path); run.ops++; run.execution.counts.removed++; }
    if (exhausted(run)) return false;
    await save(run);
  }
}

/** Hosts that served pages of the site under the source, accepted as origins of forwarded requests. */
async function previousHosts(orgId: string, site: Site & { id: string }): Promise<string[]> {
  const hosts = new Set<string>();
  for (const host of [site.domain, site.domain_alias, site.hosting_config?.fallback_subdomain as string | undefined, site.publishing_migration?.website_host]) {
    if (typeof host === 'string' && host) hosts.add(host.toLowerCase());
  }
  const project = site.publishing_migration?.project ?? (site.hosting_config?.pages_project as string | undefined) ?? generatedCloudflareNames(orgId, site.id).pages_project;
  if (project) hosts.add(`${project}.pages.dev`);
  const label = generatedCloudflareNames(orgId, site.id).site_label;
  const group = await getHostingGroup(orgId, site.hosting_group_id ?? 'default').catch(fallBack('execute/previousHosts/getHostingGroup', null));
  if (label && group?.sites_domain) hosts.add(`${label}.${group.sites_domain}`.toLowerCase());
  return [...hosts].sort();
}

/** The forwarding hold for tokens in pages the source still serves (written at verification, kept by finalize). */
async function ensureForwardingHold(run: Run, source: (Site & { id: string }) | null): Promise<SiteTransferHold> {
  const store = getStore();
  const { fromOrg, fromSite, toOrg, toSite } = run.ids;
  const holdPath = siteTransferPaths.hold(fromOrg, fromSite);
  const existing = await store.getDoc<SiteTransferHold>(holdPath);
  if (existing) return existing;
  const now = new Date(run.now()).toISOString();
  // What the source's deployment still serves: it stays the source's (Bulk Redirect entries, host claims) until the target serves the site.
  const [domainConfig, versions] = await Promise.all([
    store.getDoc<Record<string, unknown>>(siteDomainConfigPath(fromOrg, fromSite)),
    store.listDocs(paths.versions(fromOrg, fromSite)),
  ]);
  const hold: SiteTransferHold = {
    kind: 'forwarding', transfer_id: run.transfer.id, org_id: fromOrg, site_id: fromSite, created_at: now,
    to_org_id: toOrg, to_site_id: toSite, previous_hosts: source ? await previousHosts(fromOrg, source) : [], completed_at: now, retire_after: null,
    serving: { domain_config: domainConfig ? (({ id: _id, ...rest }) => (void _id, rest))(domainConfig) : null, version_ids: versions.map(version => version.id).sort(), site_label: generatedCloudflareNames(fromOrg, fromSite).site_label ?? null },
    serving_released_at: null,
  };
  await store.setDoc(holdPath, hold as unknown as Record<string, unknown>);
  run.ops += 4;
  return hold;
}

async function finalize(run: Run): Promise<boolean> {
  const store = getStore();
  const { fromOrg, fromSite, toOrg, toSite } = run.ids;
  const source = await store.getDoc<Site>(paths.site(fromOrg, fromSite));
  await ensureForwardingHold(run, source);
  if (source) await store.deleteDoc(paths.site(fromOrg, fromSite));
  // The source's ownership row stays (with where the site went), so its id keeps naming the same object.
  const owner = await store.getDoc(ownerPath(fromOrg, fromSite));
  if (owner) await store.updateDoc(ownerPath(fromOrg, fromSite), { moved_to: { org: toOrg, site: toSite }, transfer_id: run.transfer.id });
  await store.deleteDoc(siteTransferPaths.hold(toOrg, toSite));
  // The source never publishes this site again; the target builds its own.
  await forgetRenderCaches(fromOrg, fromSite);
  run.ops += 7;
  return true;
}

async function hooks(run: Run): Promise<boolean> {
  if (run.transfer.domain?.result && !run.execution.cursor) {
    const note = await refreshMovedLiveContent(run.ids);
    if (note && !run.execution.notes.includes(note)) run.execution.notes.push(note);
    // Once: a deployment hook that is tried again later does not write them again.
    run.execution.cursor = 'live_content';
    await save(run);
  }
  const installations = await getStore().listDocs<ExtensionInstallation>(paths.extensionInstallations(run.ids.toOrg, run.ids.toSite));
  const grants = await carryTrustedAppGrants(run, installations);
  if (grants.length) {
    const detail = grants.map(({ extension_id: app, result }) => result === 'list_full'
      ? `${app}: its site list is full (${MAX_ALLOWED_SITE_IDS} entries), so the permission did not follow; its developer has to allow ${run.ids.toOrg}/${run.ids.toSite}.`
      : `${app}: the permission ${result === 'moved' ? 'moved' : 'from the Organization-wide grant was given'} to ${run.ids.toOrg}/${run.ids.toSite} only.`).join(' ');
    await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: run.transfer.id, event: 'step', step: 'hooks', detail: `Private app permissions: ${detail}` }, run.now());
    run.ops += 2;
  }
  try {
    await runSiteTransferHooks({
      transfer_id: run.transfer.id, from: { org_id: run.ids.fromOrg, site_id: run.ids.fromSite }, to: { org_id: run.ids.toOrg, site_id: run.ids.toSite },
      uid: run.execution.uid ?? null, installations: installations.map(app => ({ id: app.id, extension_id: app.extension_id, developer_org_id: app.developer_org_id })),
      completed_steps: [...run.execution.done],
    });
  } catch (error) {
    if (error instanceof SiteTransferDecisionRequired) {
      throw new SiteTransferError(`A deployment step after the move needs a decision before it can finish. The site is in the target and usable. Typeroll does not retry this by itself: decide, then continue the transfer.\n${error.message}`,
        409, SITE_TRANSFER_DECISION_REQUIRED_CODE, { retryable: false, decisions: error.decisions });
    }
    const reason = error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error';
    throw new SiteTransferError(`A deployment step after the move failed (${reason}). The site is in the target and usable; Typeroll retries the step, and after ${SITE_TRANSFER_ATTENTION_ATTEMPTS} failed runs in a row asks an operator to look.`, 503, 'site_transfer_hook_failed', { retryable: true });
  }
  run.ops += 2;
  return true;
}

/** Deliver the form posts held while the site was frozen to where it is now; false while some are left to deliver in this step. */
async function deliverHeldPosts(run: Run, destination: { orgId: string; siteId: string }): Promise<boolean> {
  const { replayHeldFormPosts } = await import('./held-posts');
  const result = await replayHeldFormPosts(run.transfer.id, destination, { budget: Math.max(1, Math.min(50, run.budget - run.ops)), now: run.now() });
  run.ops += 3 * (result.delivered + result.failed) + 1;
  if (result.delivered || result.failed) {
    const counts = run.transfer.held_posts ?? { held: 0, delivered: 0, failed: 0 };
    counts.delivered += result.delivered;
    counts.failed += result.failed;
    counts.held = Math.max(counts.held, counts.delivered + counts.failed);
    run.transfer.held_posts = counts;
    await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: run.transfer.id, event: 'held_posts_delivered', detail: `${result.delivered} form post${result.delivered === 1 ? '' : 's'} received while the site was frozen ${result.delivered === 1 ? 'was' : 'were'} delivered to ${destination.orgId}/${destination.siteId}${result.failed ? `; ${result.failed} could not be (kept with the transfer)` : ''}.` }, run.now());
    await save(run, { held_posts: counts });
  }
  // No progress (the destination cannot take them right now, or another replay holds their claim):
  // the step goes on, and the upkeep, scheduled while any post waits, delivers them later.
  return result.done || !(result.delivered || result.failed);
}

async function unfreeze(run: Run): Promise<boolean> {
  const store = getStore();
  const sitePath = paths.site(run.ids.toOrg, run.ids.toSite);
  const site = await store.getDoc<Site>(sitePath);
  if (site?.transfer?.id === run.transfer.id) await store.updateDoc(sitePath, { transfer: null });
  if (!await deliverHeldPosts(run, { orgId: run.ids.toOrg, siteId: run.ids.toSite })) return false;
  if (run.execution.cursor === 'invites_sent') return true;
  // Pending invites: the same people, roles and expiry, with links under the target.
  const invites = await store.listDocs<SiteMemberInvite>(paths.siteMemberInvites(run.ids.toOrg, run.ids.toSite));
  const active = invites.filter(invite => siteInviteState(invite, run.now()) === 'active');
  if (active.length && !accessDecisions().managesMembership) {
    // Core's own invitations are switched off: the access provider decides who reaches the site in the target.
    run.execution.notes.push(`${active.length} pending site invite${active.length === 1 ? ' was' : 's were'} not sent again: people are managed in this deployment's access provider, which decides who reaches the site in the target Organization.`);
  } else if (active.length && run.inviteActor) {
    let sent = 0;
    for (const invite of active) {
      try { await resendSiteInvite({ ref: { orgId: run.ids.toOrg, siteId: run.ids.toSite }, actor: run.inviteActor, via: run.inviteActor.kind === 'platform_admin' ? 'operator' : 'portal', inviteId: invite.id }); sent++; }
      catch (error) { logSkipped('execute/unfreeze/resendSiteInvite', error); /* noted below */ }
    }
    run.execution.notes.push(sent === active.length
      ? `${active.length} pending invite${active.length === 1 ? ' was' : 's were'} sent again with links of the target Organization.`
      : `${sent} of ${active.length} pending invites were sent again. Send the others from the site's people settings.`);
  } else if (active.length) {
    run.execution.notes.push(`${active.length} pending invite${active.length === 1 ? '' : 's'} must be sent again from the site's people settings; links sent under the source no longer work.`);
  }
  run.ops += 2 + active.length;
  run.execution.cursor = 'invites_sent';
  return true;
}

/** Steps that run only while this transfer freezes the source (until the commit; see assertFrozen). */
const FROZEN_STEPS = new Set<string>(['backup', 'export_submissions', 'copy_documents', 'copy_media', 'write_site', 'write_indexes', 'verify', 'revoke_access']);

const STEPS: Record<SiteTransferStep, (run: Run) => Promise<boolean>> = {
  move_domain: run => moveDomainStep(run.transfer), freeze, drain, backup, export_submissions: exportSubmissions, copy_documents: copyDocuments, copy_media: copyMedia,
  write_site: writeSite, write_indexes: writeIndexes, verify, revoke_access: revokeAccess, remove_source: removeSource, finalize, unfreeze, hooks,
};

/**
 * What every step after the backup, and after the verification, requires.
 * A step never runs past a missing guarantee: it goes back to where the
 * guarantee is made (the source is untouched until remove_source).
 */
function assertGuarantees(run: Run): void {
  const step = run.execution.step as SiteTransferStep;
  if (indexOfStep(step) > indexOfStep('backup') && run.state.backup?.status !== 'verified') {
    if (run.execution.committed_at) throw new SiteTransferError('The transfer has no verified backup.', 409, 'site_transfer_backup_missing', { retryable: false });
    run.execution.step = 'backup';
    run.execution.done = run.execution.done.filter(done => indexOfStep(done) < indexOfStep('backup'));
    run.execution.cursor = null;
    throw new SiteTransferError('The transfer has no verified backup, so it continues with the backup.', 409, 'site_transfer_backup_missing', { retryable: true });
  }
  if (indexOfStep(step) > indexOfStep('verify') && run.state.verification?.status !== 'passed') {
    if (run.execution.committed_at) throw new SiteTransferError('The transfer has no passed verification.', 409, 'site_transfer_not_verified', { retryable: false });
    backToCopy(run);
    throw new SiteTransferError('The target has not passed verification, so nothing is removed from the source. Continue the transfer to copy and verify.', 409, 'site_transfer_not_verified', { retryable: true });
  }
}

async function complete(run: Run): Promise<void> {
  const store = getStore();
  const now = new Date(run.now()).toISOString();
  run.execution.step = 'done';
  // The backup's retention counts from the completion, not from when it was taken.
  if (run.state.backup) run.state.backup.expires_at = new Date(run.now() + SITE_TRANSFER_BACKUP_RETENTION_DAYS * 86_400_000).toISOString();
  await save(run, { status: 'completed', completed_at: now }, true);
  const active = await store.getDoc<{ transfer_id?: string }>(siteTransferPaths.active(run.ids.fromOrg, run.ids.fromSite));
  if (active?.transfer_id === run.transfer.id) await store.deleteDoc(siteTransferPaths.active(run.ids.fromOrg, run.ids.fromSite));
  await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: run.transfer.id, event: 'completed', detail: run.execution.notes.join(' ') || null }, run.now());
  // What can go from the source right away goes now; the rest is scheduled.
  await runSiteTransferUpkeep(run.transfer.id, { now: run.now() }).catch(error => console.error(`[site-transfer] the first upkeep of ${run.transfer.id} failed:`, error));
}

// ── Cancellation ──────────────────────────────────────────────────────────

/**
 * Roll back a transfer cancelled before it committed, in bounded slices
 * (`indexes` → `tree:<path>` → `site` → `files:<id>` → `unfreeze` →
 * `held` → `close`): the target's copy goes, the source is as it was.
 * The backup stays for SITE_TRANSFER_BACKUP_RETENTION_DAYS.
 */
async function rollback(run: Run): Promise<boolean> {
  const store = getStore();
  const { fromOrg, fromSite, toOrg, toSite } = run.ids;
  if (run.execution.committed_at) throw new SiteTransferError('The transfer is past the point where it can be cancelled.', 409, 'site_transfer_committed');
  if (run.execution.step !== 'rollback') {
    run.execution.step = 'rollback';
    run.execution.cursor = 'indexes';
    await save(run);
  }
  const target = await store.getDoc<Site>(paths.site(toOrg, toSite));
  const ours = !target || target.transfer?.id === run.transfer.id;
  for (;;) {
    const cursor = run.execution.cursor ?? 'indexes';
    if (cursor === 'indexes') {
      // A domain move that began is undone first: the target's project may still serve the site. Refuses while it does.
      if (run.transfer.domain && !run.transfer.domain.hand_over) await cancelDomainMove(run.transfer);
      if (ours) await forgetSiteMembers({ orgId: toOrg, siteId: toSite });
      run.ops += 4;
      run.execution.cursor = 'tree:';
    } else if (cursor.startsWith('tree:')) {
      if (!ours) { run.execution.cursor = 'site'; continue; }
      const limit = Math.max(1, Math.min(PAGE, run.budget - run.ops));
      const page = typeof store.listTree === 'function' ? await store.listTree(paths.site(toOrg, toSite), { limit }) : [];
      run.ops++;
      for (const path of page) { await store.deleteDoc(path); run.ops++; }
      if (page.length >= limit) { if (exhausted(run)) return false; await save(run); continue; }
      run.execution.cursor = 'site';
    } else if (cursor === 'site') {
      if (target && ours) await store.deleteDoc(paths.site(toOrg, toSite));
      // A cancelled hand-over keeps the transfer, and with it the site id reserved in the target.
      const keep = Boolean(run.transfer.domain?.hand_over);
      const owner = keep ? null : await store.getDoc<{ transfer_id?: string }>(ownerPath(toOrg, toSite));
      if (owner?.transfer_id === run.transfer.id) await store.deleteDoc(ownerPath(toOrg, toSite));
      for (const [org, site] of keep ? [[fromOrg, fromSite]] as const : [[toOrg, toSite], [fromOrg, fromSite]] as const) {
        const hold = await store.getDoc<SiteTransferHold>(siteTransferPaths.hold(org, site));
        if (hold?.transfer_id === run.transfer.id) await store.deleteDoc(siteTransferPaths.hold(org, site));
      }
      run.ops += 8;
      run.execution.cursor = 'files:';
    } else if (cursor.startsWith('files:')) {
      // The files copied into the target's bucket, by their recorded keys (never a prefix sweep).
      const records = await store.listDocs<CopiedObject>(siteTransferPaths.copiedObjects(run.transfer.id), { limit: 200 });
      run.ops++;
      if (!records.length) { run.execution.cursor = 'unfreeze'; continue; }
      const held = storageDeletesHeld();
      const targetStorage = await organizationStorage(toOrg);
      const copies = records.filter(record => !sourcesOf(run).some(source => source.bucket === record.target_bucket && sameLocation(source, targetStorage)));
      if (held || !targetStorage) {
        const note = `${records.length >= 200 ? 'At least 200' : records.length} file(s) copied into the target's bucket were left there: ${held ? 'storage deletions are held on this installation' : 'the target\'s storage is not connected'}. Delete them under private/media/ in the target's bucket, or ask support.`;
        if (!run.execution.notes.includes(note)) run.execution.notes.push(note);
        run.execution.cursor = 'unfreeze';
        continue;
      }
      const client = await mediaClient(toOrg, targetStorage);
      const result = await deleteKeys(client as never, targetStorage.bucket, copies.filter(record => record.target_bucket === targetStorage.bucket).map(record => record.key));
      if (result.failed.length) throw new SiteTransferError(`${result.failed.length} file(s) copied into the target's bucket could not be deleted yet; Typeroll tries again.`, 503, 'rollback_files_pending', { retryable: true });
      for (const record of records) await store.deleteDoc(`${siteTransferPaths.copiedObjects(run.transfer.id)}/${record.id}`);
      run.ops += 2 + records.length;
      if (exhausted(run)) return false;
      await save(run);
    } else if (cursor === 'unfreeze') {
      const sitePath = paths.site(fromOrg, fromSite);
      await store.compareAndUpdateDoc<Site>(sitePath, current => current.transfer?.id === run.transfer.id, { transfer: null });
      run.ops += 2;
      run.execution.cursor = 'held';
    } else if (cursor === 'held') {
      if (!await deliverHeldPosts(run, { orgId: fromOrg, siteId: fromSite })) { if (exhausted(run)) return false; continue; }
      run.execution.cursor = 'close';
    } else if (run.transfer.domain?.hand_over) {
      // Only the hand-over ends: the domain is still served by the target's account, and the transfer waits
      // for the sender to hand over again or to roll the domain back and cancel.
      await resumeDomainMove(run.transfer);
      const request = run.transfer.cancel_requested!;
      // The next hand-over takes a new backup and verifies anew.
      if (run.state.backup) run.state.backup.status = 'failed';
      run.state.verification = null; run.state.cleanup = null;
      run.execution = { ...run.execution, step: 'move_domain', done: [], cursor: null, waiting: null, committed_at: null };
      const domain = { ...run.transfer.domain, hand_over: null, result: null };
      await save(run, { cancel_requested: null, domain }, true);
      await recordTransferAudit([fromOrg, toOrg], { transfer_id: run.transfer.id, event: 'hand_over_cancelled', actor: request.actor, detail: 'The target\'s copy was deleted and the site unfrozen with the sender. The target\'s hosting account still serves the domain.' }, run.now());
      return true;
    } else {
      const request = run.transfer.cancel_requested!;
      const now = new Date(run.now()).toISOString();
      if (run.state.backup) run.state.backup.expires_at = new Date(run.now() + SITE_TRANSFER_BACKUP_RETENTION_DAYS * 86_400_000).toISOString();
      run.execution.step = 'done';
      run.execution.cursor = null;
      run.execution.waiting = null;
      await save(run, { status: 'cancelled', closed_at: now, closed_by: request.actor, close_reason: request.reason ?? null }, true);
      const active = await store.getDoc<{ transfer_id?: string }>(siteTransferPaths.active(fromOrg, fromSite));
      if (active?.transfer_id === run.transfer.id) await store.deleteDoc(siteTransferPaths.active(fromOrg, fromSite));
      await recordTransferAudit([fromOrg, toOrg], { transfer_id: run.transfer.id, event: 'rolled_back', actor: request.actor, detail: `The target's copy was deleted and the source unfrozen; nothing of the site moved.${run.state.backup ? ` The backup is kept until ${run.state.backup.expires_at.slice(0, 10)}.` : ''}${run.execution.notes.length ? ` ${run.execution.notes.join(' ')}` : ''}` }, run.now());
      // The upkeep delivers posts still held (stored after the held phase, or whose claim was busy) and later deletes the backup.
      const { countHeldFormPosts } = await import('./held-posts');
      const heldLeft = await countHeldFormPosts(run.transfer.id).catch(fallBack('execute/rollback/countHeldFormPosts', 1));
      const due = heldLeft ? run.now() + 5 * 60_000 : run.state.backup && run.state.backup.status !== 'deleted' ? Date.parse(run.state.backup.expires_at) : null;
      if (due !== null) await scheduleSiteTransferUpkeep(run.transfer, due).catch(error => console.error(`[site-transfer] scheduling the upkeep of ${run.transfer.id} failed:`, error));
      return true;
    }
    if (exhausted(run)) { await save(run); return false; }
  }
}

/**
 * Ask to cancel an executing transfer. Allowed until it commits
 * (revoke_access); the next run rolls it back. The caller authorizes.
 */
export async function requestSiteTransferCancel(transferId: string, actor: SiteTransferActor, reason: string | null, now = Date.now()): Promise<'requested' | 'already_requested'> {
  const store = getStore();
  const path = siteTransferPaths.transfer(transferId);
  const transfer = await readTransfer(transferId);
  if (transfer.status !== 'executing') throw new SiteTransferError(`This transfer is ${transfer.status}.`, 409, `site_transfer_${transfer.status}`);
  if (transfer.cancel_requested) return 'already_requested';
  if (transfer.execution?.committed_at) {
    throw new SiteTransferError('This transfer has passed the point of no return (access in the source was revoked and removal began), so it can no longer be cancelled. It finishes by itself.', 409, 'site_transfer_committed');
  }
  const won = await store.compareAndUpdateDoc<StoredTransfer>(path, current => current.status === 'executing' && !current.execution?.committed_at && !current.cancel_requested,
    { cancel_requested: { at: new Date(now).toISOString(), actor, reason } });
  if (!won) {
    const fresh = await readTransfer(transferId);
    if (fresh.cancel_requested) return 'already_requested';
    throw new SiteTransferError('This transfer has passed the point of no return, so it can no longer be cancelled.', 409, 'site_transfer_committed');
  }
  await recordTransferAudit([transfer.source_org_id, transfer.target_org_id], { transfer_id: transferId, event: 'cancel_requested', actor, detail: reason }, now);
  return 'requested';
}

// ── Continuation ──────────────────────────────────────────────────────────

/** Put (or move) the next scheduled run of an executing transfer. */
export async function scheduleSiteTransferRun(transfer: Pick<StoredTransfer, 'id' | 'source_org_id'>, dueAt: number): Promise<void> {
  const { putScheduledWork } = await import('../scheduling/index');
  await putScheduledWork({ kind: 'site_transfer_run', source: siteTransferPaths.run(transfer.source_org_id, transfer.id), due_at: dueAt, payload: { transfer_id: transfer.id } });
}

/** When the platform should continue after an outcome; null when nothing is left to run, MAX_SAFE_INTEGER to park the pending run. */
function nextRunAfter(outcome: SiteTransferOutcome, now: number): number | null {
  const status = outcome.body.status;
  if (status === 'completed' || status === 'cancelled') return null;
  // The domain move waits for people; the hand-over (or a cancellation) runs the transfer again. The pending run is parked.
  if (outcome.body.step === 'move_domain' && outcome.status === 200) return Number.MAX_SAFE_INTEGER;
  if (outcome.status === 202) return now + SITE_TRANSFER_CONTINUE_SECONDS * 1000;
  const code = String(outcome.body.code ?? '');
  if (code === 'site_transfer_running') return now + 60_000;
  if (code === 'site_transfer_not_executing') return null;
  // A deployment hook waits for a person's decision: no retry until someone continues the
  // transfer. The pending run is parked (never due) rather than left as it was.
  if (code === SITE_TRANSFER_DECISION_REQUIRED_CODE) return Number.MAX_SAFE_INTEGER;
  // Waiting for something (a publication, storage, a person): look again in a few minutes.
  return now + ((outcome.body.details as { retryable?: boolean } | undefined)?.retryable === false ? 30 * 60_000 : 2 * 60_000);
}

/** Failed runs in a row after which a committed transfer needs an operator. */
const ATTENTION_ATTEMPTS = SITE_TRANSFER_ATTENTION_ATTEMPTS;

/**
 * Keep count of runs that failed in a row (`attention`); one that makes
 * progress clears it. Committed and failing persistently (or in a way a retry
 * cannot fix): `needs_operator`, audited once, and visible to the operator API.
 */
export async function recordAttention(transferId: string, outcome: SiteTransferOutcome, now: number, progressed: boolean): Promise<void> {
  const store = getStore();
  const path = siteTransferPaths.transfer(transferId);
  const transfer = await readTransfer(transferId);
  if (outcome.status === 200 || (outcome.status === 202 && progressed)) {
    if (transfer.attention) await store.compareAndUpdateDoc<StoredTransfer>(path, current => Boolean(current.attention), { attention: null });
    return;
  }
  // A run that answered 202 without changing anything counts as a failed one.
  if (outcome.status === 202) outcome = { status: 202, body: { error: 'A run of the transfer made no progress.', code: 'site_transfer_no_progress', details: { retryable: true } } };
  const code = String(outcome.body.code ?? '');
  if (code === 'site_transfer_running' || transfer.status !== 'executing') return;
  // Failed runs in a row, whatever each one's reason (the latest is shown).
  const previous = transfer.attention ?? null;
  const attempts = (previous?.attempts ?? 0) + 1;
  const retryable = (outcome.body.details as { retryable?: boolean } | undefined)?.retryable !== false;
  const needsOperator = Boolean(transfer.execution?.committed_at) && (attempts >= ATTENTION_ATTEMPTS || !retryable);
  const decisions = code === SITE_TRANSFER_DECISION_REQUIRED_CODE ? (outcome.body.details as { decisions?: SiteTransferHookDecision[] } | undefined)?.decisions ?? [] : null;
  // Stored in full: the hook's decision list and message are never shortened here.
  const attention = { code, message: String(outcome.body.error ?? ''), since: previous?.since ?? new Date(now).toISOString(), attempts, needs_operator: needsOperator, decisions };
  await store.compareAndUpdateDoc<StoredTransfer>(path, current => current.status === 'executing', { attention });
  // Audited once when it starts needing an operator, and again when the decisions asked for change.
  const newDecisions = decisions !== null && canonicalJson(decisions) !== canonicalJson(previous?.decisions ?? null);
  if (needsOperator && (!previous?.needs_operator || newDecisions)) {
    console.error(`[site-transfer] transfer ${transferId} needs an operator: ${code} after ${attempts} run(s).`);
    const detail = decisions
      ? `Past the point of no return, a deployment step needs a decision (${decisions.length}): ${attention.message} Typeroll does not retry it by itself; continue the transfer after deciding.`
      : `Past the point of no return, the transfer keeps failing (${code}, ${attempts} run(s)): ${attention.message} Typeroll keeps retrying; an operator should look at it.`;
    await recordTransferAudit([transfer.source_org_id, transfer.target_org_id], { transfer_id: transferId, event: 'needs_operator', detail }, now);
  }
}

/** What a run changes when it makes progress: the transfer without its lease, run count, timestamps and attention. */
function progressMark(transfer: StoredTransfer | null): string {
  if (!transfer) return '';
  const { attention: _attention, updated_at: _updated, execution, ...rest } = transfer as StoredTransfer & { updated_at?: string };
  const { lease_id: _lease, lease_until: _until, runs: _runs, updated_at: _at, waiting: _waiting, ...progress } = execution ?? {} as NonNullable<StoredTransfer['execution']>;
  return canonicalJson([rest, progress]);
}

/** One scheduled run (scheduled work `site_transfer_run`); it schedules the next itself. */
export async function runScheduledSiteTransfer(transferId: string, now = Date.now()): Promise<void> {
  if (!transferId) return;
  try { await runSiteTransfer(transferId, { now: () => Math.max(now, Date.now()) }); }
  catch (error) {
    if (error instanceof SiteTransferError && error.status === 404) return;
    throw error;
  }
}

/**
 * Run the next bounded slice of an executing transfer and schedule the one
 * after it. Authorization is the caller's (a party of the transfer, or the
 * operator, or the scheduler).
 */
export async function runSiteTransfer(transferId: string, options: RunOptions = {}): Promise<SiteTransferOutcome> {
  const now = options.now ?? Date.now;
  const before = progressMark(await readTransfer(transferId).catch(fallBack('execute/runSiteTransfer/readTransfer', null)));
  let outcome: SiteTransferOutcome;
  try { outcome = await runSlice(transferId, options); }
  catch (error) {
    // An unexpected error must not leave the frozen site without a next run, and counts as a failed run.
    const transfer = await readTransfer(transferId).catch(fallBack('execute/runSiteTransfer/readTransfer', null));
    if (transfer?.status === 'executing') {
      const crashed: SiteTransferOutcome = { status: 500, body: { error: `A run of the transfer stopped on an unexpected error (${error instanceof Error ? error.message : 'unknown error'}).`, code: 'site_transfer_run_failed', details: { retryable: true } } };
      await recordAttention(transferId, crashed, now(), false).catch(failure => console.error(`[site-transfer] recording the state of ${transferId} failed:`, failure));
      await scheduleSiteTransferRun(transfer, now() + 2 * 60_000).catch(ignoreError('execute/runSiteTransfer/scheduleSiteTransferRun'));
    }
    throw error;
  }
  const after = progressMark(await readTransfer(transferId).catch(fallBack('execute/runSiteTransfer/readTransfer', null)));
  await recordAttention(transferId, outcome, now(), after !== before).catch(error => console.error(`[site-transfer] recording the state of ${transferId} failed:`, error));
  const due = nextRunAfter(outcome, now());
  if (due !== null) {
    const transfer = await readTransfer(transferId).catch(fallBack('execute/runSiteTransfer/readTransfer', null));
    if (transfer?.status === 'executing') await scheduleSiteTransferRun(transfer, due).catch(error => console.error(`[site-transfer] scheduling the next run of ${transferId} failed:`, error));
  }
  return outcome;
}

/** The answer while the domain moves: nothing for this executor to do until the hand-over. */
const domainWaiting = (transfer: StoredTransfer, viewerOrg: string | null): SiteTransferOutcome => ({
  status: 200,
  body: { status: 'executing', step: 'move_domain', transfer: transferView(transfer, viewerOrg), message: 'The domain moves first. The site stays with the sender, unfrozen, until its domain is served by the receiving account and an owner of the sender hands the site over (guide_site_transfer_domain).' },
});

async function runSlice(transferId: string, options: RunOptions = {}): Promise<SiteTransferOutcome> {
  const now = options.now ?? Date.now;
  const store = getStore();
  const transferPath = siteTransferPaths.transfer(transferId);
  const lease = randomUUID();
  const stored = await readTransfer(transferId);
  if (stored.status === 'completed') return { status: 200, body: { status: 'completed', transfer: transferView(stored, options.viewerOrg ?? null), message: 'The transfer has finished.' } };
  if (stored.status === 'cancelled') return { status: 200, body: { status: 'cancelled', transfer: transferView(stored, options.viewerOrg ?? null), message: 'The transfer was cancelled.' } };
  if (stored.status !== 'executing' || !stored.execution || !stored.target_site_id) {
    throw new SiteTransferError('This transfer is not executing.', 409, 'site_transfer_not_executing');
  }
  // Take the lease on exactly the progress read: a run that finished meanwhile
  // changed it, and its newer progress must not be written back.
  let acquired = null;
  for (let attempt = 0, current: StoredTransfer = stored; attempt < 3; attempt++) {
    if (current.status !== 'executing' || !current.execution || (current.execution.lease_until ?? 0) > now()) break;
    const seen = current.execution;
    acquired = await store.compareAndUpdateDoc<StoredTransfer>(transferPath,
      value => value.status === 'executing' && isDeepStrictEqual(value.execution, seen),
      { execution: { ...seen, lease_id: lease, lease_until: now() + LEASE_MS } });
    if (acquired) break;
    current = await readTransfer(transferId);
  }
  if (!acquired) {
    return { status: 409, body: { error: 'Another run of this transfer is working right now. Try again in a minute.', code: 'site_transfer_running', details: { transfer_id: transferId, retryable: true } } };
  }
  const transfer = await readTransfer(transferId);
  const run: Run = {
    transfer,
    lease,
    ids: { fromOrg: transfer.source_org_id, fromSite: transfer.source_site_id, toOrg: transfer.target_org_id, toSite: transfer.target_site_id! },
    execution: { ...transfer.execution!, lease_id: lease, lease_until: now() + LEASE_MS, runs: (transfer.execution!.runs ?? 0) + 1 },
    ops: 0,
    budget: Math.max(1, options.budget ?? SITE_TRANSFER_OPERATION_BUDGET),
    deadline: now() + (options.timeBudgetMs ?? SITE_TRANSFER_TIME_BUDGET_MS),
    now,
    inviteActor: options.inviteActor ?? null,
    state: { backup: transfer.backup ?? null, verification: transfer.verification ?? null, cleanup: transfer.cleanup ?? null, media_sources: transfer.media_sources ?? null },
  };
  try {
    if (transfer.cancel_requested) {
      if (await rollback(run)) {
        const cancelled = await readTransfer(transferId);
        if (cancelled.status === 'executing') return domainWaiting(cancelled, options.viewerOrg ?? null);
        return { status: 200, body: { status: 'cancelled', transfer: transferView(cancelled, options.viewerOrg ?? null), message: 'The transfer was cancelled. The target\'s copy was deleted and the site is unfrozen where it was; form posts received meanwhile were delivered there.' } };
      }
      await save(run, {}, true);
      return { status: 202, body: { status: 'cancelling', transfer: transferView(await readTransfer(transferId), options.viewerOrg ?? null), message: 'The transfer is being cancelled. Typeroll continues by itself.' } };
    }
    // Before the point of no return, apps whose records only a deployment hook can move wait
    // for one (lib/site-transfer/hook-requirement.ts); past it, the transfer goes on as before.
    if (!run.execution.committed_at) {
      const installations = await getStore().listDocs<ExtensionInstallation>(paths.extensionInstallations(run.ids.fromOrg, run.ids.fromSite));
      const required = siteTransferHookRequirement(installations);
      if (required) throw new SiteTransferError(`${required.message} Cancel the transfer, or continue it once the hook is enabled.`, 409, required.code, { ...required.details, retryable: false });
    }
    while (run.execution.step !== 'done') {
      if (run.execution.step === 'rollback') throw new SiteTransferError('The transfer was being rolled back without a cancellation on record. Contact support with the transfer id.', 409, 'site_transfer_rollback_unexpected');
      const step = run.execution.step;
      assertGuarantees(run);
      if (FROZEN_STEPS.has(step)) await assertFrozen(run);
      const finished = await STEPS[step](run);
      if (!finished && step === 'move_domain') { await save(run, {}, true); return domainWaiting(await readTransfer(transferId), options.viewerOrg ?? null); }
      if (finished) await finishStep(run, step);
      if ((run.execution.step as SiteTransferExecution['step']) === 'done') break;
      if (!finished || exhausted(run)) {
        await save(run, {}, true);
        const fresh = await readTransfer(transferId);
        return {
          status: 202,
          body: {
            status: 'executing', step: run.execution.step, transfer: transferView(fresh, options.viewerOrg ?? null),
            message: 'The transfer is under way. Typeroll continues it by itself; continuing it here only runs the next part sooner. The site stays frozen until it has finished, and form posts are kept and delivered afterwards.',
          },
        };
      }
    }
    await complete(run);
    const done = await readTransfer(transferId);
    return {
      status: 200,
      body: {
        status: 'completed', transfer: transferView(done, options.viewerOrg ?? null),
        message: `The site now belongs to ${transfer.target_org_name} as "${run.ids.toSite}". ${run.execution.notes.join(' ')}`.trim(),
      },
    };
  } catch (caught) {
    // An access provider that cannot answer stops the step like any refusal; the next run asks again.
    const error = caught instanceof AccessProviderFailure ? accessProviderRefusal(caught) : caught;
    if (error instanceof LeaseLost) {
      return { status: 409, body: { error: 'Another run of this transfer took over. Try again in a minute.', code: 'site_transfer_running', details: { transfer_id: transferId, retryable: true } } };
    }
    if (error instanceof CancelRequested) {
      await save(run, {}, true).catch(ignoreError('execute/runSlice/save'));
      return { status: 202, body: { status: 'cancelling', transfer: transferView(await readTransfer(transferId), options.viewerOrg ?? null), message: 'The transfer is being cancelled. Typeroll continues by itself.' } };
    }
    if (error instanceof SiteTransferError) {
      run.execution.waiting = { code: error.code, message: error.message, at: new Date(run.now()).toISOString() };
      try { await save(run, {}, true); }
      catch (lost) { if (!(lost instanceof LeaseLost)) throw lost; }
      return { status: error.status, body: { error: error.message, code: error.code, details: { transfer_id: transferId, step: run.execution.step, retryable: true, ...error.details } } };
    }
    run.execution.waiting = { code: 'internal_error', message: 'The transfer stopped on an unexpected error. Continue it to retry from the same step.', at: new Date(run.now()).toISOString() };
    await save(run, {}, true).catch(ignoreError('execute/runSlice/save'));
    throw error;
  }
}
