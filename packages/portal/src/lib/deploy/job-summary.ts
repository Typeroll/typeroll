import type { DeployJob } from '@typeroll/shared';

/**
 * A deploy job as a job list answers it. The per-item lists (every publication
 * check finding, every link warning, every changed page) made a list of 50 jobs
 * megabytes large; their counts stay, and the job itself
 * (GET /api/v1/sites/{siteId}/deploys/{jobId}) answers the lists.
 */
export function summarizeDeployJob<T extends DeployJob>(job: T): T & { details_omitted?: string[] } {
  const source = job as Record<string, any>;
  const summary: Record<string, any> = { ...source };
  const omitted: string[] = [];
  const report = source.seo_report;
  if (report && typeof report === 'object' && (Array.isArray(report.errors) || Array.isArray(report.warnings))) {
    const { errors, warnings, ...counts } = report;
    summary.seo_report = { ...counts, error_count: counts.error_count ?? errors?.length ?? 0, warning_count: counts.warning_count ?? warnings?.length ?? 0 };
    if (errors?.length) omitted.push('seo_report.errors');
    if (warnings?.length) omitted.push('seo_report.warnings');
  }
  if (Array.isArray(source.link_warnings)) {
    delete summary.link_warnings;
    summary.link_warnings_total = source.link_warnings_total ?? source.link_warnings.length;
    if (source.link_warnings.length) omitted.push('link_warnings');
  }
  const pages = source.changed_pages;
  if (pages && typeof pages === 'object' && Array.isArray(pages.pages)) {
    const { pages: list, ...totals } = pages;
    summary.changed_pages = totals;
    if (list.length) omitted.push('changed_pages.pages');
  }
  // The publication's own bookkeeping (source snapshot, commits, checkpoints): a third of a job, and of use only for one job.
  if (source.git_publication && typeof source.git_publication === 'object') {
    delete summary.git_publication;
    omitted.push('git_publication');
  }
  if (omitted.length) summary.details_omitted = omitted;
  return summary as T & { details_omitted?: string[] };
}

export const DEPLOY_LIST_DEFAULT_LIMIT = 10;
export const DEPLOY_LIST_MAX_LIMIT = 50;

export class DeployListQueryError extends Error {
  constructor(message: string, readonly code: 'invalid_cursor' | 'invalid_limit') { super(message); }
}

interface Listed { id?: string; started_at?: string }
const position = (job: Listed): [string, string] => [job.started_at ?? '', job.id ?? ''];
/** Newest first; jobs started at the same moment by id, so a page boundary between them is stable. */
const newestFirst = (a: Listed, b: Listed): number => position(b)[0].localeCompare(position(a)[0]) || position(b)[1].localeCompare(position(a)[1]);
const encodeCursor = (job: Listed): string => Buffer.from(JSON.stringify(position(job)), 'utf8').toString('base64url');

function decodeCursor(cursor: string): [string, string] {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(value) && value.length === 2 && value.every(part => typeof part === 'string')) return value as [string, string];
  } catch { /* refused below */ }
  throw new DeployListQueryError('The cursor is not one this list returned.', 'invalid_cursor');
}

/**
 * One page of a site's deploy jobs, newest first. The cursor is the position
 * (start time, id) of the last job of the previous page, so a job queued while
 * someone pages does not shift the pages after it.
 */
export function pageDeployJobs<T extends Listed>(jobs: readonly T[], query: { cursor?: string | null; limit?: string | number | null }): { jobs: T[]; total: number; next_cursor: string | null } {
  const limit = query.limit === undefined || query.limit === null || query.limit === '' ? DEPLOY_LIST_DEFAULT_LIMIT : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > DEPLOY_LIST_MAX_LIMIT) throw new DeployListQueryError(`limit must be a whole number from 1 to ${DEPLOY_LIST_MAX_LIMIT}.`, 'invalid_limit');
  const sorted = [...jobs].sort(newestFirst);
  const after = query.cursor ? decodeCursor(query.cursor) : null;
  const rest = after ? sorted.filter(job => newestFirst({ started_at: after[0], id: after[1] }, job) < 0) : sorted;
  const page = rest.slice(0, limit);
  return { jobs: page, total: sorted.length, next_cursor: rest.length > page.length ? encodeCursor(page[page.length - 1]!) : null };
}
