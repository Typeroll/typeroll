// A live, read-only check that the Analytics app's Cloudflare Web Analytics
// site still measures the site: it exists in the account that hosts the site,
// Cloudflare has it enabled, and it is labelled with the site's host. Published
// pages carry the app's own beacon (zone-level automatic injection is never
// relied on), so a site turned off in Cloudflare silently drops every visit.
//
// Used on request by the launch readiness report. Bounded and best effort: a
// provider or permission failure is reported as "could not check", never thrown.

import { fallBack } from '../runtime/error-log';
import type { Site, SiteApps } from '@typeroll/shared';
import { analyticsHostForSite, AnalyticsSetupError, describeAccount, resolveAnalyticsAccount } from './analytics-account';
import { providerSetupError, webAnalyticsSiteProblem } from './provision-analytics';
import { webAnalyticsApi } from './web-analytics-api';

export interface AnalyticsSiteCheck {
  /** ok: Cloudflare measures the site. problem: it ignores or mislabels the beacon. unknown: it could not be checked. */
  status: 'ok' | 'problem' | 'unknown';
  code?: string;
  message: string;
  next_step: string;
}

export const ANALYTICS_SITE_CHECK_TIMEOUT_MS = 8_000;

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const RECHECK = 'Check again later. Until then, confirm in the Cloudflare dashboard (Analytics & Logs → Web Analytics) that the site is enabled.';

/**
 * Read the enabled Analytics app's Web Analytics site. Null when there is nothing to check live: Analytics is off,
 * or no site_tag is saved yet (the app's saved setup already explains that).
 */
export async function checkAnalyticsSite(args: {
  orgId: string;
  siteId: string;
  site: Site | null | undefined;
  apps: SiteApps | null | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<AnalyticsSiteCheck | null> {
  const state = args.apps?.apps?.analytics;
  if (!state?.enabled) return null;
  const siteTag = text(state.config?.site_tag);
  if (!siteTag) return null;
  const fetchImpl = args.fetchImpl ?? fetch;

  const work = async (): Promise<AnalyticsSiteCheck> => {
    let account;
    try {
      account = await resolveAnalyticsAccount(args.orgId, args.site, fetchImpl);
    } catch (error) {
      if (error instanceof AnalyticsSetupError) {
        return { status: 'unknown', code: error.code, message: `Typeroll could not check the Web Analytics site: ${error.message}`, next_step: error.nextStep };
      }
      throw error;
    }
    let info;
    try {
      info = await account.withToken((token) => webAnalyticsApi(token, account.account_id, fetchImpl).readSite(siteTag));
    } catch (error) {
      const failure = providerSetupError(error, account, 'resolve');
      return { status: 'unknown', code: failure.code, message: `Typeroll could not check the Web Analytics site: ${failure.message}`, next_step: failure.nextStep };
    }
    const where = describeAccount(account);
    if (!info) {
      return {
        status: 'problem', code: 'analytics_site_not_found',
        message: `The saved Web Analytics site ${siteTag} does not exist in ${where}, which hosts this site, so Cloudflare ignores the beacon on published pages.`,
        next_step: 'Clear beacon_token and site_tag and enable Analytics again (update_app with config {"beacon_token": "", "site_tag": ""} and enabled: true) to create the site in the hosting account, then redeploy the site.',
      };
    }
    const problem = webAnalyticsSiteProblem(info, await analyticsHostForSite(args.orgId, args.siteId, args.site), account);
    if (problem) return { status: 'problem', code: problem.code, message: problem.message, next_step: problem.nextStep };
    return {
      status: 'ok',
      message: `Cloudflare has the Web Analytics site ${siteTag} enabled in ${where}${info.host ? ` for ${info.hosts.join(', ')}` : ''}.`,
      next_step: 'None needed.',
    };
  };

  const unknown = (code: string, message: string): AnalyticsSiteCheck => ({ status: 'unknown', code, message, next_step: RECHECK });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<AnalyticsSiteCheck>((resolve) => {
    timer = setTimeout(() => resolve(unknown('analytics_provider_error', 'Cloudflare did not answer the Web Analytics site check in time.')),
      args.timeoutMs ?? ANALYTICS_SITE_CHECK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      work().catch(fallBack('analytics-site-check/checkAnalyticsSite/work', unknown('analytics_provider_error', 'The Web Analytics site check failed unexpectedly.'))),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
