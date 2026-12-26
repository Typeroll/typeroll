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
  if (omitted.length) summary.details_omitted = omitted;
  return summary as T & { details_omitted?: string[] };
}
