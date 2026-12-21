// What a domain preparation will need for its static redirect overflow, read before anything is built.
// The guide and the domain settings read it; the runner's freeze-time preflight stays authoritative.
import { pagesRedirectsFile, paths } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError, connectionErrorGuidance, getConnection } from './connections';
import { preflightBulkRedirects, publicationRedirectOverflow, type WebsiteRecordSummary } from './bulk-redirects';
import { readSnapshot, readSnapshotFields, type SnapshotReference } from './publication-snapshot';
import { resolvePublicationVersion } from './publication-version';
import { activePublicationDomains, type DomainConfiguration } from './domain-config';
import { siteHostingGroup } from './hosting-groups';
import { cloudflareClient } from './cloudflare-oauth';

export interface BulkRedirectOutlook {
  /** Exact-path rules over the Pages limits for the future website host: they become Cloudflare Bulk Redirects. */
  count: number;
  /** `last_publication`: the frozen redirects a domain preparation republishes (authored plus generated media
   * path, media forward and removed page redirects). `saved_version`: no publication yet, authored redirects only. */
  source: 'last_publication' | 'saved_version';
  host: string | null;
  /** The host serves no traffic for this site yet: its record is proxied by the switch, not before it. */
  cutover: boolean;
  dns_mode: DomainConfiguration['dns_mode'];
  /** `proxied`: proxied now. `proxied_at_cutover`: automatic DNS proxies it when the approved switch runs.
   * `owner_must_proxy`: external DNS; whoever switches the record must create it proxied. Null without overflow or when blocked. */
  record: 'proxied' | 'proxied_at_cutover' | 'owner_must_proxy' | null;
  records: WebsiteRecordSummary[];
  /** What stops the preparation now (the same refusal prepare would give), with its next_step. */
  blocker: { code: string; message: string; next_step?: string; retry_after_fix?: boolean; details?: Record<string, unknown> } | null;
  message: string;
}

const FIELDS = ['redirects', 'settings', 'site'] as const;

/** The redirects a domain preparation of main starts from: the last publication's snapshot, else the saved Version. */
async function sourceRedirects(org: string, site: string) {
  const last = (await getStore().getDoc<any>(`${paths.site(org, site)}/publishing_targets/main`))?.last_publication as (SnapshotReference & { snapshot_job_id?: string }) | undefined;
  if (last?.snapshot_job_id && last.snapshot_digest && last.snapshot_chunks) {
    const context = { orgId: org, siteId: site, jobId: last.snapshot_job_id };
    const fields = await readSnapshotFields(context, last, FIELDS) ?? await readSnapshot(context, last);
    return { source: 'last_publication' as const, redirects: fields.redirects ?? [], settings: fields.settings ?? {}, site: fields.site ?? {} };
  }
  const resolved = await resolvePublicationVersion(org, site, 'main');
  return { source: 'saved_version' as const, redirects: resolved.redirects ?? [], settings: resolved.settings ?? {}, site: {} };
}

/**
 * The redirect overflow of the future website host and what its Bulk Redirects need, with the same
 * computation and preflight as the runner. `content` is the Pages _redirects file for that host.
 */
export async function bulkRedirectOutlook(org: string, site: string, config: DomainConfiguration): Promise<{ outlook: BulkRedirectOutlook; content: string }> {
  const host = config.desired.website_host ?? null;
  const frozen = await sourceRedirects(org, site);
  const target = { redirects: frozen.redirects, settings: frozen.settings, site: { ...frozen.site, ...(host ? { domain: host } : {}) } };
  const content = pagesRedirectsFile(target.redirects, target.settings, target.site, { bulkOverflow: true });
  const count = publicationRedirectOverflow(target).length;
  const siteRecord = await getStore().getDoc<any>(paths.site(org, site));
  // A prepared domain change publishes the future host before the switch; the active host still serves traffic until then.
  const serving = config.active?.website_host ?? activePublicationDomains(config, siteRecord?.publishing_migration?.website_host).desired.website_host;
  const cutover = Boolean(host) && host !== serving;
  const outlook: BulkRedirectOutlook = { count, source: frozen.source, host, cutover, dns_mode: config.dns_mode, record: null, records: [], blocker: null,
    message: 'Redirect rules fit Cloudflare Pages limits after expansion.' };
  if (!count || !host) return { outlook, content };
  const rules = `${count} exact-path redirects exceed the Cloudflare Pages limits and become Cloudflare Bulk Redirects, which act only on traffic proxied through Cloudflare`;
  try {
    const group = await siteHostingGroup(org, site);
    const connection = await getConnection(org, 'cloudflare', group.id);
    if (connection.status !== 'connected' || !connection.cloudflare) throw new ConnectionError('Connect Cloudflare for the Hosting Group in Organization → Publishing.', 409, 'cloudflare_connection_required', { next_step: 'Connect Cloudflare for the Hosting Group in Organization → Publishing.', retry_after_fix: true });
    const state = await preflightBulkRedirects(org, group.id, connection.cloudflare.account_id, host, await cloudflareClient(org, fetch, undefined, group.id), { cutover });
    outlook.records = state.records;
    outlook.record = state.status === 'proxied' ? 'proxied' : config.dns_mode === 'external' ? 'owner_must_proxy' : 'proxied_at_cutover';
    outlook.message = outlook.record === 'proxied' ? `${rules}. The website record of ${host} is proxied.`
      : outlook.record === 'proxied_at_cutover' ? `${rules}. The website record of ${host} stays as it is until you approve the switch; the approved switch makes it a proxied record, and the redirects take effect with it. Preparing does not need it proxied.`
      : `${rules}. With external DNS, whoever switches ${host} must create its website record proxied (orange cloud) in the hosting account's zone. A DNS-only record leaves the redirects inactive, and Typeroll does not mark ${host} live until the record is proxied (bulk_redirect_record_not_proxied).`;
  } catch (error) {
    if (!(error instanceof ConnectionError)) throw error;
    outlook.blocker = { code: error.code ?? 'bulk_redirect_preflight_failed', message: error.message, ...connectionErrorGuidance(error) };
    outlook.message = `${rules}, but preparing is blocked: ${error.message}`;
  }
  return { outlook, content };
}
