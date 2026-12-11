import { randomUUID } from 'node:crypto';
import { paths, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from './connections';
import { HOSTED_MODE } from './site-hosting';
import { isGeneratedSiteAddress } from '../site-lifecycle';
import { domainHostClaimPath, getSiteDomains, releaseSiteHostClaims, siteDomainConfigPath, siteDomainHosts, type DomainConfiguration, type DomainHostClaim } from './domain-config';
import { observeRedirectHost, observeWebsiteHost, type ServingObservation } from './serving-host';
import { pagesDomainRoute } from './pages-domain-status';
import { ProviderError, ProviderTransportError } from './providers.mjs';

/**
 * Release a custom domain that a customer-publishing site no longer serves.
 *
 * For customer publishing, `site.domain` and the site's domain settings are
 * only written by a successful publication. A site whose domain moved to
 * another site or account (its Pages project gone, another publication
 * answering) can no longer publish, so nothing clears them: the stale domain
 * then blocks archiving and deletion. This lets the site let go of it.
 *
 * Fail closed. Fresh read-only checks at call time must prove both:
 * - the website host does not serve this site: another host answers, or a
 *   Typeroll publication that this site's publication history proves foreign;
 * - this site's own Cloudflare Pages project does not have the host attached
 *   (the domain or the whole project is missing, read with a working
 *   connection to the project's account).
 * Anything else (an inconclusive check, an unreadable Pages state, a host
 * still reaching this site) refuses with what was observed.
 *
 * The effect is datastore-only: the site's domain fields, its domain settings
 * (falling back to the generated address), its host claims and its runtime
 * origins for the released hosts. It never writes to Cloudflare (DNS records,
 * Pages domains, zones and redirect rules stay as they are) and never touches
 * another site or organization. What was cleared is recorded on the
 * organization (`domain_releases`).
 *
 * Hosted sites (`publishing_mode: hosted`) keep using remove_domain.
 */

export type DomainReleaseRefusalCode =
  | 'domain_release_hosted_site'
  | 'domain_release_no_custom_domain'
  | 'domain_cutover_in_progress'
  | 'publication_in_progress'
  | 'domain_release_inconclusive'
  | 'domain_still_serving_site'
  | 'domain_release_unproven'
  | 'pages_domain_attached'
  | 'pages_domain_unreadable';

/** What a read of this site's Pages project found for one website host. */
export interface DomainReleasePagesEvidence {
  host: string;
  account_id: string | null;
  project: string | null;
  /** `project_missing` and `missing` prove the host is not attached; `unknown` proves nothing. */
  status: 'project_missing' | 'missing' | 'attached' | 'unknown';
  /** Cloudflare's custom domain status when attached. */
  domain_status?: string | null;
  error?: string;
}

/** Everything the decision reads. Gathered fresh at call time; never taken from saved checks. */
export interface DomainReleaseEvidence {
  publishing_mode: 'hosted' | 'customer_git';
  /** Custom website hosts the site holds (its domain, live and published website hosts). */
  website_hosts: string[];
  /** Every host this release would clear, website hosts included. */
  held_hosts: string[];
  traffic_switch_in_progress: boolean;
  publication_in_progress: boolean;
  /** Live observations of each website host and its redirect hosts. */
  observations: ServingObservation[];
  /** Publication ids this site produced, from its publication history and publishing state. */
  own_publications: string[];
  /** Whether the history covers the publications that went to the host, so an id missing from it is foreign. */
  history_complete: boolean;
  pages: DomainReleasePagesEvidence[];
}

export type DomainReleaseDecision =
  | { allowed: true; nothing_held: boolean }
  | { allowed: false; status: number; code: DomainReleaseRefusalCode; message: string; host?: string };

const HOSTED_MESSAGE = 'This site is hosted by Typeroll. Remove its domain with remove_domain (DELETE /api/v1/sites/{siteId}/domain) instead.';

/**
 * The decision, separated from how the evidence was read. Allows a release
 * only when every website host is proven not to serve this site and not to be
 * attached to this site's Pages project.
 */
export function decideDomainRelease(evidence: DomainReleaseEvidence): DomainReleaseDecision {
  const refuse = (code: DomainReleaseRefusalCode, message: string, host?: string, status = 409): DomainReleaseDecision =>
    ({ allowed: false, status, code, message, ...(host ? { host } : {}) });
  if (evidence.publishing_mode === 'hosted') return refuse('domain_release_hosted_site', HOSTED_MESSAGE);
  if (!evidence.website_hosts.length) {
    if (!evidence.held_hosts.length) return { allowed: true, nothing_held: true };
    return refuse('domain_release_no_custom_domain', `This site holds ${evidence.held_hosts.join(', ')} but no custom website host to check. Change its hosts with set_publishing_domains instead.`);
  }
  if (evidence.traffic_switch_in_progress) return refuse('domain_cutover_in_progress', 'A traffic switch is in progress. Wait for it to finish before releasing the domain.');
  if (evidence.publication_in_progress) return refuse('publication_in_progress', 'A publication of this site is in progress. Wait for it to finish, then release the domain.');
  const own = new Set(evidence.own_publications);
  for (const observation of evidence.observations) {
    // A redirect host is judged only by what it serves: a 301 to a website host that is not this site's reaches nothing of it.
    if (observation.publication && own.has(observation.publication)) {
      return refuse('domain_still_serving_site', `${observation.host} still serves this site's publication ${observation.publication}. The domain is not released while it reaches this site.`, observation.host);
    }
  }
  for (const host of evidence.website_hosts) {
    const observation = evidence.observations.find(item => item.host === host && item.role === 'website');
    if (!observation || observation.status === 'inconclusive') {
      const reason = observation?.error ?? (observation?.http_status ? `HTTP ${observation.http_status}` : 'no answer');
      return refuse('domain_release_inconclusive', `Typeroll could not tell who serves ${host} (${reason}). Nothing was released; try again when the host answers.`, host);
    }
    if (observation.status === 'serving') return refuse('domain_still_serving_site', `${host} still serves this site's current publication. The domain is not released while it reaches this site.`, host);
    if (observation.status === 'other_publication') {
      if (!observation.publication) return refuse('domain_release_unproven', `${host} answers as another Typeroll publication, but without a readable publication id. Nothing was released.`, host);
      if (!evidence.history_complete) {
        return refuse('domain_release_unproven', `${host} serves Typeroll publication ${observation.publication}, and this site's publication history is incomplete, so Typeroll cannot prove that publication is not this site's. Nothing was released.`, host);
      }
    }
    const pages = evidence.pages.find(item => item.host === host);
    if (!pages || pages.status === 'unknown') {
      return refuse('pages_domain_unreadable', `This site's Cloudflare Pages project could not be read for ${host}${pages?.error ? ` (${pages.error})` : ''}. Nothing was released.`, host);
    }
    if (pages.status === 'attached') {
      return refuse('pages_domain_attached', `${host} is still a custom domain (${pages.domain_status ?? 'unknown status'}) of this site's Pages project ${pages.project}. Remove it there first, or move the domain with set_publishing_domains. Nothing was released.`, host);
    }
  }
  return { allowed: true, nothing_held: false };
}

interface PublishingTarget {
  job_id?: string | null;
  lease_until?: number;
  last_publication?: { publication_id?: string; account_id?: string; project?: string; hosting_group_id?: string; website_host?: string } | null;
}

interface DeployRecord {
  id: string;
  git_publication?: { publication_id?: string; source_publication_id?: string } | null;
  source_publication?: { publication_id?: string } | null;
}

const isCustomHost = (orgId: string, siteId: string, host: string | null | undefined): host is string =>
  !!host && !host.endsWith('.pages.dev') && !isGeneratedSiteAddress(orgId, siteId, host);

/** Website hosts that must be proven before release, and every host the release clears. */
export function domainReleaseHosts(orgId: string, siteId: string, site: Pick<Site, 'domain'>, config: DomainConfiguration) {
  const website = [...new Set([site.domain, config.active?.website_host, config.published?.hosts.website_host])]
    .filter(host => isCustomHost(orgId, siteId, host)) as string[];
  const held = siteDomainHosts(config);
  const all = new Set<string>([...held.exclusive, ...held.media.map(entry => entry.host)]);
  if (site.domain) all.add(site.domain);
  return { website, held: [...all].sort() };
}

/** The publication ids this site produced, and whether they cover the publications that went to its host. */
async function ownPublications(orgId: string, siteId: string, config: DomainConfiguration, target: PublishingTarget | null) {
  const jobs = await getStore().listDocs<DeployRecord>(paths.deploys(orgId, siteId));
  const recorded = new Set<string>();
  for (const job of jobs) {
    for (const id of [job.git_publication?.publication_id, job.git_publication?.source_publication_id, job.source_publication?.publication_id]) if (id) recorded.add(id);
  }
  const anchors = [config.published?.publication_id, target?.last_publication?.publication_id].filter((id): id is string => !!id);
  const ids = new Set([...recorded, ...anchors, ...[config.candidate?.id, config.serving_check?.publication_id].filter((id): id is string => !!id)]);
  return { ids: [...ids].sort(), complete: anchors.length > 0 && anchors.every(id => recorded.has(id)) };
}

function readError(error: unknown): string {
  if (error instanceof ProviderError) return `Cloudflare returned HTTP ${error.status}`;
  if (error instanceof ProviderTransportError) return 'Cloudflare could not be reached';
  if (error instanceof ConnectionError) return error.message;
  return error instanceof Error ? error.message : 'the read failed';
}

/**
 * Read-only: whether this site's Pages project has `host` as a custom domain.
 * Listing the account's projects first proves the connection reaches that
 * account, so a missing project is a real absence and not a permission gap.
 */
async function observeOwnPagesDomain(orgId: string, host: string, target: PublishingTarget | null): Promise<DomainReleasePagesEvidence> {
  const account = target?.last_publication?.account_id ?? null, project = target?.last_publication?.project ?? null;
  const base = { host, account_id: account, project };
  if (!account || !project) return { ...base, status: 'unknown', error: 'no Cloudflare Pages project is recorded for this site' };
  try {
    const { cloudflareClient } = await import('./cloudflare-oauth');
    const provider = await cloudflareClient(orgId, fetch, undefined, target?.last_publication?.hosting_group_id ?? 'default');
    const projects = await provider(`/accounts/${account}/pages/projects`);
    if (!Array.isArray(projects)) return { ...base, status: 'unknown', error: 'Cloudflare did not list the account\'s Pages projects' };
    if (!await provider(`/accounts/${account}/pages/projects/${project}`, { missing: true })) return { ...base, status: 'project_missing' };
    const domain = await provider(pagesDomainRoute(account, project, host), { missing: true });
    if (!domain) return { ...base, status: 'missing' };
    return { ...base, status: 'attached', domain_status: typeof domain.status === 'string' ? domain.status : null };
  } catch (error) {
    return { ...base, status: 'unknown', error: readError(error) };
  }
}

/** Gather fresh evidence. Reads public responses and Cloudflare; writes nothing. */
export async function gatherDomainReleaseEvidence(orgId: string, siteId: string, site: Site, config: DomainConfiguration, fetchImpl?: typeof fetch): Promise<DomainReleaseEvidence> {
  const hosts = domainReleaseHosts(orgId, siteId, site, config);
  const base: DomainReleaseEvidence = {
    publishing_mode: site.publishing_mode === HOSTED_MODE ? 'hosted' : 'customer_git', website_hosts: hosts.website, held_hosts: hosts.held,
    traffic_switch_in_progress: config.state === 'distributing', publication_in_progress: false, observations: [], own_publications: [], history_complete: false, pages: [],
  };
  if (base.publishing_mode === 'hosted' || !hosts.website.length) return base;
  const target = await getStore().getDoc<PublishingTarget>(`${paths.site(orgId, siteId)}/publishing_targets/main`);
  base.publication_in_progress = !!target?.job_id && (target.lease_until ?? 0) > Date.now();
  const own = await ownPublications(orgId, siteId, config, target);
  base.own_publications = own.ids; base.history_complete = own.complete;
  const expected = config.published?.publication_id ?? target?.last_publication?.publication_id ?? '';
  const redirects = [...new Set([...config.active?.redirect_hosts ?? [], ...config.published?.hosts.redirect_hosts ?? []])].filter(host => !hosts.website.includes(host));
  const primary = hosts.website[0];
  base.observations = await Promise.all([
    ...hosts.website.map(host => observeWebsiteHost(host, expected, fetchImpl)),
    ...redirects.map(host => observeRedirectHost(host, primary, expected, fetchImpl)),
  ]);
  base.pages = await Promise.all(hosts.website.map(host => observeOwnPagesDomain(orgId, host, target)));
  return base;
}

/** The audit record of one release, on the organization so it outlives the site. */
export interface DomainReleaseRecord {
  id: string;
  site_id: string;
  status: 'in_progress' | 'completed' | 'conflict';
  actor: string;
  reason: string | null;
  started_at: string;
  completed_at: string | null;
  released_hosts: string[];
  evidence: DomainReleaseEvidence;
  previous: {
    site: { domain: string | null; domain_status: string | null; domain_verified_at: string | null };
    domain_configuration: DomainConfiguration;
    host_claims: string[];
    publishing_origins: string[];
  };
}

/** Settings that hold no host: the shape of a site that never had a domain. The site publishes at its generated address again. */
function releasedConfiguration(config: DomainConfiguration): Record<string, unknown> {
  const revision = randomUUID();
  return {
    revision, publication_revision: revision, state: 'unconfigured',
    desired: { website_host: null, media_host: null, media_path_prefix: '' }, active: null, published: null,
    active_dns_mode: config.dns_mode, media_aliases: [], previous_hosts: [], candidate: null,
    preparation: null, media_preparation: null, approved_preparation: null, approved_media_preparation: null,
    redirect_preparations: null, approved_redirect_preparations: null, previous_host_preparations: null, approved_previous_host_preparations: null,
    cutover_approved_revision: null, approved_validation_window: null, rollback_requested: false, rollback_status: null,
    serving_check: null, implicit_redirects: null,
  };
}

export interface DomainReleaseInput { confirm_website_host?: unknown; dry_run?: unknown; reason?: unknown }

/**
 * Check and, when proven, release. `dry_run` returns the evidence and decision
 * without writing. A release must name the website host it releases in
 * `confirm_website_host`.
 */
export async function releaseSiteDomain(orgId: string, siteId: string, input: DomainReleaseInput, actor: string, fetchImpl?: typeof fetch) {
  const store = getStore();
  const site = await store.getDoc<Site>(paths.site(orgId, siteId));
  if (!site) throw new ConnectionError(`Site ${siteId} not found`, 404);
  const config = site.publishing_mode === HOSTED_MODE ? null : await getSiteDomains(orgId, siteId);
  const evidence = config ? await gatherDomainReleaseEvidence(orgId, siteId, site, config, fetchImpl)
    : { publishing_mode: 'hosted', website_hosts: [], held_hosts: [], traffic_switch_in_progress: false, publication_in_progress: false, observations: [], own_publications: [], history_complete: false, pages: [] } satisfies DomainReleaseEvidence;
  const decision = decideDomainRelease(evidence);
  if (!decision.allowed) throw new ConnectionError(decision.message, decision.status, decision.code, { evidence: publicEvidence(evidence) });
  if (decision.nothing_held) return { released: false, dry_run: input.dry_run === true, message: 'This site holds no domain. Nothing to release.', released_hosts: [], evidence: publicEvidence(evidence) };
  if (input.dry_run === true) {
    return { released: false, dry_run: true, would_release: evidence.held_hosts, message: `A release would clear ${evidence.held_hosts.join(', ')}. Call again with confirm_website_host "${evidence.website_hosts[0]}" to release.`, evidence: publicEvidence(evidence) };
  }
  if (input.confirm_website_host !== evidence.website_hosts[0]) {
    throw new ConnectionError(`Confirm the release by sending confirm_website_host "${evidence.website_hosts[0]}".`, 400, 'confirm_website_host_mismatch', { website_hosts: evidence.website_hosts });
  }
  const released = new Set(evidence.held_hosts);
  const claims = (await Promise.all([...released].map(async host => {
    const claim = await store.getDoc<DomainHostClaim>(domainHostClaimPath(orgId, host)).catch(() => null);
    return claim?.holders?.some(holder => holder.site_id === siteId) ? host : null;
  }))).filter((host): host is string => !!host);
  const originsPath = `${paths.site(orgId, siteId)}/publishing_origins`;
  // The generated address is not released with the domain: the next publication goes there.
  const origins = (await store.listDocs<{ id: string; origin: string }>(originsPath)).filter(item => {
    try { const host = new URL(item.origin).hostname; return released.has(host) && isCustomHost(orgId, siteId, host); } catch { return false; }
  });
  const id = randomUUID(), started = new Date().toISOString();
  const record: DomainReleaseRecord = {
    id, site_id: siteId, status: 'in_progress', actor, reason: typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim().slice(0, 500) : null,
    started_at: started, completed_at: null, released_hosts: [...released].sort(), evidence,
    previous: {
      site: { domain: site.domain ?? null, domain_status: site.domain_status ?? null, domain_verified_at: site.domain_verified_at ?? null },
      domain_configuration: config!, host_claims: claims.sort(), publishing_origins: origins.map(item => item.origin).sort(),
    },
  };
  await store.setDoc(paths.domainRelease(orgId, id), record as unknown as Record<string, unknown>);
  // The checks read this revision; a save, publication or switch that changed it since must be looked at again.
  const saved = await store.compareAndUpdateDoc<DomainConfiguration>(siteDomainConfigPath(orgId, siteId),
    value => value.revision === config!.revision && value.state !== 'distributing', releasedConfiguration(config!));
  if (!saved) {
    await store.updateDoc(paths.domainRelease(orgId, id), { status: 'conflict', completed_at: new Date().toISOString() });
    throw new ConnectionError('Domain settings changed while the domain was checked. Nothing was released; try again.', 409, 'domain_revision_conflict', { release_id: id });
  }
  await store.updateDoc(paths.site(orgId, siteId), { domain: null, domain_status: null, domain_verified_at: null });
  await releaseSiteHostClaims(orgId, siteId, released);
  for (const item of origins) await store.deleteDoc(`${originsPath}/${item.id}`);
  const completed = new Date().toISOString();
  await store.updateDoc(paths.domainRelease(orgId, id), { status: 'completed', completed_at: completed });
  console.info(JSON.stringify({ event: 'site_domain_released', org_id: orgId, site_id: siteId, release_id: id, hosts: record.released_hosts }));
  return {
    released: true, release_id: id, released_hosts: record.released_hosts, released_at: completed,
    message: `Released ${record.released_hosts.join(', ')}. The site publishes at its generated address again. Nothing was changed at Cloudflare.`,
    previous: record.previous.site, evidence: publicEvidence(evidence),
  };
}

/** The evidence as returned to the caller: observations without response bodies, never credentials. */
function publicEvidence(evidence: DomainReleaseEvidence) {
  return {
    website_hosts: evidence.website_hosts, held_hosts: evidence.held_hosts, history_complete: evidence.history_complete,
    observations: evidence.observations.map(item => ({ host: item.host, role: item.role, status: item.status, http_status: item.http_status, publication: item.publication,
      own_publication: !!item.publication && evidence.own_publications.includes(item.publication), provider_hint: item.provider_hint?.name ?? null, ...(item.error ? { error: item.error } : {}) })),
    pages: evidence.pages,
  };
}
