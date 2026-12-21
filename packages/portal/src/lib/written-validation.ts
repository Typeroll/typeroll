// What a page write (create, update, replace, batch and working-copy writes)
// returns as `validation_issues`: the shared link rules on the content it
// supplies and the publication's content check, in one list.
import { dryRunValidationIssues } from './publishing/content-check';
import { VALIDATION_ISSUE_LIMIT } from './publishing/validation-issues';
import { writtenLinkIssues, type WrittenLinkIssue } from './internal-link-check';

/** One entry of a page write's `validation_issues`: a link finding (internal-link-check.ts) or a content finding of the publication. */
export type WrittenValidationIssue = Omit<WrittenLinkIssue, 'code'> & { code: WrittenLinkIssue['code'] | 'image_link_unnamed' };

/**
 * What a page write returns as `validation_issues`: the malformed links of the
 * content it supplies (the shared link rules, `writtenLinkIssues`) followed by
 * the publication's content check on the same content (linked images without
 * an accessible name, `image_link_unnamed`), in one list and one shape. The
 * content is stored as written; `severity: 'error'` means a publication refuses
 * the page until it is fixed. At most 100 are listed; `validation_issues_total`
 * appears when there are more. Nothing when the written content passes.
 */
export function writtenValidationIssues(page: { id: string; title?: string | null; path?: string | null }, supplied: { html_content?: unknown; blocks?: unknown; fields?: unknown; body_html?: unknown }): { validation_issues?: WrittenValidationIssue[]; validation_issues_total?: number } {
  // body_html is stored as one Text block with id "body" (page-body-policy.ts).
  const { body_html: bodyHtml, ...rest } = supplied;
  const written = typeof bodyHtml === 'string' && !Array.isArray(rest.blocks)
    ? { ...rest, blocks: [{ id: 'body', type: 'core/prose', data: { html: bodyHtml } }] }
    : rest;
  const content = dryRunValidationIssues([{ id: page.id, path: page.path ?? page.id,
    ...(typeof written.html_content === 'string' ? { html_content: written.html_content } : {}),
    ...(Array.isArray(written.blocks) ? { blocks: written.blocks } : {}),
    ...(written.fields && typeof written.fields === 'object' ? { fields: written.fields } : {}) }]);
  const issues: WrittenValidationIssue[] = [...writtenLinkIssues(page, written), ...content.map(issue => ({
    code: 'image_link_unnamed' as const, severity: 'error' as const, message: `Image link has no accessible name: ${issue.href}`, href: issue.href,
    page_id: page.id, page_title: page.title ?? '', path: page.path ?? null, block_id: issue.block_id, block_type: issue.block_type, field: issue.field,
  }))];
  if (!issues.length) return {};
  return { validation_issues: issues.slice(0, VALIDATION_ISSUE_LIMIT), ...(issues.length > VALIDATION_ISSUE_LIMIT ? { validation_issues_total: issues.length } : {}) };
}
