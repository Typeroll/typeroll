// What Typeroll verified for a finished publication, and what remains for a person or agent.
//
// A publication already checks a great deal before and after it goes live: the
// build validates every page, the link check reads every internal link, the
// build engine compares the deployment's files byte for byte, the media check
// downloads every public media file and the redirect checks request the
// redirect rules. Those results were recorded across the job
// (`render_report`, `seo_report`, `link_check`, `git_publication.public_media_receipt`, …)
// where an agent did not look, so agents checked everything again by requesting
// the live site. The receipt puts those facts in one place.
//
// Only recorded facts count. A check that did not run says `not_checked`; one
// that ran but left no record on this job (an older job, an older engine) says
// `not_recorded`. Neither is reported as passed.
//
// Pure: no store, storage or network access. Composed on every read of a job.

import type { DeployJob } from '@typeroll/shared';

export type ReceiptStatus = 'passed' | 'passed_with_warnings' | 'partial' | 'failed' | 'not_checked' | 'not_recorded' | 'not_applicable';

export interface ReceiptCheck {
  status: ReceiptStatus;
  /** How many items the check covered (pages, links, files, rules); null when not recorded. */
  count: number | null;
  /** When the check finished; null when the job did not record a time. */
  checked_at: string | null;
  /** One sentence for people and agents. */
  summary: string;
  /** The recorded numbers the summary is made from. */
  details: Record<string, unknown>;
}

export interface RemainingCheck {
  check: 'visual_review' | 'content_correctness' | 'external_links' | 'redirect_sample' | 'unverified_checks';
  why: string;
  /** How many pages or addresses to look at. */
  sample_size: number;
  how: string;
}

export interface PublicationReceipt {
  format: 1;
  job_id: string;
  publication_id: string | null;
  finished_at: string | null;
  website: string | null;
  /** True when every check passed or did not apply. */
  all_verified: boolean;
  /** Set when nothing new was published (the saved content matched the live publication), with `note` saying so. */
  unchanged?: true;
  note?: string;
  checks: { pages: ReceiptCheck; internal_links: ReceiptCheck; published_files: ReceiptCheck; media: ReceiptCheck; redirects: ReceiptCheck };
  changed_pages: { compared: boolean; previous_publication_id: string | null; total: number; added: number; changed: number; removed: number; sample: string[]; truncated: boolean; list: string } | null;
  remaining_checks: RemainingCheck[];
  request_policy: { max_concurrent_requests: number; max_requests_per_second: number; max_requests: number; message: string };
}

/** Requests an agent may send to the published addresses for its own review. */
export const REVIEW_REQUEST_POLICY = {
  max_concurrent_requests: 2,
  max_requests_per_second: 1,
  max_requests: 100,
  message: 'Do not crawl the published site or request every image, srcset address or file: the checks above already compared them. Review a sample within these limits: at most 2 requests at a time, 1 per second and 100 in total.',
} as const;

type ReceiptJob = DeployJob & {
  phase?: string;
  publication_intent?: string;
  git_publication?: { publication_id?: string; candidate_verified_id?: string | null; candidate_prepared_at?: string; website_host?: string;
    public_media_receipt?: { verified_at: string; checked: number; reused?: number; duration_ms?: number } | null; redirect_hosts?: string[]; bulk_redirects?: { count: number } };
  redirect_checks?: Array<{ host: string; ok: boolean; status: number | null; checked_at?: string }>;
  redirect_overflow_checks?: { total: number; changed: number; checked: number; reused: number; sampled: number; checked_at?: string };
  media_check?: { status: string; checked: number; failing: unknown[]; waiting?: unknown[]; checked_at: string };
};

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const latest = (...times: Array<string | null | undefined>) => times.filter((time): time is string => !!time).sort().at(-1) ?? null;

function pagesCheck(job: ReceiptJob): ReceiptCheck {
  const render = job.render_report, seo = job.seo_report, files = job.published_files;
  if (!render && !seo && !files) return { status: 'not_recorded', count: null, checked_at: null, details: {},
    summary: 'This job recorded no build report, so the number of pages built is unknown here.' };
  const count = files?.pages ?? render?.total ?? seo?.checked_pages ?? null;
  const warnings = seo?.warning_count ?? 0;
  const parts = [`${count === null ? 'The' : plural(count, 'page')} built`];
  if (render) parts.push(`(${render.rendered} rendered, ${render.reused} reused unchanged)`);
  const validated = seo ? ` The build's validation checked ${plural(seo.checked_pages, 'page')}: ${plural(seo.error_count, 'error')}, ${plural(warnings, 'editorial warning')}.` : ' No validation report was recorded.';
  return {
    status: !seo ? 'not_recorded' : seo.error_count > 0 ? 'failed' : warnings > 0 ? 'passed_with_warnings' : 'passed',
    count, checked_at: job.build_receipt_at ?? null,
    summary: `${parts.join(' ')}.${validated}`,
    details: { pages: count, ...(render ? { rendered: render.rendered, reused: render.reused, removed: render.removed, render_mode: render.mode } : {}),
      ...(seo ? { validated_pages: seo.checked_pages, errors: seo.error_count, editorial_warnings: warnings } : {}) },
  };
}

function linksCheck(job: ReceiptJob): ReceiptCheck {
  const check = job.link_check;
  if (!check) {
    if (job.publication_intent === 'domain_prepare') return { status: 'not_checked', count: null, checked_at: null, details: {},
      summary: 'A domain change publishes the previous publication again at new addresses; its links were checked when it was first published.' };
    return { status: 'not_recorded', count: null, checked_at: null, details: {},
      summary: 'This job recorded no link check result (it ran before Core 0.3.132 or published in a mode without one). Run check_internal_links instead of requesting pages.' };
  }
  return {
    status: check.errors > 0 ? 'failed' : check.warnings > 0 ? 'passed_with_warnings' : 'passed',
    count: check.checked_links, checked_at: check.checked_at,
    summary: `${plural(check.checked_links, 'link')} in the published content checked (${plural(check.unique_internal_links, 'internal target')}, against ${plural(check.routes, 'planned address', 'planned addresses')}): ${plural(check.errors, 'error')}, ${plural(check.warnings, 'warning')}${check.warnings ? ' (job.link_warnings)' : ''}. Links to other websites are not requested.`,
    details: { ...check, external_links: 'not_checked' },
  };
}

function filesCheck(job: ReceiptJob): ReceiptCheck {
  const files = job.published_files, publication = job.git_publication;
  const verifications = job.static_verifications ?? [];
  const candidate = verifications.filter(item => item.scope === 'candidate');
  const website = publication?.website_host ? `https://${publication.website_host}` : null;
  const publicChecks = verifications.filter(item => item.scope === 'public');
  const candidateVerified = !!publication?.candidate_verified_id;
  if (!files) {
    return { status: candidateVerified ? 'not_recorded' : 'not_checked', count: null, checked_at: latest(publication?.candidate_prepared_at, ...publicChecks.map(item => item.checked_at)), details: {},
      summary: candidateVerified ? 'The deployment was verified, but this job recorded no file list summary (it ran before Core 0.3.132).' : 'This job recorded no byte check of its published files.' };
  }
  const total = files.pages + files.files;
  const engine = files.candidate_checks;
  const candidatePart = !candidateVerified ? 'The exact deployment was not verified.'
    : engine !== null && files.candidate_sampled ? `The build engine compared ${plural(engine, 'address', 'addresses')} byte for byte at the exact deployment: the home page, the sitemap, every address a redirect rule could hide and a sample of the other new, changed and removed ones.`
    : engine !== null ? `The build engine compared ${plural(engine, 'new, changed or removed entry', 'new, changed or removed entries')} byte for byte at the exact deployment${engine < total ? `; the other ${plural(Math.max(0, total - engine), 'file')} were unchanged and verified by an earlier publication on the same hosting` : ''}.`
      : `${plural(candidate.reduce((sum, item) => sum + item.checked, 0), 'entry', 'entries')} were compared byte for byte at the exact deployment.`;
  const websiteCheck = publicChecks.find(item => item.origin === website);
  const publicPart = publicChecks.length ? ` At the public address, ${publicChecks.map(item => `${plural(item.checked, 'file')} at ${item.origin}`).join(' and ')} matched again (always the publication marker and the home page).` : ' No check at the public address was recorded.';
  return {
    status: !candidateVerified ? 'not_checked' : websiteCheck || !website ? 'passed' : 'partial',
    count: total,
    checked_at: latest(publication?.candidate_prepared_at, ...candidate.map(item => item.checked_at), ...publicChecks.map(item => item.checked_at)),
    summary: `${plural(files.pages, 'page')} and ${plural(files.files, 'other file')} published${files.bytes !== null ? ` (${files.bytes} bytes)` : ''}${files.removed ? `, ${plural(files.removed, 'old address', 'old addresses')} removed` : ''}. ${candidatePart}${publicPart} list_published_files lists every file with its size and SHA-256.`,
    details: { pages: files.pages, files: files.files, bytes: files.bytes, removed: files.removed, candidate_checks: engine, candidate_verified_at: publication?.candidate_prepared_at ?? null,
      public_checks: publicChecks.map(({ origin, checked, checked_at }) => ({ origin, checked, checked_at })) },
  };
}

function mediaCheck(job: ReceiptJob): ReceiptCheck {
  const receipt = job.git_publication?.public_media_receipt;
  const live = job.media_check;
  const failing = live?.failing?.length ?? 0;
  const waiting = live?.waiting?.length ?? 0;
  const liveDetails = live ? { home_page_images: { checked: live.checked, failing, ...(waiting ? { waiting_for_dns: waiting } : {}), checked_at: live.checked_at } } : {};
  const livePart = live ? ` After going live, ${plural(live.checked, 'image')} on the home page were requested once: ${failing ? `${failing} not served` : waiting ? 'all served, except the sharing image, which waits for the DNS switch' : 'all served'}.` : '';
  if (!receipt) {
    return { status: failing ? 'failed' : 'not_recorded', count: null, checked_at: live?.checked_at ?? null, details: liveDetails,
      summary: `No media check against the public media address is recorded: the publication has no media files outside its website deployment, or it predates media receipts. Images in the website deployment (including srcset variants) are files of the build; see published_files.${livePart}` };
  }
  const reused = receipt.reused ?? 0;
  return {
    status: failing ? 'failed' : 'passed',
    count: receipt.checked + reused,
    checked_at: latest(receipt.verified_at, live?.checked_at),
    summary: `${plural(receipt.checked + reused, 'media file')} verified at their public addresses before the deployment went live: ${receipt.checked} downloaded and compared with their SHA-256${reused ? `, ${reused} reused from a check of the same file in the last 24 hours` : ''}.${livePart}`,
    details: { downloaded_and_compared: receipt.checked, reused_recent_checks: reused, verified_at: receipt.verified_at, ...(receipt.duration_ms !== undefined ? { duration_ms: receipt.duration_ms } : {}), ...liveDetails },
  };
}

function redirectsCheck(job: ReceiptJob): ReceiptCheck {
  const files = job.published_files, overflow = job.redirect_overflow_checks, hosts = job.redirect_checks ?? [];
  const expectedHosts = job.git_publication?.redirect_hosts?.length ?? 0;
  if (!files && !overflow && !hosts.length) return { status: 'not_recorded', count: null, checked_at: null, details: {},
    summary: 'This job recorded no redirect counts (it ran before Core 0.3.132 or published in a mode without them).' };
  const rules = files?.redirect_rules ?? 0, fileRedirects = files?.file_redirects ?? 0;
  const notRequested = Math.max(0, rules - fileRedirects);
  const overflowTotal = overflow?.total ?? job.git_publication?.bulk_redirects?.count ?? 0;
  const overflowVerified = !!overflow?.checked_at;
  const hostsFailing = hosts.filter(host => !host.ok).length;
  const count = rules + overflowTotal;
  if (!count && !expectedHosts && !hosts.length) return { status: 'not_applicable', count: 0, checked_at: null, details: { rules: 0 }, summary: 'This publication has no redirects.' };
  const parts: string[] = [];
  if (fileRedirects) parts.push(`${plural(fileRedirects, 'redirect')} to published files checked with the files`);
  if (overflowTotal) parts.push(overflowVerified ? `${plural(overflowTotal, 'overflow rule')} verified (${overflow!.checked} requested now, ${overflow!.reused} from an earlier check of the same rule)` : `${plural(overflowTotal, 'overflow rule')} not verified`);
  if (hosts.length) parts.push(`${plural(hosts.length, 'redirect host')} answered 301 to the website${hostsFailing ? ` except ${hostsFailing}` : ''}`);
  if (notRequested) parts.push(`${plural(notRequested, 'rule')} in the _redirects file deployed with the site but not requested one by one`);
  const status: ReceiptStatus = hostsFailing || (overflowTotal && !overflowVerified) ? 'failed' : notRequested ? 'partial' : 'passed';
  return {
    status, count,
    checked_at: latest(overflow?.checked_at, ...hosts.map(host => host.checked_at)),
    summary: `${plural(count, 'redirect rule')}: ${parts.join('; ')}.`,
    details: { rules_file: rules, file_redirects: fileRedirects, rules_not_requested: notRequested, overflow: overflow ?? (overflowTotal ? { total: overflowTotal } : null),
      hosts: hosts.map(({ host, ok, status, checked_at }) => ({ host, ok, status, checked_at: checked_at ?? null })) },
  };
}

function remainingChecks(checks: PublicationReceipt['checks'], changed: PublicationReceipt['changed_pages']): RemainingCheck[] {
  const changedPages = changed?.compared ? changed.added + changed.changed : null;
  const visual = changedPages === null ? 10 : Math.min(changedPages, 20) + 5;
  const remaining: RemainingCheck[] = [
    { check: 'visual_review', sample_size: visual,
      why: 'Typeroll checks that every file arrived, not how a page looks: layout, images in their place and crop, menus and responsive behaviour.',
      how: changedPages === null
        ? 'Open the home page and one page of each Page template or content type, at desktop and phone width.'
        : `Open the changed pages first (changed_pages, up to 20), then 5 unchanged pages of other templates, at desktop and phone width.${changedPages === 0 ? ' No page changed, so 5 pages are enough.' : ''}` },
    { check: 'content_correctness', sample_size: changedPages === null ? 10 : Math.max(1, Math.min(changedPages, 20)),
      why: 'Typeroll does not know whether text, facts, prices, dates and contact details are right.',
      how: 'Read the pages the request changed against the brief or source; prefer get_page or get_preview_link over the live site.' },
    { check: 'external_links', sample_size: 10,
      why: 'Links to other websites are not requested by any publication check.',
      how: 'Request at most 10 external links from the changed pages, one at a time.' },
  ];
  if (checks.redirects.status === 'partial') remaining.push({ check: 'redirect_sample', sample_size: Math.min(10, Number(checks.redirects.details.rules_not_requested) || 10),
    why: 'Rules in the _redirects file are deployed with the site but not requested one by one.',
    how: 'Request up to 10 old addresses with redirects off and check the status and Location; prefer the addresses the request changed.' });
  const unverified = Object.entries(checks).filter(([, check]) => ['not_checked', 'not_recorded', 'failed'].includes(check.status)).map(([name]) => name);
  if (unverified.length) remaining.push({ check: 'unverified_checks', sample_size: 5,
    why: `No passing result is recorded for: ${unverified.join(', ')}.`,
    how: 'Check those parts on a sample of 5 pages, or publish again on a current Core for a full receipt. Do not crawl the site.' });
  return remaining;
}

/** The receipt of a succeeded publication; null while it runs, when it failed and for dry runs. */
export function publicationReceipt(job: DeployJob): PublicationReceipt | null {
  if (job.status !== 'succeeded' || job.dry_run) return null;
  const record = job as ReceiptJob;
  const checks = { pages: pagesCheck(record), internal_links: linksCheck(record), published_files: filesCheck(record), media: mediaCheck(record), redirects: redirectsCheck(record) };
  const pages = record.changed_pages;
  const changed = pages ? { compared: pages.compared, previous_publication_id: pages.previous_publication_id, total: pages.total, added: pages.added, changed: pages.changed, removed: pages.removed,
    sample: pages.pages.filter(page => page.change !== 'removed').slice(0, 20).map(page => page.path), truncated: pages.truncated || pages.total > 20,
    list: `list_published_files job_id=${job.id} changed_only=true kind=page` } : null;
  const unchanged = record.phase === 'unchanged';
  return {
    format: 1, job_id: job.id, publication_id: record.git_publication?.publication_id ?? null, finished_at: job.finished_at ?? null, website: job.deploy_url ?? null,
    all_verified: !unchanged && Object.values(checks).every(check => check.status === 'passed' || check.status === 'not_applicable'),
    ...(unchanged ? { unchanged: true as const, note: 'Nothing new was published: the saved content matched the live publication. The job that published it carries its receipt: find it with list_deploys and read it with get_deploy_status.' } : {}),
    checks, changed_pages: changed,
    remaining_checks: unchanged ? [] : remainingChecks(checks, changed),
    request_policy: { ...REVIEW_REQUEST_POLICY },
  };
}

/** A job with its receipt, for job lists and status responses (additive). */
export function withPublicationReceipt<T extends DeployJob>(job: T): T & { publication_receipt?: PublicationReceipt } {
  const receipt = publicationReceipt(job);
  return receipt ? { ...job, publication_receipt: receipt } : job;
}
