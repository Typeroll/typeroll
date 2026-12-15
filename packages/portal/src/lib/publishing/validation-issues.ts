// Every finding that stopped a publication's validation, as a structured list
// on `job.failure` (`validation_issues`, `validation_issues_total`), so an
// import with many affected pages can be fixed from one response instead of
// one failure message naming the first page "and N more".
//
// Built from what already exists: the build's validation report (`seo_report`,
// at most 100 errors with their source locators, produced by every engine that
// validates publications) or the dry run's checks on the frozen source.
// Browser-safe: no Node imports.

export interface PublicationValidationIssue {
  code: string;
  /** The validator's sentence, e.g. "Image link has no accessible name: /partner". */
  message: string;
  /** The page it was found on, when the report names it. */
  page_id: string | null;
  /** The page's address. */
  path: string;
  /** The page's title, for findings on source content (pre-build link checks). */
  page_title?: string | null;
  /** Where a finding outside a page is: `partial:<id>`, `template:<id>` or `menu:<id>` (`page:<id>` on a page). */
  source?: string;
  /** The block that renders the finding, when it is known. */
  block_id: string | null;
  /** Known for findings on frozen source (dry runs); a build report names the block only. */
  block_type: string | null;
  /** The field that holds the problem, e.g. `alt` or `html`, when it is known. */
  field: string | null;
}

/** Findings listed on a job; `validation_issues_total` counts them all. */
export const VALIDATION_ISSUE_LIMIT = 100;

export type ValidationIssueList = { validation_issues: PublicationValidationIssue[]; validation_issues_total: number };

type ReportIssue = { code?: unknown; url?: unknown; message?: unknown; source?: { page_id?: unknown; block_id?: unknown; field?: unknown } | null };
type Report = { passed?: unknown; error_count?: unknown; errors?: unknown };

const text = (value: unknown): string | null => typeof value === 'string' && value ? value : null;
const pathOf = (url: string) => { try { return decodeURI(new URL(url).pathname); } catch { return url; } };

/** The failing validation report's errors as a bounded list, or null when the report did not fail. */
export function validationIssuesFromReport(report: Report | null | undefined): ValidationIssueList | null {
  if (!report || report.passed !== false || !Array.isArray(report.errors) || !report.errors.length) return null;
  const errors = report.errors as ReportIssue[];
  const validation_issues = errors.slice(0, VALIDATION_ISSUE_LIMIT).map(issue => ({
    code: text(issue?.code) ?? 'publication_validation_failed',
    message: text(issue?.message) ?? '',
    page_id: text(issue?.source?.page_id),
    path: pathOf(text(issue?.url) ?? ''),
    block_id: text(issue?.source?.block_id),
    block_type: null,
    field: text(issue?.source?.field),
  }));
  const counted = typeof report.error_count === 'number' && Number.isSafeInteger(report.error_count) ? report.error_count : 0;
  return { validation_issues, validation_issues_total: Math.max(counted, errors.length) };
}

/** A bounded list of findings, with the total. */
export function validationIssueList(issues: PublicationValidationIssue[]): ValidationIssueList {
  return { validation_issues: issues.slice(0, VALIDATION_ISSUE_LIMIT), validation_issues_total: issues.length };
}

/** The list a failure carries, when its error or validation report has one. */
export function failureValidationIssues(details: Record<string, unknown> | null | undefined, report?: Report | null): ValidationIssueList | Record<string, never> {
  if (details && Array.isArray(details.validation_issues) && typeof details.validation_issues_total === 'number')
    return { validation_issues: details.validation_issues as PublicationValidationIssue[], validation_issues_total: details.validation_issues_total };
  return validationIssuesFromReport(report) ?? {};
}
