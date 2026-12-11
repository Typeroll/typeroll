// Executing an accepted site transfer: bounded, resumable, idempotent steps.
//
// One call does a bounded amount of work (a store-operation budget and a time
// budget, for Workers' request limits), records where it stopped on the
// transfer and answers 202; repeating the call continues there. A lease on the
// transfer keeps two runs from working at once. Every step can run again
// without harm: copies overwrite with the same data, deletions of what is gone
// do nothing, and the steps check what they find.
//
//   freeze           mark the source site: writes, publishing and public form
//                    posts wait (site-transfer marker on the site document);
//   drain            wait while a publication is queued, running or waiting
//                    (any job holding a publication target counts as busy);
//   backup           a complete backup of the frozen site (backup.ts), read
//                    back and verified; nothing after it runs without one;
//   export_submissions  `export_then_delete`: export the submissions for the
//                    source before anything is removed;
//   revoke_access    revoke site API keys and shares, drop the source's member
//                    indexes, upload links and media job records;
//   copy_documents   copy every document beneath the site to the target path
//                    (same store object: the target's ownership row names the
//                    source's uid), rewriting organization and site ids;
//   copy_media       copy files in the source's own R2 storage to the target's
//                    and point the target's records at them;
//   write_site       write the target's site document, still frozen;
//   write_indexes    member indexes, mail routes and unsubscribe links for the target;
//   verify           compare the target with the source (verify.ts): every
//                    document, the media files in the target's storage,
//                    submissions, members, forwarding. A failure stops here,
//                    with nothing removed, and the next run copies again;
//                    a pass records what to remove from the source (upkeep.ts);
//   remove_source    only after a passed verification: compare every source
//                    document with its target once more, then delete the
//                    source's documents. A document that changed after the
//                    verification stops the removal and sends the transfer
//                    back to copy and verify again;
//   finalize         delete the source site document; the forwarding hold for
//                    tokens in pages the source still serves is in place;
//   hooks            deployment hooks (hooks.ts), e.g. Cloud app bindings;
//   unfreeze         lift the freeze, send pending invites again, complete.
//
// After completion the upkeep (upkeep.ts) removes the rest from the source:
// files right away, serving resources once the target serves the site.

import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  SITE_TRANSFER_STEPS, paths, siteMemberIndexKey, siteTransferPaths,
  type DeployJob, type ExtensionInstallation, type Member, type Site, type SiteApiKey, type SiteMember, type SiteMemberInvite, type SiteShare,
  type SiteTransferBackup, type SiteTransferCleanup, type SiteTransferExecution, type SiteTransferHold, type SiteTransferStep, type SiteTransferVerification,
} from '@typeroll/shared';
import { getDocuments, getStore } from '../datastore';
import { revokeApiKey } from '../api-keys';
import { revokeShare } from '../shares';
import { findActiveDeploy } from '../deploy/in-flight';
import { forgetSiteMembers, resendSiteInvite, siteInviteState, type SiteMemberActor } from '../site-members';
import { ownerPath } from '../store/sharded-store';
import { buildTasksPath } from '../builds/queue';
import { generatedCloudflareNames } from '../publishing/cloudflare-account-claims';
import { getHostingGroup } from '../publishing/hosting-groups';
import { SiteTransferError, readTransfer, recordTransferAudit, transferView, type StoredTransfer } from './core';
import { collectionHandling } from './registry';
import { relativePath, rewriteDocument, targetPath, targetSiteDocument, type TransferIds } from './transform';
import { copySiteMedia } from './media';
import { exportSubmissionsSlice, readSubmissionsExportHeader } from './submissions-export';
import { runSiteTransferHooks } from './hooks';
import { chunkedDestination } from '../packages/package-storage';
import { backupSlice, deleteBackupParts, newBackupSummary } from './backup';
import { compareContext, compareDocument, newVerification, verifySlice, type CompareContext } from './verify';
import { planSourceCleanup, runSiteTransferUpkeep } from './upkeep';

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
  /** The backup, verification and cleanup records, written with the progress. */
  state: { backup: SiteTransferBackup | null; verification: SiteTransferVerification | null; cleanup: SiteTransferCleanup | null };
}

const exhausted = (run: Run) => run.ops >= run.budget || run.now() >= run.deadline;

/** Why the site cannot be frozen and moved right now; null when nothing publishes. */
export async function publishingBusy(orgId: string, siteId: string): Promise<{ code: string; message: string; details?: Record<string, unknown> } | null> {
  const store = getStore();
  const [deploys, targets, slots, tasks] = await Promise.all([
    store.listDocs<DeployJob>(paths.deploys(orgId, siteId)),
    store.listDocs<{ job_id?: string | null }>(`${paths.site(orgId, siteId)}/publishing_targets`),
    store.listDocs<{ job_id?: string | null }>(`${paths.site(orgId, siteId)}/publishing_build_slots`),
    store.listDocs<{ status?: string; identity?: { site_id?: string } }>(buildTasksPath(orgId)).catch(() => []),
  ]);
  const active = findActiveDeploy(deploys);
  if (active) return { code: 'publication_in_progress', message: 'A publication of this site is still running. The transfer continues once it has finished.', details: { job_id: active.id } };
  // A runner keeps the job on its target while it waits (lease 0): any job id is busy.
  const held = [...targets, ...slots].find(target => typeof target.job_id === 'string' && target.job_id);
  if (held) return { code: 'publication_in_progress', message: 'A publication of this site holds its publishing target (it may be waiting, for example for a domain cutover approval). Finish or cancel it; the transfer continues after that.', details: { job_id: held.job_id } };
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

/** Send the transfer back to copy again (and so to verify again); the source is untouched. */
function backToCopy(run: Run): void {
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
  const marker = { id: run.transfer.id, status: 'executing' as const, started_at: new Date(run.now()).toISOString() };
  const won = await store.compareAndUpdateDoc<Site>(sitePath, current => !current.transfer && current.lifecycle?.status !== 'archived' && !current.lifecycle?.deletion, { transfer: marker });
  if (!won) throw new SiteTransferError('The site changed (archived, deleted or frozen) while the transfer started. Nothing was moved.', 409, 'site_changed');
  run.ops += 2;
  return true;
}

async function drain(run: Run): Promise<boolean> {
  run.ops += 4;
  const busy = await publishingBusy(run.ids.fromOrg, run.ids.fromSite);
  if (busy) throw new SiteTransferError(busy.message, 409, busy.code, { ...busy.details, retryable: true });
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
      transferId: run.transfer.id, orgId: fromOrg, site, backup: summary,
      cursor: run.execution.cursor ?? null, budget: Math.max(1, run.budget - run.ops), now: run.now(),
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

async function revokeAccess(run: Run): Promise<boolean> {
  const store = getStore();
  const { fromOrg, fromSite } = run.ids;
  const [keys, shares] = await Promise.all([
    store.listDocs<SiteApiKey>(paths.apiKeys(fromOrg, fromSite)),
    store.listDocs<SiteShare>(paths.shares(fromOrg, fromSite)),
  ]);
  for (const key of keys.filter(key => !key.revoked_at)) { await revokeApiKey(fromOrg, fromSite, key.id); run.ops += 3; }
  for (const share of shares) {
    if (!share.revoked_at) await revokeShare(fromOrg, fromSite, share.id);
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
    for (const [index, item] of moved.entries()) {
      const doc = docs[index];
      if (!doc) continue;
      await store.setDoc(targetPath(item.path, run.ids), rewriteDocument(doc, run.ids, item.handling as 'move' | 'history'));
      run.ops++;
      run.execution.counts.copied++;
    }
    if (page.length < limit) { run.execution.cursor = null; return true; }
    run.execution.cursor = page[page.length - 1]!;
    if (exhausted(run)) return false;
    await save(run);
  }
}

async function copyMedia(run: Run): Promise<boolean> {
  const site = await getStore().getDoc<Site>(paths.site(run.ids.fromOrg, run.ids.fromSite));
  const source = run.transfer.source_storage ?? null;
  for (;;) {
    const result = await copySiteMedia({
      fromOrg: run.ids.fromOrg, toOrg: run.ids.toOrg, toSite: run.ids.toSite, mediaId: site?.media_id ?? null,
      source, state: { cursor: run.execution.cursor ?? null }, budget: Math.max(1, run.budget - run.ops),
    });
    run.ops += Math.max(1, result.operations);
    run.execution.counts.media_objects += result.objects;
    run.execution.counts.media_records += result.records;
    run.execution.cursor = result.cursor;
    if (result.done) return true;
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
    transferId: run.transfer.id, hostingGroupId: run.transfer.target_hosting_group_id ?? null, dropSlug, now: new Date(run.now()).toISOString(),
  });
  await store.setDoc(paths.site(run.ids.toOrg, run.ids.toSite), site);
  for (const note of notes) if (!run.execution.notes.includes(note)) run.execution.notes.push(note);
  run.ops += 4;
  return true;
}

async function writeIndexes(run: Run): Promise<boolean> {
  const store = getStore();
  const { toOrg, toSite, fromOrg, fromSite } = run.ids;
  const [members, invites, orgMembers] = await Promise.all([
    store.listDocs<SiteMember>(paths.siteMembers(toOrg, toSite)),
    store.listDocs<SiteMemberInvite>(paths.siteMemberInvites(toOrg, toSite)),
    store.listDocs<Member>(paths.members(toOrg)),
  ]);
  const orgUsers = new Set(orgMembers.map(member => member.id));
  const orgEmails = new Set(orgMembers.map(member => (member.email ?? '').trim().toLowerCase()).filter(Boolean));
  for (const member of members) {
    // A member of the owning Organization is never also a site member there.
    if (orgUsers.has(member.id) || orgEmails.has(member.email.trim().toLowerCase())) {
      await store.deleteDoc(paths.siteMember(toOrg, toSite, member.id));
      const note = `${member.email} is a member of the target Organization and keeps access through that role instead of a site membership.`;
      if (!run.execution.notes.includes(note)) run.execution.notes.push(note);
      run.ops++;
      continue;
    }
    await store.setDoc(paths.userSiteMembershipsRoot(member.id), { schema_version: 1 });
    await store.setDoc(paths.userSiteMembership(member.id, toOrg, toSite), { owner_org_id: toOrg, site_id: toSite });
    await store.setDoc(paths.orgSiteMemberIndexEntry(toOrg, toSite, member.id), { kind: 'member', site_id: toSite, user_id: member.id, email: member.email, role: member.role });
    run.ops += 3;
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
  // Late provider events and unsubscribe links already sent reach the site where it is now.
  for (const collection of ['mail_delivery_routes', 'mail_queue_unsubscribe']) {
    const routes = await store.listDocs<{ orgId?: string; siteId?: string }>(collection, { filters: [{ field: 'orgId', op: '==', value: fromOrg }] });
    for (const route of routes.filter(route => route.siteId === fromSite)) { await store.updateDoc(`${collection}/${route.id}`, { orgId: toOrg, siteId: toSite }); run.ops++; }
    run.ops++;
  }
  return true;
}

/**
 * Stop when a source document no longer matches what was verified: it changed
 * after the verification (a late background write). Nothing of it is deleted;
 * the transfer goes back to copy and verify again.
 */
async function assertUnchanged(run: Run, ctx: CompareContext, page: string[]): Promise<void> {
  const moved = page.map(path => ({ path, handling: handlingOf(run, path) })).filter(item => item.handling !== 'source');
  if (!moved.length) return;
  const [sources, targets] = await Promise.all([
    getDocuments<Record<string, unknown>>(moved.map(item => item.path)),
    getDocuments<Record<string, unknown>>(moved.map(item => targetPath(item.path, run.ids))),
  ]);
  run.ops += 2;
  const changed = moved.filter((item, index) => {
    const source = sources[index];
    if (!source) return false;
    const result = compareDocument(ctx, relativePath(item.path, run.ids), item.handling as 'move' | 'history', source, targets[index] ?? null);
    return result === 'missing' || result === 'mismatched';
  }).map(item => relativePath(item.path, run.ids));
  if (!changed.length) return;
  const report = run.state.verification!;
  report.status = 'failed';
  for (const path of changed.slice(0, 5)) if (report.problems.length < 25) report.problems.push({ kind: 'source_changed', path, message: `${path} changed in the source after the target was verified.` });
  backToCopy(run);
  await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: run.transfer.id, event: 'verification_failed', detail: `Changed after verification: ${changed.slice(0, 5).join(', ')}.` }, run.now());
  throw new SiteTransferError(`${changed.length} document${changed.length === 1 ? '' : 's'} of the source changed after the target was verified (${changed.slice(0, 3).join(', ')}). Nothing more was removed. Continue the transfer to copy and verify again.`, 409, 'source_changed_after_verification', { retryable: true, documents: changed.slice(0, 25) });
}

async function verify(run: Run): Promise<boolean> {
  const store = getStore();
  if (run.state.verification?.status === 'passed' && run.state.cleanup) return true;
  const source = await store.getDoc<Site>(paths.site(run.ids.fromOrg, run.ids.fromSite));
  if (!source) throw new SiteTransferError('The source site document is missing, so the target cannot be verified against it.', 409, 'site_not_found');
  const current = run.state.verification;
  if (!current || current.status !== 'in_progress') {
    await resetState(run, 'verification', newVerification(run.now(), (current?.attempt ?? 0) + 1, run.transfer.submissions));
    run.execution.cursor = null;
  }
  const report = run.state.verification!;
  for (;;) {
    if (report.status === 'in_progress') {
      const slice = await verifySlice({
        transferId: run.transfer.id, ids: run.ids, submissions: run.transfer.submissions, sourceStorage: run.transfer.source_storage ?? null,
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
    const plan = await planSourceCleanup(run.transfer, run.ids, { ...source, id: run.ids.fromSite }, run.now());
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
  // First compare everything once more, so a change is found before anything is deleted.
  let cursor = run.execution.cursor ?? 'check:';
  while (cursor.startsWith('check:')) {
    const limit = Math.max(1, Math.min(PAGE, Math.floor((run.budget - run.ops) / 2)));
    const page = await sourcePage(run, cursor.slice(6) || null, limit);
    run.ops++;
    await assertUnchanged(run, ctx, page);
    cursor = page.length < limit ? 'delete:' : `check:${page[page.length - 1]}`;
    run.execution.cursor = cursor;
    if (cursor !== 'delete:') {
      if (exhausted(run)) return false;
      await save(run);
    }
  }
  for (;;) {
    const limit = Math.max(1, Math.min(PAGE, Math.floor((run.budget - run.ops) / 3)));
    const page = await sourcePage(run, null, limit);
    run.ops++;
    if (!page.length) return true;
    await assertUnchanged(run, ctx, page);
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
  const group = await getHostingGroup(orgId, site.hosting_group_id ?? 'default').catch(() => null);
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
  const hold: SiteTransferHold = {
    kind: 'forwarding', transfer_id: run.transfer.id, org_id: fromOrg, site_id: fromSite, created_at: now,
    to_org_id: toOrg, to_site_id: toSite, previous_hosts: source ? await previousHosts(fromOrg, source) : [], completed_at: now, retire_after: null,
  };
  await store.setDoc(holdPath, hold as unknown as Record<string, unknown>);
  run.ops += 2;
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
  run.ops += 6;
  return true;
}

async function hooks(run: Run): Promise<boolean> {
  const installations = await getStore().listDocs<ExtensionInstallation>(paths.extensionInstallations(run.ids.toOrg, run.ids.toSite));
  try {
    await runSiteTransferHooks({
      transfer_id: run.transfer.id, from: { org_id: run.ids.fromOrg, site_id: run.ids.fromSite }, to: { org_id: run.ids.toOrg, site_id: run.ids.toSite },
      uid: run.execution.uid ?? null, installations: installations.map(app => ({ id: app.id, extension_id: app.extension_id, developer_org_id: app.developer_org_id })),
      completed_steps: [...run.execution.done],
    });
  } catch (error) {
    throw new SiteTransferError(`A deployment step after the move failed (${error instanceof Error ? error.message : 'unknown error'}). The site's content is in the target; continue the transfer to retry.`, 503, 'site_transfer_hook_failed', { retryable: true });
  }
  run.ops += 2;
  return true;
}

async function unfreeze(run: Run): Promise<boolean> {
  const store = getStore();
  const sitePath = paths.site(run.ids.toOrg, run.ids.toSite);
  const site = await store.getDoc<Site>(sitePath);
  if (site?.transfer?.id === run.transfer.id) await store.updateDoc(sitePath, { transfer: null });
  // Pending invites: the same people, roles and expiry, with links under the target.
  const invites = await store.listDocs<SiteMemberInvite>(paths.siteMemberInvites(run.ids.toOrg, run.ids.toSite));
  const active = invites.filter(invite => siteInviteState(invite, run.now()) === 'active');
  if (active.length && run.inviteActor) {
    let sent = 0;
    for (const invite of active) {
      try { await resendSiteInvite({ ref: { orgId: run.ids.toOrg, siteId: run.ids.toSite }, actor: run.inviteActor, via: run.inviteActor.kind === 'platform_admin' ? 'operator' : 'portal', inviteId: invite.id }); sent++; }
      catch { /* noted below */ }
    }
    run.execution.notes.push(sent === active.length
      ? `${active.length} pending invite${active.length === 1 ? ' was' : 's were'} sent again with links of the target Organization.`
      : `${sent} of ${active.length} pending invites were sent again. Send the others from the site's people settings.`);
  } else if (active.length) {
    run.execution.notes.push(`${active.length} pending invite${active.length === 1 ? '' : 's'} must be sent again from the site's people settings; links sent under the source no longer work.`);
  }
  run.ops += 2 + active.length;
  return true;
}

const STEPS: Record<SiteTransferStep, (run: Run) => Promise<boolean>> = {
  freeze, drain, backup, export_submissions: exportSubmissions, revoke_access: revokeAccess, copy_documents: copyDocuments, copy_media: copyMedia,
  write_site: writeSite, write_indexes: writeIndexes, verify, remove_source: removeSource, finalize, hooks, unfreeze,
};

/**
 * What every step after the backup, and after the verification, requires.
 * A step never runs past a missing guarantee: it goes back to where the
 * guarantee is made (the source is untouched until remove_source).
 */
function assertGuarantees(run: Run): void {
  const step = run.execution.step as SiteTransferStep;
  if (indexOfStep(step) > indexOfStep('backup') && run.state.backup?.status !== 'verified') {
    if (indexOfStep(step) > indexOfStep('remove_source')) throw new SiteTransferError('The transfer has no verified backup.', 409, 'site_transfer_backup_missing');
    run.execution.step = 'backup';
    run.execution.done = run.execution.done.filter(done => indexOfStep(done) < indexOfStep('backup'));
    run.execution.cursor = null;
    throw new SiteTransferError('The transfer has no verified backup, so it continues with the backup.', 409, 'site_transfer_backup_missing', { retryable: true });
  }
  if (indexOfStep(step) > indexOfStep('verify') && run.state.verification?.status !== 'passed') {
    if (indexOfStep(step) > indexOfStep('remove_source')) throw new SiteTransferError('The transfer has no passed verification.', 409, 'site_transfer_not_verified');
    backToCopy(run);
    throw new SiteTransferError('The target has not passed verification, so nothing is removed from the source. Continue the transfer to copy and verify.', 409, 'site_transfer_not_verified', { retryable: true });
  }
}

async function complete(run: Run): Promise<void> {
  const store = getStore();
  const now = new Date(run.now()).toISOString();
  run.execution.step = 'done';
  await save(run, { status: 'completed', completed_at: now }, true);
  const active = await store.getDoc<{ transfer_id?: string }>(siteTransferPaths.active(run.ids.fromOrg, run.ids.fromSite));
  if (active?.transfer_id === run.transfer.id) await store.deleteDoc(siteTransferPaths.active(run.ids.fromOrg, run.ids.fromSite));
  await recordTransferAudit([run.ids.fromOrg, run.ids.toOrg], { transfer_id: run.transfer.id, event: 'completed', detail: run.execution.notes.join(' ') || null }, run.now());
  // What can go from the source right away goes now; the rest is scheduled.
  await runSiteTransferUpkeep(run.transfer.id, { now: run.now() }).catch(error => console.error(`[site-transfer] the first upkeep of ${run.transfer.id} failed:`, error));
}

/**
 * Run the next bounded slice of an executing transfer. Authorization is the
 * caller's (a party of the transfer, or the operator).
 */
export async function runSiteTransfer(transferId: string, options: RunOptions = {}): Promise<SiteTransferOutcome> {
  const now = options.now ?? Date.now;
  const store = getStore();
  const transferPath = siteTransferPaths.transfer(transferId);
  const lease = randomUUID();
  const stored = await readTransfer(transferId);
  if (stored.status === 'completed') return { status: 200, body: { status: 'completed', transfer: transferView(stored, options.viewerOrg ?? null), message: 'The transfer has finished.' } };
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
    state: { backup: transfer.backup ?? null, verification: transfer.verification ?? null, cleanup: transfer.cleanup ?? null },
  };
  try {
    while (run.execution.step !== 'done') {
      const step = run.execution.step;
      assertGuarantees(run);
      const finished = await STEPS[step](run);
      if (finished) await finishStep(run, step);
      if ((run.execution.step as SiteTransferExecution['step']) === 'done') break;
      if (!finished || exhausted(run)) {
        await save(run, {}, true);
        const fresh = await readTransfer(transferId);
        return {
          status: 202,
          body: {
            status: 'executing', step: run.execution.step, transfer: transferView(fresh, options.viewerOrg ?? null),
            message: 'The transfer is under way and not finished. Send the same request again to continue; the site stays frozen until it has finished.',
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
  } catch (error) {
    if (error instanceof LeaseLost) {
      return { status: 409, body: { error: 'Another run of this transfer took over. Try again in a minute.', code: 'site_transfer_running', details: { transfer_id: transferId, retryable: true } } };
    }
    if (error instanceof SiteTransferError) {
      run.execution.waiting = { code: error.code, message: error.message, at: new Date(run.now()).toISOString() };
      try { await save(run, {}, true); }
      catch (lost) { if (!(lost instanceof LeaseLost)) throw lost; }
      return { status: error.status, body: { error: error.message, code: error.code, details: { transfer_id: transferId, step: run.execution.step, retryable: true, ...error.details } } };
    }
    run.execution.waiting = { code: 'internal_error', message: 'The transfer stopped on an unexpected error. Continue it to retry from the same step.', at: new Date(run.now()).toISOString() };
    await save(run, {}, true).catch(() => {});
    throw error;
  }
}
