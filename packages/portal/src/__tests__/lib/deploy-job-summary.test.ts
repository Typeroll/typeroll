import { describe, expect, it } from 'vitest';
import { DeployListQueryError, pageDeployJobs, summarizeDeployJob } from '../../lib/deploy/job-summary';

const issue = { code: 'list_destination_repeated', url: 'https://example.invalid/a/', message: 'Destination repeated' };

describe('deploy job summary', () => {
  it('leaves the long lists out and keeps their counts', () => {
    const job: any = {
      id: 'job', status: 'succeeded', warnings: ['kept'],
      seo_report: { passed: true, checked_pages: 3, error_count: 0, warning_count: 2, errors: [], warnings: [issue, issue] },
      link_warnings: [{ code: 'link_redirected', href: '/a' }], link_warnings_total: 1,
      changed_pages: { compared: true, total: 1, added: 0, changed: 1, removed: 0, pages: [{ path: '/a/', change: 'changed' }], truncated: false },
    };
    const summary: any = summarizeDeployJob(job);
    expect(summary.seo_report).toEqual({ passed: true, checked_pages: 3, error_count: 0, warning_count: 2 });
    expect('link_warnings' in summary).toBe(false);
    expect(summary.link_warnings_total).toBe(1);
    expect(summary.changed_pages).toEqual({ compared: true, total: 1, added: 0, changed: 1, removed: 0, truncated: false });
    expect(summary.details_omitted).toEqual(['seo_report.warnings', 'link_warnings', 'changed_pages.pages']);
    expect(summary.warnings).toEqual(['kept']);
    // The stored job is not changed.
    expect(job.seo_report.warnings).toHaveLength(2);
    expect(job.link_warnings).toHaveLength(1);
  });

  it('counts findings a report did not count itself', () => {
    const summary: any = summarizeDeployJob({ id: 'job', status: 'failed', seo_report: { errors: [issue], warnings: [] }, link_warnings: [{}, {}] } as any);
    expect(summary.seo_report).toEqual({ error_count: 1, warning_count: 0 });
    expect(summary.link_warnings_total).toBe(2);
    expect(summary.details_omitted).toEqual(['seo_report.errors', 'link_warnings']);
  });

  it('answers a job without such lists unchanged', () => {
    const job: any = { id: 'job', status: 'queued', changed_pages: { compared: false }, seo_report: null };
    expect(summarizeDeployJob(job)).toEqual(job);
    expect(summarizeDeployJob({ id: 'empty', status: 'succeeded', link_warnings: [] } as any)).toEqual({ id: 'empty', status: 'succeeded', link_warnings_total: 0 });
  });
});

describe('the deploy list in pages', () => {
  // 50 summaries of a large site were still 800 KB, more than an AI client reads in one answer.
  const jobs = Array.from({ length: 23 }, (_, index) => ({ id: `job-${String(index).padStart(2, '0')}`, started_at: `2026-12-${String(1 + Math.floor(index / 2)).padStart(2, '0')}T10:00:00.000Z` }));

  it('answers ten jobs, newest first, and the rest page by page without a gap or a repeat', () => {
    const first = pageDeployJobs(jobs, {});
    expect(first.jobs.map(job => job.id)).toEqual(['job-22', 'job-21', 'job-20', 'job-19', 'job-18', 'job-17', 'job-16', 'job-15', 'job-14', 'job-13']);
    expect(first.total).toBe(23);
    const seen = [...first.jobs];
    for (let cursor = first.next_cursor; cursor;) { const page = pageDeployJobs(jobs, { cursor, limit: '7' }); seen.push(...page.jobs); cursor = page.next_cursor; }
    // Two jobs share every start time, so the cursor has to tell them apart.
    expect(seen.map(job => job.id)).toEqual([...jobs].reverse().map(job => job.id));
  });

  it('keeps later pages in place when a job is queued meanwhile', () => {
    const first = pageDeployJobs(jobs, { limit: 5 });
    const second = pageDeployJobs([...jobs, { id: 'job-new', started_at: '2026-12-31T10:00:00.000Z' }], { limit: 5, cursor: first.next_cursor });
    expect(second.jobs.map(job => job.id)).toEqual(['job-17', 'job-16', 'job-15', 'job-14', 'job-13']);
  });

  it('says the last page is the last, and lists jobs without a start time last', () => {
    const page = pageDeployJobs([{ id: 'b' }, { id: 'a', started_at: '2026-12-01T10:00:00.000Z' }], { limit: 50 });
    expect(page).toEqual({ jobs: [{ id: 'a', started_at: '2026-12-01T10:00:00.000Z' }, { id: 'b' }], total: 2, next_cursor: null });
  });

  it.each([['limit', { limit: '0' }, 'invalid_limit'], ['limit', { limit: '51' }, 'invalid_limit'], ['limit', { limit: 'many' }, 'invalid_limit'], ['cursor', { cursor: 'not-a-cursor' }, 'invalid_cursor']])('refuses a %s it cannot read', (_name, query, code) => {
    let error: unknown;
    try { pageDeployJobs(jobs, query); } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(DeployListQueryError);
    expect((error as DeployListQueryError).code).toBe(code);
  });

  it('leaves the publication bookkeeping out of a summary', () => {
    const summary: any = summarizeDeployJob({ id: 'job', status: 'succeeded', git_publication: { snapshot_digest: 'x' } } as any);
    expect('git_publication' in summary).toBe(false);
    expect(summary.details_omitted).toEqual(['git_publication']);
  });
});
