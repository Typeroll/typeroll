// Verifying the target before anything is removed from the source.
//
// The `verify` step compares the source with the target, after every copy
// step and before `remove_source`:
//
//   documents  every source document the transfer moves has its target copy,
//              equal to the source after the transfer's own rewrites
//              (organization and site ids; media and font records pointed at
//              the target's bucket; site members who belong to the target
//              Organization dropped, their invites revoked), counted per
//              collection;
//   site       the target's site document exists, frozen by this transfer,
//              with the same name and media prefix;
//   media      every file under the site's private prefix in the source's
//              bucket is in the target's bucket with the same size (and the
//              same ETag when both are a single-part MD5), and every record
//              that needed a copy points at the target's bucket;
//   submissions  followed: all of them in the target; exported: the export
//              is complete with every submission, and the target has none;
//   members    every site member in the target, unless the target
//              Organization's own membership replaces it;
//   forwarding the forwarding hold is in place and a form token signed for
//              the source's identity reaches the target's form.
//
// The report is recorded on the transfer. A failed verification removes
// nothing: the transfer copies again from `copy_documents` on the next run
// and verifies again. `remove_source` compares every document once more
// before deleting it (compareDocument), so a write after the verification
// sends the transfer back to copying instead of losing it.

import { isDeepStrictEqual } from 'node:util';
import {
  paths, type Member, type Site, type SiteMember, type SiteTransferHold, type SiteTransferSubmissions, type SiteTransferVerification,
} from '@typeroll/shared';
import { getDocuments, getStore } from '../datastore';
import { HeadObjectCommand, S3ServiceError, type S3Client } from '../net/s3';
import { connectionPath, type Connection } from '../publishing/connections';
import { storageClient } from '../publishing/media-storage';
import { isFormsSigningConfigured, signFormToken, verifyFormToken } from '../forms-signing';
import { SiteTransferError } from './core';
import { collectionHandling } from './registry';
import { readSubmissionsExportHeader } from './submissions-export';
import { relativePath, rewriteDocument, targetPath, type TransferIds } from './transform';
import { resolveSiteForwarding } from './forwarding';

const PROBLEMS = 25;
const PAGE = 200;

export interface CompareContext {
  ids: TransferIds;
  submissions: SiteTransferSubmissions;
  /** The target Organization's members: a site member among them is dropped on purpose. */
  orgUsers: Set<string>;
  orgEmails: Set<string>;
}

export async function compareContext(ids: TransferIds, submissions: SiteTransferSubmissions): Promise<CompareContext> {
  const members = await getStore().listDocs<Member>(paths.members(ids.toOrg));
  return {
    ids, submissions,
    orgUsers: new Set(members.map(member => member.id)),
    orgEmails: new Set(members.map(member => (member.email ?? '').trim().toLowerCase()).filter(Boolean)),
  };
}

/** The fields the transfer changes on purpose after the copy, left out of the comparison. */
function normalize(top: string, doc: Record<string, unknown>): Record<string, unknown> {
  const { id: _id, ...rest } = doc;
  void _id;
  if ((top === 'media' || top === 'fonts') && rest.storage && typeof rest.storage === 'object') {
    const { account_id: _account, bucket: _bucket, generation: _generation, ...storage } = rest.storage as Record<string, unknown>;
    void _account; void _bucket; void _generation;
    rest.storage = storage;
  }
  if (top === 'site_member_invites') { delete rest.revoked_at; delete rest.revoked_by; }
  return rest;
}

export type DocumentComparison = 'matched' | 'absent_as_expected' | 'missing' | 'mismatched';

/** A source document against its target copy. */
export function compareDocument(ctx: CompareContext, relative: string, handling: 'move' | 'history', source: Record<string, unknown>, target: Record<string, unknown> | null): DocumentComparison {
  const top = relative.split('/')[0] ?? '';
  if (top === 'site_members' && relative.split('/').length === 2) {
    const member = source as Partial<SiteMember> & { id?: string };
    const userId = relative.split('/')[1]!;
    if (ctx.orgUsers.has(userId) || ctx.orgEmails.has(String(member.email ?? '').trim().toLowerCase())) return target ? 'mismatched' : 'absent_as_expected';
  }
  if (!target) return 'missing';
  return isDeepStrictEqual(normalize(top, rewriteDocument(source, ctx.ids, handling)), normalize(top, target)) ? 'matched' : 'mismatched';
}

/** Replaceable in tests: how the media check reads the two buckets. */
export const siteTransferVerifyRuntime = {
  client: (orgId: string, location: { account_id: string; bucket: string }): Promise<Pick<S3Client, 'listObjects' | 'send'>> =>
    storageClient(orgId, { provider: 'organization_r2', ...location }),
};

async function targetBucket(orgId: string): Promise<{ account_id: string; bucket: string } | null> {
  const connection = await getStore().getDoc<Connection>(connectionPath(orgId, 'cloudflare'));
  return connection?.cloudflare?.account_id && connection.cloudflare.bucket ? { account_id: connection.cloudflare.account_id, bucket: connection.cloudflare.bucket } : null;
}

export function newVerification(now: number, attempt: number, submissions: SiteTransferSubmissions): SiteTransferVerification {
  return {
    status: 'in_progress', attempt, started_at: new Date(now).toISOString(), finished_at: null, collections: {}, site_document: null,
    media: { checked: false, source_objects: 0, matched: 0, missing: 0, size_mismatch: 0, note: null },
    submissions: { choice: submissions, source: 0, target: 0, exported: null, ok: null },
    members: { source: 0, target: 0, via_organization: 0, ok: null },
    forwarding: { forms_checked: 0, ok: null, note: null },
    problems: [],
  };
}

function problem(report: SiteTransferVerification, entry: { kind: string; path?: string; message: string }): void {
  if (report.problems.length < PROBLEMS) report.problems.push(entry);
}

export interface VerifyInput {
  transferId: string;
  ids: TransferIds;
  submissions: SiteTransferSubmissions;
  /** The source's bucket the files were copied from, or null when none needed a copy. */
  sourceStorage: { account_id: string; bucket: string } | null;
  report: SiteTransferVerification;
  cursor: string | null;
  budget: number;
  now: number;
  /** Writes the forwarding hold (finalize keeps it); computed by the caller from the source site. */
  forwardingHold: () => Promise<SiteTransferHold>;
}

const etagOf = (value: unknown) => typeof value === 'string' ? value.replace(/"/g, '') : null;

async function documentsPhase(input: VerifyInput, after: string | null): Promise<{ done: boolean; cursor: string; operations: number }> {
  const store = getStore();
  const ctx = await compareContext(input.ids, input.submissions);
  const sitePath = paths.site(input.ids.fromOrg, input.ids.fromSite);
  let operations = 1;
  let cursor = after;
  for (;;) {
    const page = await store.listTree!(sitePath, { ...(cursor ? { after: cursor } : {}), limit: PAGE });
    operations++;
    const relevant = page.map(path => {
      const relative = relativePath(path, input.ids);
      return { path, relative, handling: collectionHandling(relative, input.submissions) };
    });
    const unknown = relevant.find(item => item.handling === 'unknown');
    if (unknown) throw new SiteTransferError(`The site holds documents this version of Typeroll does not know how to transfer (${unknown.relative.split('/')[0]}).`, 409, 'unknown_collection');
    const moved = relevant.filter(item => item.handling === 'move' || item.handling === 'history');
    const [sources, targets] = await Promise.all([
      getDocuments<Record<string, unknown>>(moved.map(item => item.path)),
      getDocuments<Record<string, unknown>>(moved.map(item => targetPath(item.path, input.ids))),
    ]);
    operations += 2;
    for (const [index, item] of moved.entries()) {
      const source = sources[index];
      if (!source) continue;
      const top = item.relative.split('/')[0]!;
      const counts = input.report.collections[top] ??= { source: 0, target: 0, matched: 0, mismatched: 0, missing: 0 };
      counts.source++;
      if (targets[index]) counts.target++;
      const result = compareDocument(ctx, item.relative, item.handling as 'move' | 'history', source, targets[index] ?? null);
      if (result === 'matched' || result === 'absent_as_expected') counts.matched++;
      if (result === 'absent_as_expected') input.report.members.via_organization++;
      if (result === 'missing') { counts.missing++; problem(input.report, { kind: 'document_missing', path: item.relative, message: `${item.relative} is not in the target.` }); }
      if (result === 'mismatched') { counts.mismatched++; problem(input.report, { kind: 'document_differs', path: item.relative, message: `${item.relative} differs between the source and the target.` }); }
    }
    if (page.length < PAGE) return { done: true, cursor: 'media:', operations };
    cursor = page[page.length - 1]!;
    if (operations >= input.budget) return { done: false, cursor: `docs:${cursor}`, operations };
  }
}

async function mediaPhase(input: VerifyInput, token: string): Promise<{ done: boolean; cursor: string; operations: number }> {
  const media = input.report.media;
  const source = input.sourceStorage;
  if (!source) {
    media.note = 'No file needed a copy: the site\'s files are in platform storage, which the target uses with the same keys.';
    return { done: true, cursor: 'checks:', operations: 1 };
  }
  const target = await targetBucket(input.ids.toOrg);
  if (!target) {
    problem(input.report, { kind: 'target_storage_missing', message: 'The target Organization\'s media storage is not connected, so its copies of the files cannot be checked.' });
    return { done: true, cursor: 'checks:', operations: 1 };
  }
  if (target.account_id === source.account_id && target.bucket === source.bucket) {
    media.note = 'The source and the target use the same bucket; the files were not copied and stay where they are.';
    return { done: true, cursor: 'checks:', operations: 1 };
  }
  const site = await getStore().getDoc<Site>(paths.site(input.ids.toOrg, input.ids.toSite));
  if (!site?.media_id) { problem(input.report, { kind: 'media_prefix_missing', message: 'The target site has no media prefix to check.' }); return { done: true, cursor: 'checks:', operations: 1 }; }
  media.checked = true;
  const [from, to] = await Promise.all([siteTransferVerifyRuntime.client(input.ids.fromOrg, source), siteTransferVerifyRuntime.client(input.ids.toOrg, target)]);
  const page = await from.listObjects(source.bucket, `private/media/${site.media_id}/`, { continuationToken: token || null, maxKeys: Math.max(1, Math.min(100, input.budget)) });
  let operations = 1;
  for (const object of page.objects) {
    media.source_objects++;
    let head: { ContentLength?: number; ETag?: string } | null = null;
    try { head = await to.send(new HeadObjectCommand({ Bucket: target.bucket, Key: object.key })) as { ContentLength?: number; ETag?: string }; }
    catch (error) { if (!(error instanceof S3ServiceError && error.$metadata.httpStatusCode === 404)) throw error; }
    operations++;
    if (!head) { media.missing++; problem(input.report, { kind: 'media_missing', path: object.key, message: `${object.key} is not in the target's bucket.` }); continue; }
    if (head.ContentLength !== undefined && head.ContentLength !== object.size) {
      media.size_mismatch++;
      problem(input.report, { kind: 'media_size', path: object.key, message: `${object.key} has ${head.ContentLength} bytes in the target and ${object.size} in the source.` });
      continue;
    }
    const targetTag = etagOf(head.ETag);
    if (targetTag && !targetTag.includes('-')) {
      const sourceHead = await from.send(new HeadObjectCommand({ Bucket: source.bucket, Key: object.key })) as { ETag?: string };
      operations++;
      const sourceTag = etagOf(sourceHead.ETag);
      if (sourceTag && !sourceTag.includes('-') && sourceTag !== targetTag) {
        media.size_mismatch++;
        problem(input.report, { kind: 'media_content', path: object.key, message: `${object.key} has other content in the target than in the source.` });
        continue;
      }
    }
    media.matched++;
  }
  return page.next ? { done: false, cursor: `media:${page.next}`, operations } : { done: true, cursor: 'checks:', operations };
}

async function checksPhase(input: VerifyInput): Promise<number> {
  const store = getStore();
  const { ids, report } = input;
  const [source, target] = await Promise.all([store.getDoc<Site>(paths.site(ids.fromOrg, ids.fromSite)), store.getDoc<Site>(paths.site(ids.toOrg, ids.toSite))]);
  report.site_document = !target ? 'missing'
    : target.transfer?.id === input.transferId && target.name === source?.name && target.media_id === source?.media_id ? 'matched' : 'mismatched';
  if (report.site_document !== 'matched') problem(report, { kind: 'site_document', message: report.site_document === 'missing' ? 'The target has no site document.' : 'The target\'s site document differs from the source (name, media prefix or transfer).' });

  // Records whose files were copied point at the target's bucket.
  if (input.sourceStorage && report.media.checked) {
    const targetStorage = await targetBucket(ids.toOrg);
    for (const collection of [paths.media(ids.toOrg, ids.toSite), paths.fonts(ids.toOrg, ids.toSite)]) {
      for (const record of await store.listDocs<{ storage?: { provider?: string; account_id?: string; bucket?: string } }>(collection)) {
        if (record.storage?.provider === 'organization_r2' && (record.storage.bucket !== targetStorage?.bucket || record.storage.account_id !== targetStorage?.account_id)) {
          problem(report, { kind: 'media_record', path: `${collection.split('/').pop()}/${record.id}`, message: `The record ${record.id} still points at ${record.storage.bucket}, not at the target's bucket.` });
          report.media.missing++;
        }
      }
    }
  }

  // Submissions, as the sender chose.
  const [sourceSubmissions, targetSubmissions] = await Promise.all([
    store.listDocs(paths.submissions(ids.fromOrg, ids.fromSite)),
    store.listDocs(paths.submissions(ids.toOrg, ids.toSite)),
  ]);
  report.submissions.source = sourceSubmissions.length;
  report.submissions.target = targetSubmissions.length;
  if (input.submissions === 'follow') {
    const counts = report.collections.submissions;
    report.submissions.ok = (counts?.matched ?? 0) === sourceSubmissions.length;
  } else {
    const header = await readSubmissionsExportHeader(ids.fromOrg, input.transferId);
    report.submissions.exported = header?.submissions ?? null;
    report.submissions.ok = Boolean(header?.complete) && header!.submissions === sourceSubmissions.length && targetSubmissions.length === 0;
  }
  if (!report.submissions.ok) problem(report, { kind: 'submissions', message: input.submissions === 'follow'
    ? `${report.submissions.source} submissions in the source, ${report.collections.submissions?.matched ?? 0} matching in the target.`
    : `The export holds ${report.submissions.exported ?? 'no'} submissions of ${report.submissions.source}, and the target has ${report.submissions.target}.` });

  // Site members.
  const [sourceMembers, targetMembers] = await Promise.all([
    store.listDocs(paths.siteMembers(ids.fromOrg, ids.fromSite)),
    store.listDocs(paths.siteMembers(ids.toOrg, ids.toSite)),
  ]);
  report.members.source = sourceMembers.length;
  report.members.target = targetMembers.length;
  report.members.ok = targetMembers.length === sourceMembers.length - report.members.via_organization && (report.collections.site_members?.mismatched ?? 0) === 0 && (report.collections.site_members?.missing ?? 0) === 0;
  if (!report.members.ok) problem(report, { kind: 'members', message: `${sourceMembers.length} site members in the source, ${targetMembers.length} in the target (${report.members.via_organization} keep access through the target Organization).` });

  // Forwarding for pages the source still serves.
  const hold = await input.forwardingHold();
  const forwarded = await resolveSiteForwarding(ids.fromOrg, ids.fromSite, input.now);
  const reaches = forwarded?.orgId === ids.toOrg && forwarded.siteId === ids.toSite && hold.kind === 'forwarding';
  const forms = (await store.listDocs(paths.forms(ids.toOrg, ids.toSite), { limit: 3 })).map(form => form.id);
  if (!reaches) {
    report.forwarding.ok = false;
    problem(report, { kind: 'forwarding', message: 'The forwarding of the source\'s published tokens does not reach the target site.' });
  } else if (!forms.length) {
    report.forwarding.ok = true;
    report.forwarding.note = 'The site has no forms; analytics and app tokens are forwarded by the same hold.';
  } else if (!isFormsSigningConfigured()) {
    report.forwarding.ok = true;
    report.forwarding.note = 'Form signing is not configured on this installation, so no form token exists to forward.';
  } else {
    let ok = true;
    for (const formId of forms) {
      const parts = verifyFormToken(signFormToken(ids.fromOrg, ids.fromSite, formId));
      const resolved = parts ? await resolveSiteForwarding(parts.orgId, parts.siteId, input.now) : null;
      const form = resolved ? await store.getDoc(`${paths.forms(resolved.orgId, resolved.siteId)}/${parts!.formId}`) : null;
      report.forwarding.forms_checked++;
      if (!form) { ok = false; problem(report, { kind: 'forwarding', path: `forms/${formId}`, message: `A form token of the source for ${formId} does not reach the target's form.` }); }
    }
    report.forwarding.ok = ok;
  }

  const collectionsOk = Object.values(report.collections).every(counts => counts.matched === counts.source && counts.missing === 0 && counts.mismatched === 0);
  const mediaOk = report.media.missing === 0 && report.media.size_mismatch === 0 && !report.problems.some(item => item.kind === 'target_storage_missing' || item.kind === 'media_prefix_missing');
  const passed = collectionsOk && report.site_document === 'matched' && mediaOk && report.submissions.ok === true && report.members.ok === true && report.forwarding.ok === true;
  report.status = passed ? 'passed' : 'failed';
  report.finished_at = new Date(input.now).toISOString();
  return 12;
}

/** One bounded slice of the verification; the report accumulates in `input.report`. */
export async function verifySlice(input: VerifyInput): Promise<{ done: boolean; cursor: string | null; operations: number }> {
  const cursor = input.cursor ?? 'docs:';
  if (cursor.startsWith('docs:')) return documentsPhase(input, cursor.slice(5) || null);
  if (cursor.startsWith('media:')) return mediaPhase(input, cursor.slice(6));
  if (cursor.startsWith('checks:')) return { done: true, cursor: null, operations: await checksPhase(input) };
  throw new SiteTransferError('The verification position is not one Typeroll wrote.', 409, 'verification_cursor_invalid');
}

