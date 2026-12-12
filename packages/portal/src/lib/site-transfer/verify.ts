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
//   media      per record: every media and font record of the target whose
//              files are in an Organization bucket points at the target's
//              bucket, and every file it names (original, variants, font
//              files) is there with a size; a copied file's sha256, taken
//              while it was sent, equals the backup's sha256 of the same file.
//              Then every file storage lists under the site's prefix in each
//              source bucket has its copy. A file a record names that the
//              source did not have either (the backup recorded it) is noted,
//              not failed. A file found missing or different loses its copy
//              record, so the next copy sends it again;
//   submissions  followed: all of them in the target; exported: the export
//              is complete with every submission, and the target has none;
//   members    every site member in the target, unless the target
//              Organization's own membership replaces it;
//   forwarding the forwarding hold is in place and a form token signed for
//              the source's identity reaches the target's form.
//
// The report is recorded on the transfer. A failed verification removes
// nothing: the transfer copies again from `copy_documents` on the next run
// and verifies again. Once removal has begun, a source document that changed
// after the verification is copied to the (still frozen) target again and
// compared once more (`reconciledTarget`) instead of going back to copying:
// the source is then partly removed and can no longer be verified as a whole.

import { isDeepStrictEqual } from 'node:util';
import {
  paths, type Member, type Site, type SiteMember, type SiteTransferHold, type SiteTransferSubmissions, type SiteTransferVerification,
} from '@typeroll/shared';
import { getDocuments, getStore } from '../datastore';
import { HeadObjectCommand, S3ServiceError, type S3Client } from '../net/s3';
import { connectionPath, type Connection } from '../publishing/connections';
import { storageClient } from '../publishing/media-storage';
import { backupPartOf } from './backup';
import { forgetCopiedObject, readCopiedObject } from './media';
import { privatePrefix, recordObjects, sameLocation, type BucketLocation } from './media-sources';
import { isFormsSigningConfigured, signFormToken, verifyFormToken } from '../forms-signing';
import { SiteTransferError } from './core';
import { collectionHandling } from './registry';
import { checkSubmissionsExport } from './submissions-export';
import { relativePath, rewriteDocument, targetPath, type TransferIds } from './transform';
import { resolveSiteForwarding } from './forwarding';

const PROBLEMS = 25;
const PAGE = 200;
const RECORD_PAGE = 50;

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

/**
 * The target copy a changed source document needs: the source after the
 * transfer's rewrites, keeping what the transfer changed on purpose in the
 * target (the bucket of a media or font record whose files were copied, an
 * invite the transfer revoked). Null when the document must not be in the
 * target (a site member who belongs to the target Organization).
 */
export function reconciledTarget(ctx: CompareContext, relative: string, handling: 'move' | 'history', source: Record<string, unknown>, previous: Record<string, unknown> | null, target: { account_id: string; bucket: string; revision?: string } | null, sources: BucketLocation[]): Record<string, unknown> | null {
  const top = relative.split('/')[0] ?? '';
  if (top === 'site_members' && relative.split('/').length === 2) {
    const member = source as Partial<SiteMember>;
    if (ctx.orgUsers.has(relative.split('/')[1]!) || ctx.orgEmails.has(String(member.email ?? '').trim().toLowerCase())) return null;
  }
  const next = rewriteDocument(source, ctx.ids, handling);
  if ((top === 'media' || top === 'fonts') && next.storage && typeof next.storage === 'object') {
    const storage = next.storage as Record<string, unknown>;
    if (storage.provider === 'organization_r2' && target && sources.some(location => sameLocation(location, storage as BucketLocation))) {
      next.storage = { ...storage, account_id: target.account_id, bucket: target.bucket, ...(top === 'media' && target.revision ? { generation: target.revision } : {}) };
    }
  }
  if (top === 'site_member_invites' && previous?.revoked_at) { next.revoked_at = previous.revoked_at; next.revoked_by = previous.revoked_by ?? null; }
  return next;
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
  /** The source buckets the files were copied from (found after the freeze); empty when none needed a copy. */
  sources: BucketLocation[];
  report: SiteTransferVerification;
  cursor: string | null;
  budget: number;
  now: number;
  /** Files the records name that the source's storage did not have (from the backup): `<bucket>/<key>`. */
  missingInSource?: string[];
  /** Writes the forwarding hold (finalize keeps it); computed by the caller from the source site. */
  forwardingHold: () => Promise<SiteTransferHold>;
}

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

type HeadResult = { ContentLength?: number; ETag?: string } | null;

async function head(client: Pick<S3Client, 'send'>, bucket: string, key: string): Promise<HeadResult> {
  try { return await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key })) as HeadResult; }
  catch (error) { if (error instanceof S3ServiceError && error.$metadata.httpStatusCode === 404) return null; throw error; }
}

/** One file a target record names: in the target's bucket, with a size, and (when copied) the same bytes as the backup's. */
async function checkObject(input: VerifyInput, path: string, key: string, target: BucketLocation, to: Pick<S3Client, 'send'>, missingInSource: Set<string>): Promise<number> {
  const media = input.report.media;
  media.source_objects++;
  const found = await head(to, target.bucket, key);
  if (!found || typeof found.ContentLength !== 'number') {
    if (!found && missingInSource.has(key)) {
      media.note = `Files the records name that the source did not have either were not copied (the backup lists them as missing in the source), e.g. ${key}.`;
      return 1;
    }
    media.missing++;
    await forgetCopiedObject(input.transferId, key);
    problem(input.report, { kind: 'media_missing', path, message: found ? `${key} in the target's bucket reports no size.` : `${key}, named by ${path}, is not in the target's bucket.` });
    return 1;
  }
  const copied = input.sources.some(source => !sameLocation(source, target)) ? await readCopiedObject(input.transferId, key) : null;
  if (copied) {
    const part = await backupPartOf(input.ids.fromOrg, input.transferId, copied.source_bucket, key);
    if (copied.size !== found.ContentLength) {
      media.size_mismatch++;
      await forgetCopiedObject(input.transferId, key);
      problem(input.report, { kind: 'media_size', path, message: `${key} has ${found.ContentLength} bytes in the target; ${copied.size} were copied.` });
      return 3;
    }
    if (!part || part.file.sha256 !== copied.sha256 || (part.source && part.source.size !== copied.size)) {
      media.size_mismatch++;
      await forgetCopiedObject(input.transferId, key);
      problem(input.report, { kind: 'media_content', path, message: part ? `${key} was copied with other content than the backup holds.` : `${key} is not in the backup, so its copy cannot be compared.` });
      return 3;
    }
  } else {
    // Not recorded as copied: only right when the file was never in a source bucket.
    for (const source of input.sources.filter(location => !sameLocation(location, target))) {
      if (await backupPartOf(input.ids.fromOrg, input.transferId, source.bucket, key)) {
        media.size_mismatch++;
        problem(input.report, { kind: 'media_content', path, message: `${key} is in the target's bucket but was not recorded as copied from ${source.bucket}, so its content cannot be compared.` });
        return 3;
      }
    }
  }
  media.matched++;
  return 3;
}

/**
 * The media check, per record (`media:records:<id>`, `media:fonts:`), then
 * per listed file of each source bucket (`media:list:<source>:<token>`).
 */
async function mediaPhase(input: VerifyInput, position: string): Promise<{ done: boolean; cursor: string; operations: number }> {
  const media = input.report.media;
  const store = getStore();
  const target = await targetBucket(input.ids.toOrg);
  const missingInSource = new Set((input.missingInSource ?? []).map(entry => entry.slice(entry.indexOf('/') + 1)));
  let operations = 1;
  if (position.startsWith('records:') || position.startsWith('fonts:')) {
    const fonts = position.startsWith('fonts:');
    const after = fonts ? '' : position.slice(8);
    const collection = fonts ? paths.fonts(input.ids.toOrg, input.ids.toSite) : paths.media(input.ids.toOrg, input.ids.toSite);
    const page = fonts
      ? await store.listDocs<Record<string, unknown>>(collection)
      : await store.listDocs<Record<string, unknown>>(collection, { startAfterId: after || undefined, limit: RECORD_PAGE });
    operations++;
    let to: Pick<S3Client, 'send'> | null = null;
    for (const record of page) {
      const objects = recordObjects(fonts ? 'fonts' : 'media', record);
      if (!objects.length) continue;
      const path = `${fonts ? 'fonts' : 'media'}/${String(record.id)}`;
      media.records_checked = (media.records_checked ?? 0) + 1;
      media.checked = true;
      if (!target) {
        problem(input.report, { kind: 'target_storage_missing', message: 'The target Organization\'s media storage is not connected, so its copies of the files cannot be checked.' });
        media.missing += objects.length;
        continue;
      }
      const elsewhere = objects.find(object => !sameLocation(object, target));
      if (elsewhere) {
        media.missing++;
        problem(input.report, { kind: 'media_record', path, message: `The record ${String(record.id)} still points at ${elsewhere.bucket}, not at the target's bucket.` });
        continue;
      }
      to ??= await siteTransferVerifyRuntime.client(input.ids.toOrg, target);
      for (const object of objects) operations += await checkObject(input, path, object.key, target, to, missingInSource);
    }
    if (!fonts && page.length === RECORD_PAGE) return { done: false, cursor: `media:records:${String(page[page.length - 1]!.id)}`, operations };
    return { done: false, cursor: fonts ? 'media:list:0:' : 'media:fonts:', operations };
  }

  // Every file each source bucket lists under the site's prefix has its copy.
  const [indexText, token] = position.slice(5).split(/:(.*)/s) as [string, string | undefined];
  const index = Number(indexText) || 0;
  const sources = input.sources.filter(source => !sameLocation(source, target));
  const source = sources[index];
  if (!source) {
    if (!input.sources.length && !media.checked) media.note = 'No file needed a copy: the site\'s files are in platform storage, which the target uses with the same keys.';
    else if (input.sources.length && !sources.length) media.note = 'The source and the target use the same bucket; the files were not copied and stay where they are.';
    return { done: true, cursor: 'checks:', operations };
  }
  const site = await store.getDoc<Site>(paths.site(input.ids.toOrg, input.ids.toSite));
  if (!site?.media_id) { problem(input.report, { kind: 'media_prefix_missing', message: 'The target site has no media prefix to check.' }); return { done: true, cursor: 'checks:', operations }; }
  const from = await siteTransferVerifyRuntime.client(input.ids.fromOrg, source);
  const page = await from.listObjects(source.bucket, privatePrefix(site.media_id), { continuationToken: token || null, maxKeys: Math.max(1, Math.min(100, input.budget)) });
  operations++;
  for (const object of page.objects) {
    const copied = await readCopiedObject(input.transferId, object.key);
    operations++;
    if (!copied || copied.size !== object.size) {
      media.missing++;
      problem(input.report, { kind: 'media_missing', path: object.key, message: copied ? `${object.key} has ${object.size} bytes in the source; ${copied.size} were copied.` : `${object.key} in ${source.bucket} was not copied to the target.` });
    }
  }
  return { done: false, cursor: page.next ? `media:list:${index}:${page.next}` : `media:list:${index + 1}:`, operations };
}

async function checksPhase(input: VerifyInput): Promise<number> {
  const store = getStore();
  const { ids, report } = input;
  const [source, target] = await Promise.all([store.getDoc<Site>(paths.site(ids.fromOrg, ids.fromSite)), store.getDoc<Site>(paths.site(ids.toOrg, ids.toSite))]);
  report.site_document = !target ? 'missing'
    : target.transfer?.id === input.transferId && target.name === source?.name && target.media_id === source?.media_id ? 'matched' : 'mismatched';
  if (report.site_document !== 'matched') problem(report, { kind: 'site_document', message: report.site_document === 'missing' ? 'The target has no site document.' : 'The target\'s site document differs from the source (name, media prefix or transfer).' });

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
    // Every submission the source holds now (expired ones excepted) is in the export as it is.
    const exported = await checkSubmissionsExport(ids.fromOrg, ids.fromSite, input.transferId, input.now);
    report.submissions.exported = exported.complete ? exported.exported : null;
    report.submissions.ok = exported.complete && exported.missing.length === 0 && targetSubmissions.length === 0;
    if (!report.submissions.ok) {
      problem(report, { kind: 'submissions', message: !exported.complete ? 'The export of the submissions is not complete.'
        : exported.missing.length ? `${exported.missing.length} submission(s) of the source are not in the export as they are now (e.g. ${exported.missing.slice(0, 3).join(', ')}).`
        : `The target has ${report.submissions.target} submission(s); with an export it must have none.` });
    }
  }
  if (!report.submissions.ok && input.submissions === 'follow') problem(report, { kind: 'submissions',
    message: `${report.submissions.source} submissions in the source, ${report.collections.submissions?.matched ?? 0} matching in the target.` });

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
  const mediaOk = report.media.missing === 0 && report.media.size_mismatch === 0 && !report.problems.some(item => item.kind === 'target_storage_missing' || item.kind === 'media_prefix_missing' || item.kind === 'media_record');
  const passed = collectionsOk && report.site_document === 'matched' && mediaOk && report.submissions.ok === true && report.members.ok === true && report.forwarding.ok === true;
  report.status = passed ? 'passed' : 'failed';
  report.finished_at = new Date(input.now).toISOString();
  return 12;
}

/** One bounded slice of the verification; the report accumulates in `input.report`. */
export async function verifySlice(input: VerifyInput): Promise<{ done: boolean; cursor: string | null; operations: number }> {
  const cursor = input.cursor ?? 'docs:';
  if (cursor.startsWith('docs:')) return documentsPhase(input, cursor.slice(5) || null);
  if (cursor.startsWith('media:')) {
    for (let operations = 0, position = cursor.slice(6); ;) {
      const slice = await mediaPhase(input, position || 'records:');
      operations += slice.operations;
      if (slice.done || operations >= input.budget) return { ...slice, operations };
      position = slice.cursor.slice(6);
    }
  }
  if (cursor.startsWith('checks:')) return { done: true, cursor: null, operations: await checksPhase(input) };
  throw new SiteTransferError('The verification position is not one Typeroll wrote.', 409, 'verification_cursor_invalid');
}

