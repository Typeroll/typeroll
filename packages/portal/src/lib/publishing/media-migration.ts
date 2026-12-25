import { ignoreError, logError, logWarning } from '../runtime/error-log';
import { getSignedUrl, S3Client, GetObjectCommand, CopyObjectCommand, DeleteObjectCommand } from '../net/s3';
import { r2Endpoint } from '../r2-endpoint';
import { copyWithTransferService } from '../media/remote-transfer';
import { createHash, randomUUID } from 'node:crypto';
import { paths, siteTransferFrozen, type Media, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { siteMediaPrefix } from '../media-keys';
import { connectionSummary, getConnection, ConnectionError } from './connections';
import { getOrganizationDomains } from './domain-config';
import { storageClient } from './media-storage';
import { mediaTransfers, transferReservation, transferPath } from '../media/transfer';
import { hostOnly, replacePublicationReferences, sourceHost } from './media-manifest';
import { requiresSvgSanitization, sanitizeSvgObject, SvgRejectedError, SVG_MEDIA_TYPE, type SvgSanitizedMarker } from '../media/svg-media';
import { IMPORT_RETRY_DELAYS_MS, importRetryPending, permanentImportFailure, scheduleImportRetry, type ImportingMedia } from '../media/import-retry';
import { abandonedUpload } from '../media/abandoned-uploads';

const hash = (input: string | Uint8Array) => createHash('sha256').update(input).digest('hex');
// Each Site migrates its own library. The Organization document only holds
// Organization work (the public media domain); before per-Site jobs it was a
// pass over every Site, which is how an old queued request is recognized.
const organizationPath = (orgId: string) => `publishing_media_migrations/${hash(orgId)}`;
const sitePath = (orgId: string, siteId: string) => `publishing_media_migrations/${hash(`${orgId}\0${siteId}`)}`;
/** Where the Organization's and each Site's migration job is stored (lib/media/site-media-work.ts reads them). */
export const mediaMigrationPaths = { organization: organizationPath, site: sitePath };
/**
 * A Site moving to another Organization (siteTransferFrozen) keeps its
 * library as it is: its migration waits this long, then looks again.
 */
export const SITE_TRANSFER_MIGRATION_WAIT_MS = 120_000;
const siteFrozen = async (orgId: string, siteId: string) => siteTransferFrozen(await getStore().getDoc<Site>(paths.site(orgId, siteId)));
type MigratingMedia = ImportingMedia;
/** Automatic attempts per stored file before the migration skips it until someone retries. Pending imports follow IMPORT_RETRY_DELAYS_MS instead. */
const FILE_ATTEMPTS = 3;
const fileError = (error: unknown): FileError => error instanceof ConnectionError
  ? { code: error.code ?? 'media_transfer_unavailable', message: error.message }
  : error instanceof MediaIntegrityError ? { code: 'media_integrity_failed', message: 'A media copy could not be verified. The original is unchanged.' }
  : { code: 'media_transfer_interrupted', message: 'The transfer was interrupted.' };
/** A source the transfer service refused (4xx) or that failed every attempt cannot succeed without a change. */
const permanentFileError = (error: unknown) => error instanceof ConnectionError && error.status < 500;
/**
 * A copy that failed for a passing reason: the transfer Worker stopped by its plan's
 * CPU limit, a 5xx, a rate limit or a timeout. It is tried again later on the
 * import schedule instead of three times within seconds.
 */
const transientFileError = (error: unknown) => error instanceof ConnectionError && !permanentImportFailure(error);
/** Milliseconds since epoch of a planned retry of a stored file's copy still in the future, or null. */
function migrationRetryPending(media: MigratingMedia, now = Date.now()): number | null {
  const at = media.migration_retry_at ? Date.parse(media.migration_retry_at) : NaN;
  return Number.isFinite(at) && at > now ? at : null;
}
/** Records a passing copy failure of a stored file and plans its next attempt; null when the schedule is used up. */
async function scheduleMigrationRetry(mediaPath: string, error: unknown, now = Date.now()): Promise<number | null> {
  const store = getStore();
  const failures = ((await store.getDoc<MigratingMedia>(mediaPath))?.migration_failures ?? 0) + 1;
  const delay = IMPORT_RETRY_DELAYS_MS[failures - 1];
  const retryAt = delay === undefined ? null : now + delay;
  await store.updateDoc(mediaPath, { migration_failures: failures, migration_retry_at: retryAt === null ? null : new Date(retryAt).toISOString() });
  return retryAt;
}
interface Cursor { site: string; media: string; phase: 'copying' | 'references' | 'next_site'; reference?: string }
interface FileError { code: string; message: string }
interface Migration {
  /**
   * Site jobs: the follow-up after the copy (the Site's fonts, and the earlier
   * copies in platform storage that go after their grace period) has work at
   * `source_cleanup_at`, milliseconds since epoch; `source_cleanup_cursor` is
   * where a pass that ran out of time continues, and
   * `source_cleanup_failures` how many passes in a row left something they
   * could not check or remove.
   */
  source_cleanup_pending?: boolean; source_cleanup_at?: number; source_cleanup_cursor?: string | null; source_cleanup_failures?: number;
  pass_deferred?: number; pass_retry_at?: number | null; scope?: 'organization' | 'site'; site_id?: string; failed_files?: number; pass_failed?: number; pass_fresh?: number; pass_file_error?: FileError | null; fan_out?: boolean; fan_out_cursor?: string | null; pass_file_failed?: boolean; pass_request_id?: string; cursor?: Cursor | null; pass_copied?: number; pass_bytes?: number; pass_pending?: number; retry_at?: number; failures?: number; org_id: string; state: 'queued' | 'running' | 'complete' | 'failed'; copied_files: number; copied_bytes: number; pending_files: number; lease_id: string | null; lease_until: number; error?: string | null; request_id?: string; updated_at?: string }
const skippedError = (count: number) => count
  ? `${count} ${count === 1 ? 'file' : 'files'} could not be copied and ${count === 1 ? 'was' : 'were'} skipped. Fix or delete ${count === 1 ? 'it' : 'them'}, then retry media migration.` : null;
/** Retry state cleared when a file is copied or someone retries it. */
const NO_MIGRATION_RETRY = { migration_failures: 0, migration_retry_at: null } as const;
/** A file already in organization storage needs nothing more, whatever an earlier pass recorded. */
const storedInOrganization = (media: MigratingMedia) => media.storage?.provider === 'organization_r2' && media.storage.state === 'ready';
const NEW_JOB = { state: 'queued', copied_files: 0, copied_bytes: 0, pending_files: 0, lease_id: null, lease_until: 0 } as const;

/** Zero counters also describe an unscanned job. Check the Site's records before declaring it empty. */
async function completeEmptySite(orgId: string, siteId: string, current: Migration | null): Promise<Migration | null> {
  if (!current || current.state === 'complete' || current.lease_until > Date.now()) return current;
  const store = getStore();
  const site = await store.getDoc<Site>(paths.site(orgId, siteId));
  if (site && (await store.listDocs<Media>(paths.media(orgId, siteId), { limit: 1 })).length) return current;
  // A late upload queues a new request after finalization. Never overwrite that
  // request or a worker that acquired the lease while this scan was running.
  await store.compareAndUpdateDoc<Migration>(sitePath(orgId, siteId),
    value => value.request_id === current.request_id && value.state === current.state &&
      value.lease_id === current.lease_id && value.lease_until <= Date.now(),
    { state: 'complete', pending_files: 0, lease_id: null, lease_until: 0, error: null, updated_at: new Date().toISOString() });
  return store.getDoc<Migration>(sitePath(orgId, siteId));
}

async function queueSiteMigration(orgId: string, siteId: string) {
  const store = getStore(), path = sitePath(orgId, siteId);
  await store.createDocIfMissing(path, { org_id: orgId, site_id: siteId, scope: 'site', ...NEW_JOB });
  await store.compareAndUpdateDoc<Migration>(path, () => true, { state: 'queued', error: null, failures: 0, retry_at: 0, request_id: randomUUID() });
  const current = await completeEmptySite(orgId, siteId, await store.getDoc<Migration>(path));
  // A Site without media may still have fonts in the platform's draft bucket: its chain moves them.
  if (current?.state !== 'complete' || await (await import('../fonts/font-migration')).siteHasPlatformFonts(orgId, siteId)) {
    const { enqueueMediaMigration } = await import('./media-migration-queue');
    await enqueueMediaMigration(orgId, 0, siteId);
  }
}

/**
 * Move one Site's library to organization storage. Only that Site is read,
 * copied or prepared: an action on one Site never queues work for another.
 */
export async function requestMediaMigration(orgId: string, siteId: string) {
  const connection = await getConnection(orgId, 'cloudflare');
  if (!connectionSummary(connection).media_ready) return;
  await queueSiteMigration(orgId, siteId);
}

async function queueOrganizationStep(orgId: string, fanOut: boolean) {
  const connection = await getConnection(orgId, 'cloudflare');
  if (!connectionSummary(connection).media_ready) return;
  const store = getStore(), path = organizationPath(orgId);
  await store.createDocIfMissing(path, { org_id: orgId, scope: 'organization', ...NEW_JOB });
  // A finished request from before per-Site jobs has no scope. Mark it, so a
  // domain change does not repeat its pass over every Site.
  await store.compareAndUpdateDoc<Migration>(path, current => current.state === 'complete' && !current.scope, { scope: 'organization', fan_out: false });
  // A domain-only request never cancels a pending hand-off to every Site.
  await store.compareAndUpdateDoc<Migration>(path, () => true,
    { state: 'queued', ...(fanOut ? { fan_out: true, fan_out_cursor: null } : {}), error: null, failures: 0, retry_at: 0, request_id: randomUUID() });
  const { enqueueMediaMigration } = await import('./media-migration-queue');
  await enqueueMediaMigration(orgId);
}

/**
 * Organization media storage became ready for the first time. The
 * Organization job gives every Site its own job in the background; a Site
 * whose files are already in place finishes without copying and without a
 * preparation build. Nothing else starts work for every Site.
 */
export async function requestOrganizationMediaMigration(orgId: string) {
  await queueOrganizationStep(orgId, true);
}

/** The Organization's media host changed: attach it to the public bucket. No Site is touched. */
export async function requestOrganizationMediaDomain(orgId: string) {
  await queueOrganizationStep(orgId, false);
}

/** Give the Site's skipped files fresh attempts on the next pass. */
async function releaseFailedFiles(orgId: string, siteId: string, destination: { account_id: string; bucket: string }) {
  const store = getStore();
  for (const media of await store.listDocs<MigratingMedia>(paths.media(orgId, siteId), { filters: [{ field: 'migration_failed', op: '==', value: true }] })) {
    await store.setDoc(transferPath(paths.site(orgId, siteId), `storage:${destination.account_id}:${destination.bucket}:${media.id}`), { state: 'queued', attempts: 0, lease_until: 0 });
    await store.updateDoc(`${paths.media(orgId, siteId)}/${media.id}`, { migration_failed: false, migration_error: null, ...NO_MIGRATION_RETRY,
      ...(media.import_pending ? { import_failures: 0, import_retry_at: null } : {}) });
  }
}

/** A retry from Publishing tries pending imports and waiting copies now instead of at their planned time; their failures still count. */
async function releaseWaitingImports(orgId: string, siteId: string) {
  const store = getStore();
  for (const media of await store.listDocs<MigratingMedia>(paths.media(orgId, siteId), { filters: [{ field: 'import_pending', op: '==', value: true }] })) {
    if (media.import_retry_at) await store.updateDoc(`${paths.media(orgId, siteId)}/${media.id}`, { import_retry_at: null });
  }
  for (const media of await store.listDocs<MigratingMedia>(paths.media(orgId, siteId), { filters: [{ field: 'migration_retry_at', op: '>', value: '' }] })) {
    await store.updateDoc(`${paths.media(orgId, siteId)}/${media.id}`, { migration_retry_at: null });
  }
}

/** Whether a Site has files set aside that are not stored, whatever its job counter says. */
async function hasSetAsideFiles(orgId: string, siteId: string) {
  const flagged = await getStore().listDocs<MigratingMedia>(paths.media(orgId, siteId), { filters: [{ field: 'migration_failed', op: '==', value: true }] });
  return flagged.some(media => !storedInOrganization(media));
}

/**
 * Retry only what stopped: failed Site jobs and Sites with skipped files
 * restart, and queued jobs whose worker is gone are dispatched again.
 * Of a complete Site only its set-aside records are read.
 */
export async function retryMediaMigration(orgId: string) {
  const connection = await getConnection(orgId, 'cloudflare');
  if (!connectionSummary(connection).media_ready) return;
  const store = getStore(), now = Date.now();
  const jobs = await store.listDocs<Migration>('publishing_media_migrations', { filters: [{ field: 'org_id', op: '==', value: orgId }] });
  const { enqueueMediaMigration } = await import('./media-migration-queue');
  for (const job of jobs) {
    const siteId = job.scope === 'site' ? job.site_id : undefined;
    // A Site being transferred keeps its records as they are; retry it once the transfer has finished.
    if (siteId && await siteFrozen(orgId, siteId)) continue;
    if (job.state === 'failed' || (job.state === 'complete' && siteId && ((job.failed_files ?? 0) > 0 || await hasSetAsideFiles(orgId, siteId)))) {
      if (siteId) {
        if (connection.cloudflare) await releaseFailedFiles(orgId, siteId, connection.cloudflare);
        await queueSiteMigration(orgId, siteId);
      }
      else {
        // An interrupted hand-off resumes from its cursor.
        await store.compareAndUpdateDoc<Migration>(organizationPath(orgId), current => current.state === 'failed',
          { state: 'queued', error: null, failures: 0, retry_at: 0 });
        await enqueueMediaMigration(orgId);
      }
    } else if (['queued', 'running'].includes(job.state) && job.lease_until <= now) {
      if (siteId && (job.retry_at ?? 0) > now) await releaseWaitingImports(orgId, siteId);
      await store.compareAndUpdateDoc<Migration>(siteId ? sitePath(orgId, siteId) : organizationPath(orgId),
        current => current.request_id === job.request_id && current.lease_until <= Date.now(), { retry_at: 0 });
      await enqueueMediaMigration(orgId, 0, siteId);
    }
  }
}

/**
 * State reported for a Site and for the Organization. `complete_with_failures`
 * is a finished migration that set files aside: never read it as success. Stored
 * jobs keep `complete`; the reported state is derived from the media records.
 */
type ReportedState = Migration['state'] | 'complete_with_failures';
type SiteStatus = { site_id: string; state: ReportedState; ok: boolean; copied_files: number; pending_files: number; failed_files: number; error: string | null; updated_at: string | null };
/** `source_url` keeps only scheme, host and path (a query may carry a token); `source_host` is the host. */
type FailedFile = { site_id: string; media_id: string; filename: string; source_url: string | null; source_host: string | null; code: string; message: string; at: string;
  /** True when the copy failed for a passing reason on every automatic retry: a retry from Publishing may succeed. */
  transient: boolean };
type Status = { state: ReportedState; ok: boolean; copied_files: number; copied_bytes: number; pending_files: number; failed_files: number; phase: 'copying' | 'updating_references'; error: string | null;
  /** When the job behind `state` last changed; null for records written before Core 0.2.138. */
  updated_at: string | null; sites: SiteStatus[];
  /** One page of every file set aside, in site and media order; `failed_media_next` continues it. */
  failed_media: FailedFile[]; failed_media_total: number; failed_media_next: string | null };
export const FAILED_MEDIA_PAGE = 100;
const withoutQuery = (url: string | undefined) => {
  if (!url) return null;
  try { const parsed = new URL(url); return `${parsed.origin}${parsed.pathname}`; } catch { return null; }
};

/**
 * The Organization's media status, summed over its Site jobs, with each Site and
 * the files it set aside. Counts and lists come from the media records
 * themselves, so they always agree: `failed_files` is the number of files
 * flagged `migration_failed` that are not stored, and `failed_media` pages
 * through all of them (`failedAfter` is a previous `failed_media_next`).
 */
export async function mediaMigrationStatus(orgId: string, options: { failedAfter?: string | null; failedLimit?: number } = {}): Promise<Status | null> {
  const store = getStore();
  const listed = await store.listDocs<Migration>('publishing_media_migrations', { filters: [{ field: 'org_id', op: '==', value: orgId }] });
  const jobs = (await Promise.all(listed.map(async job => job.site_id && job.state !== 'complete' ? await completeEmptySite(orgId, job.site_id, job) ?? job : job))).map(job => ({ ...job }));
  if (!jobs.length) return null;
  const siteJobs = jobs.filter(job => job.scope === 'site' && job.site_id);
  // Only Site jobs copy files. A counter or skip message on a finished
  // Organization job (a pass over every Site from before per-Site jobs) is
  // history, not current failures.
  for (const job of jobs) if (!siteJobs.includes(job)) { job.failed_files = 0; if (job.state === 'complete') job.error = null; }
  // A file copied after a pass set it aside (an import retried by hand) is
  // stored: it is neither skipped nor failed, even before the next pass clears its flag.
  const failing = (await Promise.all(siteJobs.map(async job => {
    const flagged = await store.listDocs<MigratingMedia>(paths.media(orgId, job.site_id!), { filters: [{ field: 'migration_failed', op: '==', value: true }] });
    const files = flagged.filter(media => !storedInOrganization(media));
    job.failed_files = files.length;
    if (job.state === 'complete') job.error = skippedError(files.length);
    return files.map(media => ({ site_id: job.site_id!, media_id: media.id, filename: media.filename, source_url: withoutQuery(media.source_url), source_host: sourceHost(media.source_url),
      code: media.migration_error?.code ?? 'media_transfer_unavailable', message: hostOnly(media.migration_error?.message ?? ''), at: media.migration_error?.at ?? '',
      transient: media.migration_error?.transient === true }));
  }))).flat().sort((a, b) => a.site_id.localeCompare(b.site_id) || a.media_id.localeCompare(b.media_id));
  const after = options.failedAfter ?? null, limit = Math.max(1, Math.min(FAILED_MEDIA_PAGE, Math.floor(options.failedLimit ?? FAILED_MEDIA_PAGE)));
  const remaining = after ? failing.filter(file => `${file.site_id}/${file.media_id}` > after) : failing;
  const failed_media = remaining.slice(0, limit);
  const reported = (job: Migration): ReportedState => job.state === 'complete' && (job.failed_files ?? 0) > 0 ? 'complete_with_failures' : job.state;
  const has = (state: ReportedState) => jobs.some(job => reported(job) === state);
  const failed = jobs.find(job => job.state === 'failed' && job.error) ?? jobs.find(job => job.error);
  const state: ReportedState = has('running') ? 'running' : has('queued') ? 'queued' : has('failed') ? 'failed' : has('complete_with_failures') ? 'complete_with_failures' : 'complete';
  const sites = siteJobs.map(job => ({ site_id: job.site_id!, state: reported(job), ok: reported(job) === 'complete', copied_files: job.copied_files ?? 0,
    pending_files: job.pending_files ?? 0, failed_files: job.failed_files ?? 0, error: job.error ?? null, updated_at: job.updated_at ?? null }))
    .sort((a, b) => a.site_id.localeCompare(b.site_id));
  const stateJob = (failed && state === 'failed' ? failed : null) ?? jobs.filter(job => reported(job) === state).sort((a, b) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')))[0];
  const failedFiles = jobs.reduce((sum, job) => sum + (job.failed_files ?? 0), 0);
  return {
    state,
    // True only for a finished migration without set-aside files. Clients that know only `complete` must check it.
    ok: state === 'complete' && failedFiles === 0,
    copied_files: jobs.reduce((sum, job) => sum + (job.copied_files ?? 0), 0),
    copied_bytes: jobs.reduce((sum, job) => sum + (job.copied_bytes ?? 0), 0),
    pending_files: jobs.reduce((sum, job) => sum + (job.pending_files ?? 0), 0),
    failed_files: failedFiles,
    phase: jobs.some(job => job.state === 'running' && job.cursor?.phase === 'references') ? 'updating_references' : 'copying',
    // A stopped job's reason first, then the total of set-aside files over every Site.
    error: (failed?.state === 'failed' ? failed.error : null) ?? skippedError(failedFiles) ?? failed?.error ?? null,
    updated_at: stateJob?.updated_at ?? null,
    sites,
    failed_media,
    failed_media_total: failing.length,
    failed_media_next: remaining.length > limit ? `${failed_media.at(-1)!.site_id}/${failed_media.at(-1)!.media_id}` : null,
  };
}

async function contentDocumentPaths(orgId: string, siteId: string) {
  const store = getStore();
  const result: string[] = [];
  const versions = new Set(['main', ...(await store.listDocs(paths.versions(orgId, siteId))).map(version => version.id)]);
  for (const version of versions) {
    const root = paths.version(orgId, siteId, version);
    for (const kind of ['settings', 'pages', 'partials', 'block_types', 'page_templates', 'working_copies', 'content_types']) {
      for (const doc of await store.listDocs(`${root}/${kind}`)) {
        const path = `${root}/${kind}/${doc.id}`; result.push(path);
        if (kind === 'pages' || kind === 'partials') for (const revision of await store.listDocs(`${path}/revisions`)) result.push(`${path}/revisions/${revision.id}`);
      }
    }

  }
  for (const form of await store.listDocs(paths.forms(orgId, siteId))) result.push(`${paths.forms(orgId, siteId)}/${form.id}`);
  return result;
}

/** Optimistic whole-document comparison preserves an edit made while references were being rewritten. */
export async function rewriteMediaReferences(orgId: string, siteId: string, replacements: Map<string, string>) {
  // A Site being transferred is not rewritten: report the rewrite as still pending.
  if (await siteFrozen(orgId, siteId)) return false;
  const store = getStore(); let pending = false;
  for (const path of await contentDocumentPaths(orgId, siteId)) {
    const current = await store.getDoc<Record<string, unknown>>(path);
    if (!current) continue;
    const next = replacePublicationReferences(current, replacements);
    const before = JSON.stringify(current);
    if (JSON.stringify(next) === before) continue;
    const updated = await store.compareAndUpdateDoc<Record<string, unknown>>(path, value => JSON.stringify(value) === before, next);
    if (!updated) pending = true;
  }
  return !pending;
}

class MediaIntegrityError extends Error {}
class MigrationLeaseLost extends Error {}

/**
 * A cursor and a lease bound every task; a retry reads only the unfinished part of the Site's library.
 * A Site being transferred is not touched: its job stays queued, with its cursor, until the transfer has finished.
 */
export async function runMediaMigrationBatch(orgId: string, siteId: string, maxFiles = 100, budgetMs = 45_000) {
  const store = getStore(); const path = sitePath(orgId, siteId); const lease = randomUUID();
  const waitForTransfer = (release: (current: Migration) => boolean) => store.compareAndUpdateDoc<Migration>(path, release,
    { state: 'queued', lease_id: null, lease_until: 0, retry_at: Date.now() + SITE_TRANSFER_MIGRATION_WAIT_MS });
  if (await siteFrozen(orgId, siteId)) {
    await waitForTransfer(current => ['queued', 'running'].includes(current.state) && current.lease_until < Date.now() && (current.retry_at ?? 0) <= Date.now());
    return;
  }
  await completeEmptySite(orgId, siteId, await store.getDoc<Migration>(path));
  const acquired = await store.compareAndUpdateDoc<Migration>(path,
    current => ['queued', 'running'].includes(current.state) && current.lease_until < Date.now() && (current.retry_at ?? 0) <= Date.now(),
    { state: 'running', lease_id: lease, lease_until: Date.now() + 120_000 });
  if (!acquired) return;
  // A transfer freezes the Site, then waits while this lease is held (siteMediaWorkBusy).
  // Looking again after taking the lease closes the gap between the two.
  if (await siteFrozen(orgId, siteId)) {
    await waitForTransfer(current => current.lease_id === lease);
    return;
  }
  const heartbeat = setInterval(() => { void store.compareAndUpdateDoc<Migration>(path, value => value.lease_id === lease && value.lease_until > Date.now(), { lease_until: Date.now() + 120000 }).catch(ignoreError('media-migration/runMediaMigrationBatch/compareAndUpdateDoc')); }, 20000);
  heartbeat.unref();
  const deadline = Date.now() + budgetMs;
  let cursor = acquired.cursor ?? null;
  const passRequest = cursor ? acquired.pass_request_id ?? acquired.request_id : acquired.request_id;
  let copied = cursor ? acquired.pass_copied ?? 0 : 0;
  let copiedBytes = cursor ? acquired.pass_bytes ?? 0 : 0;
  let pending = cursor ? acquired.pass_pending ?? 0 : 0;
  let failedFiles = cursor ? acquired.pass_failed ?? 0 : 0;
  let freshCopies = cursor ? acquired.pass_fresh ?? 0 : 0;
  // Pending imports and copies waiting for a planned retry: counted in `pending`,
  // and the earliest time decides when the next pass runs.
  let deferred = cursor ? acquired.pass_deferred ?? 0 : 0;
  let deferredUntil = cursor ? acquired.pass_retry_at ?? null : null;
  const deferRetry = (at: number) => { pending++; deferred++; deferredUntil = Math.min(deferredUntil ?? at, at); };
  let processed = 0;
  // A pass resumed in a later task keeps the first file's real error.
  const resumedError = acquired.cursor && acquired.pass_file_failed
    ? acquired.pass_file_error ?? { code: 'media_transfer_interrupted', message: 'The transfer was interrupted.' } : null;
  let fileFailure: unknown = resumedError ? new ConnectionError(resumedError.message, 503, resumedError.code) : undefined;
  const counters = () => ({ pass_copied: copied, pass_bytes: copiedBytes, pass_pending: pending, pass_failed: failedFiles, pass_fresh: freshCopies, pass_deferred: deferred, pass_retry_at: deferredUntil, pass_file_failed: Boolean(fileFailure),
    pass_file_error: fileFailure ? fileError(fileFailure) : null,
    copied_files: Math.max(acquired.copied_files, copied), copied_bytes: Math.max(acquired.copied_bytes, copiedBytes) });
  const checkpoint = async (next: Cursor) => {
    if (!await store.compareAndUpdateDoc<Migration>(path, value => value.lease_id === lease && value.lease_until > Date.now(),
      { ...counters(), pass_request_id: passRequest, cursor: next, lease_until: Date.now() + 120_000, updated_at: new Date().toISOString() })) throw new MigrationLeaseLost();
    cursor = next;
  };
  const yieldBatch = async () => {
    await store.compareAndUpdateDoc<Migration>(path, value => value.lease_id === lease,
      { state: 'queued', lease_id: null, lease_until: 0, ...counters(), error: fileFailure ? 'Some files need another transfer attempt.' : null, retry_at: 0 });
  };
  try {
    const connection = await getConnection(orgId, 'cloudflare');
    if (!connectionSummary(connection).media_ready || !connection.cloudflare) throw new ConnectionError('Media access is unavailable. Check R2 access in Publishing.', 409, 'media_not_ready');
    const destination = { provider: 'organization_r2' as const, account_id: connection.cloudflare.account_id, bucket: connection.cloudflare.bucket };
    const target = await storageClient(orgId, destination);
    try {
      const site = await store.getDoc<Site>(paths.site(orgId, siteId));
      const sites = site ? [{ ...site, id: siteId }] : [];
      for (const site of sites) {
        if (cursor?.phase === 'next_site') continue;
        if (!cursor || cursor.site !== site.id) await checkpoint({ site: site.id, media: '', phase: 'copying' });
        if (cursor!.phase === 'copying') {
          for (;;) {
            if (processed >= Math.max(1, maxFiles) || Date.now() >= deadline) { await yieldBatch(); return; }
            const page = await store.listDocs<MigratingMedia>(paths.media(orgId, site.id), { startAfterId: cursor!.media, limit: Math.max(1, Math.min(100, maxFiles - processed)) });
            if (!page.length) break;
            for (let offset = 0; offset < page.length; offset += 4) {
              if (Date.now() >= deadline) { await yieldBatch(); return; }
              await checkpoint(cursor!);
              const group = page.slice(offset, offset + 4);
              const results = await Promise.allSettled(group.map(originalMedia => { const transfer = async (): Promise<{ media: MigratingMedia; copied: boolean; skipped?: boolean }> => {
                let media = originalMedia;
                let copiedNow = false;
                if (media.migration_failed) {
                  // A file that failed every attempt waits for a retry from Publishing,
                  // unless it was copied since (an import retried by hand).
                  if (!storedInOrganization(media)) return { media, copied: false, skipped: true };
                  await store.updateDoc(`${paths.media(orgId, site.id)}/${media.id}`, { migration_failed: false, migration_error: null });
                  media = { ...media, migration_failed: false, migration_error: null };
                }
                // A pending import waits for its planned retry; the pass is scheduled for then.
                // So does a stored file whose last copy failed for a passing reason.
                const waitUntil = media.import_pending && media.source_url && media.storage?.state !== 'ready' ? importRetryPending(media)
                  : storedInOrganization(media) ? null : migrationRetryPending(media);
                if (waitUntil !== null) { deferRetry(waitUntil); return { media, copied: false }; }
                const recordPath = transferPath(paths.site(orgId, site.id), `storage:${destination.account_id}:${destination.bucket}:${media.id}`);
                await store.createDocIfMissing(recordPath, { state: 'queued', attempts: 0, lease_until: 0 });
                const record = await store.getDoc<{ attempts: number }>(recordPath);
                await store.updateDoc(recordPath, { state: 'running', attempts: (record?.attempts ?? 0) + 1, lease_until: Date.now() + 120_000 });
                try {
              if (media.import_pending && media.source_url) {
                const importLease = await store.getDoc<{ lease_until: number }>(transferPath(paths.site(orgId, site.id), media.source_url));
                if ((importLease?.lease_until ?? 0) > Date.now()) { pending++; return { media, copied: false }; }
                const { WPMediaTransfer } = await import('../wp/media');
                await new WPMediaTransfer(orgId, site.id, store, { queueMigrationOnFailure: false }).ensureUrl(media.source_url, media.alt_text);
                media = (await store.getDoc<MigratingMedia>(`${paths.media(orgId, site.id)}/${media.id}`))!;
                if (media.storage?.state === 'ready') {
                  copiedNow = true;
                  await store.updateDoc(`${paths.media(orgId, site.id)}/${media.id}`, { import_pending: false, import_error: null, import_error_code: null, import_failures: 0, import_retry_at: null });
                  media.import_pending = false;
                }
              }
              if (media.storage?.provider !== 'organization_r2' && media.r2_key) {
                // An upload never finalized within its window is not waited for (lib/media/abandoned-uploads.ts).
                if (media.storage?.state === 'uploading') { if (!abandonedUpload(media)) pending++; }
                else {
                  const sourceLocation = media.storage ?? { provider: 'legacy_r2' as const, account_id: process.env.R2_ACCOUNT_ID!, bucket: process.env.R2_BUCKET!, key: media.r2_key };
                  const source = sourceLocation.provider === 'legacy_r2' ? new S3Client({ region: 'auto', endpoint: r2Endpoint(process.env.R2_ACCOUNT_ID!, sourceLocation.bucket), forcePathStyle: true,
                    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! } }) : await storageClient(orgId, sourceLocation);
                  try {
                    const prefix = await siteMediaPrefix(orgId, site.id);
                    const temporaryKey = `transfer-staging/${prefix}/${randomUUID()}`;
                    const sourceUrl = await getSignedUrl(source, new GetObjectCommand({ Bucket: sourceLocation.bucket, Key: sourceLocation.key }), { expiresIn: 600 });
                    let receipt = await copyWithTransferService({ orgId, sourceUrl, client: target, bucket: destination.bucket, key: temporaryKey,
                      contentType: media.mime_type ?? 'image/jpeg', expectedSha256: media.sha256, expectedSize: media.size_bytes });
                    // Organization storage holds SVG only in sanitized form. The
                    // sanitizer rewrites the staging object and pins the read to
                    // the verified copy; a file it cannot make inert is copied
                    // unchanged, stays private and is refused at publish time.
                    let svg: { mime_type: string; svg_sanitized: SvgSanitizedMarker } | null = null;
                    if (requiresSvgSanitization(media)) {
                      try {
                        const sanitized = await sanitizeSvgObject(target, { bucket: destination.bucket, key: temporaryKey, etag: receipt.etag,
                          expectedSha256: receipt.sha256, expectedSize: receipt.size, cacheControl: 'private, no-store' });
                        receipt = { ...receipt, sha256: sanitized.sha256, size: sanitized.size, etag: sanitized.etag };
                        svg = { mime_type: SVG_MEDIA_TYPE, svg_sanitized: { source_sha256: sanitized.source_sha256, sha256: sanitized.sha256, removed: sanitized.removed } };
                      } catch (error) {
                        if (!(error instanceof SvgRejectedError)) throw error;
                        console.warn(`[media-migration] SVG ${media.id} could not be sanitized; it stays private until it is uploaded again`);
                      }
                    }
                    const digest = receipt.sha256;
                    const key = `private/${prefix}/originals/${digest}/${media.filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
                    // Freeze exactly the verified staging object without downloading its bytes into the portal.
                    await target.send(new CopyObjectCommand({ Bucket: destination.bucket, Key: key, CopySource: `${destination.bucket}/${temporaryKey}`,
                      CopySourceIfMatch: receipt.etag, ContentType: svg?.mime_type ?? media.mime_type, CacheControl: 'private, no-store', MetadataDirective: 'REPLACE', Metadata: { sha256: digest } }), { abortSignal: AbortSignal.timeout(20_000) });
                    await target.send(new DeleteObjectCommand({ Bucket: destination.bucket, Key: temporaryKey }), { abortSignal: AbortSignal.timeout(20_000) }).catch(() => {});
                    const cdnUrl = `${process.env.PORTAL_PUBLIC_URL?.replace(/\/$/, '')}/api/sites/${encodeURIComponent(site.id)}/media/${media.id}/content`;
                    const aliases = [...new Set([...(media.source_aliases ?? []), media.cdn_url, ...(media.variants ?? []).map(variant => variant.cdn_url)])];
                    const latestConnection = await getConnection(orgId, 'cloudflare');
                    if (latestConnection.status !== 'connected' || latestConnection.cloudflare?.account_id !== destination.account_id || latestConnection.cloudflare?.bucket !== destination.bucket) throw new Error('Media destination changed during migration');
                    const changed = await store.compareAndUpdateDoc<Media>(`${paths.media(orgId, site.id)}/${media.id}`,
                      current => current.r2_key === media.r2_key && JSON.stringify(current.storage) === JSON.stringify(media.storage),
                      { storage: { ...destination, key, generation: connection.revision, state: 'ready', grant_expires_at: new Date().toISOString() }, r2_key: key,
                        // `recorded_at` starts the grace period after which the earlier copy in platform draft storage is removed (platform-leftovers.ts).
                        migration_source: { provider: sourceLocation.provider, account_id: sourceLocation.account_id, bucket: sourceLocation.bucket, key: sourceLocation.key, recorded_at: new Date().toISOString() },
                        cdn_url: cdnUrl, source_aliases: aliases, sha256: digest, size_bytes: receipt.size, variants: [], ...NO_MIGRATION_RETRY, ...(svg ?? {}) });
                    if (!changed) pending++;
                    else copiedNow = true;
                    media = (await store.getDoc<Media>(`${paths.media(orgId, site.id)}/${media.id}`)) ?? media;
                  } finally { source.destroy(); }
                }
              }

                  await store.updateDoc(recordPath, { state: media.storage?.provider === 'organization_r2' ? 'complete' : 'queued', lease_until: 0, error_code: null });
                  return { media, copied: copiedNow };
                } catch (error) {
                  const failure = fileError(error);
                  logWarning('media_file_failed', error, { org_id: orgId, site_id: site.id, media_id: media.id, code: failure.code });
                  await store.updateDoc(recordPath, { state: 'failed', lease_until: 0, error_code: failure.code });
                  // A pending import that failed for a passing reason is tried
                  // again later (1, 5, 15, 30 and 60 minutes), not three times in
                  // a row against a source that is busy right now.
                  const retryingImport = Boolean(originalMedia.import_pending && originalMedia.source_url) && !permanentImportFailure(error);
                  if (retryingImport) {
                    const retryAt = await scheduleImportRetry(store, `${paths.media(orgId, site.id)}/${media.id}`, error);
                    if (retryAt !== null) { deferRetry(retryAt); return { media, copied: false }; }
                  }
                  // A stored file whose copy failed for a passing reason follows the same schedule.
                  const retryingCopy = !retryingImport && transientFileError(error);
                  if (retryingCopy) {
                    const retryAt = await scheduleMigrationRetry(`${paths.media(orgId, site.id)}/${media.id}`, error);
                    if (retryAt !== null) { deferRetry(retryAt); return { media, copied: false }; }
                  }
                  // A refused source, or one that failed every attempt, is set
                  // aside with its reason so the rest of the Site can finish.
                  if (retryingImport || retryingCopy || permanentFileError(error) || (record?.attempts ?? 0) + 1 >= FILE_ATTEMPTS) {
                    await store.updateDoc(`${paths.media(orgId, site.id)}/${media.id}`,
                      { migration_failed: true, migration_error: { ...failure, at: new Date().toISOString(), ...(retryingImport || retryingCopy ? { transient: true } : {}) } });
                    return { media, copied: false, skipped: true };
                  }
                  throw error;
                }
              }; return originalMedia.import_pending ? transfer() : mediaTransfers.run(destination.account_id, transferReservation, transfer); }));
              for (let index = 0; index < results.length; index++) {
                const result = results[index];
                if (result.status === 'rejected') { pending++; fileFailure ??= result.reason; }
                else if (result.value.skipped) failedFiles++;
                else {
                  const media = result.value.media;
                  // Totals count every file in organization storage; only a copy made now needs preparing.
                  if (media.storage?.provider === 'organization_r2' && (media.migration_source || (media.source_url && media.import_pending === false))) {
                    copied++; copiedBytes += media.size_bytes ?? 0;
                  }
                  if (result.value.copied) freshCopies++;
                }
                processed++;
              }
              // Failed files are retried on the next pass. Healthy siblings are
              // durable and never need copying again, even after process loss.
              await checkpoint({ site: site.id, media: group.at(-1)!.id, phase: 'copying' });
            }
          }
          await checkpoint({ site: site.id, media: cursor!.media, phase: 'references' });
        }
        // Rewrite once after the site's copies, not once for every small batch.
        // Aliases are durable, so a crash or concurrent edit can safely retry.
        const replacements = new Map<string, string>();
        for (const media of await store.listDocs<Media>(paths.media(orgId, site.id))) {
          if (media.storage?.state === 'ready') for (const alias of media.source_aliases ?? []) replacements.set(alias, media.cdn_url);
        }
        const referencePaths = replacements.size ? (await contentDocumentPaths(orgId, site.id)).sort() : [];
        for (const referencePath of referencePaths) {
          if (cursor!.reference && referencePath <= cursor!.reference) continue;
          if (Date.now() >= deadline) { await yieldBatch(); return; }
          await checkpoint(cursor!);
          const current = await store.getDoc<Record<string, unknown>>(referencePath);
          if (current) {
            const next = replacePublicationReferences(current, replacements);
            const before = JSON.stringify(current);
            if (JSON.stringify(next) !== before && !await store.compareAndUpdateDoc<Record<string, unknown>>(referencePath,
              value => JSON.stringify(value) === before, next)) pending++;
          }
          await checkpoint({ ...cursor!, reference: referencePath });
        }
        // Only newly copied files need preparing; files already in place keep
        // theirs, so a pass with nothing to move queues no build.
        if (freshCopies > 0) {
          const { requestMediaPreparation } = await import('../media/preparation');
          await requestMediaPreparation(orgId, site.id);
        }
        await checkpoint({ site: site.id, media: '', phase: 'next_site' });
      }
    } finally { target.destroy(); }
    if (fileFailure) {
      await store.compareAndUpdateDoc<Migration>(path, value => value.lease_id === lease, { cursor: null, ...counters(), pass_deferred: 0, pass_retry_at: null, pending_files: pending });
      throw fileFailure;
    }
    const completed = await store.compareAndUpdateDoc<Migration>(path, current => current.lease_id === lease && current.request_id === passRequest,
      // Files that cannot be fetched are set aside with their reason (failed_media);
      // they do not leave the migration failed (FI-10).
      // Pending imports waiting for a planned retry keep the job queued until
      // then; the chain delivers the next pass at retry_at.
      { state: pending ? 'queued' : 'complete', pending_files: pending, failed_files: failedFiles, ...counters(), cursor: null,
        lease_id: null, lease_until: 0, failures: 0, retry_at: pending > deferred ? Date.now() + 5_000 : pending ? Math.max(Date.now() + 5_000, deferredUntil ?? 0) : 0,
        updated_at: new Date().toISOString(), error: skippedError(failedFiles) });
    // A late upload or site opt-in may sort before the saved cursor. Finish this
    // pass, then rescan once for the new request without losing copy progress.
    if (!completed) await store.compareAndUpdateDoc<Migration>(path, current => current.lease_id === lease,
      { state: 'queued', cursor: null, ...counters(), lease_id: null, lease_until: 0, retry_at: 0 });
  } catch (error) {
    if (error instanceof MigrationLeaseLost) return;
    logError('media_migration_failed', error, { org_id: orgId, failures: (acquired.failures ?? 0) + 1 });
    const failures = (acquired.failures ?? 0) + 1;
    const terminal = error instanceof MediaIntegrityError || (error instanceof ConnectionError && error.status < 500) || failures >= 3;
    await store.compareAndUpdateDoc<Migration>(path, current => current.lease_id === lease && current.request_id === acquired.request_id,
      { state: terminal ? 'failed' : 'queued', lease_id: null, lease_until: 0, failures, updated_at: new Date().toISOString(),
        retry_at: terminal ? 0 : Date.now() + failures * 5_000, pending_files: pending,
        error: error instanceof MediaIntegrityError ? 'A media copy could not be verified. The original is unchanged. Retry media migration; if it fails again, check the original file.'
          : error instanceof ConnectionError ? error.message
          : terminal ? 'Media migration paused after three attempts. Check R2 access in Publishing and retry. Existing source files remain available.'
          : 'The transfer was interrupted. Retrying automatically; existing source files remain available.' });
    // Do not let an old failure overwrite a newly requested retry.
    await store.compareAndUpdateDoc<Migration>(path, current => current.lease_id === lease,
      { state: 'queued', lease_id: null, lease_until: 0, retry_at: 0 });
  } finally { clearInterval(heartbeat); }
}

/** Organization work: the public media domain, and the one-time hand-off to every Site when storage first becomes ready. A request queued before per-Site jobs is handed off too. */
async function runOrganizationMediaStep(orgId: string, budgetMs = 45_000) {
  const store = getStore(), path = organizationPath(orgId), lease = randomUUID();
  const acquired = await store.compareAndUpdateDoc<Migration>(path,
    current => ['queued', 'running'].includes(current.state) && current.lease_until < Date.now() && (current.retry_at ?? 0) <= Date.now(),
    { state: 'running', lease_id: lease, lease_until: Date.now() + 120_000 });
  if (!acquired) return;
  const deadline = Date.now() + budgetMs;
  try {
    // A document without scope was queued as one pass over every Site.
    if (acquired.fan_out || acquired.scope !== 'organization') {
      const sites = (await store.listDocs<Site>(paths.sites(orgId))).map(site => site.id).sort();
      for (const siteId of sites) {
        if (acquired.fan_out_cursor && siteId <= acquired.fan_out_cursor) continue;
        if (Date.now() >= deadline) {
          await store.compareAndUpdateDoc<Migration>(path, current => current.lease_id === lease, { state: 'queued', lease_id: null, lease_until: 0, retry_at: 0 });
          return;
        }
        await queueSiteMigration(orgId, siteId);
        // A newer request restarted the hand-off: release it to run from its own cursor.
        if (!await store.compareAndUpdateDoc<Migration>(path, current => current.lease_id === lease && current.request_id === acquired.request_id,
          { fan_out_cursor: siteId, lease_until: Date.now() + 120_000 })) {
          await store.compareAndUpdateDoc<Migration>(path, current => current.lease_id === lease, { state: 'queued', lease_id: null, lease_until: 0, retry_at: 0 });
          return;
        }
        acquired.fan_out_cursor = siteId;
      }
    }
    const connection = await getConnection(orgId, 'cloudflare');
    if (!connectionSummary(connection).media_ready || !connection.cloudflare) throw new ConnectionError('Media access is unavailable. Check R2 access in Publishing.', 409, 'media_not_ready');
    const organization = await getOrganizationDomains(orgId);
    if (organization.media_host && connection.cloudflare.public_bucket) {
      const { preparePublicMediaDomains } = await import('./media-domain');
      await preparePublicMediaDomains(orgId, { account_id: connection.cloudflare.account_id, public_bucket: connection.cloudflare.public_bucket,
        media_host: organization.media_host, website_host: '', site_prefix: '', entries: [] });
    }
    const completed = await store.compareAndUpdateDoc<Migration>(path, current => current.lease_id === lease && current.request_id === acquired.request_id,
      { scope: 'organization', fan_out: false, fan_out_cursor: null, state: 'complete', cursor: null, pending_files: 0, lease_id: null, lease_until: 0, error: null, failures: 0, retry_at: 0, updated_at: new Date().toISOString() });
    // A new request arrived while this ran: run once more for it. A hand-off
    // request reset the cursor itself; a domain request only repeats this step.
    if (!completed) await store.compareAndUpdateDoc<Migration>(path, current => current.lease_id === lease,
      { state: 'queued', cursor: null, lease_id: null, lease_until: 0, retry_at: 0 });
  } catch (error) {
    logError('media_domain_setup_failed', error, { org_id: orgId, failures: (acquired.failures ?? 0) + 1 });
    const failures = (acquired.failures ?? 0) + 1;
    const terminal = (error instanceof ConnectionError && error.status < 500) || failures >= 3;
    await store.compareAndUpdateDoc<Migration>(path, current => current.lease_id === lease && current.request_id === acquired.request_id,
      { state: terminal ? 'failed' : 'queued', lease_id: null, lease_until: 0, failures, retry_at: terminal ? 0 : Date.now() + failures * 5_000,
        error: error instanceof ConnectionError ? error.message
          : terminal ? 'Media domain setup paused after three attempts. Check R2 access in Publishing and retry.'
          : 'Media domain setup was interrupted. Retrying automatically.' });
    await store.compareAndUpdateDoc<Migration>(path, current => current.lease_id === lease,
      { state: 'queued', lease_id: null, lease_until: 0, retry_at: 0 });
  }
}

const activeDelay = (current: Migration | null) => !current || !['queued', 'running'].includes(current.state) ? null
  : Math.max(0, (current.retry_at ?? 0) - Date.now(), current.lease_until - Date.now());

/** How long the follow-up waits after a removal storage did not confirm, a check that got no answer, or its own failure. */
export const SOURCE_CLEANUP_RETRY_MS = 6 * 60 * 60_000;
/** The longest it waits: a failure that does not pass (storage refusing, deletions held) is looked at once a week. */
export const SOURCE_CLEANUP_RETRY_MAX_MS = 7 * 24 * 60 * 60_000;
/** The wait after `failures` passes in a row that left something undone: doubled each time, up to the longest. */
export const sourceCleanupRetryMs = (failures: number) => Math.min(SOURCE_CLEANUP_RETRY_MAX_MS, SOURCE_CLEANUP_RETRY_MS * 2 ** Math.max(0, Math.min(10, failures - 1)));

/** A Site whose files were all stored in the Organization's bucket from the start has no job; the follow-up keeps its state on one. */
const ensureSiteJob = (orgId: string, siteId: string) => getStore().createDocIfMissing(sitePath(orgId, siteId),
  { org_id: orgId, site_id: siteId, scope: 'site', ...NEW_JOB, state: 'complete' });

/**
 * Ask for a Site's follow-up at `dueAt` (milliseconds since epoch), unless it
 * is already asked for earlier. Used when a grace period is started outside
 * the Site's chain (the operator review): the recovery in
 * runPendingMediaMigrations puts the Site on its chain once the time has come.
 */
export async function scheduleSourceCleanup(orgId: string, siteId: string, dueAt: number) {
  await ensureSiteJob(orgId, siteId);
  await getStore().compareAndUpdateDoc<Migration>(sitePath(orgId, siteId),
    current => !current.source_cleanup_pending || !current.source_cleanup_at || current.source_cleanup_at > dueAt,
    { source_cleanup_pending: true, source_cleanup_at: dueAt });
}

/**
 * What follows a Site's copy once nothing is left to copy: its fonts move to
 * the Organization's storage, and earlier copies in platform storage whose
 * grace period is over are removed (platform-leftovers.ts). Bounded and
 * repeatable; a failure is logged and tried again later, each time after a
 * longer wait, and never changes the migration's own state. Returns the delay
 * until it has work again, or null.
 */
async function runSiteStorageFollowUp(orgId: string, siteId: string): Promise<number | null> {
  const store = getStore(), path = sitePath(orgId, siteId);
  const before = await store.getDoc<Migration>(path);
  let dueAt: number | null = null, cursor: string | null = null, failures = 0;
  try {
    const { moveSiteFonts } = await import('../fonts/font-migration');
    const fonts = await moveSiteFonts(orgId, siteId);
    const { runPlatformLeftoverPass } = await import('./platform-leftovers');
    const pass = await runPlatformLeftoverPass(orgId, siteId, { after: before?.source_cleanup_cursor ?? null });
    cursor = pass.next;
    // A pass that stopped for time has not seen everything: its failures are counted when it has.
    failures = pass.failed ? (before?.source_cleanup_failures ?? 0) + 1 : pass.next !== null ? before?.source_cleanup_failures ?? 0 : 0;
    const times = [fonts.retry_at, pass.due_at, pass.next !== null ? Date.now() : null, pass.failed ? Date.now() + sourceCleanupRetryMs(failures) : null]
      .filter((time): time is number => time !== null);
    dueAt = times.length ? Math.min(...times) : null;
  } catch (error) {
    logWarning('media_source_cleanup_failed', error, { org_id: orgId, site_id: siteId });
    failures = (before?.source_cleanup_failures ?? 0) + 1;
    dueAt = Date.now() + sourceCleanupRetryMs(failures);
  }
  // Kept on the Site's job, so a lost chain is found again (runPendingMediaMigrations) and the waits grow across deliveries.
  if (dueAt !== null && !before) await ensureSiteJob(orgId, siteId).catch(ignoreError('media-migration/runSiteStorageFollowUp/createDocIfMissing'));
  await store.compareAndUpdateDoc<Migration>(path, () => true, { source_cleanup_pending: dueAt !== null, source_cleanup_at: dueAt ?? 0, source_cleanup_cursor: cursor, source_cleanup_failures: failures })
    .catch(ignoreError('media-migration/runSiteStorageFollowUp/compareAndUpdateDoc'));
  return dueAt === null ? null : Math.max(0, dueAt - Date.now());
}

/**
 * Called only by trusted workers. With a Site, runs that Site's migration and,
 * once it has nothing left to copy, its follow-up (fonts, earlier copies in
 * platform storage); without, the Organization step and pending media
 * preparation. Returns a delay for continued work, or null when finished.
 */
export async function executeMediaMigration(orgId: string, siteId?: string): Promise<number | null> {
  if (siteId) {
    await runMediaMigrationBatch(orgId, siteId);
    const delay = activeDelay(await getStore().getDoc<Migration>(sitePath(orgId, siteId)));
    if (delay !== null) return delay;
    // A Site being transferred keeps its files and records as they are. Its job
    // is marked, so the follow-up is asked for again once the move has finished.
    if (await siteFrozen(orgId, siteId)) {
      await getStore().compareAndUpdateDoc<Migration>(sitePath(orgId, siteId), () => true, { source_cleanup_pending: true, source_cleanup_at: Date.now() })
        .catch(ignoreError('media-migration/executeMediaMigration/compareAndUpdateDoc'));
      return null;
    }
    return runSiteStorageFollowUp(orgId, siteId);
  }
  await runOrganizationMediaStep(orgId);
  const { runPendingMediaPreparation } = await import('../media/preparation');
  const preparing = await runPendingMediaPreparation(orgId);
  return activeDelay(await getStore().getDoc<Migration>(organizationPath(orgId))) ?? (preparing ? 10000 : null);
}

/** Recovery for migrations whose chain was lost: requeue each one on its chain. */
export async function runPendingMediaMigrations() {
  const { runPendingMediaPreparation } = await import('../media/preparation');
  await runPendingMediaPreparation();
  for (const migration of await getStore().listDocs<Migration>('publishing_media_migrations', {
    filters: [{ field: 'state', op: 'in', value: ['queued', 'running'] }],
  })) {
    if (migration.lease_until > Date.now() || (migration.retry_at ?? 0) > Date.now()) continue;
    const siteId = migration.scope === 'site' ? migration.site_id : undefined;
    const { enqueueMediaMigration } = await import('./media-migration-queue');
    await enqueueMediaMigration(migration.org_id, 0, siteId);
  }
  // Finished Sites whose follow-up is due (a grace period ended) and whose chain no longer delivers.
  // The chain joins a delivery that is still pending, so asking again costs nothing.
  for (const migration of await getStore().listDocs<Migration>('publishing_media_migrations', {
    filters: [{ field: 'source_cleanup_pending', op: '==', value: true }],
  })) {
    if (migration.scope !== 'site' || !migration.site_id || !migration.source_cleanup_at || migration.source_cleanup_at > Date.now()) continue;
    if (['queued', 'running'].includes(migration.state)) continue;
    const { enqueueMediaMigration } = await import('./media-migration-queue');
    await enqueueMediaMigration(migration.org_id, 0, migration.site_id);
  }
}
