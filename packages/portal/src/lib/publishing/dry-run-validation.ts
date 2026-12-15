// @ts-ignore -- the validator is plain JavaScript shared with the frozen publication build.
import { unnamedImageLinks } from '../../../../site-template/src/lib/publication-validation.mjs';
import { COOKIE_CONSENT_LABEL_KEYS, cookieConsentReopenMode, lacksUiTranslation, resolveRenderVersion, type CookieConsentManageButton } from '@typeroll/shared';
import { ConnectionError } from './connections';
import { publicationBuildOutlook } from './build-outlook';
import { validationIssueList, type PublicationValidationIssue } from './validation-issues';
import type { getStore } from '../datastore';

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

export function assertDryRunValidation(pages: Array<Record<string, any>>) {
  const issues = dryRunValidationIssues(pages);
  if (!issues.length) return;
  const first = issues[0];
  throw new ConnectionError(`Publication validation failed: Image link has no accessible name: ${first.href} (${first.page})${issues.length > 1 ? ` and ${issues.length - 1} more` : ''}. Supply meaningful image alt text or link text.`, 422, 'publication_validation_failed',
    validationIssueList(dryRunIssueList(issues)));
}

/** Whether the banner shows a label: the reopen control's labels only with that control. */
function cookieConsentLabelShown(key: (typeof COOKIE_CONSENT_LABEL_KEYS)[number], mode: CookieConsentManageButton): boolean {
  if (key === 'manage' || key === 'manage_button') return mode === 'floating';
  if (key === 'footer_link') return mode === 'footer';
  return true;
}

/**
 * Built-in wording that falls back to English because Typeroll has no
 * translation for a language the publication uses. Non-blocking: the job
 * reports it so the site can supply its own banner wording.
 */
export function publicationLanguageWarnings(publication: { settings?: Record<string, any>; pages?: Array<Record<string, any>> }): string[] {
  const languages = new Set([publication.settings?.language, ...(publication.pages ?? []).map(page => page.language)]
    .filter((language): language is string => typeof language === 'string' && Boolean(language.trim())).map(language => language.trim()));
  const consent = publication.settings?.cookie_consent;
  const warnings: string[] = [];
  for (const language of languages) {
    if (!lacksUiTranslation(language)) continue;
    warnings.push(`Typeroll has no built-in ${language} interface text, so ${language} pages use English for the labels of archive pagination, scrollable tables, carousels, videos and tabs.`);
    if (consent?.enabled !== true) continue;
    const missing = [
      ...(String(consent.text ?? '').trim() ? [] : ['cookie_consent.text']),
      // Only the shown reopen control's labels: the floating button's two, or the footer link's.
      ...COOKIE_CONSENT_LABEL_KEYS.filter(key => cookieConsentLabelShown(key, cookieConsentReopenMode(consent, resolveRenderVersion(publication.settings?.render_version))))
        .filter(key => !String(consent.labels?.[key] ?? '').trim()).map(key => `cookie_consent.labels.${key}`),
    ];
    if (missing.length) warnings.push(`The cookie banner shows English on ${language} pages for ${missing.join(', ')}. Save ${language} wording for them in the site settings.`);
  }
  return warnings;
}

/**
 * A dry run validates the source; it does not build. Before it finishes it
 * checks what the real publication would be refused for or slowed by now
 * (build setup, the engine and its Node.js runtime, media preparation) and
 * records that as `build_outlook`, with the build time budget for the frozen
 * pages (`build_outlook.build_budget`). When the publication would be refused, the
 * phase says so first: the source is valid, the publication is not.
 * The job still succeeds, because the source check is what it ran; dry runs
 * also validate sites whose publishing is not set up yet.
 */
export async function finishDryRun(store: ReturnType<typeof getStore>, jobPath: string, args: { orgId: string; siteId: string; versionId: string }, phase: string, finishedAt: string, pageCount?: number) {
  const outlook = await publicationBuildOutlook(args.orgId, args.siteId, args.versionId, { pageCount });
  const verdict = outlook.would_fail
    ? `publication would fail: ${outlook.blockers.map(item => item.message).join(' ')} Source verified (${phase.replace(/^source verified \((.*)\)$/, '$1')}); the build itself was not run.`
    : `${phase}; the build itself was not run`;
  await store.updateDoc(jobPath, { status: 'succeeded', phase: verdict, dry_run: true, would_fail: outlook.would_fail, build_outlook: outlook, finished_at: finishedAt });
}
