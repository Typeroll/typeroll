// Planned links of a demo site, as a job warning.
//
// On a demo site (Site.kind "demo") a link to a page that does not exist yet
// publishes as a planned link: it opens a "not built yet" dialog instead of a
// missing page, and the build reports it as an `internal_target_planned`
// warning instead of failing. That build check runs on the rendered output, so
// a dry run (which does not build) and the job's own warnings get the same
// list here, from the version's content, before anything is rendered.

import { applyTrailingSlash, isDemoSite } from '@typeroll/shared';
import type { Site, TrailingSlashPolicy } from '@typeroll/shared';
import type { ReadWriteStore } from '../datastore';
import { checkInternalLinks, type InternalLinkReport } from '../internal-link-check';

const SHOWN_PATHS = 20;

/**
 * The planned paths in a link report: in-site links with no route, and links
 * to Pages not published yet. Links on draft Pages are left out: those Pages
 * are not published either.
 */
export function plannedPathsOf(report: Pick<InternalLinkReport, 'broken' | 'unpublished_targets' | 'draft_sources'>, trailingSlash: TrailingSlashPolicy = 'always'): string[] {
  const drafts = new Set(report.draft_sources);
  const paths = [
    ...report.broken.filter(link => link.reason === 'missing_route' || link.reason === 'broken_redirect').map(link => ({ from: link.from, path: link.resolved_path })),
    ...report.unpublished_targets.map(link => ({ from: link.from, path: link.resolved_path })),
  ].filter(link => !drafts.has(link.from) && link.path.startsWith('/')).map(link => link.path);
  return [...new Set(paths.map(path => applyTrailingSlash(path, trailingSlash)))].sort();
}

/** The job warning that lists a demo site's planned paths, or null when it has none. */
export function demoPlannedLinkWarning(paths: readonly string[]): string | null {
  if (!paths.length) return null;
  const shown = paths.slice(0, SHOWN_PATHS).join(', ') + (paths.length > SHOWN_PATHS ? ` and ${paths.length - SHOWN_PATHS} more` : '');
  return `Demo site: ${paths.length === 1 ? '1 linked page is' : `${paths.length} linked pages are`} not built yet (${shown}). `
    + 'They publish as planned links that open a "not built yet" notice. An ordinary site fails publication on such links, so build or remove them before promoting the demo.';
}

/** Job warnings for a demo site's planned links; none for an ordinary site. */
export async function demoPlannedLinkWarnings(args: { store: ReadWriteStore; orgId: string; siteId: string; versionId: string; site: (Site & { id?: string }) | null | undefined; trailingSlash?: TrailingSlashPolicy }): Promise<string[]> {
  if (!args.site || !isDemoSite(args.site)) return [];
  const report = await checkInternalLinks({
    store: args.store, orgId: args.orgId, siteId: args.siteId, versionId: args.versionId,
    site: { ...args.site, id: args.site.id ?? args.siteId }, fragments: false,
  });
  const warning = demoPlannedLinkWarning(plannedPathsOf(report, args.trailingSlash));
  return warning ? [warning] : [];
}
