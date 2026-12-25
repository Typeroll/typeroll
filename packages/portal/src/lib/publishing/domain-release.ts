import { fallBack, ignoreError } from '../runtime/error-log';
import { randomUUID } from 'node:crypto';
import { paths, siteTransferPaths, type Site, type SiteTransfer } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from './connections';
import { HOSTED_MODE } from './site-hosting';
import { isGeneratedSiteAddress } from '../site-lifecycle';
import { domainHostClaimPath, getSiteDomains, releaseSiteHostClaims, replacingHosts, siteDomainConfigPath, siteDomainHosts, type DomainConfiguration, type DomainHostClaim } from './domain-config';
import { observeRedirectHost, observeWebsiteHost, type ServingObservation } from './serving-host';
import { pagesDomainRoute } from './pages-domain-status';
import { ProviderError, ProviderTransportError } from './providers.mjs';
import { cloudflareClient } from './cloudflare-oauth';
import { assertNoOpenHostingMigration } from './hosting-migration-guard';
import { proveHostUnresolved, type HostDnsProof } from './host-dns-proof';

/**
 * Release a custom domain that a customer-publishing site no longer serves.
 *
 * For customer publishing, `site.domain` and the site's domain settings are
 * only written by a successful publication. A site whose domain moved to
 * another site or account (its Pages project gone, another publication
 * answering) can no longer publish, so nothing clears them: the stale domain
 * then blocks archiving and deletion. This lets the site let go of it.
 *
 * Fail closed. Fresh read-only checks at call time must prove:
 * - every website host does not serve this site: another host answers, a
 *   Typeroll publication that this site's publication history proves foreign,
 *   or nothing answers because the host conclusively resolves to nothing
 *   (host-dns-proof.ts: agreeing public resolvers, or its Cloudflare zone and
 *   one public resolver; a failed lookup alone stays inconclusive);
 * - no other host the site holds (redirect and previous addresses) serves one
 *   of this site's publications, and each custom one answered conclusively;
 * - no custom host the site holds is a custom domain of any Pages project this
 *   site has published to (the domain or the whole project is missing, read
 *   with a working connection to the project's account);
 * - no publication of the site is queued, running or waiting.
 * Anything else (an inconclusive check, an unreadable Pages state, a host
 * still reaching this site) refuses with what was observed.
 *
 * The effect is datastore-only: the site's domain fields, its domain settings
 * (falling back to the generated address), its host claims and its runtime
 * origins for the released hosts. The site's publication target is leased for
 * the writes, exactly as a publication holds it, so no publication can start,
 * resume or finish in between. It never writes to Cloudflare (DNS records,
 * Pages domains, zones and redirect rules stay as they are) and never touches
 * another site or organization. What was cleared is recorded on the
 * organization (`domain_releases`); a release that stopped part-way is
 * finished by the next call.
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

/** What a read of one Pages project this site published to found. */
export interface DomainReleasePagesEvidence {
  account_id: string | null;
  project: string | null;
  /** `project_missing` and `read` are conclusive; `unknown` proves nothing. */
  status: 'project_missing' | 'read' | 'unknown';
  /** Hosts the site holds that are custom domains of the project, with Cloudflare's status. */
  attached: Array<{ host: string; status: string | null }>;
  error?: string;
}

/** Everything the decision reads. Gathered fresh at call time; never taken from saved checks. */
export interface DomainReleaseEvidence {
  publishing_mode: 'hosted' | 'customer_git';
  /** Custom website hosts the site holds (its domain, live and published website hosts). */
  website_hosts: string[];
  /** Every host this release would clear, website hosts included. */
  held_hosts: string[];
  /** Held hosts that are customer domains: not the site's generated address or a pages.dev name. */
  custom_hosts: string[];
  traffic_switch_in_progress: boolean;
  /** Queued, running or waiting publications of the site, and the job holding its publication target. */
  publications_in_progress: string[];
  /** Live observations of each website, redirect and previous host. */
  observations: ServingObservation[];
  /** Publication ids this site produced, from its publication history and publishing state. */
  own_publications: string[];
  /** Whether the history covers the publications that went to the host, so an id missing from it is foreign. */
  history_complete: boolean;
  /** Every Pages project this site published to. */
  pages: DomainReleasePagesEvidence[];
  /** For hosts that gave no HTTP answer at all: whether they conclusively resolve to nothing. */
  dns?: HostDnsProof[];
}

export type DomainReleaseDecision =
  | { allowed: true; nothing_held: boolean }
  | { allowed: false; status: number; code: DomainReleaseRefusalCode; message: string; host?: string };

const HOSTED_MESSAGE = 'This site is hosted by Typeroll. Remove its domain with remove_domain (DELETE /api/v1/sites/{siteId}/domain) instead.';

/**
 * Access refusals and rate limits without a recognised provider are not proof
 * that someone else serves the host: a challenge or an edge rule can answer
 * them in front of this site too. Only for this decision; the follow-up
 * serving checks keep their own classification.
 */
function releaseStatus(observation: ServingObservation, dns: HostDnsProof[] = []): ServingObservation['status'] | 'unserved' {
  if (observation.status === 'other_host' && !observation.provider_hint && [401, 403, 429].includes(observation.http_status ?? 0)) return 'inconclusive';
  // No HTTP answer at all, and the host conclusively resolves to nothing: nobody serves it.
  if (observation.status === 'inconclusive' && observation.http_status == null && !observation.publication && unresolved(dns, observation.host)) return 'unserved';
  return observation.status;
}

const unresolved = (dns: HostDnsProof[], host: string) => dns.some(proof => proof.host === host && proof.status === 'unresolved');

/** Observations that need a DNS proof: no HTTP answer, so the host may not resolve at all. */
const unanswered = (observation: ServingObservation) => observation.status === 'inconclusive' && observation.http_status == null && !observation.publication;

const reasonOf = (observation: ServingObservation | undefined, dns: HostDnsProof[] = []) => {
  const base = observation?.error ?? (observation?.http_status ? `HTTP ${observation.http_status}` : 'no answer');
  const proof = observation && dns.find(item => item.host === observation.host);
  if (!proof) return base;
  const sources = proof.sources.map(source => `${source.source}: ${source.detail}`).join('; ');
  return proof.status === 'resolves' ? `${base}; DNS still resolves it (${sources})` : `${base}; DNS could not prove that it resolves to nothing (${sources})`;
};

/**
 * The decision, separated from how the evidence was read. Allows a release
 * only when every held host is proven not to reach this site and no custom
 * held host is attached to a Pages project of this site.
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
  if (evidence.publications_in_progress.length) {
    return refuse('publication_in_progress', `A publication of this site is queued, running or waiting (${evidence.publications_in_progress.join(', ')}). Wait for it to finish or cancel it, then release the domain.`);
  }
  const own = new Set(evidence.own_publications);
  for (const observation of evidence.observations) {
    if (observation.publication && own.has(observation.publication)) {
      return refuse('domain_still_serving_site', `${observation.host} still serves this site's publication ${observation.publication}. The domain is not released while it reaches this site.`, observation.host);
    }
  }
  for (const host of evidence.website_hosts) {
    const observation = evidence.observations.find(item => item.host === host && item.role === 'website');
    const status = observation ? releaseStatus(observation, evidence.dns) : 'inconclusive';
    if (status === 'inconclusive') {
      return refuse('domain_release_inconclusive', `Typeroll could not tell who serves ${host} (${reasonOf(observation, evidence.dns)}). Nothing was released; try again when the host answers.`, host);
    }
    if (status === 'serving') return refuse('domain_still_serving_site', `${host} still serves this site's current publication. The domain is not released while it reaches this site.`, host);
    if (status === 'other_publication') {
      if (!observation!.publication) return refuse('domain_release_unproven', `${host} answers as another Typeroll publication, but without a readable publication id. Nothing was released.`, host);
      if (!evidence.history_complete) {
        return refuse('domain_release_unproven', `${host} serves Typeroll publication ${observation!.publication}, and this site's publication history is incomplete, so Typeroll cannot prove that publication is not this site's. Nothing was released.`, host);
      }
    }
  }
  // Redirect and previous addresses: a 301 to a website host that is not this site's reaches nothing of it,
  // but every custom one must have answered.
  for (const host of evidence.custom_hosts) {
    if (evidence.website_hosts.includes(host)) continue;
    const observation = evidence.observations.find(item => item.host === host);
    if (observation && releaseStatus(observation, evidence.dns) === 'inconclusive') {
      return refuse('domain_release_inconclusive', `Typeroll could not tell what ${host} serves (${reasonOf(observation, evidence.dns)}). Nothing was released; try again when the host answers.`, host);
    }
  }
  if (!evidence.pages.length) return refuse('pages_domain_unreadable', 'No Cloudflare Pages project is recorded for this site, so Typeroll cannot prove its domains are detached. Nothing was released.');
  for (const pages of evidence.pages) {
    if (pages.status === 'unknown') {
      return refuse('pages_domain_unreadable', `This site's Cloudflare Pages project ${pages.project ?? ''} could not be read${pages.error ? ` (${pages.error})` : ''}. Nothing was released.`);
    }
    const attached = pages.attached.find(item => evidence.custom_hosts.includes(item.host));
    if (attached) {
      return refuse('pages_domain_attached', `${attached.host} is still a custom domain (${attached.status ?? 'unknown status'}) of this site's Pages project ${pages.project}. Remove it there first, or move the domain with set_publishing_domains. Nothing was released.`, attached.host);
    }
  }
  return { allowed: true, nothing_held: false };
}

interface PublicationRef { publication_id?: string; account_id?: string; project?: string; hosting_group_id?: string; website_host?: string }

interface PublishingTarget {
  job_id?: string | null;
  lease_id?: string | null;
  lease_until?: number;
  last_publication?: PublicationRef | null;
}

interface DeployRecord {
  id: string;
  status?: string;
  version_id?: string;
  git_publication?: (PublicationRef & { source_publication_id?: string }) | null;
  source_publication?: { publication_id?: string } | null;
}

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'canceled']);
const targetPath = (orgId: string, siteId: string) => `${paths.site(orgId, siteId)}/publishing_targets/main`;

const isCustomHost = (orgId: string, siteId: string, host: string | null | undefined): host is string =>
  !!host && !host.endsWith('.pages.dev') && !isGeneratedSiteAddress(orgId, siteId, host);

/** Website hosts that must be proven before release, and every host the release clears. */
export function domainReleaseHosts(orgId: string, siteId: string, site: Pick<Site, 'domain'>, config: DomainConfiguration) {
  const website = [...new Set([site.domain, config.active?.website_host, config.published?.hosts.website_host])]
    .filter(host => isCustomHost(orgId, siteId, host)) as string[];
  const held = siteDomainHosts(config);
  const all = new Set<string>([...held.exclusive, ...held.media.map(entry => entry.host)]);
  if (site.domain) all.add(site.domain);
  const sorted = [...all].sort();
  return { website, held: sorted, custom: sorted.filter(host => isCustomHost(orgId, siteId, host)) };
}

/**
 * The publication a site arrived with when a transfer moved its domain too: a
 * copy of the sender's, served from the receiver's own Pages project. The site
 * has no deploy history or publishing target of its own before it publishes,
 * so without this a receiver that never publishes could not release the domain.
 */
async function arrivedPublication(orgId: string, siteId: string, site: Pick<Site, 'transferred_from'>): Promise<PublicationRef | null> {
  const transferId = site.transferred_from?.at(-1)?.transfer_id;
  const transfer = transferId ? await getStore().getDoc<SiteTransfer>(siteTransferPaths.transfer(transferId)) : null;
  const moved = transfer?.target_org_id === orgId && transfer.target_site_id === siteId ? transfer.domain?.result : null;
  return moved ? { publication_id: moved.publication_id, account_id: moved.account_id, project: moved.project, hosting_group_id: moved.hosting_group_id, website_host: moved.website_host } : null;
}

/** The publication ids this site produced or arrived with, and whether they cover the publications that went to its host. */
function ownPublications(jobs: DeployRecord[], config: DomainConfiguration, target: PublishingTarget | null, arrived: PublicationRef | null) {
  const recorded = new Set<string>(arrived?.publication_id ? [arrived.publication_id] : []);
  for (const job of jobs) {
    for (const id of [job.git_publication?.publication_id, job.git_publication?.source_publication_id, job.source_publication?.publication_id]) if (id) recorded.add(id);
  }
  const anchors = [config.published?.publication_id, target?.last_publication?.publication_id, arrived?.publication_id].filter((id): id is string => !!id);
  const ids = new Set([...recorded, ...anchors, ...[config.candidate?.id, config.serving_check?.publication_id].filter((id): id is string => !!id)]);
  return { ids: [...ids].sort(), complete: anchors.length > 0 && anchors.every(id => recorded.has(id)) };
}

/** Main publications that are queued, running or waiting for a build. */
const activeMainJobs = (jobs: DeployRecord[]) =>
  jobs.filter(job => (job.version_id ?? 'main') === 'main' && !!job.status && !TERMINAL.has(job.status)).map(job => job.id).sort();

/** The job that holds the publication target, unless it already finished (a publication clears such a pointer the same way). */
async function targetOwner(orgId: string, siteId: string, target: PublishingTarget | null): Promise<string | null> {
  if (!target?.job_id) return null;
  if ((target.lease_until ?? 0) > Date.now()) return target.job_id;
  const owner = await getStore().getDoc<DeployRecord>(paths.deploy(orgId, siteId, target.job_id));
  return owner && !TERMINAL.has(owner.status ?? '') ? target.job_id : null;
}

/** Every Pages project this site published to or arrived in, from its history and its target. */
function publishedProjects(jobs: DeployRecord[], target: PublishingTarget | null, arrived: PublicationRef | null) {
  const projects = new Map<string, { account_id: string; project: string; hosting_group_id: string }>();
  for (const ref of [target?.last_publication, ...jobs.map(job => job.git_publication), arrived]) {
    if (!ref?.account_id || !ref.project) continue;
    const key = `${ref.account_id}/${ref.project}`;
    if (!projects.has(key)) projects.set(key, { account_id: ref.account_id, project: ref.project, hosting_group_id: ref.hosting_group_id ?? 'default' });
  }
  return [...projects.values()];
}

function readError(error: unknown): string {
  if (error instanceof ProviderError) return `Cloudflare returned HTTP ${error.status}`;
  if (error instanceof ProviderTransportError) return 'Cloudflare could not be reached';
  if (error instanceof ConnectionError) return error.message;
  return error instanceof Error ? error.message : 'the read failed';
}

/**
 * Read-only: the custom domains of one Pages project, among the hosts the site
 * holds. Listing the account's projects first proves the connection reaches
 * that account, so a missing project is a real absence and not a permission gap.
 */
async function observePagesProject(orgId: string, ref: { account_id: string; project: string; hosting_group_id: string }, held: string[]): Promise<DomainReleasePagesEvidence> {
  const base = { account_id: ref.account_id, project: ref.project, attached: [] as DomainReleasePagesEvidence['attached'] };
  try {
    const provider = await cloudflareClient(orgId, fetch, undefined, ref.hosting_group_id);
    const projects = await provider(`/accounts/${ref.account_id}/pages/projects`);
    if (!Array.isArray(projects)) return { ...base, status: 'unknown', error: 'Cloudflare did not list the account\'s Pages projects' };
    if (!await provider(`/accounts/${ref.account_id}/pages/projects/${ref.project}`, { missing: true })) return { ...base, status: 'project_missing' };
    const domains = await provider(pagesDomainRoute(ref.account_id, ref.project));
    if (!Array.isArray(domains)) return { ...base, status: 'unknown', error: 'Cloudflare did not list the project\'s custom domains' };
    const attached = domains.filter((domain: any) => typeof domain?.name === 'string' && held.includes(domain.name.toLowerCase()))
      .map((domain: any) => ({ host: domain.name.toLowerCase() as string, status: typeof domain.status === 'string' ? domain.status : null }));
    return { ...base, status: 'read', attached };
  } catch (error) {
    return { ...base, status: 'unknown', error: readError(error) };
  }
}

/**
 * What a release reads from the site's own records, separate from the live
 * checks, so the checks can run again from a copy after the site is gone (a
 * site transferred to another Organization: the source confirms its domain
 * moved elsewhere). JSON-serializable; holds no credentials.
 */
export interface DomainReleaseSnapshot {
  /** Custom website hosts the site held (its domain, live and published website hosts). */
  website_hosts: string[];
  /** Every host the site held, website hosts included. */
  held_hosts: string[];
  /** Held hosts that are customer domains: not the site's generated address or a pages.dev name. */
  custom_hosts: string[];
  /** Redirect and previous hosts, each with the website host it should answer 301 to. */
  redirect_hosts: Array<{ host: string; target: string }>;
  /** The publication the website hosts were expected to serve ('' when none is recorded). */
  expected_publication: string;
  /** Publication ids the site produced, from its publication history and publishing state. */
  own_publications: string[];
  /** Whether the history covers the publications that went to the host. */
  history_complete: boolean;
  /** Every Pages project the site published to. */
  pages_projects: Array<{ account_id: string; project: string; hosting_group_id: string }>;
  /**
   * Hosts a transfer moved to another account. The project here may still list them (Cloudflare calls them
   * deactivated); the transfer's cleanup detaches them, so that listing does not count as serving.
   */
  moved_hosts?: string[];
}

/** The site's publishing target, deploy history and the publication it arrived with, as a release reads them. */
async function readPublishingRecords(orgId: string, siteId: string, site: Pick<Site, 'transferred_from'>) {
  const store = getStore();
  const [target, jobs, arrived] = await Promise.all([
    store.getDoc<PublishingTarget>(targetPath(orgId, siteId)), store.listDocs<DeployRecord>(paths.deploys(orgId, siteId)), arrivedPublication(orgId, siteId, site),
  ]);
  return { target, jobs, arrived };
}

function snapshotFrom(orgId: string, siteId: string, site: Pick<Site, 'domain'>, config: DomainConfiguration, { target, jobs, arrived }: Awaited<ReturnType<typeof readPublishingRecords>>): DomainReleaseSnapshot {
  const hosts = domainReleaseHosts(orgId, siteId, site, config);
  const own = ownPublications(jobs, config, target, arrived);
  const primary = hosts.website[0];
  const others = new Map<string, string>();
  if (primary) {
    for (const host of [...config.active?.redirect_hosts ?? [], ...config.published?.hosts.redirect_hosts ?? []]) others.set(host, primary);
    const retired = new Set((config.retired_previous_hosts ?? []).map(item => item.host));
    for (const previous of config.previous_hosts ?? []) if (previous.host && !retired.has(previous.host) && !others.has(previous.host)) others.set(previous.host, previous.target_host || primary);
    for (const host of hosts.website) others.delete(host);
  }
  return {
    website_hosts: hosts.website, held_hosts: hosts.held, custom_hosts: hosts.custom,
    redirect_hosts: [...others].map(([host, target]) => ({ host, target })),
    expected_publication: config.published?.publication_id ?? target?.last_publication?.publication_id ?? arrived?.publication_id ?? '',
    own_publications: own.ids, history_complete: own.complete,
    pages_projects: publishedProjects(jobs, target, arrived),
  };
}

/** Fresh observations of every host and every Pages project the snapshot names. Reads only. */
async function observeSnapshot(orgId: string, snapshot: DomainReleaseSnapshot, fetchImpl?: typeof fetch): Promise<Pick<DomainReleaseEvidence, 'observations' | 'pages' | 'dns'>> {
  const observations = await Promise.all([
    ...snapshot.website_hosts.map(host => observeWebsiteHost(host, snapshot.expected_publication, fetchImpl)),
    ...snapshot.redirect_hosts.map(({ host, target }) => observeRedirectHost(host, target, snapshot.expected_publication, fetchImpl)),
  ]);
  const groups = [...new Set(snapshot.pages_projects.map(ref => ref.hosting_group_id))];
  const [pages, dns] = await Promise.all([
    Promise.all(snapshot.pages_projects.map(ref => observePagesProject(orgId, ref, snapshot.custom_hosts.filter(host => !snapshot.moved_hosts?.includes(host))))),
    Promise.all([...new Set(observations.filter(unanswered).map(item => item.host))].map(host => proveHostUnresolved(orgId, host, { groups }))),
  ]);
  return { observations, pages, dns };
}

/** Read what a later release check needs from the site's records while the site still exists. Writes nothing. */
export async function snapshotDomainRelease(orgId: string, siteId: string, site: Site, config: DomainConfiguration): Promise<DomainReleaseSnapshot> {
  return snapshotFrom(orgId, siteId, site, config, await readPublishingRecords(orgId, siteId, site));
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/**
 * The release decision from a snapshot, with fresh public and Cloudflare
 * observations: the same checks as releaseSiteDomain, for a site whose records
 * are gone. Customer publishing, no traffic switch or publication can be in
 * progress for a site that no longer exists here. Reads only; fails closed on
 * a malformed snapshot (no Pages project proves nothing).
 */
export async function checkDomainReleaseSnapshot(orgId: string, snapshot: DomainReleaseSnapshot, fetchImpl?: typeof fetch): Promise<DomainReleaseDecision> {
  const clean: DomainReleaseSnapshot = {
    website_hosts: strings(snapshot?.website_hosts), held_hosts: strings(snapshot?.held_hosts), custom_hosts: strings(snapshot?.custom_hosts),
    redirect_hosts: Array.isArray(snapshot?.redirect_hosts) ? snapshot.redirect_hosts.filter(item => typeof item?.host === 'string' && typeof item?.target === 'string') : [],
    expected_publication: typeof snapshot?.expected_publication === 'string' ? snapshot.expected_publication : '',
    own_publications: strings(snapshot?.own_publications), history_complete: snapshot?.history_complete === true,
    pages_projects: Array.isArray(snapshot?.pages_projects) ? snapshot.pages_projects.filter(ref => typeof ref?.account_id === 'string' && typeof ref?.project === 'string')
      .map(ref => ({ account_id: ref.account_id, project: ref.project, hosting_group_id: typeof ref.hosting_group_id === 'string' ? ref.hosting_group_id : 'default' })) : [],
    moved_hosts: strings(snapshot?.moved_hosts),
  };
  const evidence: DomainReleaseEvidence = {
    publishing_mode: 'customer_git', website_hosts: clean.website_hosts, held_hosts: clean.held_hosts, custom_hosts: clean.custom_hosts,
    traffic_switch_in_progress: false, publications_in_progress: [], observations: [], own_publications: clean.own_publications,
    history_complete: clean.history_complete, pages: [],
  };
  if (clean.website_hosts.length) Object.assign(evidence, await observeSnapshot(orgId, clean, fetchImpl));
  return decideDomainRelease(evidence);
}

/** Gather fresh evidence. Reads public responses and Cloudflare; writes nothing. */
export async function gatherDomainReleaseEvidence(orgId: string, siteId: string, site: Site, config: DomainConfiguration, fetchImpl?: typeof fetch): Promise<DomainReleaseEvidence> {
  const hosts = domainReleaseHosts(orgId, siteId, site, config);
  const base: DomainReleaseEvidence = {
    publishing_mode: site.publishing_mode === HOSTED_MODE ? 'hosted' : 'customer_git', website_hosts: hosts.website, held_hosts: hosts.held, custom_hosts: hosts.custom,
    traffic_switch_in_progress: config.state === 'distributing', publications_in_progress: [], observations: [], own_publications: [], history_complete: false, pages: [],
  };
  if (base.publishing_mode === 'hosted' || !hosts.website.length) return base;
  const records = await readPublishingRecords(orgId, siteId, site), { target, jobs } = records;
  const owner = await targetOwner(orgId, siteId, target);
  base.publications_in_progress = [...new Set([...owner ? [owner] : [], ...activeMainJobs(jobs)])].sort();
  const snapshot = snapshotFrom(orgId, siteId, site, config, records);
  base.own_publications = snapshot.own_publications; base.history_complete = snapshot.history_complete;
  Object.assign(base, await observeSnapshot(orgId, snapshot, fetchImpl));
  return base;
}

type ReleaseStep = 'configuration' | 'site' | 'claims' | 'origins';

/** The audit record of one release, on the organization so it outlives the site. */
export interface DomainReleaseRecord {
  id: string;
  site_id: string;
  /** `failed` and `in_progress` with the configuration step done are finished by the next call. */
  status: 'in_progress' | 'completed' | 'conflict' | 'failed';
  actor: string;
  reason: string | null;
  started_at: string;
  completed_at: string | null;
  released_hosts: string[];
  steps: Record<ReleaseStep, boolean>;
  failed_step?: ReleaseStep | null;
  error?: string | null;
  resumed_at?: string | null;
  evidence: DomainReleaseEvidence;
  previous: {
    site: { domain: string | null; domain_status: string | null; domain_verified_at: string | null };
    domain_configuration: DomainConfiguration;
    host_claims: string[];
    publishing_origins: string[];
  };
}

/** Settings that hold no host: the shape of a site that never had a domain. The site publishes at its generated address again. */
function releasedConfiguration(config: DomainConfiguration, releaseId: string): Record<string, unknown> {
  const revision = randomUUID();
  return {
    revision, publication_revision: revision, state: 'unconfigured', released_by: releaseId,
    desired: replacingHosts({ website_host: null, media_host: null, media_path_prefix: '' }, config.desired), active: null, published: null,
    active_dns_mode: config.dns_mode, media_aliases: [], previous_hosts: [], retired_previous_hosts: [], candidate: null,
    preparation: null, media_preparation: null, approved_preparation: null, approved_media_preparation: null,
    redirect_preparations: null, approved_redirect_preparations: null, previous_host_preparations: null, approved_previous_host_preparations: null,
    cutover_approved_revision: null, approved_validation_window: null, rollback_requested: false, rollback_status: null,
    serving_check: null, implicit_redirects: null, hidden_launch_accepted: null,
  };
}

/**
 * Hold the site's main publication target the way a publication does: only
 * while no job owns it and no lease runs. A publication that wants to start,
 * resume after a build or finish needs this lease, so none can write the
 * site's domain while the release does.
 */
async function leasePublicationTarget(orgId: string, siteId: string): Promise<() => Promise<void>> {
  const store = getStore(), path = targetPath(orgId, siteId), lease = randomUUID();
  await store.createDocIfMissing(path, { job_id: null, lease_id: null, lease_until: 0 });
  const current = await store.getDoc<PublishingTarget>(path);
  // A pointer left by a publication that has finished is cleared exactly as the next publication would clear it.
  if (current?.job_id && !await targetOwner(orgId, siteId, current)) {
    await store.compareAndUpdateDoc<PublishingTarget>(path, target => target.job_id === current.job_id && (target.lease_until ?? 0) < Date.now(), { job_id: null });
  }
  const held = await store.compareAndUpdateDoc<PublishingTarget>(path, target => !target.job_id && (target.lease_until ?? 0) < Date.now(),
    { lease_id: lease, lease_until: Date.now() + 120_000 });
  if (!held) {
    const owner = (await store.getDoc<PublishingTarget>(path))?.job_id ?? null;
    throw new ConnectionError('A publication of this site holds its publishing target. Wait for it to finish, then release the domain. Nothing was released.', 409, 'publication_in_progress', { job_id: owner });
  }
  return async () => { await store.compareAndUpdateDoc<PublishingTarget>(path, target => target.lease_id === lease, { lease_id: null, lease_until: 0 }); };
}

const originHost = (origin: string) => { try { return new URL(origin).hostname; } catch { return null; } };

/**
 * The writes after the configuration was released, each idempotent, so a
 * stopped release is finished by running them again. Hosts the site's settings
 * hold again (a later publication) and a domain set since are left alone.
 */
async function finishRelease(orgId: string, siteId: string, record: DomainReleaseRecord): Promise<DomainReleaseRecord> {
  const store = getStore(), recordPath = paths.domainRelease(orgId, record.id);
  const steps = { ...record.steps };
  let step: ReleaseStep = 'site';
  try {
    const current = await getSiteDomains(orgId, siteId);
    const heldNow = new Set(domainReleaseHosts(orgId, siteId, {}, current).held);
    // Retired previous addresses are not held, but a claim or origin they left behind goes with the release too.
    const released = [...new Set([...record.released_hosts, ...retiredHosts(record.previous.domain_configuration)])].filter(host => !heldNow.has(host));
    if (!steps.site) {
      const previousDomain = record.previous.site.domain;
      await store.compareAndUpdateDoc<Site>(paths.site(orgId, siteId), site => (site.domain ?? null) === previousDomain,
        { domain: null, domain_status: null, domain_verified_at: null } as Record<string, unknown>);
      steps.site = true; await store.updateDoc(recordPath, { steps });
    }
    step = 'claims';
    if (!steps.claims) {
      await releaseSiteHostClaims(orgId, siteId, released);
      steps.claims = true; await store.updateDoc(recordPath, { steps });
    }
    step = 'origins';
    if (!steps.origins) {
      const remove = new Set(record.previous.publishing_origins.map(originHost).filter((host): host is string => !!host && released.includes(host)));
      await removeOrigins(orgId, siteId, remove);
      steps.origins = true; await store.updateDoc(recordPath, { steps });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await store.updateDoc(recordPath, { status: 'failed', failed_step: step, error: message.slice(0, 500), steps }).catch(ignoreError('domain-release/finishRelease/updateDoc'));
    throw new ConnectionError(`The domain settings were released, but the step "${step}" failed. Call the release again to finish it.`, 503, 'domain_release_incomplete', { release_id: record.id, failed_step: step });
  }
  const completed = { status: 'completed' as const, completed_at: new Date().toISOString(), failed_step: null, error: null, steps };
  await store.updateDoc(recordPath, completed);
  return { ...record, ...completed };
}

/** Remove this site's runtime origins for `hosts`; other origins stay. */
async function removeOrigins(orgId: string, siteId: string, hosts: Set<string>): Promise<string[]> {
  if (!hosts.size) return [];
  const store = getStore(), path = `${paths.site(orgId, siteId)}/publishing_origins`;
  const removed: string[] = [];
  for (const item of await store.listDocs<{ id: string; origin: string }>(path)) {
    const host = originHost(item.origin);
    if (host && hosts.has(host)) { await store.deleteDoc(`${path}/${item.id}`); removed.push(item.origin); }
  }
  return removed;
}

/** This site's releases that changed its settings but did not finish every step. */
async function unfinishedReleases(orgId: string, siteId: string): Promise<DomainReleaseRecord[]> {
  return (await getStore().listDocs<DomainReleaseRecord>(paths.domainReleases(orgId)))
    .filter(record => record.site_id === siteId && (record.status === 'in_progress' || record.status === 'failed') && record.steps?.configuration)
    .sort((a, b) => a.started_at.localeCompare(b.started_at));
}

export interface DomainReleaseInput { confirm_website_host?: unknown; dry_run?: unknown; reason?: unknown }

const summary = (record: DomainReleaseRecord, evidence: ReturnType<typeof publicEvidence> | null, resumed = false) => ({
  released: true, release_id: record.id, released_hosts: record.released_hosts, released_at: record.completed_at, ...(resumed ? { resumed: true } : {}),
  message: `Released ${record.released_hosts.join(', ')}. The site publishes at its generated address again. Nothing was changed at Cloudflare.`,
  previous: record.previous.site, ...(evidence ? { evidence } : {}),
});

/**
 * Check and, when proven, release. `dry_run` returns the evidence and decision
 * without writing. A release must name the website host it releases in
 * `confirm_website_host`. A release that stopped part-way is finished first.
 */
export async function releaseSiteDomain(orgId: string, siteId: string, input: DomainReleaseInput, actor: string, fetchImpl?: typeof fetch) {
  const store = getStore();
  const site = await store.getDoc<Site>(paths.site(orgId, siteId));
  if (!site) throw new ConnectionError(`Site ${siteId} not found`, 404);
  if (input.dry_run !== true) assertNoOpenHostingMigration(site, 'domain');
  if (site.publishing_mode !== HOSTED_MODE) {
    const unfinished = await unfinishedReleases(orgId, siteId);
    if (unfinished.length && input.dry_run === true) {
      const record = unfinished.at(-1)!;
      return { released: false, dry_run: true, resume_release_id: record.id, would_release: record.released_hosts,
        message: `An earlier release of ${record.released_hosts.join(', ')} stopped at "${record.failed_step ?? 'an unknown step'}". Call again with confirm_website_host "${record.evidence.website_hosts[0]}" to finish it.`,
        evidence: { website_hosts: record.evidence.website_hosts } };
    }
    if (unfinished.length) {
      let last: DomainReleaseRecord | null = null;
      for (const record of unfinished) {
        await store.updateDoc(paths.domainRelease(orgId, record.id), { resumed_at: new Date().toISOString() });
        last = await finishRelease(orgId, siteId, record);
      }
      return summary(last!, null, true);
    }
  }
  const config = site.publishing_mode === HOSTED_MODE ? null : await getSiteDomains(orgId, siteId);
  const evidence = config ? await gatherDomainReleaseEvidence(orgId, siteId, site, config, fetchImpl)
    : { publishing_mode: 'hosted', website_hosts: [], held_hosts: [], custom_hosts: [], traffic_switch_in_progress: false, publications_in_progress: [], observations: [], own_publications: [], history_complete: false, pages: [] } satisfies DomainReleaseEvidence;
  const decision = decideDomainRelease(evidence);
  if (!decision.allowed) throw new ConnectionError(decision.message, decision.status, decision.code, { evidence: publicEvidence(evidence) });
  if (decision.nothing_held) {
    // Origins of hosts an earlier release let go of must not stay trusted, even if that release lost track of them.
    const cleaned = input.dry_run === true ? [] : await removeOrigins(orgId, siteId, await previouslyReleasedHosts(orgId, siteId));
    return { released: false, dry_run: input.dry_run === true, message: 'This site holds no domain. Nothing to release.', released_hosts: [], ...(cleaned.length ? { removed_origins: cleaned } : {}), evidence: publicEvidence(evidence) };
  }
  if (input.dry_run === true) {
    return { released: false, dry_run: true, would_release: evidence.held_hosts, message: `A release would clear ${evidence.held_hosts.join(', ')}. Call again with confirm_website_host "${evidence.website_hosts[0]}" to release.`, evidence: publicEvidence(evidence) };
  }
  if (input.confirm_website_host !== evidence.website_hosts[0]) {
    throw new ConnectionError(`Confirm the release by sending confirm_website_host "${evidence.website_hosts[0]}".`, 400, 'confirm_website_host_mismatch', { website_hosts: evidence.website_hosts });
  }
  const unlease = await leasePublicationTarget(orgId, siteId);
  try {
    // Inside the lease no publication can take the target; one queued since the checks is refused here.
    const queued = activeMainJobs(await store.listDocs<DeployRecord>(paths.deploys(orgId, siteId)));
    if (queued.length) throw new ConnectionError(`A publication of this site was queued (${queued.join(', ')}). Wait for it to finish or cancel it, then release the domain. Nothing was released.`, 409, 'publication_in_progress', { jobs: queued });
    const released = new Set(evidence.held_hosts);
    const cleared = new Set([...released, ...retiredHosts(config!)]);
    const claims = (await Promise.all([...cleared].map(async host => {
      const claim = await store.getDoc<DomainHostClaim>(domainHostClaimPath(orgId, host)).catch(fallBack('domain-release/releaseSiteDomain/getDoc', null));
      return claim?.holders?.some(holder => holder.site_id === siteId) ? host : null;
    }))).filter((host): host is string => !!host);
    // The generated address is not released with the domain: the next publication goes there.
    const origins = (await store.listDocs<{ id: string; origin: string }>(`${paths.site(orgId, siteId)}/publishing_origins`))
      .map(item => item.origin).filter(origin => { const host = originHost(origin); return !!host && cleared.has(host) && isCustomHost(orgId, siteId, host); });
    const id = randomUUID();
    const record: DomainReleaseRecord = {
      id, site_id: siteId, status: 'in_progress', actor, reason: typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim().slice(0, 500) : null,
      started_at: new Date().toISOString(), completed_at: null, released_hosts: [...released].sort(), evidence,
      steps: { configuration: false, site: false, claims: false, origins: false },
      previous: {
        site: { domain: site.domain ?? null, domain_status: site.domain_status ?? null, domain_verified_at: site.domain_verified_at ?? null },
        domain_configuration: config!, host_claims: claims.sort(), publishing_origins: origins.sort(),
      },
    };
    await store.setDoc(paths.domainRelease(orgId, id), record as unknown as Record<string, unknown>);
    // The checks read this revision; a save or switch that changed it since must be looked at again.
    const saved = await store.compareAndUpdateDoc<DomainConfiguration>(siteDomainConfigPath(orgId, siteId),
      value => value.revision === config!.revision && value.state !== 'distributing', releasedConfiguration(config!, id));
    if (!saved) {
      await store.updateDoc(paths.domainRelease(orgId, id), { status: 'conflict', completed_at: new Date().toISOString() });
      throw new ConnectionError('Domain settings changed while the domain was checked. Nothing was released; try again.', 409, 'domain_revision_conflict', { release_id: id });
    }
    record.steps.configuration = true;
    await store.updateDoc(paths.domainRelease(orgId, id), { steps: record.steps });
    const done = await finishRelease(orgId, siteId, record);
    console.info(JSON.stringify({ event: 'site_domain_released', org_id: orgId, site_id: siteId, release_id: id, hosts: done.released_hosts }));
    return summary(done, publicEvidence(evidence));
  } finally {
    await unlease().catch(ignoreError('domain-release/releaseSiteDomain/unlease'));
  }
}

/** Previous addresses a hosting migration retired: no longer held, nothing serves them. */
const retiredHosts = (config: Pick<DomainConfiguration, 'retired_previous_hosts'> | null | undefined) =>
  (config?.retired_previous_hosts ?? []).map(item => item.host).filter((host): host is string => typeof host === 'string' && !!host);

/** Custom hosts this site released before and does not hold now. */
async function previouslyReleasedHosts(orgId: string, siteId: string): Promise<Set<string>> {
  const records = (await getStore().listDocs<DomainReleaseRecord>(paths.domainReleases(orgId))).filter(record => record.site_id === siteId && record.steps?.configuration);
  if (!records.length) return new Set();
  const site = await getStore().getDoc<Site>(paths.site(orgId, siteId));
  const held = new Set(domainReleaseHosts(orgId, siteId, site ?? {}, await getSiteDomains(orgId, siteId)).held);
  return new Set(records.flatMap(record => record.released_hosts).filter(host => !held.has(host) && isCustomHost(orgId, siteId, host)));
}

/** The evidence as returned to the caller: observations without response bodies, never credentials. */
function publicEvidence(evidence: DomainReleaseEvidence) {
  return {
    website_hosts: evidence.website_hosts, held_hosts: evidence.held_hosts, history_complete: evidence.history_complete,
    publications_in_progress: evidence.publications_in_progress,
    observations: evidence.observations.map(item => ({ host: item.host, role: item.role, status: item.status, release_status: releaseStatus(item, evidence.dns), http_status: item.http_status, publication: item.publication,
      own_publication: !!item.publication && evidence.own_publications.includes(item.publication), provider_hint: item.provider_hint?.name ?? null, ...(item.error ? { error: item.error } : {}) })),
    pages: evidence.pages,
    ...(evidence.dns?.length ? { dns: evidence.dns } : {}),
  };
}
