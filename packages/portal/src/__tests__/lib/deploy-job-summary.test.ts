import { describe, expect, it } from 'vitest';
import { summarizeDeployJob } from '../../lib/deploy/job-summary';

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
