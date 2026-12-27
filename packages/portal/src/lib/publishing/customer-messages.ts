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
import type { LinkIssueCode } from '@typeroll/shared';
import type { PublicationValidationIssue } from './validation-issues';

type SeoIssue = NonNullable<DeployJob['seo_report']>['errors'][number];
type UnreadableMedia = NonNullable<NonNullable<DeployJob['failure']>['unreadable_media']>[number];

/** Job fields the portal reads; the poll endpoint returns the whole job document. */
export interface CustomerJobView {
  status?: string;
  phase?: string;
  verification_message?: string | null;
  error?: string;
  failure?: { code?: string; validation_issues?: PublicationValidationIssue[]; validation_issues_total?: number;
    unreadable_media?: UnreadableMedia[]; unreadable_media_total?: number; diagnostic?: { cause?: string | null; lines?: string[] } | null } | null;
  seo_report?: { errors?: SeoIssue[] } | null;
  pages_domain?: { host?: string; status?: string | null } | null;
  git_publication?: { project?: string; website_host?: string } | null;
  /** Why a queued build step has not started (lib/builds/queue-state.ts); `ahead` is in the job document, not every view types it. */
  build_progress?: { queue?: CustomerQueueView | null } | null;
}

export interface CustomerQueueView {
  state: 'waiting_for_provider' | 'waiting_for_other_builds' | 'waiting_for_build_agent' | string;
  message?: string;
  queued_for_seconds?: number;
  provider?: 'cloudflare' | 'github' | string;
  ahead?: number;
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
  const label = host.toLowerCase().split('.')[0].replace(/^(?:v-[0-9a-f]{8}-|preview-)/, '');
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

// customer-runner.ts: a host that already serves the publication while Cloudflare activates its address (addressActivatingPhase and its message).
const ADDRESS_ACTIVATING = /^(?:activating (\S+)$|(\S+) answers with this publication, and Cloudflare is still activating the address)/;
const ADDRESS_UNCONFIRMED = /^(\S+) answers with this publication, but Cloudflare still reported/;
/** The host whose address is still being activated although it serves the publication, when the phase or message says so. */
function activatingAddress(text: string | null | undefined): string | null {
  const match = text?.match(ADDRESS_ACTIVATING);
  return match ? match[1] ?? match[2] : null;
}

/** The status line shown while a publication runs, or null when there is none. */
export function customerVerificationNotice(job: CustomerJobView | null | undefined, siteId: string): CustomerNotice | null {
  const message = job?.verification_message;
  if (!job || !message) return null;
  const served = activatingAddress(message);
  if (served) return { text: assigned(job, served) ? activating(served)
    : `${served} shows the site, and its secure connection is still being activated at the hosting provider, so a browser may not open it yet. This usually takes a few minutes; the publication finishes on its own.` };
  const unconfirmed = message.match(ADDRESS_UNCONFIRMED)?.[1];
  if (unconfirmed) return { text: `${unconfirmed} shows the site, but the hosting provider had not confirmed its secure connection when the publication finished. If a browser cannot open it yet, try again in a few minutes.`,
    ...(assigned(job, unconfirmed) ? {} : { href: publishingSettingsHref(siteId), hrefLabel: 'What to check in Publishing settings' }) };
  const host = pagesDomainHost(job, message);
  if (host && assigned(job, host)) return { text: activating(host) };
  if (host) return { text: `${host} is not active at the hosting provider yet, so it does not show the site. The publication keeps checking on its own.`,
    href: publishingSettingsHref(siteId), hrefLabel: 'What to check in Publishing settings' };
  return { text: withoutToolReferences(message) };
}

// queue-state.ts writes a queued step's phase as "waiting for … (queued 3 min; …)".
const QUEUED_PHASE = /^waiting for .*\(queued [^)]*\)$/;
const OTHER_BUILDS_PHASE = /^waiting for (\d+) other builds? in this organization/;

function aheadOf(job: CustomerJobView): number | null {
  const queue = job.build_progress?.queue;
  if (typeof queue?.ahead === 'number' && queue.ahead > 0) return queue.ahead;
  const counted = (queue?.message ?? job.phase ?? '').match(OTHER_BUILDS_PHASE)?.[1];
  return counted ? Number(counted) : null;
}

function queueState(job: CustomerJobView): string | null {
  const queue = job.build_progress?.queue;
  if (queue?.state) return queue.state;
  const phase = job.phase ?? '';
  if (!QUEUED_PHASE.test(phase)) return null;
  if (OTHER_BUILDS_PHASE.test(phase)) return 'waiting_for_other_builds';
  if (/^waiting for a build agent/.test(phase)) return 'waiting_for_build_agent';
  return 'waiting_for_provider';
}

/** A running job's phase as a short label (the deploy button shows it). */
export function customerPhase(job: CustomerJobView | null | undefined): string | null {
  const phase = job?.phase;
  if (!phase) return null;
  const served = activatingAddress(phase);
  if (served) return assigned(job!, served) ? 'Activating your address' : `Activating ${served}`;
  const host = pagesDomainHost(job!, phase);
  if (host) return assigned(job!, host) ? 'Activating your address' : `Waiting for ${host} to become active`;
  // A queue sentence is too long for a button: the label names the wait, customerQueueNotice explains it.
  if (QUEUED_PHASE.test(phase)) {
    const state = queueState(job!);
    if (state === 'waiting_for_other_builds') { const ahead = aheadOf(job!); return ahead ? `Waiting for ${ahead} other build${ahead === 1 ? '' : 's'}` : 'Waiting for other builds'; }
    if (state === 'waiting_for_build_agent') return 'Waiting for the build agent';
    return 'Waiting to start';
  }
  return phase;
}

function waitedFor(seconds: number | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 60) return '';
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? ` It has waited ${minutes} min.` : ` It has waited ${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}.`;
}

/**
 * Why a queued publication has not started, in plain words, or null when it
 * is not waiting. Builds of an organization's sites share one queue, so a
 * site can wait for another site's build.
 */
export function customerQueueNotice(job: CustomerJobView | null | undefined): string | null {
  if (!job || (job.status && job.status !== 'queued' && job.status !== 'running')) return null;
  if (job.status === 'queued' && job.phase === 'waiting for the previous publication')
    return 'This publication starts when the one before it has finished, and includes everything saved until then. You can keep working or leave this page.';
  const state = queueState(job);
  if (!state) return null;
  const queue = job.build_progress?.queue;
  const provider = queue?.provider === 'github' || /GitHub Actions/.test(queue?.message ?? job.phase ?? '') ? 'GitHub' : 'Cloudflare';
  const waited = waitedFor(queue?.queued_for_seconds);
  const after = ' It starts on its own; you can keep working or leave this page.';
  if (state === 'waiting_for_other_builds') {
    const ahead = aheadOf(job);
    const count = ahead === 1 ? '1 other build is' : ahead ? `${ahead} other builds are` : 'other builds are';
    return `The sites of your organization share one build queue, and ${count} ahead of this one, possibly for another site.${waited}${after}`;
  }
  if (state === 'waiting_for_build_agent') return `Waiting for the build agent on your computer to start the build. If it does not start soon, ${provider} builds the site instead.${waited}${after}`;
  return `Waiting for ${provider} to start the build.${waited}${after}`;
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
      return { text: 'The breadcrumb trail of this page does not match the page addresses.', action: 'Check the address of this page and of the pages above it, then publish again.' };
    case 'canonical_conflict':
      return { text: 'The canonical address of this page does not match where it is published.', action: 'Check the canonical URL in the page’s SEO settings.' };
    default:
      return { text: issue.message, action: issue.remediation };
  }
}

export interface IssueGroup {
  text: string;
  action: string;
  /** What to open to fix it, when that is not a page: the picture in the library. */
  link?: { href: string; label: string };
  /** The pages use something, such as a picture; otherwise the problem was found on them. */
  used?: boolean;
  pages: Array<{ path: string; href: string | null }>;
  /** Pages beyond those listed. */
  more: number;
  /** The pages counted in `more` that the report names, for a list a person can expand. */
  others?: Array<{ path: string; href: string | null }>;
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
    const page = { path, href: issue.source?.page_id ? pageEditorHref(siteId, issue.source.page_id, issue.source.block_id) : null };
    if (group.pages.length < limit) group.pages.push(page);
    else { group.more++; (group.others ??= []).push(page); }
  }
  return [...groups.values()].map(({ seen: _seen, ...group }) => group);
}

/** A failure's structured findings (`failure.validation_issues`) in the validation report's shape. */
function listedIssues(issues: PublicationValidationIssue[]): SeoIssue[] {
  return issues.map(issue => ({ code: issue.code, url: issue.path, message: issue.message, remediation: '',
    source: { file: '', line: 1, ...(issue.page_id ? { page_id: issue.page_id } : {}), ...(issue.block_id ? { block_id: issue.block_id } : {}), ...(issue.field ? { field: issue.field } : {}) } }));
}

const VALIDATION_CODE = /(?:^|_)publication_validation_failed$/;

export interface CustomerDeployError {
  /** What happened, in one or two sentences. */
  text: string;
  href?: string;
  hrefLabel?: string;
  /** Problems to fix, when validation stopped the publication. */
  issues: IssueGroup[];
  /** Findings beyond the ones the report lists (it carries at most 100). */
  unlisted?: number;
  /** The original message, for a collapsed technical line; omitted when it adds nothing. */
  technical?: string;
}

/** The media library, showing this file. */
export const mediaLibraryHref = (siteId: string, filename: string) => `/app/sites/${encodeURIComponent(siteId)}/media?q=${encodeURIComponent(filename)}`;

function useHref(siteId: string, use: UnreadableMedia['used_by'][number]): string {
  const site = `/app/sites/${encodeURIComponent(siteId)}`, id = encodeURIComponent(use.id);
  return use.kind === 'page' ? pageEditorHref(siteId, use.id) : use.kind === 'partial' ? `${site}/partials/${id}` : use.kind === 'template' ? `${site}/templates/${id}` : use.kind === 'site_fields' ? `${site}/site-fields` : `${site}/settings`;
}

/** Pictures that stopped a publication: named by the job, or read from the build's report on a job from before it named them. */
function unreadablePictures(job: CustomerJobView | null | undefined): Array<Omit<UnreadableMedia, 'media_id' | 'reason'>> {
  if (job?.failure?.unreadable_media?.length) return job.failure.unreadable_media;
  for (const line of [job?.failure?.diagnostic?.cause ?? '', ...job?.failure?.diagnostic?.lines ?? [], job?.error ?? '']) {
    const match = /step=(?:inspect_image|encode_variant)[^\n]* file="([^"\n]+)"/.exec(line);
    if (match) return [{ filename: match[1]!.split('/').pop()!, used_by: [], used_by_total: 0 }];
  }
  return [];
}

/** A failed publication's error as a person reads it. */
export function customerDeployError(job: CustomerJobView | null | undefined, error: string, siteId: string): CustomerDeployError {
  const code = job?.failure?.code ?? '';
  const listed = job?.failure?.validation_issues;
  const errors = listed?.length ? listedIssues(listed) : job?.seo_report?.errors ?? [];
  if ((VALIDATION_CODE.test(code) || /^Publication validation failed:/.test(error)) && errors.length) {
    const issues = groupPublicationIssues(errors, siteId);
    const unlisted = Math.max(0, (listed?.length ? job?.failure?.validation_issues_total ?? 0 : 0) - errors.length);
    return { text: `The site was not published: ${issues.length === 1 ? 'one problem needs' : `${issues.length} problems need`} fixing first. The live site has not changed.`,
      issues, ...(unlisted ? { unlisted } : {}), technical: withoutToolReferences(error) };
  }
  const pictures = unreadablePictures(job);
  if (pictures.length) {
    const total = Math.max(job?.failure?.unreadable_media_total ?? 0, pictures.length);
    return { text: `The site was not published: ${total === 1 ? 'one picture cannot' : `${total} pictures cannot`} be read. The live site has not changed.`,
      issues: pictures.map(picture => ({ text: `${picture.filename} cannot be read. Its file is probably damaged or incomplete.`, action: 'Replace the picture in the media library, or choose another one where it is used and save. Then publish again.',
        link: { href: mediaLibraryHref(siteId, picture.filename), label: 'Open the picture' }, used: true,
        pages: picture.used_by.map(use => ({ path: use.title, href: useHref(siteId, use) })), more: picture.used_by_total - picture.used_by.length })),
      ...(total > pictures.length ? { unlisted: total - pictures.length } : {}), technical: withoutToolReferences(error) };
  }
  const host = code === 'pages_domain_not_active' || PAGES_DOMAIN_MESSAGE.test(error) ? pagesDomainHost(job ?? {}, error) : null;
  if (host && job && assigned(job, host)) {
    return { text: `Your site address ${host} could not be activated in time. Publish again to retry.`, issues: [] };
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
    return { text: 'Image preparation in the background stopped, so this publication prepares the remaining images itself. That takes longer; there is nothing you need to do.',
      ...(code && code !== 'unknown' ? { technical: code } : {}) };
  }
  return { text: note.message };
}

/** A publication warning as a person reads it; `technical` is the original, for a collapsed line. */
export interface CustomerWarning { text: string; technical?: string }

const MEDIA_ID = String.raw`[0-9A-Za-z_-]{6,}`;
const DUPLICATE_MEDIA = new RegExp(String.raw`^Media ${MEDIA_ID} \((.+)\) is the same file as ${MEDIA_ID} and is published once at \S+\.$`);
const RENAMED_MEDIA = new RegExp(String.raw`^Media ${MEDIA_ID} \((.+)\) is published at (\S+) because its name did not match its type`);
const MISSING_MEDIA = new RegExp(String.raw`^Media ${MEDIA_ID} \((.+)\) was not published: it is missing from this site's media storage`);
const MISSING_MEDIA_COUNT = /^(\d+) media files were not published because they are missing from this site's media storage/;
const UNSAFE_SVG = new RegExp(String.raw`^Media ${MEDIA_ID} \((.+)\) was not published: the SVG could not be made safe`);
const OBSOLETE_MEDIA = /^Skipped obsolete media from publication history/;
const IMAGE_PREPARATION = /^Background image preparation (?:stopped|is waiting to retry) \(/;
/** "Media <id> (file.jpg)" in any other message: the file name is what a person knows. */
const MEDIA_REFERENCE = new RegExp(String.raw`\bMedia ${MEDIA_ID} \(([^)]+)\)`, 'g');

/** The publication gate's link summary (publication-link-gate.ts): "… may not: 28 through a redirect (link_redirected), …". */
const LINK_WARNINGS = /^Links the build tolerates but visitors may not: (.+?)\. job\.link_warnings /;
const LINK_WARNING_COUNT = /(\d+) [^()]*\((link_[a-z_]+)\)/g;

/** Each kind of link warning, for one link and for several. The first word follows the count. */
const LINK_WARNING_TEXT: Record<Exclude<LinkIssueCode, 'link_target_planned'>, [one: string, many: string]> = {
  link_redirected: ['link goes through a redirect. It works, but linking straight to the new address is faster.', 'links go through a redirect. They work, but linking straight to the new address is faster.'],
  link_empty: ['link has no address, so it leads nowhere. Add an address or remove the link.', 'links have no address, so they lead nowhere. Add an address or remove the links.'],
  link_whitespace: ['link has a space in its address and may not work. Remove the space.', 'links have a space in their address and may not work. Remove the space.'],
  link_scheme_doubled: ['link has http:// or https:// twice and does not work. Remove one of them.', 'links have http:// or https:// twice and do not work. Remove one of them.'],
  link_scheme_slashes: ['link has too few or too many slashes after https: and may not work. Write it as https://example.com.', 'links have too few or too many slashes after https: and may not work. Write them as https://example.com.'],
  link_scheme_unknown: ['link has a kind of address that is left out of the published page, so it leads nowhere. Use a web, email or phone address.', 'links have a kind of address that is left out of the published page, so they lead nowhere. Use web, email or phone addresses.'],
  link_host_invalid: ['link leads to a web address without an ending such as .com and does not work. Correct the address.', 'links lead to web addresses without an ending such as .com and do not work. Correct the addresses.'],
  link_relative: ['link does not start with / or https://, so it can lead to different places from different pages. Start it with / for a page on this site, or https:// for another site.', 'links do not start with / or https://, so they can lead to different places from different pages. Start them with / for pages on this site, or https:// for other sites.'],
  link_target_owned_elsewhere: ['link leads to a part of the website that is not published from here, so it was not checked. Open it to see that it works.', 'links lead to parts of the website that are not published from here, so they were not checked. Open them to see that they work.'],
  link_target_unverified: ['link leads to a file that is checked while the site is built. There is nothing you need to do.', 'links lead to files that are checked while the site is built. There is nothing you need to do.'],
  link_target_missing: ['address in a field leads to a page that does not exist. If it is shown as a link, the link is broken.', 'addresses in fields lead to pages that do not exist. Where they are shown as links, the links are broken.'],
  link_invalid: ['address in a field is not a valid web address. If it is shown as a link, the link does not work.', 'addresses in fields are not valid web addresses. Where they are shown as links, the links do not work.'],
  link_redirect_loop: ['address in a field leads to redirects that never end. If it is shown as a link, the link does not work.', 'addresses in fields lead to redirects that never end. Where they are shown as links, the links do not work.'],
  link_fragment_missing: ['link points to a place on a page that does not exist, so it opens the top of the page.', 'links point to a place on a page that does not exist, so they open the top of the page.'],
};

/** One sentence per kind of link warning, or null when the warning is not the link summary. */
function linkWarningTexts(warning: string): string[] | null {
  const list = warning.match(LINK_WARNINGS)?.[1];
  if (!list) return null;
  const texts = [...list.matchAll(LINK_WARNING_COUNT)].map(([, count, code]) => {
    const [one, many] = LINK_WARNING_TEXT[code as keyof typeof LINK_WARNING_TEXT] ?? ['link may not work for visitors. Check it.', 'links may not work for visitors. Check them.'];
    return `${count} ${count === '1' ? one : many}`;
  });
  return texts.length ? texts : null;
}

/** The warning transport-compression.ts writes for a missing permission. Publish history says the same beside its link to the settings. */
export const isCompressionPermissionWarning = (warning: string): boolean => /^HTML on .+ is sent uncompressed, .+ lacks the Config Settings permission\./.test(warning);

/** One publication warning in plain language. Unknown warnings keep their text, without internal ids or tool calls. */
export function customerDeployWarning(warning: string): CustomerWarning {
  const technical = { technical: warning };
  let match: RegExpMatchArray | null;
  if ((match = warning.match(DUPLICATE_MEDIA))) return { text: `“${match[1]}” was uploaded more than once. The identical copies are published as one file; there is nothing you need to do.`, ...technical };
  if ((match = warning.match(RENAMED_MEDIA))) return { text: `“${match[1]}” is published as ${match[2].split('/').pop()} because its file name did not match its file type.`, ...technical };
  if ((match = warning.match(MISSING_MEDIA))) return { text: `“${match[1]}” was not published because the file is missing from storage. The places that use it are empty; upload the file again in Media.`, ...technical };
  if ((match = warning.match(MISSING_MEDIA_COUNT))) return { text: `${match[1]} media files were not published because the files are missing from storage. The places that use them are empty; upload the files again in Media.`, ...technical };
  if ((match = warning.match(UNSAFE_SVG))) return { text: `“${match[1]}” was not published: the SVG image could not be made safe for the website. Export it again as a plain SVG, upload it and select the new file.`, ...technical };
  if (OBSOLETE_MEDIA.test(warning)) return { text: 'Files that were deleted, or that no page uses any more, were left out. There is nothing you need to do.', ...technical };
  if (IMAGE_PREPARATION.test(warning)) return { text: 'Image preparation in the background stopped, so this publication prepared the remaining images itself. That took longer; there is nothing you need to do.', ...technical };
  if (isCompressionPermissionWarning(warning)) return { text: 'Pages are sent uncompressed, so they load slower. The Cloudflare connection lacks a permission: an organization owner or admin approves it in Publishing settings, and the next publication then sends pages compressed.', ...technical };
  const links = linkWarningTexts(warning);
  if (links) return { text: links.join(' '), ...technical };
  const text = withoutToolReferences(warning.replace(MEDIA_REFERENCE, (_match, file: string) => `“${file}”`));
  return text === warning ? { text } : { text, ...technical };
}

/** A job's warnings in plain language, identical sentences once, with every original kept for Technical details. */
export function customerDeployWarnings(warnings: readonly string[] | null | undefined): { notes: string[]; technical: string[] } {
  const notes: string[] = [];
  const technical: string[] = [];
  let duplicates = 0;
  for (const warning of warnings ?? []) {
    const customer = customerDeployWarning(warning);
    if (customer.technical) technical.push(customer.technical);
    if (DUPLICATE_MEDIA.test(warning)) { duplicates++; continue; }
    for (const text of linkWarningTexts(warning) ?? [customer.text]) if (!notes.includes(text)) notes.push(text);
  }
  // Duplicate uploads are common after an import and need nothing from the person: one line for all of them.
  if (duplicates === 1) notes.unshift(customerDeployWarning((warnings ?? []).find(warning => DUPLICATE_MEDIA.test(warning))!).text);
  else if (duplicates > 1) notes.unshift(`${duplicates} files were uploaded more than once. The identical copies are published as one file each; there is nothing you need to do.`);
  return { notes, technical };
}

/** Deploy-history fields that decide the plain status words. */
export interface CustomerHistoryJob {
  status: string;
  environment?: string;
  production?: boolean;
  dry_run?: boolean;
  targets?: string[];
  serving?: { state?: string } | null;
  pages_cache_retention?: unknown[] | null;
  triggered_by?: string;
  verification_message?: string | null;
}

/** A publication's status in plain words (Overview → Recent deploys). */
export function customerJobStatus(job: CustomerHistoryJob): string {
  if (job.serving?.state === 'live_unverified') return 'Live · final check incomplete';
  if (job.status === 'succeeded') return job.dry_run ? 'Test build finished' : job.pages_cache_retention?.length ? 'Published · cache warning'
    : ADDRESS_UNCONFIRMED.test(job.verification_message ?? '') ? 'Published · address not confirmed' : 'Published';
  if (job.status === 'failed') return 'Not published';
  if (job.status === 'running') return 'Publishing';
  if (job.status === 'queued') return 'Waiting to start';
  return job.status;
}

/** Where a publication went, when the job says so; older jobs do not, and then nothing is claimed. */
export function customerJobTarget(job: CustomerHistoryJob): string | null {
  if (job.dry_run) return 'nothing was uploaded';
  if (job.environment === 'staging') return 'staging';
  if (job.production === true) return 'live website';
  if (job.production === false && job.targets?.length) return 'test address';
  return null;
}

/** Who or what started a publication; null when the job does not say. */
export function customerTriggeredBy(value: string | null | undefined, name?: string | null): string | null {
  if (!value || value === 'unknown') return null;
  if (value === 'scheduled-publish') return 'scheduled';
  if (value.startsWith('api-key:')) return name ? `${name}, through the API` : 'started through the API';
  if (value.startsWith('workflow:')) return 'started by a workflow';
  if (value === 'system') return 'started automatically';
  if (/^domain[ -]/.test(value)) return 'domain setup';
  return value;
}
