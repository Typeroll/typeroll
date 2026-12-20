// The files a publication published, from the list it already records.
//
// Before the upload, every customer publication saves the built site's file
// list (route, SHA-256 and size of every file, the old addresses it redirects
// to a file and the previous addresses it no longer serves) to the
// Organization's private build storage: `git_publication.static_checks_key`.
// The coordinator and the build engine verify the deployment against that list.
// This module reads the same list, so an agent can see that every file got
// there without requesting the site, and compares it with the previous
// publication's list to mark what changed.
//
// Nothing here requests a published address.

import { fallBack } from '../runtime/error-log';
import type { ChangedPagesRecord, DeployJob, PublishedFilesSummary } from '@typeroll/shared';
import type { StaticCheck } from '../builds/verification';
import { ConnectionError } from './connections';

/** At most this many changed pages are stored on a job; `list_published_files` lists them all. */
export const MAX_CHANGED_PAGES = 200;
export const DEFAULT_FILE_PAGE = 500;
export const MAX_FILE_PAGE = 2000;
const MARKER = '/.well-known/typeroll/publication.json';

export type PublishedFileKind = 'page' | 'file' | 'redirect' | 'removed';
export type PublishedFileChange = 'added' | 'changed' | 'unchanged' | 'removed';

export interface PublishedFile {
  /** The public path, as visitors request it. */
  path: string;
  kind: PublishedFileKind;
  /** The file's SHA-256 (hex); for a redirect, the bytes of the file it redirects to. Null for a removed address. */
  sha256: string | null;
  size: number | null;
  /** A redirect's target path. */
  redirect_target?: string;
  /** Only when the previous publication's list was available. */
  change?: PublishedFileChange;
}

/**
 * A path the build wrote as HTML: `index.html` becomes `/dir/`, `page.html` becomes `/page`. Any other name with an
 * extension is a file, also one with `_` or `-` in it such as Pagefind's `.pf_fragment` and `.pf_index`.
 */
export function isPagePath(route: string): boolean {
  if (route === MARKER) return false;
  const last = route.slice(route.lastIndexOf('/') + 1);
  return last === '' || !/\.[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/.test(last);
}

function kindOf(check: StaticCheck): PublishedFileKind {
  if (check.status === 404) return 'removed';
  if (check.redirect_target) return 'redirect';
  return isPagePath(check.route) ? 'page' : 'file';
}

function servedBefore(previous: StaticCheck[]) {
  return new Map(previous.filter(check => check.status === 200).map(check => [check.route, check]));
}

/**
 * The list with the pages of the previous publication that are gone from it. The build's checks leave an address out
 * when a redirect answers it, also the one a removed page gets (removed-page-redirects.ts); it is removed all the same.
 */
function withForwardedPages(checks: StaticCheck[], before: Map<string, StaticCheck> | null): StaticCheck[] {
  if (!before) return checks;
  const bare = (route: string) => route.replace(/\/$/, '');
  const listed = new Set(checks.map(check => bare(check.route)));
  return [...checks, ...[...before.values()].filter(check => !check.redirect_target && isPagePath(check.route) && !listed.has(bare(check.route))).map(check => ({ route: check.route, status: 404 as const }))];
}

function changeOf(check: StaticCheck, before: Map<string, StaticCheck>): PublishedFileChange {
  if (check.status === 404) return 'removed';
  const prior = before.get(check.route);
  if (!prior) return 'added';
  return prior.sha256 === check.sha256 && (prior.redirect_target ?? null) === (check.redirect_target ?? null) ? 'unchanged' : 'changed';
}

/** Rules in a Pages `_redirects` file: every non-empty line that is not a comment. */
export function redirectRuleCount(text: string | undefined | null): number {
  return (text ?? '').split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#')).length;
}

/**
 * The counts recorded on the job (`published_files`) and the changed pages
 * (`changed_pages`), from the list the publication saved and the previous
 * publication's list. `previous` is null when there was none to compare with.
 */
export function summarizePublishedFiles(checks: StaticCheck[], previous: StaticCheck[] | null, options: { previousPublicationId?: string | null; redirectRules?: number; candidateChecks?: number | null; candidateSampled?: boolean; publicProbes?: number | null; now?: string } = {}): { published_files: PublishedFilesSummary; changed_pages: ChangedPagesRecord } {
  const before = previous ? servedBefore(previous) : null;
  let pages = 0, files = 0, fileRedirects = 0, removed = 0, bytes = 0, sized = true;
  const changes = { added_pages: 0, changed_pages: 0, removed_pages: 0, added_files: 0, changed_files: 0, removed_files: 0 };
  const changedPages: ChangedPagesRecord['pages'] = [];
  for (const check of withForwardedPages(checks, before)) {
    const kind = kindOf(check);
    if (kind === 'removed') removed++;
    else if (kind === 'redirect') fileRedirects++;
    else {
      if (kind === 'page') pages++; else files++;
      if (typeof check.size === 'number') bytes += check.size; else sized = false;
    }
    if (!before || kind === 'redirect') continue;
    const change = changeOf(check, before);
    if (change === 'unchanged') continue;
    const page = kind === 'page' || (kind === 'removed' && isPagePath(check.route));
    if (page) {
      changes[change === 'added' ? 'added_pages' : change === 'changed' ? 'changed_pages' : 'removed_pages']++;
      changedPages.push({ path: check.route, change: change as 'added' | 'changed' | 'removed' });
    } else if (check.route !== MARKER) {
      changes[change === 'added' ? 'added_files' : change === 'changed' ? 'changed_files' : 'removed_files']++;
    }
  }
  const previousPublicationId = previous ? options.previousPublicationId ?? null : null;
  return {
    published_files: { format: 1, recorded_at: options.now ?? new Date().toISOString(), pages, files, bytes: sized ? bytes : null, file_redirects: fileRedirects,
      redirect_rules: options.redirectRules ?? 0, removed, previous_publication_id: previousPublicationId,
      candidate_checks: options.candidateChecks ?? null, ...(options.candidateSampled ? { candidate_sampled: true } : {}), public_probes: options.publicProbes ?? null, changes: before ? changes : null },
    changed_pages: { compared: !!before, previous_publication_id: previousPublicationId, total: changedPages.length,
      added: changes.added_pages, changed: changes.changed_pages, removed: changes.removed_pages,
      pages: changedPages.slice(0, MAX_CHANGED_PAGES), truncated: changedPages.length > MAX_CHANGED_PAGES },
  };
}

export interface PublishedFilesQuery {
  cursor?: string | null;
  limit?: number | null;
  /** Only files that are new, changed or removed since the previous publication. */
  changed_only?: boolean;
  kind?: PublishedFileKind | 'all' | null;
  /** Only paths that start with this prefix, e.g. `/blog/`. */
  prefix?: string | null;
}

const KINDS = new Set(['page', 'file', 'redirect', 'removed', 'all']);

/** The query of the file list routes; an unknown kind or a malformed limit is refused, not ignored. */
export function publishedFilesQuery(params: URLSearchParams): PublishedFilesQuery {
  const kind = params.get('kind');
  if (kind !== null && !KINDS.has(kind)) throw new ConnectionError('kind must be page, file, redirect, removed or all.', 400, 'invalid_kind');
  const limit = params.get('limit');
  if (limit !== null && !/^\d{1,5}$/.test(limit)) throw new ConnectionError(`limit must be a whole number from 1 to ${MAX_FILE_PAGE}.`, 400, 'invalid_limit');
  const prefix = params.get('prefix');
  if (prefix !== null && !prefix.startsWith('/')) throw new ConnectionError('prefix must start with /.', 400, 'invalid_prefix');
  return { cursor: params.get('cursor'), limit: limit === null ? null : Number(limit), changed_only: ['1', 'true'].includes(params.get('changed_only') ?? ''),
    kind: kind as PublishedFilesQuery['kind'], prefix };
}

function encodeCursor(path: string) { return Buffer.from(path, 'utf8').toString('base64url'); }
function decodeCursor(cursor: string): string {
  const path = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!path.startsWith('/') || encodeCursor(path) !== cursor) throw new ConnectionError('The cursor is not one this list returned.', 400, 'invalid_cursor');
  return path;
}

/**
 * One page of the file list, sorted by path. The cursor is the last path
 * returned, so a page stays stable however large the list is.
 */
export function publishedFilesPage(checks: StaticCheck[], previous: StaticCheck[] | null, query: PublishedFilesQuery = {}) {
  const limit = Math.min(MAX_FILE_PAGE, Math.max(1, Math.floor(Number(query.limit) || DEFAULT_FILE_PAGE)));
  if (query.changed_only && !previous) throw new ConnectionError('There is no previous publication to compare with, so no file is marked as changed. List the files without changed_only.', 409, 'published_files_not_compared');
  const after = query.cursor ? decodeCursor(query.cursor) : null;
  const before = previous ? servedBefore(previous) : null;
  const kind = query.kind && query.kind !== 'all' ? query.kind : null;
  const sorted = withForwardedPages(checks, before).slice().sort((a, b) => a.route < b.route ? -1 : a.route > b.route ? 1 : 0);
  const matching: PublishedFile[] = [];
  for (const check of sorted) {
    if (query.prefix && !check.route.startsWith(query.prefix)) continue;
    const fileKind = kindOf(check);
    if (kind && fileKind !== kind) continue;
    const change = before ? changeOf(check, before) : undefined;
    if (query.changed_only && change === 'unchanged') continue;
    matching.push({ path: check.route, kind: fileKind, sha256: check.status === 404 ? null : check.sha256 ?? null, size: check.status === 404 ? null : check.size ?? null,
      ...(check.redirect_target ? { redirect_target: check.redirect_target } : {}), ...(change ? { change } : {}) });
  }
  const start = after === null ? 0 : matching.findIndex(file => file.path > after);
  const files = start < 0 ? [] : matching.slice(start, start + limit);
  const more = start >= 0 && start + limit < matching.length;
  return { total: matching.length, files, next_cursor: more ? encodeCursor(files[files.length - 1]!.path) : null, compared: !!before };
}

type PublicationRecord = { static_checks_key?: string | null; previous_static_checks_key?: string | null; publication_id?: string };

/** Why a job has no file list to read, or null when it has one. */
export function publishedFilesUnavailable(job: DeployJob & { git_publication?: PublicationRecord }): { code: string; message: string } | null {
  const key = job.git_publication?.static_checks_key;
  if (key && /^builds\/[^/]+\/checks\/[a-f0-9]{64}\.json$/.test(key)) return null;
  if (job.dry_run) return { code: 'published_files_unavailable', message: 'A dry run publishes nothing, so it has no file list.' };
  if (job.status === 'queued' || job.status === 'running') return { code: 'published_files_pending', message: 'The file list is recorded once the build has finished; read it again when the job has progressed.' };
  return { code: 'published_files_unavailable', message: 'This job recorded no file list: it stopped before its build finished, published nothing new, or was published in a mode that does not record one.' };
}

/** Read a job's file list and the previous publication's, from the Organization's build storage. */
export async function readPublishedFiles(org: string, job: DeployJob & { git_publication?: PublicationRecord }, query: PublishedFilesQuery) {
  const unavailable = publishedFilesUnavailable(job);
  if (unavailable) throw new ConnectionError(unavailable.message, 409, unavailable.code);
  const { buildStorage } = await import('../builds/storage');
  const publication = job.git_publication!;
  const previousKey = publication.previous_static_checks_key && /^builds\/[^/]+\/checks\/[a-f0-9]{64}\.json$/.test(publication.previous_static_checks_key) ? publication.previous_static_checks_key : null;
  const { checks, previous } = await buildStorage(org, async storage => {
    const parse = async (key: string) => JSON.parse((await storage.read(key, 32 * 1024 * 1024)).toString('utf8')) as StaticCheck[];
    return { checks: await parse(publication.static_checks_key!), previous: previousKey ? await parse(previousKey).catch(fallBack('published-files/readPublishedFiles/parse', null)) : null };
  });
  if (!Array.isArray(checks)) throw new ConnectionError('The recorded file list could not be read.', 409, 'published_files_unavailable');
  const page = publishedFilesPage(checks, Array.isArray(previous) ? previous : null, query);
  return {
    job_id: job.id, job_status: job.status, publication_id: publication.publication_id ?? null,
    previous_publication_id: page.compared ? job.published_files?.previous_publication_id ?? null : null,
    summary: job.published_files ?? null,
    ...page,
    note: job.status === 'succeeded'
      ? 'This is the list the publication verified: see publication_receipt.checks.published_files for what was compared where. There is no need to request these files to confirm they arrived.'
      : 'This job has not succeeded: the list is what the build produced, not proof that it is live.',
  };
}
