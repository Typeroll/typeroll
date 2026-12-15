// The publication content check that can run on page source without
// rendering: linked images without an accessible name (`image_link_unnamed`).
// A dry run refuses on it (see dry-run-validation.ts); page writes from an
// import report it as warnings, so an importer can fix every page before the
// publication refuses them. Small and dependency-free so page writes can use it.

// @ts-ignore -- the validator is plain JavaScript shared with the frozen publication build.
import { unnamedImageLinks } from '../../../../site-template/src/lib/publication-validation.mjs';
import { validationIssueList, type PublicationValidationIssue, type ValidationIssueList } from './validation-issues';

export interface DryRunValidationIssue { code: 'image_link_unnamed'; page: string; href: string; source: 'image_block' | 'html';
  /** Where it is: the page, the block holding it (null for the page's own HTML) and the field. */
  page_id: string | null; block_id: string | null; block_type: string | null; field: string }

type BlockRef = { id: string | null; type: string } | null;

/**
 * Checks a dry run can make on frozen content without rendering. They mirror
 * build rules that otherwise fail only after media preparation; the full
 * validator still runs on the rendered output.
 */
export function dryRunValidationIssues(pages: Array<Record<string, any>>): DryRunValidationIssue[] {
  const issues: DryRunValidationIssue[] = [];
  for (const page of pages) {
    const label = String(page.path ?? page.url ?? page.id ?? '');
    const pageId = typeof page.id === 'string' && page.id ? page.id : null;
    const at = (block: BlockRef, field: string) => ({ page_id: pageId, block_id: block?.id ?? null, block_type: block?.type ?? null, field });
    const seen = new Set<unknown>();
    const visit = (value: unknown, block: BlockRef, field: string): void => {
      if (!value || seen.has(value)) return;
      if (typeof value === 'string') {
        if (/<a[\s>]/i.test(value) && /<img[\s>]/i.test(value)) for (const href of unnamedImageLinks(value)) issues.push({ code: 'image_link_unnamed', page: label, href, source: 'html', ...at(block, field) });
        return;
      }
      if (typeof value !== 'object') return;
      seen.add(value);
      const node = value as Record<string, any>;
      const own: BlockRef = !Array.isArray(value) && value !== page && typeof node.type === 'string' && node.type && node.data && typeof node.data === 'object'
        ? { id: typeof node.id === 'string' && node.id ? node.id : null, type: node.type } : block;
      if (node.type === 'core/image' && node.data && typeof node.data === 'object') {
        const link = String(node.data.link ?? '').trim();
        if (link && !String(node.data.alt ?? '').trim()) issues.push({ code: 'image_link_unnamed', page: label, href: link, source: 'image_block', ...at(own, 'alt') });
      }
      if (Array.isArray(value)) for (const child of value) visit(child, own, field);
      else for (const [key, child] of Object.entries(node)) visit(child, own, key);
    };
    visit(page, null, '');
  }
  return issues;
}

/** The dry run's findings in the shape `job.failure.validation_issues` lists them. */
export function dryRunIssueList(issues: DryRunValidationIssue[]): PublicationValidationIssue[] {
  return issues.map(issue => ({ code: issue.code, message: `Image link has no accessible name: ${issue.href}`, page_id: issue.page_id, path: issue.page,
    block_id: issue.block_id, block_type: issue.block_type, field: issue.field }));
}

/**
 * The same check on a page being written by an import, as warnings: the write
 * goes ahead, and a publication refuses the page until the findings are fixed.
 * `path` is the page's address (null without one; the page id is named then).
 * Returns `{ validation_issues, validation_issues_total }`, or nothing when
 * the page passes.
 */
export function pageWriteValidationIssues(page: Record<string, any>, path: string | null | undefined): ValidationIssueList | null {
  const issues = dryRunValidationIssues([{ ...page, path: path ?? page.id }]);
  return issues.length ? validationIssueList(dryRunIssueList(issues)) : null;
}
