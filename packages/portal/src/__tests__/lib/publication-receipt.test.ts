// The publication receipt: only what the publication recorded counts as
// verified; a check that did not run or left no record says so.
import { describe, expect, it } from 'vitest';
import type { DeployJob } from '@typeroll/shared';
import { publicationReceipt, withPublicationReceipt, REVIEW_REQUEST_POLICY } from '../../lib/publishing/publication-receipt';

const base: DeployJob = { id: 'job-1', version_id: 'main', environment: 'production', status: 'succeeded', started_at: '2026-12-16T09:00:00.000Z', finished_at: '2026-12-16T09:40:00.000Z', deploy_url: 'https://www.example.com' };

/** A large publication as the pipeline records it today: about 2,000 pages and 3,000 media files. */
function recordedJob(): DeployJob & Record<string, unknown> {
  return {
    ...base,
    render_report: { format: 1, mode: 'partial', rendered: 40, reused: 1960, total: 2000, removed: 1, reason: 'changed' },
    seo_report: { version: 1, publication_id: 'pub-2', artifact_tree_sha256: 'a', source_sha256: 'b', configuration_sha256: 'c', checked_pages: 2000, passed: true, error_count: 0, warning_count: 0, errors: [], warnings: [] },
    build_receipt_at: '2026-12-16T09:20:00.000Z',
    link_check: { checked_at: '2026-12-16T09:01:00.000Z', checked_links: 48000, unique_internal_links: 2100, routes: 2000, errors: 0, warnings: 0 },
    published_files: { format: 1, recorded_at: '2026-12-16T09:20:00.000Z', pages: 2000, files: 13300, bytes: 900_000_000, file_redirects: 12, redirect_rules: 12, removed: 1,
      previous_publication_id: 'pub-1', candidate_checks: 60, public_probes: 16, changes: { added_pages: 2, changed_pages: 38, removed_pages: 1, added_files: 10, changed_files: 0, removed_files: 0 } },
    changed_pages: { compared: true, previous_publication_id: 'pub-1', total: 41, added: 2, changed: 38, removed: 1, truncated: false,
      pages: [{ path: '/gone/', change: 'removed' }, ...Array.from({ length: 40 }, (_, index) => ({ path: `/p${index}/`, change: index < 2 ? 'added' as const : 'changed' as const }))] },
    static_verifications: [{ origin: 'https://abc.site-project.pages.dev', scope: 'candidate', checked: 16, checked_at: '2026-12-16T09:30:00.000Z' },
      { origin: 'https://www.example.com', scope: 'public', checked: 16, checked_at: '2026-12-16T09:38:00.000Z' }],
    git_publication: { publication_id: 'pub-2', website_host: 'www.example.com', candidate_verified_id: 'dep-1', candidate_prepared_at: '2026-12-16T09:31:00.000Z',
      public_media_receipt: { scope: 's', verified_at: '2026-12-16T09:25:00.000Z', checked: 2959, reused: 407, duration_ms: 90000 } },
    media_check: { status: 'ok', checked: 12, failing: [], checked_at: '2026-12-16T09:39:00.000Z' },
  };
}

describe('publicationReceipt', () => {
  it('is null until the job succeeded, and for dry runs', () => {
    expect(publicationReceipt({ ...base, status: 'running' })).toBeNull();
    expect(publicationReceipt({ ...base, status: 'failed' })).toBeNull();
    expect(publicationReceipt({ ...base, dry_run: true })).toBeNull();
    expect(withPublicationReceipt({ ...base, status: 'queued' })).not.toHaveProperty('publication_receipt');
  });

  it('lists pages, links, files, media and redirects with count, result and time from what the publication recorded', () => {
    const receipt = publicationReceipt(recordedJob())!;
    expect(receipt).toMatchObject({ job_id: 'job-1', publication_id: 'pub-2', website: 'https://www.example.com' });
    expect(receipt.checks.pages).toMatchObject({ status: 'passed', count: 2000, checked_at: '2026-12-16T09:20:00.000Z' });
    expect(receipt.checks.internal_links).toMatchObject({ status: 'passed', count: 48000, checked_at: '2026-12-16T09:01:00.000Z' });
    expect(receipt.checks.internal_links.details.external_links).toBe('not_checked');
    expect(receipt.checks.published_files).toMatchObject({ status: 'passed', count: 15300, checked_at: '2026-12-16T09:38:00.000Z' });
    expect(receipt.checks.media).toMatchObject({ status: 'passed', count: 3366, checked_at: '2026-12-16T09:39:00.000Z' });
    expect(receipt.checks.media.details).toMatchObject({ downloaded_and_compared: 2959, reused_recent_checks: 407 });
    expect(receipt.checks.redirects).toMatchObject({ status: 'passed', count: 12 });
    expect(receipt.all_verified).toBe(true);
  });

  it('says when the engine compared a sample of the changes', () => {
    const job = recordedJob();
    expect(publicationReceipt(job)!.checks.published_files.summary).toMatch(/compared 60 new, changed or removed entries byte for byte/);
    job.published_files = { ...job.published_files!, candidate_checks: 100, candidate_sampled: true };
    // Cloudflare already serves an ordinary publication when this check finishes.
    expect(publicationReceipt(job)!.checks.published_files.summary).not.toMatch(/before it went live/i);
    expect(publicationReceipt(job)!.checks.published_files.summary).toMatch(/compared 100 addresses byte for byte at the exact deployment: .* and a sample of the other new, changed and removed ones\./);
  });

  it('marks the changed pages, sampling only pages that still exist', () => {
    const receipt = publicationReceipt(recordedJob())!;
    expect(receipt.changed_pages).toMatchObject({ compared: true, total: 41, added: 2, changed: 38, removed: 1, truncated: true });
    expect(receipt.changed_pages!.sample).toHaveLength(20);
    expect(receipt.changed_pages!.sample).not.toContain('/gone/');
    expect(receipt.changed_pages!.list).toBe('list_published_files job_id=job-1 changed_only=true kind=page');
  });

  it('leaves visual review, content and external links to the reviewer with sample sizes and a request limit', () => {
    const receipt = publicationReceipt(recordedJob())!;
    expect(receipt.remaining_checks.map(item => [item.check, item.sample_size])).toEqual([['visual_review', 25], ['content_correctness', 20], ['external_links', 10]]);
    expect(receipt.request_policy).toEqual(REVIEW_REQUEST_POLICY);
    expect(receipt.request_policy.max_concurrent_requests).toBeLessThanOrEqual(2);
  });

  it('says not_recorded, never passed, for an older job that recorded only the build', () => {
    const receipt = publicationReceipt({ ...base, render_report: { format: 1, mode: 'full', rendered: 10, reused: 0, total: 10, removed: 0, reason: 'first' } })!;
    expect(receipt.checks.pages.status).toBe('not_recorded');
    expect(receipt.checks.pages.count).toBe(10);
    for (const name of ['internal_links', 'media', 'redirects'] as const) expect(receipt.checks[name]).toMatchObject({ status: 'not_recorded', count: null, checked_at: null });
    expect(receipt.checks.published_files).toMatchObject({ status: 'not_checked', count: null });
    expect(receipt.all_verified).toBe(false);
    expect(receipt.changed_pages).toBeNull();
    const unverified = receipt.remaining_checks.find(item => item.check === 'unverified_checks')!;
    expect(unverified.why).toContain('internal_links');
    expect(unverified.why).toContain('media');
  });

  it('says not_checked for links on a domain change, which republishes the previous publication', () => {
    const receipt = publicationReceipt({ ...recordedJob(), link_check: undefined, publication_intent: 'domain_prepare' } as DeployJob)!;
    expect(receipt.checks.internal_links.status).toBe('not_checked');
    expect(receipt.all_verified).toBe(false);
  });

  it('reports a deployment that was never checked at the public address as partial', () => {
    const job = recordedJob();
    job.static_verifications = job.static_verifications!.filter(item => item.scope === 'candidate');
    expect(publicationReceipt(job)!.checks.published_files.status).toBe('partial');
  });

  it('reports home page images that were not served as a failed media check', () => {
    const job = { ...recordedJob(), media_check: { status: 'failing', checked: 12, failing: [{ url: 'https://media.example.com/a.jpg', http_status: 404 }], checked_at: '2026-12-16T09:39:00.000Z' } };
    expect(publicationReceipt(job)!.checks.media.status).toBe('failed');
  });

  it('says partial for redirect rules that are deployed but not requested one by one, and adds a redirect sample', () => {
    const job = recordedJob();
    job.published_files = { ...job.published_files!, redirect_rules: 40, file_redirects: 12 };
    const receipt = publicationReceipt(job)!;
    expect(receipt.checks.redirects).toMatchObject({ status: 'partial', count: 40 });
    expect(receipt.checks.redirects.details.rules_not_requested).toBe(28);
    expect(receipt.remaining_checks.find(item => item.check === 'redirect_sample')?.sample_size).toBe(10);
  });

  it('counts overflow rules only as verified when their check finished, and redirect hosts by their answer', () => {
    const job = { ...recordedJob(), redirect_overflow_checks: { total: 5000, changed: 10, checked: 10, reused: 4990, sampled: 20 }, redirect_checks: [{ host: 'example.com', ok: true, status: 301, checked_at: '2026-12-16T09:37:00.000Z' }] };
    expect(publicationReceipt(job)!.checks.redirects.status).toBe('failed');
    const verified = publicationReceipt({ ...job, redirect_overflow_checks: { ...job.redirect_overflow_checks, checked_at: '2026-12-16T09:36:00.000Z' } } as DeployJob)!;
    expect(verified.checks.redirects).toMatchObject({ status: 'passed', count: 5012, checked_at: '2026-12-16T09:37:00.000Z' });
  });

  it('says not_applicable for a publication without redirects', () => {
    const job = recordedJob();
    job.published_files = { ...job.published_files!, redirect_rules: 0, file_redirects: 0 };
    expect(publicationReceipt(job)!.checks.redirects.status).toBe('not_applicable');
  });

  it('marks link warnings and editorial warnings as passed with warnings', () => {
    const job = recordedJob();
    job.link_check = { ...job.link_check!, warnings: 3 };
    job.seo_report = { ...job.seo_report!, warning_count: 2 };
    const receipt = publicationReceipt(job)!;
    expect(receipt.checks.internal_links.status).toBe('passed_with_warnings');
    expect(receipt.checks.pages.status).toBe('passed_with_warnings');
    expect(receipt.all_verified).toBe(false);
  });

  it('asks for a smaller sample when nothing changed, and for a broader one on a first publication', () => {
    const unchangedPages = recordedJob();
    unchangedPages.changed_pages = { ...unchangedPages.changed_pages!, total: 0, added: 0, changed: 0, removed: 0, pages: [] };
    expect(publicationReceipt(unchangedPages)!.remaining_checks.find(item => item.check === 'visual_review')!.sample_size).toBe(5);
    const first = recordedJob();
    first.changed_pages = { compared: false, previous_publication_id: null, total: 0, added: 0, changed: 0, removed: 0, pages: [], truncated: false };
    expect(publicationReceipt(first)!.remaining_checks.find(item => item.check === 'visual_review')!.sample_size).toBe(10);
  });

  it('says so when nothing new was published', () => {
    const receipt = publicationReceipt({ ...base, phase: 'unchanged' })!;
    expect(receipt).toMatchObject({ unchanged: true, all_verified: false, remaining_checks: [] });
    expect(receipt.note).toMatch(/Nothing new was published/);
  });
});
