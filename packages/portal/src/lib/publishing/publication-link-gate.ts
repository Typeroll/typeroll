// The pre-build publication gate.
//
// Every publication (and every dry run) checks its frozen source before media
// preparation and before a build is queued: the shared link rules
// (`@typeroll/shared` link-validation) on the version's content, and the image
// link rule the dry run already mirrored. A finding the post-build validator
// would refuse (severity `error`) stops the publication at once with every
// finding listed in `job.failure.validation_issues`; warnings never stop it and
// are recorded on the job. A large site no longer builds for many minutes only
// to be refused for one malformed link.

import type { DeployJob, Site } from '@typeroll/shared';
import { linkReport, type InternalLinkReport, type LinkContent, type LinkIssue } from '../internal-link-check';
import { ConnectionError } from './connections';
import { dryRunIssueList, dryRunValidationIssues } from './dry-run-validation';
import { validationIssueList, type PublicationValidationIssue } from './validation-issues';

/** At most this many link warnings are stored on a publication job. */
export const MAX_LINK_WARNINGS = 100;

export type LinkWarning = Pick<LinkIssue, 'code' | 'message' | 'href' | 'page_id' | 'page_title' | 'path' | 'block_id' | 'block_type' | 'field' | 'from'>;

export interface PublicationGate {
  /** Findings that refuse the publication, in `validation_issues` shape. */
  errors: PublicationValidationIssue[];
  /** One sentence per kind of warning, for `job.warnings`. */
  warnings: string[];
  job: { link_warnings?: LinkWarning[]; link_warnings_total?: number };
  /** What the check read, for `job.link_check` and the publication receipt. */
  check: NonNullable<DeployJob['link_check']>;
}

/** A link finding in the shape `job.failure.validation_issues` lists. */
export function linkValidationIssue(issue: LinkIssue): PublicationValidationIssue {
  return { code: issue.code, message: issue.message, page_id: issue.page_id, page_title: issue.page_title, path: issue.path ?? '', source: issue.from,
    block_id: issue.block_id, block_type: issue.block_type, field: issue.field };
}

// The API and MCP show this wording; the portal translates each code (customer-messages.ts → LINK_WARNING_TEXT).
const WARNING_LABELS: Partial<Record<LinkIssue['code'], string>> = {
  link_empty: 'empty', link_whitespace: 'with a space', link_scheme_doubled: 'with a doubled scheme', link_scheme_slashes: 'with missing or extra slashes',
  link_scheme_unknown: 'with a scheme the page drops', link_host_invalid: 'to a host without a domain', link_relative: 'relative without a leading slash',
  link_redirected: 'through a redirect', link_target_owned_elsewhere: 'to paths another deployment serves', link_target_unverified: 'to files checked only by the build',
  link_target_missing: 'to missing targets in values that may not render as links', link_invalid: 'malformed in values that may not render as links',
  link_redirect_loop: 'into redirect loops in values that may not render as links',
};

/**
 * The gate's verdict on a publication: the link report of its version content
 * and the image link rule on its frozen pages.
 */
export function publicationGate(input: { frozenPages: Array<Record<string, any>>; links: InternalLinkReport }): PublicationGate {
  const errors = [...input.links.issues.filter(issue => issue.severity === 'error').map(linkValidationIssue), ...dryRunIssueList(dryRunValidationIssues(input.frozenPages))];
  // A demo's planned links have their own job warning (demo-planned-links.ts).
  const linkWarnings = input.links.issues.filter(issue => issue.severity === 'warning' && issue.code !== 'link_target_planned');
  const counts = new Map<string, number>();
  for (const issue of linkWarnings) counts.set(issue.code, (counts.get(issue.code) ?? 0) + 1);
  const warnings = counts.size ? [`Links the build tolerates but visitors may not: ${[...counts].map(([code, count]) => `${count} ${WARNING_LABELS[code as LinkIssue['code']] ?? code} (${code})`).join(', ')}. `
    + 'job.link_warnings lists where they are; check_internal_links reports the same.'] : [];
  return {
    errors,
    warnings,
    check: { checked_at: new Date().toISOString(), checked_links: input.links.checked_links, unique_internal_links: input.links.unique_internal_links,
      routes: input.links.routes, errors: errors.length, warnings: linkWarnings.length },
    job: linkWarnings.length ? {
      link_warnings: linkWarnings.slice(0, MAX_LINK_WARNINGS).map(({ code, message, href, page_id, page_title, path, block_id, block_type, field, from }) => ({ code, message, href, page_id, page_title, path, block_id, block_type, field, from })),
      link_warnings_total: linkWarnings.length,
    } : {},
  };
}

/** Refuse the publication with every blocking finding, before anything is prepared or built. */
export function assertPublicationGate(gate: PublicationGate): void {
  if (!gate.errors.length) return;
  const first = gate.errors[0];
  const where = first.path || first.source || '';
  throw new ConnectionError(`Publication validation failed: ${first.message}${where ? ` (${where})` : ''}${gate.errors.length > 1 ? ` and ${gate.errors.length - 1} more` : ''}. Fix every listed finding, then publish again; nothing was built.`,
    422, 'publication_validation_failed', validationIssueList(gate.errors));
}

/**
 * The link report of the version content a publication freezes, against the
 * address it publishes to. Fragments are not checked here: a missing
 * `#fragment` is a warning, and check_internal_links reports it. Media are
 * not read: links to files are checked by the build after media preparation.
 */
export function publicationLinkReport(args: { host: string; site: Site | null | undefined;
  resolved: { pages: LinkContent['pages']; partials: LinkContent['partials']; pageTemplates: LinkContent['templates']; redirects: LinkContent['redirects']; menus: LinkContent['menus']; contentTypes: LinkContent['contentTypes']; settings: LinkContent['settings'] } }): InternalLinkReport {
  const { resolved } = args;
  return linkReport({ pages: resolved.pages, partials: resolved.partials, templates: resolved.pageTemplates, redirects: resolved.redirects, menus: resolved.menus,
    contentTypes: resolved.contentTypes, settings: resolved.settings, media: null, site: { ...(args.site ?? {}), domain: args.host } as Site });
}
