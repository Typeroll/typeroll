/**
 * Customer-facing wording for publication status in the portal.
 *
 * The publication engine writes job messages for operators, the public API and
 * MCP: they name Cloudflare custom-domain states, other hosts' dashboards and
 * MCP tools. Those stay as they are in API and MCP responses. Portal screens
 * show the sentences below instead. Hosting diagnostics for a domain the
 * customer configured stay in Publishing settings, which these notices link
 * to; other original text is kept, with MCP tool references removed.
 *
 * Browser-safe: no Node imports.
 */
import type { DeployJob } from '@typeroll/shared';

type SeoIssue = NonNullable<DeployJob['seo_report']>['errors'][number];

/** Job fields the portal reads; the poll endpoint returns the whole job document. */
export interface CustomerJobView {
  status?: string;
  phase?: string;
  verification_message?: string | null;
  error?: string;
  failure?: { code?: string } | null;
  seo_report?: { errors?: SeoIssue[] } | null;
  pages_domain?: { host?: string; status?: string | null } | null;
  git_publication?: { project?: string; website_host?: string } | null;
}

export interface CustomerNotice {
  text: string;
  /** Where a person can act on it, when the portal has such a place. */
  href?: string;
  hrefLabel?: string;
}

export const publishingSettingsHref = (siteId: string) => `/app/sites/${encodeURIComponent(siteId)}/settings?section=publishing`;
/** The page in the editor; with `blockId`, that block is selected when it opens. */
export const pageEditorHref = (siteId: string, pageId: string, blockId?: string) => `/app/sites/${encodeURIComponent(siteId)}/pages/${encodeURIComponent(pageId)}${blockId ? `?block=${encodeURIComponent(blockId)}` : ''}`;

/**
 * Whether a website host is the address Typeroll assigned to the site
 * (`site-<id>.<address base>`, or `v-<version>-site-<id>.<address base>` for a
 * Version), rather than a domain the customer configured. With the Pages
 * project name the check is exact: both derive from the same identifier.
 */
export function isAssignedSiteAddress(host: string | null | undefined, project?: string | null): boolean {
  if (!host) return false;
  const label = host.toLowerCase().split('.')[0].replace(/^v-[0-9a-f]{8}-/, '');
  const id = project?.toLowerCase().match(/^typeroll-([0-9a-f]+)$/)?.[1];
  if (id) return label === `site-${id}`;
  return /^site-[0-9a-f]{16}$/.test(label);
}

/** Remove references to MCP tools and their arguments; the portal offers the same actions as buttons. */
export function withoutToolReferences(text: string): string {
  return text
    // "(guide_publishing_domain_change with action retry_validation, or Retry validation in Publishing)" → "(Retry validation in Publishing)"
    .replace(/\(\s*[a-z][a-z0-9]*(?:_[a-z0-9]+)+ with action [a-z_]+,\s*or\s+([^)]*)\)/g, '($1)')
    .replace(/\s*\(\s*[a-z][a-z0-9]*(?:_[a-z0-9]+)+ with action ([a-z_]+)\s*\)/g, (_match, action: string) => action === 'retry_validation' ? ' (Retry validation in Publishing)' : '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const PAGES_DOMAIN_MESSAGE = /the Cloudflare Pages custom domain (\S+) (?:is|was) (?:still )?[a-z_]+, not active[.,]/i;

/** The host a pages-domain message is about, when the message is one. */
function pagesDomainHost(job: CustomerJobView, text: string | null | undefined): string | null {
  if (!text) return null;
  const match = text.match(PAGES_DOMAIN_MESSAGE) ?? text.match(/^waiting for Cloudflare Pages to validate (\S+)$/);
  return match?.[1] ?? null;
}

function assigned(job: CustomerJobView, host: string) {
  return isAssignedSiteAddress(host, job.git_publication?.project);
}

const activating = (host: string) => `Your site address ${host} is being activated. This usually takes a few minutes; the publication finishes on its own.`;

/** The status line shown while a publication runs, or null when there is none. */
export function customerVerificationNotice(job: CustomerJobView | null | undefined, siteId: string): CustomerNotice | null {
  const message = job?.verification_message;
  if (!job || !message) return null;
  const host = pagesDomainHost(job, message);
  if (host && assigned(job, host)) return { text: activating(host) };
  if (host) return { text: `${host} is not active at the hosting provider yet, so it does not show the site. The publication keeps checking on its own.`,
    href: publishingSettingsHref(siteId), hrefLabel: 'What to check in Publishing settings' };
  return { text: withoutToolReferences(message) };
}

/** A running job's phase as a short label (the deploy button shows it). */
export function customerPhase(job: CustomerJobView | null | undefined): string | null {
  const phase = job?.phase;
  if (!phase) return null;
  const host = pagesDomainHost(job!, phase);
  if (host) return assigned(job!, host) ? 'Activating your address' : `Waiting for ${host} to become active`;
  return phase;
}

/** One validation problem in plain language. */
export function publicationIssueText(issue: Pick<SeoIssue, 'code' | 'message' | 'remediation'>): { text: string; action: string } {
  switch (issue.code) {
    case 'internal_target_missing': {
      const target = issue.message.replace(/^Broken internal target:\s*/, '').trim();
      return { text: `A link points to ${target || 'an address'}, but no published page has that address.`, action: 'Change the link, or create and publish a page at that address.' };
    }
    case 'image_link_unnamed': {
      const target = issue.message.replace(/^Image link has no accessible name:\s*/, '').trim();
      return { text: `An image link${target ? ` to ${target}` : ''} has no text that says where it goes.`, action: 'Add alt text to the image, or a label to the link.' };
    }
    case 'breadcrumb_route':
    case 'breadcrumb_count':
    case 'breadcrumb_invalid':
      return { text: 'The breadcrumb trail of this page does not match the page addresses.', action: 'Check the address of this page and of the pages above it, then deploy again.' };
    case 'canonical_conflict':
      return { text: 'The canonical address of this page does not match where it is published.', action: 'Check the canonical URL in the page’s SEO settings.' };
    default:
      return { text: issue.message, action: issue.remediation };
  }
}

export interface IssueGroup {
  text: string;
  action: string;
  pages: Array<{ path: string; href: string | null }>;
  /** Pages beyond those listed. */
  more: number;
}

const pathOf = (url: string) => { try { return decodeURI(new URL(url).pathname); } catch { return url; } };

/** Validation errors grouped by problem, each with the pages it was found on. */
export function groupPublicationIssues(issues: SeoIssue[] | null | undefined, siteId: string, limit = 3): IssueGroup[] {
  const groups = new Map<string, IssueGroup & { seen: Set<string> }>();
  for (const issue of issues ?? []) {
    const { text, action } = publicationIssueText(issue);
    const key = `${issue.code}\0${text}`;
    const group = groups.get(key) ?? { text, action, pages: [], more: 0, seen: new Set<string>() };
    groups.set(key, group);
    const path = pathOf(issue.url);
    const id = issue.source?.page_id ?? path;
    if (group.seen.has(id)) continue;
    group.seen.add(id);
    if (group.pages.length < limit) group.pages.push({ path, href: issue.source?.page_id ? pageEditorHref(siteId, issue.source.page_id, issue.source.block_id) : null });
    else group.more++;
  }
  return [...groups.values()].map(({ seen: _seen, ...group }) => group);
}

const VALIDATION_CODE = /(?:^|_)publication_validation_failed$/;

export interface CustomerDeployError {
  /** What happened, in one or two sentences. */
  text: string;
  href?: string;
  hrefLabel?: string;
  /** Problems to fix, when validation stopped the publication. */
  issues: IssueGroup[];
  /** The original message, for a collapsed technical line; omitted when it adds nothing. */
  technical?: string;
}

/** A failed publication's error as a person reads it. */
export function customerDeployError(job: CustomerJobView | null | undefined, error: string, siteId: string): CustomerDeployError {
  const code = job?.failure?.code ?? '';
  const errors = job?.seo_report?.errors ?? [];
  if ((VALIDATION_CODE.test(code) || /^Publication validation failed:/.test(error)) && errors.length) {
    const issues = groupPublicationIssues(errors, siteId);
    return { text: `The site was not published: ${issues.length === 1 ? 'one problem needs' : `${issues.length} problems need`} fixing first. The live site has not changed.`,
      issues, technical: withoutToolReferences(error) };
  }
  const host = code === 'pages_domain_not_active' || PAGES_DOMAIN_MESSAGE.test(error) ? pagesDomainHost(job ?? {}, error) : null;
  if (host && job && assigned(job, host)) {
    return { text: `Your site address ${host} could not be activated in time. Deploy again to retry.`, issues: [] };
  }
  if (host) {
    return { text: `${host} is not active at the hosting provider, so the publication stopped.`, href: publishingSettingsHref(siteId), hrefLabel: 'What to check in Publishing settings',
      issues: [] };
  }
  return { text: withoutToolReferences(error), issues: [] };
}

/** A note from the publication plan in plain language, with its code kept for a technical line. */
export function customerPlanNote(note: { code: string; message: string }): { text: string; technical?: string } {
  if (note.code === 'media_preparation_stopped') {
    // build-outlook.ts: "Background image preparation stopped (<error code>); …"
    const code = note.message.match(/\(([a-z0-9_]+)\)/)?.[1];
    return { text: 'Image preparation in the background stopped, so this deploy prepares the remaining images itself. That takes longer; there is nothing you need to do.',
      ...(code && code !== 'unknown' ? { technical: code } : {}) };
  }
  return { text: note.message };
}
