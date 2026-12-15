import { describe, expect, it } from 'vitest';
import { failureValidationIssues, validationIssuesFromReport } from '../../lib/publishing/validation-issues';
import { customerDeployError } from '../../lib/publishing/customer-messages';

// The validation report every engine that validates publications already sends: at most 100 errors, the full count separately.
const unnamed = (page: number) => ({ code: 'image_link_unnamed', url: `https://example.com/import/page-${page}/`, message: `Image link has no accessible name: /partner-${page % 2}`,
  remediation: 'Supply meaningful image alt, image_alt_field, or a card title.', source: { file: `import/page-${page}/index.html`, line: 12, element: 'a', block_id: `block-${page}`, page_id: `page-${page}` } });
const report = (count: number) => ({ version: 1, passed: false, error_count: count, warning_count: 0, errors: Array.from({ length: Math.min(100, count) }, (_, index) => unnamed(index)), warnings: [] });

describe('validation issues from a build report', () => {
  it('lists every reported finding with page, block and field, and the total', () => {
    const list = validationIssuesFromReport(report(1666))!;
    expect(list.validation_issues_total).toBe(1666);
    expect(list.validation_issues).toHaveLength(100);
    expect(list.validation_issues[3]).toEqual({ code: 'image_link_unnamed', message: 'Image link has no accessible name: /partner-1', page_id: 'page-3', path: '/import/page-3/',
      block_id: 'block-3', block_type: null, field: null });
  });

  it('reads reports with incomplete locators and ignores passing ones', () => {
    expect(validationIssuesFromReport({ passed: false, error_count: 1, errors: [{ code: 'internal_target_missing' }] })).toEqual({ validation_issues_total: 1,
      validation_issues: [{ code: 'internal_target_missing', message: '', page_id: null, path: '', block_id: null, block_type: null, field: null }] });
    expect(validationIssuesFromReport({ passed: true, error_count: 0, errors: [] })).toBeNull();
    expect(validationIssuesFromReport(null)).toBeNull();
  });

  it('prefers the list a dry run attached to its error over a report', () => {
    const details = { validation_issues: [{ code: 'image_link_unnamed', message: 'x', page_id: 'a', path: '/a', block_id: null, block_type: null, field: 'html' }], validation_issues_total: 1 };
    expect(failureValidationIssues(details, report(3))).toEqual(details);
    expect(failureValidationIssues({}, report(3))).toMatchObject({ validation_issues_total: 3 });
    expect(failureValidationIssues(undefined, null)).toEqual({});
  });
});

describe('the portal failure view', () => {
  it('groups the listed findings, keeps every listed page reachable and counts the rest', () => {
    const job = { status: 'failed', failure: { code: 'publication_validation_failed', ...validationIssuesFromReport(report(1666))! } };
    const view = customerDeployError(job, 'Publication validation failed: Image link has no accessible name: /partner-0 (https://example.com/import/page-0/) and 1665 more.', 'site');
    expect(view.issues).toHaveLength(2);
    expect(view.issues[0]).toMatchObject({ text: 'An image link to /partner-0 has no text that says where it goes.', more: 47,
      pages: [{ path: '/import/page-0/', href: '/app/sites/site/pages/page-0?block=block-0' }, { path: '/import/page-2/' }, { path: '/import/page-4/' }] });
    expect(view.issues[0].others).toHaveLength(47);
    expect(view.issues[0].others!.at(-1)).toEqual({ path: '/import/page-98/', href: '/app/sites/site/pages/page-98?block=block-98' });
    expect(view.unlisted).toBe(1566);
  });

  it('shows a dry run failure, which has no build report, as the same list', () => {
    const job = { status: 'failed', failure: { code: 'publication_validation_failed', validation_issues_total: 1,
      validation_issues: [{ code: 'image_link_unnamed', message: 'Image link has no accessible name: /partner', page_id: 'home', path: '/', block_id: 'img', block_type: 'core/image', field: 'alt' }] } };
    const view = customerDeployError(job, 'Publication validation failed: Image link has no accessible name: /partner (/). Supply meaningful image alt text or link text.', 'site');
    expect(view.issues).toEqual([{ text: 'An image link to /partner has no text that says where it goes.', action: 'Add alt text to the image, or a label to the link.',
      pages: [{ path: '/', href: '/app/sites/site/pages/home?block=img' }], more: 0 }]);
    expect(view.unlisted).toBeUndefined();
  });
});
