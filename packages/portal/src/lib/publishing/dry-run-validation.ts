import { COOKIE_CONSENT_LABEL_KEYS, cookieConsentReopenMode, lacksUiTranslation, resolveRenderVersion, type CookieConsentManageButton } from '@typeroll/shared';
import { ConnectionError } from './connections';
import { publicationBuildOutlook } from './build-outlook';
import { validationIssueList } from './validation-issues';
import { dryRunIssueList, dryRunValidationIssues } from './content-check';
import type { getStore } from '../datastore';

export { dryRunIssueList, dryRunValidationIssues, type DryRunValidationIssue } from './content-check';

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
