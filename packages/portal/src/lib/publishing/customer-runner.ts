import { fallBack, logSkipped } from '../runtime/error-log';
import { freezeMediaPreparation } from '../../../../../scripts/fixtures/static-publication/media-preparation.mjs';
import { freezeMediaRedirects } from './media-redirect-policy';
import { mediaPathRedirects } from './media-path-redirects';
import { freezeRemovedPageRedirects, publishedPagePaths } from './removed-page-redirects';
import { preflightBulkRedirects, bulkRedirectCutoverIssue, publicationRedirectOverflow, prepareBulkRedirects, publicationBulkRedirects, saveBulkPlan, readBulkPlan, inspectBulkRedirects, rollbackBulkRedirects, releaseStagedBulkRedirects, type BulkPlanReference } from './bulk-redirects';
import { previousHostHolders, previousWebsiteHosts, preparePreviousHosts, retirePreviousHosts } from './previous-hosts';
import { refreshBuildFailure } from '../builds/failure-status';
import { buildTaskPhase, buildingPhase } from '../builds/progress-phase';
import { journaledDomainProvider, armDomainCutover, recordDomainCutover, readDomainCutover, completeDomainCutover, rollbackDomainCutover } from './domain-cutover-journal';
import { DEFAULT_VALIDATION_TIMEOUT_MINUTES, domainPublicationRevision } from './domain-config';
import { assertVerificationRetry, candidateVerificationRetry, PREVIOUS_HOSTS_PHASE, VERIFICATION_RETRY_CODES } from './verification-retry';
import { observePublicationServing } from './publication-serving';
import { scheduleServingChecks, servingAlarm } from './serving-check';
import { schedulePublication, waitForBuild as continueAfterBuild, waitForPublicationCondition as continueAfterCondition } from '../scheduling/continuation';
import { recordPublishedMedia } from './published-media';
import { ensureGithubMainBranch } from './providers.mjs';
import { createGithubRepository } from './github-user';
import { prepareGithubRepository, readGithubRepository } from './github-repositories';
import { siteRepositoryName, generatedRepositoryDescription } from './site-repository';
import { verifyManagedProject } from './migrated-project';
import { capturePublicationImpact, COMPARISON_FIELDS, domainChangeImpact } from './impact-preview';
import { compareImpact, legacyBaseline } from './impact';
import { readSnapshot, saveSnapshot, type SnapshotReference } from './publication-snapshot';
import { jsonDigest, priorPublicationView, republicationCopy } from './publication-identity';
import { publicationExtensionVersions } from '../extensions/published-version';
import { siteHostingGroup, lockSiteHostingGroup } from './hosting-groups';
import { hostingDns } from './hosting-dns';
import { holdsPublishing, retainedSourceProjects } from './hosting-migration-guard';
import { purgePublicationHost } from './publication-cache';
import { recoverPublicationCache, type CacheRecovery } from './cache-recovery';
import { randomUUID } from 'node:crypto';
import { paths, CORE_BLOCK_TYPES, type DeployJob, type Site, type SiteVersion } from '@typeroll/shared';
import { getStore } from '../datastore';
import { getConnection, ConnectionError, connectionErrorGuidance } from './connections';
import { githubConfiguration } from './github-connection';
import { cloudflareClient } from './cloudflare-oauth';
import { githubInstallationClient, publishTree, pagesProjectBody, matchingDeployment, findPublicationDeployment, setPagesBuildMediaAccess, clearPagesBuildMediaAccess, setPagesNodeVersion, setPagesBuildCommand, isPagesBuildCommand, LEGACY_PAGES_BUILD_COMMAND, assertSuccessfulStaticDeployment, ProviderError, githubFailureHint, ProviderTransportError, PublicationFileTooLargeError, type ProviderClient } from './providers.mjs';
import { getSiteDomains, activePublicationDomains, hasPendingPublishedDomains, samePublicationHosts, sameRedirectHosts, getOrganizationDomains, siteDomainConfigPath, type DomainConfiguration } from './domain-config';
import { prepareRedirectHosts, redirectApprovalBlocker, ensureApprovedRedirectRule, applyRedirectTraffic, verifyRedirectHost, type RedirectPreparation } from './redirect-hosts';
import { maintainImplicitRedirects, implicitRedirectsPending } from './www-redirect';
import { conclusiveFailures, describeProbeFailures, probeRedirectHost, probeWebsiteHost, type HostProbeFailure } from './host-probes';
import { resolvePublicationVersion } from './publication-version';
import { assertPublishingReady } from './readiness';
import { publicationSourceTree, freezePublicationRenderer, assertPublicationSourceSize } from './source-tree';
import { liveFormProtection, publicationFormProtection, type PublicationFormProtection } from '../forms/live-protection';
import { projectStaticPublication, withSiteKind } from '../../../../../scripts/lib/static-publication.mjs';
import { probePublication } from '../deploy/availability';
import type { EnqueueArgs, DeployRunOutcome } from '../deploy/queue';
import { preparePagesDomain, applyPreparedTraffic, validationWindowAllowed, findZone } from './domain-provider';
import { hostPointsAtProject, observePagesDomain, pagesDomainIssue, pagesDomainUnserved, type PagesDomainIssue, type PagesDomainObservation } from './pages-domain-status';
import { finishDryRun, publicationLanguageWarnings } from './dry-run-validation';
import { assertPublicationGate, publicationGate, publicationLinkReport, type PublicationGate } from './publication-link-gate';
import { redirectRuleCount, summarizePublishedFiles } from './published-files';
import { failureValidationIssues } from './validation-issues';
import { demoPlannedLinkWarnings } from './demo-planned-links';
import { unreadableError, unreadableInBuild } from '../media/unreadable-pictures';
import { publicationButtonWarnings, publicationCookieReopenWarnings, publicationMenuWarnings, publicationSiteFieldWarnings, publicationSnippetWarnings, publicationGlobalBlockWarnings, publicationLiveListWarnings } from './content-preflight';
import { publicationDemoMediaWarnings } from '../packages/demo-media';
import { publicationPlaceholderWarnings } from '../placeholder-content';
import { publicationEmptyFields } from './empty-required-fields';
import { freezeSiteFonts } from './theme-font-freeze';
import { mediaForwardRedirects, supportedForwardHosts, mediaForwardBulkRules } from '../media/forwarding';
import { moveWebsiteMediaToMediaHost, retainDistinctMediaManifests, replacedMediaRedirects, selectRetainedMedia, publicationMediaManifest, collapseMediaHostChains } from './media-manifest';
import { customerBuildMediaAccess } from './r2-build-credentials';
import { mediaPreparationStatus } from '../media/preparation';
import { publicationRuntime } from './runtime-projection';
import { prepareExtensionMarkup } from '../extensions/contract-markup';
import { DerivationError, runBuildDerivations } from './build-derivation';
import { indexableSettings } from './launch-robots';
import { logStalePreparationCleared, supersededPreparationFields, SUPERSEDED_ON_LIVE_SITE } from './stale-preparation';
import { derivationApps, derivationReceipt } from './preview-derivation';
import { derivationProvidersFor, publicationConfigDigest, publicationContentDigest } from './derivation-providers';
import { checkPublicMediaDelivery, preparePublicMediaDelivery, type MediaDeliveryResult, type PublicMediaManifest } from './media-domain';
import { checkLiveMedia } from './media-serving';
import { pagesBranchHost } from './pages-alias';
import { recordPublishingOrigin } from './runtime-origins';
import { retargetWebsite } from './publication-retarget';
import { refreshLiveListsAfterPublication } from '../live-lists';
import { recordCustomerCompute } from './compute-cost';
import { readEngineConfiguration, engineRunsCurrentRuntime, engineRuntime, type BuildProvider } from '../builds/state';
import { selectedBuildProvider, readBuildSelection, engineRuntimeMessage } from '../builds/selection';
import { BUILD_RUNTIME, MAX_SOURCE_FILES } from '../builds/contract.mjs';
import { enqueueBuild, completedBuild, prewarmBuildRunner, frozenPublicationSource } from '../builds/jobs';
import { redactFailureText } from './http';
import { prepareEngineForBuild, engineUpdateRetryAllowed, engineOutdated, type EngineUpdateRecord } from '../builds/auto-update';
import type { BuildDiagnostic } from '../builds/diagnostics.mjs';
import { OrganizationBuildQueue, buildTasksPath, buildDeadline, type BuildTask } from '../builds/queue';
import { finalizeDirectUpload } from '../builds/upload';
import { failureRetry } from './upload-retry';
import { claimCloudflareResource, generatedCloudflareNames } from './cloudflare-account-claims';
import { prepareStaticProject, saveStaticPublicationVerification, verifyStaticBatch, verifyCustomerCandidate, type CustomerVerification } from '../builds/publication';
import { measurePublicationStep, withPublicationCoordinatorTiming } from './coordinator-timing';
import { SITE_PREVIEW_TARGET, previewTargetId, publicationAddressLabel, pruneReplacedSitePreviews } from './site-preview';
import { freezeShareMediaFallback } from './share-media-plan';
import { checkPublicationEmbeds } from './embed-checks';
import { compressionPermissionWarning, pagesDevCompression, observePublicationCompression, prepareTransportCompression, publicationCompressionTargets, recheckTransportCompression, switchedHostCompression, withCompressionObservation, type TransportCompressionReport } from './transport-compression';

interface GitPublication extends CustomerVerification, PublicationFormProtection {
  bulk_redirects?: BulkPlanReference;
  bulk_activated?: boolean;
  candidate_prepared_at?: string; candidate_verified_id?: string | null; deployment_receipt?: any;
  /** A completed deployment that passed the identity and static-only checks, before candidate verification. Valid only while its id equals deployment_id. */
  deployment_checked?: { id: string; url: string; project_name: string; environment: string; uses_functions: false; latest_stage: any; deployment_trigger: any; aliases: string[]; short_id?: string } | null;
  project_prepared?: boolean; website_preparation?: import('./domain-provider').DomainPreparation | null; media_preparation?: import('./domain-provider').DomainPreparation | null; public_media_prepared?: boolean; traffic_applied?: boolean;
  /** Set only after this publication's media hosts were provisioned and served its exact files. The older boolean alone is never proof. */
  public_media_receipt?: { scope: string; verified_at: string; checked: number; reused?: number; duration_ms?: number } | null;
  build_provider?: BuildProvider; build_engine_revision?: string; build_task_key?: string | null; static_checks_key?: string | null;
  hosting_group_id?: string; hosting_group_revision?: string;
  owner: string; repo: string; project: string; account_id: string; branch: string;
  publication_id: string; snapshot_chunks: number; snapshot_digest: string; snapshot_format?: 1 | 2; snapshot_fields?: SnapshotReference['snapshot_fields']; snapshot_pruned_at?: string; content_cutoff: string;
  destination?: { hosts: import('./domain-config').PublicationHosts; dns_mode: 'automatic' | 'external' };
  source_publication_id?: string;
  domain_revision: string; website_host: string; commit?: string | null; deployment_id?: string | null;
  /** When deployment_id was first saved: Cloudflare may not find a deployment it created moments ago. Absent on older jobs. */
  deployment_recorded_at?: string | null;
  /**
   * When this publication created its repository: GitHub may not show a repository it created moments ago yet,
   * notably while it joins an installation's selected repositories. Absent when the repository already existed.
   */
  repository_created_at?: string | null;
  release_branch?: 'main' | null; snapshot_job_id?: string; cache_purged_deployment?: string; cache_purged_hosts?: string[];
  /** The previous publication's file list, kept so list_published_files can mark what changed. */
  previous_static_checks_key?: string | null;
  /** Hosts frozen with this publication that must answer 301 to website_host before it is live. */
  redirect_hosts?: string[]; redirect_preparations?: RedirectPreparation[] | null;
  /** App version per installation frozen into this publication; `GET /extensions/self` reports it as `published_version`. */
  extension_versions?: Record<string, string>;
}
function projectCreationMessage(error: ProviderError, publication?: GitPublication) {
  const detail = `Cloudflare could not create the Pages project${publication ? ` in hosting account ${publication.account_id}` : ''}: HTTP ${error.status}${error.codes.length ? ` (code ${error.codes.join(', ')})` : ''}.`;
  const connection = publication?.hosting_group_id && publication.hosting_group_id !== 'default'
    ? 'Publishing → Hosting Groups' : 'Publishing → Cloudflare account';
  if (error.codes.includes(8000011)) return `${detail} Cloudflare's Git installation is missing for this hosting account. In Cloudflare, select the hosting account → Workers & Pages → Create application → Pages → Connect to Git → + Add account. Connect ${publication?.owner ?? 'the connected GitHub account'} with access to all generated repositories, then retry publishing. Keep existing Git installations connected.`;
  if (error.status === 401 || error.status === 403) return `${detail} Open ${connection} and renew authorization for the selected hosting account. API tokens need Account Read and Pages Edit permissions for that account.`;
  if (error.status === 429) return `${detail} Cloudflare's rate limit was reached. Wait briefly and retry publishing.`;
  if (error.status >= 500) return `${detail} Cloudflare is temporarily unable to create the project. Retry publishing after the service recovers.`;
  if (error.status === 400 || error.status === 409) return `${detail} Check this account's GitHub connection and Pages project limits. In Cloudflare, select the hosting account → Workers & Pages → Create application → Pages → Connect to Git → + Add account. Authorize Cloudflare's GitHub App for ${publication?.owner ?? 'the connected GitHub account'} and its generated repositories, then retry. Include the Cloudflare code above when contacting support.`;
  return `${detail} Check the selected account in ${connection} and the Cloudflare project settings, then retry publishing.`;
}

/** Every frozen redirect host must answer 301 to the website host before the publication is live. Returns the host still failing. */
async function pendingRedirect(jobPath: string, publication: GitPublication, preparations: RedirectPreparation[] = publication.redirect_preparations ?? []): Promise<string | null> {
  if (!publication.redirect_hosts?.length) return null;
  const checks = [];
  for (const host of publication.redirect_hosts) checks.push({ host, ...await verifyRedirectHost(host, publication.website_host, publication.publication_id.slice(0, 16)), checked_at: new Date().toISOString() });
  const failing = checks.find(check => !check.ok);
  const preparation = preparations.find(item => item.hostname === failing?.host);
  await getStore().updateDoc(jobPath, { redirect_checks: checks, ...(failing ? {
    phase: `waiting for ${failing.host} to redirect to ${publication.website_host}`,
    verification_message: `https://${failing.host} must answer 301 to https://${publication.website_host} with the same path and query; it answered ${failing.status ?? 'no response'}${failing.location ? ` (Location: ${failing.location})` : ''}. ${preparation?.blocker?.message ?? 'Apply the redirect record and rule shown in Publishing → domains.'} Public verification will retry automatically.`,
  } : {}) });
  return failing?.host ?? null;
}

/**
 * After an approved domain switch, every host is asked for several addresses over https and http (host-probes.ts):
 * the website host must answer from this platform and every redirect host must answer 301 to it. Another server
 * that still answers one of them keeps the switch from going live; at the deadline the whole switch is restored.
 * Returns the first host that provably fails, or null.
 */
async function pendingHostProbes(jobPath: string, publication: GitPublication): Promise<string | null> {
  const check = publication.publication_id.slice(0, 16), checked_at = new Date().toISOString();
  const results = await Promise.all([
    probeWebsiteHost(publication.website_host, check).then(failures => ({ host: publication.website_host, role: 'website' as const, failures })),
    ...(publication.redirect_hosts ?? []).map(host => probeRedirectHost(host, publication.website_host, check).then(failures => ({ host, role: 'redirect' as const, failures }))),
  ]);
  const failing = results.find(result => conclusiveFailures(result.failures).length);
  const host_probes = { checked_at, failing: failing?.host ?? null, hosts: results.map(result => ({ host: result.host, role: result.role, ok: !conclusiveFailures(result.failures).length, failures: result.failures })) };
  await getStore().updateDoc(jobPath, { host_probes, ...(failing ? {
    phase: `waiting for ${failing.host} to answer from Typeroll on every address`,
    verification_message: `${failing.role === 'website' ? `Every address on ${failing.host} must be answered by this site` : `Every address on ${failing.host} must answer 301 to the same address on https://${publication.website_host}`}, but ${describeProbeFailures(conclusiveFailures(failing.failures))}. Another server probably still answers ${failing.host}. Public verification will retry automatically.`,
  } : {}) });
  return failing?.host ?? null;
}

interface Target { job_id: string | null; lease_id: string | null; lease_until: number; last_publication?: GitPublication; preview_version_id?: string }
export type GitJob = DeployJob & { host_probes?: { checked_at: string; failing: string | null; hosts: Array<{ host: string; role: 'website' | 'redirect'; ok: boolean; failures: HostProbeFailure[] }> }; redirect_checks?: Array<{ host: string } & Awaited<ReturnType<typeof verifyRedirectHost>>>; bulk_rollback_required?: boolean; bulk_rollback_error?: string; media_delivery?: (import('./media-domain').MediaDeliveryPending & { checked_at: string }) | null; pages_domain?: PagesDomainObservation | null; cache_recovery?: CacheRecovery; failure?: { code: string; stage?: string; message?: string; next_step?: string; retry_after_fix?: boolean; details?: Record<string, unknown> } | null;
  /** The website record Bulk Redirects act on, as the freeze-time preflight found it, and its check after the switch. */
  bulk_redirect_record?: import('./bulk-redirects').BulkRedirectRecordState & { count: number; dns_mode: 'automatic' | 'external'; verified_at?: string; issue?: Awaited<ReturnType<typeof import('./bulk-redirects').bulkRedirectCutoverIssue>> }; verification_retry?: { request_id: string; requested_at: string; failure: any; candidate?: boolean; candidate_requeued?: boolean }; coordinator_retries?: number; observation_started_at?: string; git_publication?: GitPublication; publication_intent?: 'domain_prepare'; domain_revision?: string; engine_update?: EngineUpdateRecord; source_publication?: GitPublication; clear_authored_noindex?: boolean; transport_compression?: TransportCompressionReport;
  /** When maintenance after go-live first found a previous address unprotected. */
  previous_hosts_waiting_since?: string };
// These spans measure scheduling RPCs, never time sleeping for a remote build.
const waitForBuild = (...args: Parameters<typeof continueAfterBuild>) =>
  measurePublicationStep('build_wait', () => continueAfterBuild(...args));
const waitForPublicationCondition = (...args: Parameters<typeof continueAfterCondition>) =>
  measurePublicationStep('condition_wait', () => continueAfterCondition(...args));

/** The job's phase while the public media check runs before a deployment. */
export const mediaCheckPhase = (done: number, total: number) => `checking published media (${done} of ${total})`;

/** How long after its id was saved a deployment Cloudflare does not find yet is waited for (read-after-write lag). */
export const DEPLOYMENT_READ_GRACE_MS = 5 * 60_000;

/**
 * The recorded deployment, or null while Cloudflare may still be catching up with its creation: right after
 * finalization, a read of the new id can answer 404 (code 8000009). Never finalize again in its place, which could
 * create a second deployment. After the grace period, or for a job that did not record when it saved the id, a
 * missing deployment is an error that says so.
 */
async function readRecordedDeployment(cloudflare: ProviderClient, projectRoot: string, publication: Pick<GitPublication, 'deployment_id' | 'deployment_recorded_at'>): Promise<any | null> {
  const deployment = await cloudflare(`${projectRoot}/deployments/${encodeURIComponent(publication.deployment_id!)}`, { missing: true });
  if (deployment) return deployment;
  const recorded = publication.deployment_recorded_at ? Date.parse(publication.deployment_recorded_at) : Number.NaN;
  if (Number.isFinite(recorded) && Date.now() - recorded < DEPLOYMENT_READ_GRACE_MS) return null;
  throw new ConnectionError('Cloudflare cannot find the deployment created for this publication. Publish again.', 502, 'deployment_not_found');
}

/** One bounded queue attempt. Build waiting is durable queue backoff, never a sleeping Astro process. */
export async function executeCustomerPublication(args: EnqueueArgs): Promise<DeployRunOutcome> {
  return withPublicationCoordinatorTiming(args.jobId, () => executePublicationAttempt(args));
}

async function executePublicationAttempt(args: EnqueueArgs): Promise<DeployRunOutcome> {
  const attemptStarted = performance.now();
  const store = getStore();
  const jobPath = paths.deploy(args.orgId, args.siteId, args.jobId);
  const job = await measurePublicationStep('load_job', () => store.getDoc<GitJob>(jobPath));
  if (!job || ['succeeded', 'failed'].includes(job.status)) return 'ran';
  if (job.phase === 'awaiting domain cutover approval') {
    const domains = await getSiteDomains(args.orgId, args.siteId);
    if (domains.cutover_approved_revision !== domains.revision || domains.candidate?.id !== job.git_publication?.publication_id || job.git_publication?.domain_revision !== domainPublicationRevision(domains)) return 'ran';
  }
  const targetId = args.dryRun ? args.versionId : previewTargetId(args.versionId, job.git_publication);
  const sharedPreview = targetId === SITE_PREVIEW_TARGET;
  const targetPath = `${paths.site(args.orgId, args.siteId)}/publishing_targets/${targetId}`;
  const lease = randomUUID();
  await store.createDocIfMissing(targetPath, { job_id: null, lease_id: null, lease_until: 0 });
  const previousOwner = await store.getDoc<Target>(targetPath);
  if (previousOwner?.job_id && previousOwner.job_id !== args.jobId && previousOwner.lease_until < Date.now()) {
    let ownerJob = await store.getDoc<DeployJob>(paths.deploy(args.orgId, args.siteId, previousOwner.job_id));
    if (ownerJob) ownerJob = await refreshBuildFailure(args.orgId, args.siteId, ownerJob);
    if (!ownerJob || ['succeeded', 'failed'].includes(ownerJob.status) || ownerJob.phase === 'awaiting domain cutover approval') await store.compareAndUpdateDoc<Target>(targetPath,
      target => target.job_id === previousOwner.job_id && target.lease_until < Date.now(), { job_id: null });
  }
  const acquired = await measurePublicationStep('acquire_target', () => store.compareAndUpdateDoc<Target>(targetPath,
    target => (!target.job_id || target.job_id === args.jobId) && target.lease_until < Date.now(),
    { job_id: args.jobId, lease_id: lease, lease_until: Date.now() + 60_000 }));
  if (!acquired) {
    const owner = await store.getDoc<Target>(targetPath);
    if (owner?.job_id && owner.job_id !== args.jobId) await store.updateDoc(jobPath, { waiting_for_job_id: owner.job_id, phase: 'waiting for the previous publication' });
    return 'deferred';
  }
  // A hosting migration sets its marker before it re-checks this lease, and this
  // attempt re-checks the marker after taking the lease: one of them always sees
  // the other. Queued jobs, approved cutovers (dispatched without the enqueue
  // check) and retries all stop here while the migration holds publishing.
  if (!args.dryRun && holdsPublishing((await store.getDoc<Site>(paths.site(args.orgId, args.siteId)))?.hosting_migration)) {
    await store.compareAndUpdateDoc<Target>(targetPath, target => target.lease_id === lease, { job_id: null, lease_id: null, lease_until: 0 });
    await store.updateDoc(jobPath, { status: 'failed', phase: 'held by hosting migration', finished_at: new Date().toISOString(),
      error: 'This site is moving to another hosting account, so publishing waits until the migration is live or ended (guide_site_hosting_migration). Publish again afterwards.' });
    return 'ran';
  }
  if (job.waiting_for_job_id) await store.updateDoc(jobPath, { waiting_for_job_id: null });
  let leaseLost = false;
  let renewal: Promise<void> = Promise.resolve();
  const assertLease = () => {
    renewal = renewal.then(async () => {
      if (leaseLost || !await store.compareAndUpdateDoc<Target>(targetPath, target => target.lease_id === lease && target.lease_until > Date.now(), { lease_until: Date.now() + 60_000 })) {
        leaseLost = true;
        throw new ConnectionError('Publication ownership changed; continuing from the saved checkpoint.', 409, 'publication_lease_lost');
      }
    });
    return renewal;
  };
  // Keep ownership during an active provider request. Waiting builds release
  // ownership and the HTTP request; this timer never waits for a remote build.
  const heartbeat = setInterval(() => { void assertLease().catch(() => { leaseLost = true; }); }, 20_000);
  heartbeat.unref?.();
  const checkpoint = (phase: string, completedPhase = phase, outcome: DeployRunOutcome = 'continue'): Promise<DeployRunOutcome> => measurePublicationStep('checkpoint_save', async () => {
    await assertLease();
    const elapsed = Math.round(performance.now() - attemptStarted);
    await store.updateDoc(jobPath, { phase, coordinator_retries: 0, coordinator: { phase: completedPhase, duration_ms: elapsed, updated_at: new Date().toISOString() } });
    console.info(JSON.stringify({ event: 'publication_checkpoint', job_id: args.jobId, phase: completedPhase, duration_ms: elapsed }));
    if (outcome === 'continue') await measurePublicationStep('continuation_schedule', () => schedulePublication(jobPath, 'checkpoint'));
    return outcome;
  });
  let terminal = false;
  let parkedCandidate = false;
  let preparingDomain = job.publication_intent === 'domain_prepare';
  /** Whether finishing this publication makes its website host newly live. */
  let liveHostBefore: string | null | undefined;
  const becomesLive = (publication: GitPublication) => args.versionId === 'main' && !publication.website_host.endsWith('.pages.dev') &&
    (preparingDomain || liveHostBefore !== publication.website_host);
  /**
   * Whether the website host answers its home page with HTTP 200 and this publication's X-Typeroll-Publication:
   * only Cloudflare Pages serving this project can answer so. One HEAD request (probePublication).
   */
  const servesPublication = (publication: GitPublication) => probePublication(`https://${publication.website_host}`, '/', publication.publication_id);
  /**
   * CH-07: read the website host's Pages custom domain before marking it live.
   * Null when it is active or the read is inconclusive (the public probe still
   * decides). A pending or deactivated domain gets Cloudflare's validation
   * retry once the host points at the project (rate-limited); `blocked` stops
   * the publication, which rolls back an armed traffic switch. While the API
   * still reports the domain not active, one probe of the host decides: a host
   * that serves this publication is served by Pages, so a switch is never
   * rolled back for the API status (it can lag minutes behind). That proof is
   * kept as `served_at`.
   *
   * The proof says that Pages serves the host, not that a browser can connect:
   * the probe is sent from Cloudflare's own network, where a request to a
   * proxied host does not depend on the host's edge certificate, and a new
   * custom domain is `pending` exactly while that certificate is issued. A
   * served host therefore waits for Cloudflare to report the domain active
   * for at most PAGES_ACTIVATION_WAIT_MS (`activating`), and is marked live
   * after that with a message that says the address was not confirmed.
   */
  const pagesDomainGate = async (publication: GitPublication, provider: Awaited<ReturnType<typeof cloudflareClient>>, zone?: { provider: any; zoneId: string } | null): Promise<PagesGateIssue | null> => {
    const previous = (await store.getDoc<GitJob>(jobPath))?.pages_domain;
    const host = publication.website_host;
    const observation = await observePagesDomain(provider, { accountId: publication.account_id, project: publication.project, host,
      lastRetryAt: previous?.host === host ? previous.retried_at : null,
      dnsPointsAtProject: async () => {
        if (zone) return hostPointsAtProject({ host, project: publication.project, branch: publication.branch, deployment: publication.deployment_receipt, zone });
        const dnsMode = publication.destination?.dns_mode ?? 'automatic';
        if (dnsMode === 'external') return hostPointsAtProject({ host, project: publication.project, branch: publication.branch, deployment: publication.deployment_receipt });
        const access = await hostingDns(args.orgId, publication.hosting_group_id ?? 'default', host);
        const found = await findZone(access.provider, access.accountId, host);
        return found ? hostPointsAtProject({ host, project: publication.project, branch: publication.branch, deployment: publication.deployment_receipt, zone: { provider: access.provider, zoneId: found.id } }) : null;
      } });
    if (!observation.status) return null;
    const issue = pagesDomainIssue(observation, publication.project);
    const servedAt = !issue || issue.status === 'blocked' || issue.status === 'missing' ? null
      : previous?.host === host && previous.served_at ? previous.served_at : await servesPublication(publication) ? new Date().toISOString() : null;
    await store.updateDoc(jobPath, { pages_domain: servedAt ? { ...observation, served_at: servedAt } : observation });
    if (issue && observation.retry === 'requested') console.info(JSON.stringify({ event: 'pages_domain_validation_retried', site_id: args.siteId, job_id: args.jobId, host, status: observation.status }));
    if (issue?.status === 'blocked' || issue?.status === 'missing') throw new ConnectionError(`${issue.message} The website host was not marked live.`, 409, 'pages_domain_not_active', { pages_domain: observation });
    if (servedAt && !previous?.served_at) console.info(JSON.stringify({ event: 'pages_domain_served_before_active', site_id: args.siteId, job_id: args.jobId, host, status: observation.status }));
    if (!servedAt || !issue) return issue;
    if (Date.now() - Date.parse(servedAt) < PAGES_ACTIVATION_WAIT_MS) return { ...issue, activating: true, message: addressActivatingMessage(host, issue.status) };
    console.info(JSON.stringify({ event: 'pages_domain_live_before_active', site_id: args.siteId, job_id: args.jobId, host, status: observation.status }));
    return null;
  };
  /**
   * Read the verified Configuration Rule once more right before this publication's deployment goes live. A changed
   * rule is recorded as `degraded` on the job and never stops the publication: its headers were frozen already.
   */
  const recheckCompression = async (groupId: string) => {
    if (job.transport_compression?.state !== 'enabled') return;
    const degraded = await measurePublicationStep('compression_prepare', () => recheckTransportCompression({ orgId: args.orgId, groupId, report: job.transport_compression }));
    if (!degraded) return;
    await assertLease();
    await store.updateDoc(jobPath, { transport_compression: degraded });
  };
  const releaseBuildAccess = async () => {
    for (const environment of ['production', 'preview']) await store.compareAndUpdateDoc<any>(`${paths.site(args.orgId, args.siteId)}/publishing_build_slots/${environment}`, value => value.job_id === args.jobId, { job_id: null });
  };
  /**
   * After this job's Pages build has finished, remove the media grant it set
   * on the project. Only the job holding an environment's build slot set that
   * grant, and no other job can set a new one before the slot is released, so
   * call this before releaseBuildAccess. A failed removal does not stop the
   * publication; the grant expires on its own.
   */
  const clearBuildMediaAccess = async (provider: Awaited<ReturnType<typeof cloudflareClient>>, projectRoot: string) => {
    for (const environment of ['production', 'preview'] as const) {
      const slot = await store.getDoc<{ job_id: string | null }>(`${paths.site(args.orgId, args.siteId)}/publishing_build_slots/${environment}`);
      if (slot?.job_id !== args.jobId) continue;
      try { await clearPagesBuildMediaAccess(provider, projectRoot, environment); }
      catch (error) {
        console.warn(JSON.stringify({ event: 'pages_build_media_access_not_cleared', site_id: args.siteId, job_id: args.jobId, environment,
          ...(error instanceof ProviderError ? { status: error.status, codes: error.codes } : {}) }));
      }
    }
  };
  /**
   * Record the outcome of a media delivery check. Ready returns the publication
   * with its receipt; otherwise the job names what remains, and the caller waits
   * (continueMediaCheck). A check that stopped at its per-run budget is still
   * checking: the job shows how far it is, not a failure to retry.
   */
  const recordMediaDelivery = async (publication: GitPublication, result: MediaDeliveryResult, phase?: string): Promise<GitPublication | null> => {
    const current = await store.getDoc<GitJob>(jobPath);
    if (!result.ready) {
      const { pending } = result, checking = pending.issue === 'checking';
      await store.updateDoc(jobPath, { phase: pending.progress ? mediaCheckPhase(pending.progress.done, pending.progress.total) : 'distributing media',
        media_delivery: { ...pending, checked_at: new Date().toISOString() },
        verification_message: checking ? null : `${pending.message} Public verification will retry automatically.` });
      console.info(JSON.stringify({ event: 'publication_media_pending', site_id: args.siteId, job_id: args.jobId, host: pending.host, issue: pending.issue, http_status: pending.http_status ?? null,
        error: pending.error ?? null, ...(pending.progress ? { done: pending.progress.done, total: pending.progress.total } : {}), checked: result.checked }));
      return null;
    }
    const next = { ...publication, public_media_prepared: true, public_media_receipt: { scope: result.scope, verified_at: new Date().toISOString(), checked: result.checked, ...(result.reused !== undefined ? { reused: result.reused } : {}),
      ...(result.duration_ms !== undefined ? { duration_ms: result.duration_ms } : {}) } };
    await assertLease();
    await store.updateDoc(jobPath, { git_publication: next, ...(phase ? { phase } : {}), ...(current?.media_delivery ? { media_delivery: null, verification_message: null } : {}) });
    return next;
  };
  /**
   * After an unfinished media check: one that stopped at its per-run budget
   * saved its progress, so it continues at once as progress. Any other
   * pending issue waits on the bounded backoff.
   */
  const continueMediaCheck = async (result: MediaDeliveryResult) => {
    const reason = (await store.getDoc<GitJob>(jobPath))?.phase ?? 'provider';
    return !result.ready && result.pending.issue === 'checking'
      ? measurePublicationStep('continuation_schedule', () => schedulePublication(jobPath, reason))
      : waitForPublicationCondition(jobPath, reason);
  };
  /**
   * The job names how far the public media check is while it runs. A lost
   * lease stops the check: the attempt that holds the lease does it again.
   */
  const mediaCheckProgress = async ({ done, total }: { done: number; total: number }) => {
    await assertLease();
    await store.updateDoc(jobPath, { phase: mediaCheckPhase(done, total) });
  };
  const finishPublication = async (publication: GitPublication, domains: DomainConfiguration, frozen: any): Promise<DeployRunOutcome> => {
    const serving = await measurePublicationStep('finish_serving', () => observePublicationServing(jobPath, publication, true));
    if (serving && serving.state !== 'verified') return waitForPublicationCondition(jobPath, 'waiting for the verified publication on the website address');
    let previousHosts: import('./previous-hosts').PreviousHost[] = [];
    // A normal publication also finishes legacy retirement. It may add an exact
    // redirect on an existing Pages host, never move DNS or change another rule.
    const maintainPrevious = !!frozen.previous_website_hosts?.length && args.versionId === 'main' && !preparingDomain && !job.verification_retry &&
      domains.dns_mode === 'automatic' && domains.active?.website_host === publication.website_host;
    // After a hosting migration the old project keeps serving previous addresses until its cleanup.
    const retained = args.versionId === 'main' && frozen.previous_website_hosts?.length ? await retainedSourceProjects(args.orgId, args.siteId) : [];
    const previousPreparations = maintainPrevious ? await preparePreviousHosts(args.orgId, publication.hosting_group_id ?? 'default',
      (frozen.previous_website_hosts ?? []).filter((host: string) => !publication.redirect_hosts?.includes(host) && host !== domains.desired.media_host),
      publication.website_host, await cloudflareClient(args.orgId, fetch, undefined, publication.hosting_group_id ?? 'default'), publication.account_id, publication.project,
      await previousHostHolders(args.orgId, retained))
      : domains.approved_previous_host_preparations ?? [];
    // A publication at an address that was already live is maintenance: the website serves it. After a bounded
    // wait for caches, a still unprotected previous address is recorded instead of holding the publication open.
    const afterGoLive = args.versionId === 'main' && !preparingDomain && domains.active?.website_host === publication.website_host;
    const tolerateUnprotected = afterGoLive && !!job.previous_hosts_waiting_since && Date.now() - Date.parse(job.previous_hosts_waiting_since) >= PREVIOUS_HOST_MAINTENANCE_WAIT_MS;
    try { previousHosts = args.versionId === 'main' ? await retirePreviousHosts(args.orgId, args.siteId,
      publication.hosting_group_id ?? 'default', publication.publication_id, frozen.previous_website_hosts ?? [], publication.website_host,
      previousPreparations, maintainPrevious || preparingDomain && !job.verification_retry && domains.candidate?.id === publication.publication_id && domains.cutover_approved_revision === domains.revision && domains.dns_mode === 'automatic', undefined,
      maintainPrevious ? jobPath : undefined, { retained, tolerateUnprotected }) : []; }
    catch (error) {
      if (!(error instanceof ConnectionError) || error.code !== 'previous_host_unprotected') throw error;
      await store.updateDoc(jobPath, { phase: PREVIOUS_HOSTS_PHASE, verification_message: error.message,
        ...(afterGoLive && !job.previous_hosts_waiting_since ? { previous_hosts_waiting_since: new Date().toISOString() } : {}) });
      return await waitForPublicationCondition(jobPath, PREVIOUS_HOSTS_PHASE);
    }
    const unprotectedPrevious = previousHosts.filter(item => item.status === 'pending');
    // The www counterpart of the live website host redirects to it by default: one check per
    // publication, and with automatic DNS only the zone's redirect rule is written. Never fails the job.
    const liveWebsiteHost = args.versionId === 'main' && !job.verification_retry && (preparingDomain
      ? domains.candidate?.id === publication.publication_id && domains.cutover_approved_revision === domains.revision
      : domains.active?.website_host === publication.website_host);
    const implicitRedirects = liveWebsiteHost ? await maintainImplicitRedirects({ org: args.orgId, site: args.siteId, group: publication.hosting_group_id ?? 'default',
      publicationId: publication.publication_id, target: publication.website_host, dnsMode: domains.dns_mode, project: publication.project, config: domains,
      hosts: { ...domains.desired, website_host: publication.website_host }, jobPath,
      exclude: [...new Set([...(frozen.previous_website_hosts ?? []), ...previousHosts.map(item => item.host)])] }) : null;
    await measurePublicationStep('finish_origin', () => recordPublishingOrigin(args.orgId, args.siteId, `https://${publication.website_host}`));
    const finished = new Date().toISOString();
    const stillOwned = await measurePublicationStep('finish_status', () => store.compareAndUpdateDoc<Target>(targetPath, target => target.lease_id === lease && target.lease_until > Date.now(), { lease_until: Date.now() + 60_000 }));
    if (!stillOwned) return 'deferred';
    const versionPath = paths.version(args.orgId, args.siteId, args.versionId);
    const deployed = { last_deployed_at: finished, last_deployed_content_at: publication.content_cutoff, deploy_url: `https://${publication.website_host}`, ...liveFormProtection(publication) };
    if (!sharedPreview) await measurePublicationStep('finish_status', () => store.updateDoc(versionPath, deployed));
    if (args.versionId === 'main') {
      const currentDomains = await getSiteDomains(args.orgId, args.siteId);
      const active = { ...domains.desired, website_host: publication.website_host };
      const matchesDesired = samePublicationHosts(currentDomains.desired, active) && sameRedirectHosts(currentDomains.desired, active);
      const outdated = !preparingDomain && currentDomains.candidate && currentDomains.candidate.source_publication_id !== publication.publication_id;
      const becameLive = preparingDomain || matchesDesired;
      // A publication that goes live at the current address replaces an older domain change's candidate: nothing can
      // approve, refresh or restore that one any more, so it is cleared here instead of staying on the live Site.
      const superseded = becameLive && !preparingDomain ? await supersededPreparationFields(args.orgId, args.siteId, currentDomains, publication.publication_id) : null;
      const savedDomains = await store.compareAndUpdateDoc<DomainConfiguration>(siteDomainConfigPath(args.orgId, args.siteId), current => current.revision === currentDomains.revision,
        { ...superseded, active, previous_hosts: previousHosts, ...(implicitRedirects ? { implicit_redirects: implicitRedirects } : {}), active_dns_mode: domains.dns_mode, published: { hosts: active, dns_mode: domains.dns_mode, publication_id: publication.publication_id, job_id: args.jobId },
          ...(becameLive ? {state: 'live'} : outdated ? {state:'outdated', cutover_approved_revision:null} : {}),
          media_aliases: [...currentDomains.media_aliases, ...(currentDomains.active && !currentDomains.media_aliases.some(alias => samePublicationHosts(alias, currentDomains.active!)) ? [currentDomains.active] : [])],
          // A retired address that is the website host again is a previous address again once it moves on.
          ...(currentDomains.retired_previous_hosts?.length ? { retired_previous_hosts: currentDomains.retired_previous_hosts.filter(item => ![publication.website_host, currentDomains.active?.website_host].includes(item.host)) } : {}) });
      if ((outdated || superseded) && currentDomains.candidate?.job_id) await store.compareAndUpdateDoc<any>(paths.deploy(args.orgId, args.siteId, currentDomains.candidate.job_id),
        value => value.status === 'running', {status:'failed',phase:'superseded',finished_at:finished,error: superseded ? SUPERSEDED_ON_LIVE_SITE : 'Newer content was published at the current address. Prepare for domain switch again before changing traffic.'});
      if (savedDomains && superseded) logStalePreparationCleared(args.orgId, args.siteId, currentDomains.candidate?.id ?? null, 'publication', publication.publication_id);
      await store.updateDoc(paths.site(args.orgId, args.siteId), { domain: publication.website_host, domain_status: 'live', domain_verified_at: finished });
      // Verified once is not served for good: another provider can still take the host back
      // (CH-06). Follow-up checks are durable, read-only and never change DNS.
      if (savedDomains && becameLive && (preparingDomain || currentDomains.active?.website_host !== publication.website_host || servingAlarm(currentDomains.serving_check))) {
        await scheduleServingChecks(args.orgId, args.siteId, { publication_id: publication.publication_id, website_host: publication.website_host, job_id: args.jobId });
      }
    }
    await measurePublicationStep('finish_media_ledger', () => recordPublishedMedia(args.orgId, args.siteId, frozen.media_manifest?.entries ?? [], { main: args.versionId === 'main' }));
    if (sharedPreview) {
      // The shared lease and both version links live in the same site shard.
      // Updating them together makes a resumed job safe after a crash.
      await assertLease();
      const [target, version] = await Promise.all([store.getDoc<Target>(targetPath), store.getDoc<SiteVersion>(versionPath)]);
      if (!target || target.lease_id !== lease) return 'deferred';
      if (!version) throw new ConnectionError('The version was removed before the static preview finished.', 409, 'preview_version_removed');
      const effects = [{ path: versionPath, expected: version, data: deployed as Record<string, unknown> }];
      if (target.preview_version_id && target.preview_version_id !== args.versionId) {
        const previousPath = paths.version(args.orgId, args.siteId, target.preview_version_id);
        const previous = await store.getDoc<SiteVersion>(previousPath);
        if (previous && previous.deploy_url === `https://${target.last_publication?.website_host}`) {
          effects.push({ path: previousPath, expected: previous, data: { deploy_url: null, last_deployed_at: null, last_deployed_content_at: null } });
        }
      }
      const updated = await measurePublicationStep('finish_status', () => store.compareAndReplaceDoc(targetPath, target,
        { ...target, last_publication: publication, preview_version_id: args.versionId }, effects));
      if (!updated) return checkpoint('saving the verified static preview');
    } else {
      await measurePublicationStep('finish_status', () => store.compareAndUpdateDoc<Target>(targetPath, target => target.lease_id === lease, { last_publication: publication }));
    }
    await assertLease();
    await measurePublicationStep('finish_status', () => completeDomainCutover(args.orgId, args.siteId, publication.publication_id));
    const media = await measurePublicationStep('finish_media_check', () => afterPublicationMediaCheck(publication.website_host, args.versionId === 'main' ? publication.destination?.hosts : undefined));
    // A host marked live on its own answer, while Cloudflare had not reported its custom domain active (pagesDomainGate).
    const observedDomain = (await store.getDoc<GitJob>(jobPath))?.pages_domain;
    const unconfirmed = observedDomain?.host === publication.website_host && observedDomain.served_at && observedDomain.status && observedDomain.status !== 'active' ? observedDomain.status : null;
    const finishedNote: { phase?: string; verification_message?: string } = media.failing ? { phase: MEDIA_NOT_SERVED_PHASE, verification_message: media.message }
      : unprotectedPrevious.length ? { phase: PREVIOUS_HOST_UNPROTECTED_PHASE, verification_message: unprotectedPreviousMessage(unprotectedPrevious) }
        : unconfirmed ? { verification_message: addressUnconfirmedMessage(publication.website_host, unconfirmed) } : {};
    await measurePublicationStep('finish_status', () => store.updateDoc(jobPath, { status: 'succeeded', phase: 'live', deploy_url: `https://${publication.website_host}`, verification_message: null, static_probe: null, finished_at: finished,
      ...media.fields, ...finishedNote }));
    terminal = true;
    if (sharedPreview && !job.verification_retry && publication.deployment_id) {
      try {
        const provider = await cloudflareClient(args.orgId, fetch, undefined, publication.hosting_group_id ?? 'default');
        const projectRoot = `/accounts/${publication.account_id}/pages/projects/${publication.project}`;
        await measurePublicationStep('preview_cleanup', () =>
          pruneReplacedSitePreviews(provider, projectRoot, publication.project, publication.deployment_id!, assertLease));
      } catch (error) {
        console.warn(JSON.stringify({ event: 'superseded_preview_cleanup_failed', site_id: args.siteId, job_id: args.jobId,
          ...(error instanceof ProviderError ? { status: error.status, codes: error.codes } : {}) }));
      }
    }
    // Previews whose branch was deleted earlier, or left behind by an older Core, go in the background.
    try {
      const { hasRemovablePreviews, schedulePreviewRemoval } = await import('./preview-removal');
      if (await hasRemovablePreviews(args.orgId, args.siteId)) await schedulePreviewRemoval(args.orgId, args.siteId);
    } catch (error) {
      console.warn(JSON.stringify({ event: 'preview_removal_not_scheduled', site_id: args.siteId, job_id: args.jobId, message: error instanceof Error ? error.message : String(error) }));
    }
    await measurePublicationStep('finish_live_lists', () => refreshLiveListsAfterPublication(args.orgId, args.siteId, args.versionId));
    return 'ran';
  };
  try {
    await store.updateDoc(jobPath, { coordinator_observed_at: new Date().toISOString() });
    if (job.bulk_rollback_required && job.git_publication) {
      const pub = job.git_publication;
      const ready = await rollbackBulkRedirects({ org: args.orgId, account: pub.account_id, site: args.siteId, version: sharedPreview ? SITE_PREVIEW_TARGET : args.versionId,
        host: pub.website_host, publication: pub.publication_id, job: jobPath }, await cloudflareClient(args.orgId, fetch, undefined, pub.hosting_group_id ?? 'default'));
      if (!ready) return await waitForPublicationCondition(jobPath, 'restoring static redirect overflow');
      await store.updateDoc(jobPath, { status: 'failed', phase: 'previous traffic restored', error: job.bulk_rollback_error ?? 'The traffic switch was rolled back.', bulk_rollback_required: false, finished_at: new Date().toISOString() });
      terminal = true; return 'ran';
    }

    const currentDomains = await getSiteDomains(args.orgId, args.siteId);
    if (args.versionId === 'main' && currentDomains.state === 'distributing' && currentDomains.candidate?.job_id && currentDomains.candidate.job_id !== args.jobId) {
      await store.updateDoc(jobPath, { waiting_for_job_id: currentDomains.candidate.job_id, phase: 'waiting for the domain traffic switch' });
      parkedCandidate = true;
      return 'deferred';
    }
    if (currentDomains.rollback_requested && currentDomains.candidate && currentDomains.candidate.id === job.git_publication?.publication_id) {
      const rollback = await rollbackDomainCutover(args.orgId, args.siteId, currentDomains.candidate.id);
      if (rollback?.state === 'rolled_back' && job.git_publication?.bulk_redirects) {
        await store.updateDoc(jobPath, { bulk_rollback_required: true, bulk_rollback_error: 'The traffic switch was rolled back.', phase: 'restoring static redirect overflow' });
        return await waitForPublicationCondition(jobPath, 'restoring static redirect overflow');
      }
      await store.updateDoc(jobPath, { status: 'failed', phase: rollback?.state === 'rolled_back' ? 'previous traffic restored' : 'rollback needs attention', error: rollback?.errors.join(' ') || 'The traffic switch was rolled back.', finished_at: new Date().toISOString() });
      terminal = true; return 'ran';
    }
    if (job.git_publication) {
      const cutover = await readDomainCutover(args.orgId, args.siteId, job.git_publication.publication_id);
      // A host that already serves this publication is never rolled back at the deadline, whatever Cloudflare's
      // API still reports: the verification continues. One probe decides when no earlier one proved it.
      // Unless another server still answers one of the switched hosts: then the whole switch is restored together.
      // One fresh probe decides, so an earlier failure that has since cleared never restores a working switch.
      const expired = cutover?.state === 'armed' && cutover.deadline_at <= Date.now();
      const stillFailing = expired && job.host_probes?.failing ? await pendingHostProbes(jobPath, job.git_publication) : null;
      const probes = stillFailing ? (await store.getDoc<GitJob>(jobPath))?.host_probes : null;
      const otherServer = probes?.hosts.find(item => item.host === stillFailing) ?? null;
      const served = cutover?.state === 'armed' && cutover.deadline_at <= Date.now() && !otherServer && (job.pages_domain?.host === job.git_publication.website_host && !!job.pages_domain.served_at ||
        await servesPublication(job.git_publication));
      if (served && job.pages_domain?.host === job.git_publication.website_host && !job.pages_domain.served_at) await store.updateDoc(jobPath, { pages_domain: { ...job.pages_domain, served_at: new Date().toISOString() } });
      if (cutover?.state === 'armed' && cutover.deadline_at <= Date.now() && otherServer) {
        throw new ConnectionError(`The agreed traffic validation window expired while ${otherServer.host} was still answered by another server: ${describeProbeFailures(conclusiveFailures(otherServer.failures))}. Restoring the previous DNS of every switched host. Remove ${otherServer.host} from the earlier host or correct its records, then prepare and approve the switch again.`, 409, 'host_not_served_by_platform', { host_probes: probes });
      }
      if (cutover?.state === 'armed' && cutover.deadline_at <= Date.now() && !served) {
        const pages = pagesDomainIssue(job.pages_domain);
        if (pages) throw new ConnectionError(`The agreed traffic validation window expired while the Cloudflare Pages custom domain ${pages.host} was still ${pages.status}, not active. Restoring previous DNS. ${pages.remedy} Then prepare and approve the switch again.`, 409, 'pages_domain_not_active', { pages_domain: job.pages_domain });
        throw new ConnectionError('The agreed traffic validation window expired. Restoring previous DNS.', 409, 'domain_cutover_timeout');
      }
    }
    if (job.verification_retry) await assertVerificationRetry(args.orgId, args.siteId, job, true);
    const buildTask = job.git_publication?.build_task_key
      ? await measurePublicationStep('build_status', () => store.getDoc<BuildTask>(`${buildTasksPath(args.orgId)}/${job.git_publication!.build_task_key}`)) : null;
    const verificationKey = job.git_publication?.verification_task_key;
    const verifying = verificationKey ? await measurePublicationStep('build_status', () => store.getDoc<BuildTask>(`${buildTasksPath(args.orgId)}/${verificationKey}`)) : null;
    // Build steps, including the static verification on the build engine, have their
    // own deadlines; a step waiting for a provider runner is not observation time.
    const observationStart = Math.max(Date.parse(job.observation_started_at ?? job.started_at), buildTask?.completed_at ?? 0, verifying?.completed_at ?? 0);
    const preparingBuild = [buildTask, verifying].some(task => task && ['queued', 'running'].includes(task.status) && buildDeadline(task) > Date.now());
    // Preserve the build's actual failure instead of masking it with the later
    // public-verification timeout after a long media preparation phase.
    if (buildTask && ['failed', 'cancelled'].includes(buildTask.status)) await measurePublicationStep('build_status', () => completedBuild(args.orgId, job.git_publication!.build_task_key!));
    if (!preparingBuild && Number.isFinite(observationStart) && Date.now() - observationStart > 45 * 60_000 && pagesDomainUnserved(job.pages_domain)) {
      const pages = pagesDomainUnserved(job.pages_domain)!;
      throw new ConnectionError(`Publication verification stopped after 45 minutes: the Cloudflare Pages custom domain ${pages.host} is still ${pages.status}, not active, so the website host was not marked live. ${pages.remedy}`, 409, 'pages_domain_not_active', { pages_domain: job.pages_domain });
    }
    // The switched website record never became proxied: the static redirect overflow would silently do nothing.
    const proxyIssue = job.bulk_redirect_record?.issue;
    if (!preparingBuild && Number.isFinite(observationStart) && Date.now() - observationStart > 45 * 60_000 && proxyIssue) {
      throw new ConnectionError(`Publication verification stopped after 45 minutes: ${proxyIssue.message} ${proxyIssue.next_step}`, 409, 'bulk_redirect_record_not_proxied', proxyIssue);
    }
    // A media check that stopped at its per-run budget clears the message: say how far it got instead.
    const mediaChecking = job.media_delivery?.issue === 'checking' && job.media_delivery.progress;
    if (!preparingBuild && Number.isFinite(observationStart) && Date.now() - observationStart > 45 * 60_000) throw new ConnectionError(job.verification_message ? `Publication verification stopped after 45 minutes. ${job.verification_message.replace('Public verification will retry automatically.', '').trim()} Contact support with deployment ${args.jobId}.`
      : mediaChecking ? `Publication verification stopped after 45 minutes while it checked published media (${mediaChecking.done} of ${mediaChecking.total} files). Retry the publication; contact support with deployment ${args.jobId} if it stops again.`
      : 'Publication verification did not finish within 45 minutes. Check the Cloudflare build and domain status, then retry.', 409, 'publication_observation_timeout');
    if (buildTask && ['queued', 'running'].includes(buildTask.status)) {
      if (buildTask.lease_until > Date.now()) return await waitForBuild(jobPath, args.orgId, job.git_publication!.build_task_key!);
      if (!await measurePublicationStep('build_status', () => completedBuild(args.orgId, job.git_publication!.build_task_key!))) {
        await assertLease();
        await store.updateDoc(jobPath, { phase: buildTaskPhase(buildTask, job.git_publication?.build_provider) });
        return await waitForBuild(jobPath, args.orgId, job.git_publication!.build_task_key!);
      }
    }
    if (verificationKey && (!candidateVerificationRetry(job, true) || job.verification_retry?.candidate_requeued)) {
      if (verifying && ['queued', 'running'].includes(verifying.status)) {
        if (verifying.lease_until <= Date.now()) await measurePublicationStep('build_status', () => completedBuild(args.orgId, verificationKey));
        return await waitForBuild(jobPath, args.orgId, verificationKey);
      }
    }
    if (args.environment === 'staging' && args.versionId === 'main') throw new ConnectionError('Select a site version to publish a test deployment. The main version publishes the live website.', 409, 'publication_version_required');
    await measurePublicationStep('resume_preflight', () => assertPublishingReady(args.orgId, args.siteId, args.versionId, { checkBuild: false }));
    const group = await measurePublicationStep('resume_preflight', () => (args.dryRun ? siteHostingGroup : lockSiteHostingGroup)(args.orgId, args.siteId));
    const [gitConnection, cfConnection, savedDomains, organization, site] = await measurePublicationStep('resume_preflight', () => Promise.all([
      getConnection(args.orgId, 'github'), getConnection(args.orgId, 'cloudflare', group.id), getSiteDomains(args.orgId, args.siteId),
      getOrganizationDomains(args.orgId), store.getDoc<Site>(paths.site(args.orgId, args.siteId)),
    ]));
    const applyingApprovedDomains = savedDomains.cutover_approved_revision === savedDomains.revision &&
      savedDomains.candidate?.id === job.git_publication?.publication_id;
    const domains = preparingDomain || applyingApprovedDomains ? savedDomains : activePublicationDomains(savedDomains, site?.publishing_migration?.website_host);
    liveHostBefore = savedDomains.active?.website_host ?? null;
    preparingDomain ||= args.versionId === 'main' && hasPendingPublishedDomains(savedDomains);
    const siteLabel = generatedCloudflareNames(args.orgId, args.siteId).site_label!;
    const fallback = `${publicationAddressLabel(siteLabel, args.versionId)}.${group.sites_domain}`;
    if (!preparingDomain && (!domains.desired.website_host || domains.desired.website_host === fallback)) domains.dns_mode = group.dns_mode;
    // A prepared candidate cannot replace content published after its source snapshot.
    if (job.publication_intent === 'domain_prepare' && !job.git_publication && (!job.source_publication?.publication_id || acquired.last_publication?.publication_id !== job.source_publication.publication_id)) {
      throw new ConnectionError('Newer content was published at the current address. Prepare for domain switch again.', 409, 'domain_candidate_outdated');
    }
    const identity = gitConnection.github!;
    let publication = job.git_publication;
    // Older coordinators could copy live redirect hosts into a Version's
    // checkpoint. Repair that scope before normal or verification-only resume.
    if (publication && args.versionId !== 'main' &&
      (publication.redirect_hosts?.length || publication.redirect_preparations?.length || job.redirect_checks?.length)) {
      publication = { ...publication, redirect_hosts: [], redirect_preparations: null };
      await store.updateDoc(jobPath, { git_publication: publication, redirect_checks: [], verification_message: null });
    }
    // A legacy preview is not the currently deployed main output and cannot switch traffic.
    if (publication?.release_branch) throw new ConnectionError('Publish for the new domain again to replace the current site. This older preparation used a separate preview.', 409, 'domain_republication_required');
    if (!publication) {
      await store.updateDoc(jobPath, { status: 'running', phase: 'freezing source', execution_backend: 'customer_git' });
      if (job.publication_intent === 'domain_prepare' && job.domain_revision !== domainPublicationRevision(domains)) throw new ConnectionError('Domain settings changed. Prepare a new candidate.', 409);
      const priorPublication = job.source_publication ?? (sharedPreview && acquired.preview_version_id !== args.versionId ? null : acquired.last_publication);
      // Only the previous publication's fields that freezing reads are kept (publication-identity.ts):
      // a large site's previous pages are released before its new ones are projected.
      let previousSnapshot: Record<string, any> | null = priorPublication?.snapshot_job_id
        ? await measurePublicationStep('snapshot_read', () => readSnapshot({ ...args, jobId: priorPublication.snapshot_job_id! }, priorPublication)) : null;
      const prior = priorPublicationView(previousSnapshot);
      // A domain change publishes the same pages again, so only a content publication can remove any.
      const previousPaths = publishedPagePaths(job.publication_intent === 'domain_prepare' ? null : previousSnapshot);
      // A domain change republishes the previous content: it starts from that snapshot, copying only what is also read from `prior`.
      let republished = job.publication_intent === 'domain_prepare' && previousSnapshot ? republicationCopy(previousSnapshot) : null;
      previousSnapshot = null;
      const contentCutoff = job.publication_intent === 'domain_prepare' ? priorPublication!.content_cutoff : new Date().toISOString();
      const generated = generatedCloudflareNames(args.orgId, args.siteId);
      const fallbackHost = fallback;
      const host = (args.versionId === 'main' && domains.desired.website_host) || fallbackHost;
      // Redirect hosts belong to the live website host only, never to version addresses.
      const redirectHosts = args.versionId === 'main' && domains.desired.website_host === host ? domains.desired.redirect_hosts ?? [] : [];
      let frozen: Record<string, any>;
      let markupWarnings: string[] = [];
      // A domain change republishes the last publication's content, which already passed validation.
      let gate: PublicationGate | null = null;
      if (job.publication_intent === 'domain_prepare') {
        if (!prior || !republished) throw new ConnectionError('The last public snapshot is missing. Publish the site before preparing domains.', 409);
        frozen = republished;
        republished = null;
        // The site's kind as it is now: a demo promoted since that snapshot is checked like any site.
        frozen.site = withSiteKind(frozen.site, site);
        // Start a new immutable attempt with the installed renderer, while keeping
        // the published content frozen. Resuming this job never changes its renderer.
        frozen.core_commit = process.env.TYPEROLL_SOURCE_SHA ?? prior.core_commit;
        frozen.robots_blocked = args.versionId !== 'main' || host === fallbackHost;
        // confirm_disable_noindex: the person turned authored noindex off while preparing, so the
        // republished snapshot must be indexable on the real host without another publication.
        if (job.clear_authored_noindex === true) {
          const cleared = indexableSettings(frozen.settings ?? {});
          if (!cleared) throw new ConnectionError('scripts_head contains a robots noindex tag that Typeroll cannot remove precisely. Remove it in Site settings, publish, then prepare the domain change.', 409, 'candidate_noindex_head');
          frozen.settings = cleared;
          frozen.authored_noindex = false;
        }
        frozen.settings.sitewide_noindex = frozen.robots_blocked || frozen.authored_noindex === true;
      } else {
        if (job.content_limit) await (await import('./content-limit')).assertRequestedContentLimit(job.content_limit, args);
        const resolved = await measurePublicationStep('source_resolve', () => resolvePublicationVersion(args.orgId, args.siteId, args.versionId));
        const publicRuntime = await measurePublicationStep('runtime_resolve', () => publicationRuntime(args.orgId, args.siteId, args.versionId));
        // Derived data is computed from the frozen content, before rendering,
        // and frozen into the artifact alongside it. A required provider that
        // fails throws here — which is how the previous live artifact keeps
        // serving, since activation only happens after every step succeeds.
        frozen = await measurePublicationStep('source_project', async () => projectStaticPublication({ ...resolved, site: { ...site, domain: host }, media: [], forms: publicRuntime.forms, extensions: publicRuntime.extensions.installations, publicRuntime }, {
          siteUrl: `https://${host}`, coreCommit: process.env.TYPEROLL_SOURCE_SHA ?? '', publishedAt: contentCutoff,
          noindex: args.versionId !== 'main' || host === fallbackHost, coreBlockTypes: CORE_BLOCK_TYPES,
          sharedPreview: args.versionId !== 'main',
        }));
        // The pre-build gate: before derivations, media preparation and any build, refuse what the build's
        // validator would refuse, with every finding at once. Dry runs run the same gate.
        gate = await measurePublicationStep('source_validate', async () => publicationGate({ frozenPages: frozen.pages ?? [],
          links: publicationLinkReport({ host, site, resolved }) }));
        assertPublicationGate(gate);
        // Project first: private fields, provenance and drafts must not reach a provider.
        const content = { version_id: resolved.versionId, pages: frozen.pages, content_types: frozen.contentTypes };
        const providers = await measurePublicationStep('derivation_prepare', () => derivationProvidersFor(args.orgId, args.siteId, publicRuntime.extensions));
        const contentDigest = publicationContentDigest(content), configDigest = publicationConfigDigest(publicRuntime);
        const derivation = await measurePublicationStep('derivation_run', () => runBuildDerivations(
          {
            org_id: args.orgId, site_id: args.siteId, version_id: resolved.versionId,
            content_digest: contentDigest, content, config_digest: configDigest, provider_version: '',
          },
          providers,
        ));
        // The receipt goes on the job, dry runs included, so a derivation can be verified without publishing.
        await store.updateDoc(jobPath, { derivation_receipt: derivationReceipt(contentDigest, configDigest, derivationApps(providers, publicRuntime.extensions), derivation) });
        frozen.authored_noindex = resolved.settings?.sitewide_noindex === true;
        if (derivation.sources.length > 0) {
          frozen.derived = Object.fromEntries(derivation.sources.map(source => [source.id, source.records]));
        }
        // Receipts join the existing dependency list so a partial build knows
        // derived output depends on records outside the pages it rendered.
        // A zero-count receipt matters most: without it, adding the first
        // matching record leaves a stale empty listing nothing invalidates.
        if (derivation.receipts.length > 0 || derivation.skipped.length > 0) {
          frozen.derivation = { receipts: derivation.receipts, cache_keys: derivation.cache_keys,
            ...(derivation.skipped.length > 0 ? { skipped: derivation.skipped } : {}) };
        }
        // App contract default markup: asked once per build (transient failures retried), frozen as the next build's
        // fallback. A mount neither the app nor the previous publication fills stops the publication before deployment.
        const appMarkup = await measurePublicationStep('extension_markup', () => prepareExtensionMarkup({ orgId: args.orgId, siteId: args.siteId, frozen, snapshot: publicRuntime.extensions, prior }));
        if (appMarkup.markup) frozen.extension_markup = appMarkup.markup;
        markupWarnings = appMarkup.warnings;
      }
      // Media originals and metadata for a domain-only build come from the public snapshot too.
      const deferReferences = job.publication_intent !== 'domain_prepare' || Boolean(prior?.reference_mapping);
      const mapped = await measurePublicationStep('media_manifest', () => publicationMediaManifest(args.orgId, args.siteId, frozen, host, job.publication_intent === 'domain_prepare' ? prior ?? undefined : undefined, { deferReferences, domains, dryRun: args.dryRun === true,
        // A domain change rebuilds the last publication and never drops a file.
        acceptMissingMedia: job.publication_intent !== 'domain_prepare' && job.accept_missing_media === true }));
      // Non-blocking findings (for example media left out of this publication) stay on the job for users and agents.
      // Blocks published with a required field empty (an image without a file, a button without a link): a warning, never a stop.
      const emptyFields = publicationEmptyFields(frozen);
      // A demo's links to pages not built yet: listed here too, so a dry run (which does not build) shows them.
      const plannedWarnings = job.publication_intent === 'domain_prepare' ? [] : await demoPlannedLinkWarnings({ store, orgId: args.orgId, siteId: args.siteId, versionId: args.versionId, site, trailingSlash: frozen.settings?.trailing_slash });
      const warnings = [...mapped.warnings, ...markupWarnings, ...plannedWarnings, ...gate?.warnings ?? [], ...publicationLanguageWarnings(frozen), ...publicationCookieReopenWarnings(frozen), ...publicationButtonWarnings(frozen), ...publicationMenuWarnings(frozen), ...publicationSiteFieldWarnings(frozen), ...publicationGlobalBlockWarnings(frozen), ...publicationSnippetWarnings(frozen), ...publicationLiveListWarnings(frozen), ...publicationDemoMediaWarnings(mapped.sourceMedia), ...publicationPlaceholderWarnings(frozen), ...emptyFields.warnings];
      // What the link check read goes on the job when it passed, warnings or not (publication receipt).
      if (warnings.length || gate) await store.updateDoc(jobPath, { ...(warnings.length ? { warnings, ...emptyFields.job, ...gate?.job } : {}), ...(gate ? { link_check: gate.check } : {}) });
      // Compare the exact media records frozen into the manifest, without a second datastore read.
      // A domain change republishes the prior content at new addresses: it keeps that fingerprint with
      // only its addresses replaced, so the next comparison has a baseline. Clearing authored noindex
      // changes settings the fingerprint cannot replay, so that candidate records none.
      const impactSnapshot = await measurePublicationStep('impact_capture', async () => job.publication_intent === 'domain_prepare'
        ? job.clear_authored_noindex === true ? null : domainChangeImpact(prior?.source_impact_snapshot, `https://${host}`, domains, organization)
        : capturePublicationImpact(frozen, args.orgId, args.siteId, domains, organization, mapped.sourceMedia));
      const impactLegacy = legacyBaseline(prior, frozen);
      // Links to a redirect host (for example https://www.example.com/page) are frozen as links to the website host.
      const previousOrigins = [site?.domain ? `https://${site.domain}` : '', prior?.site_url ?? '', ...(prior?.reference_mapping?.website_origins ?? []),
        ...redirectHosts.map(redirect => `https://${redirect}`)].filter(Boolean);
      frozen = deferReferences ? { ...mapped.content, reference_mapping: { format: 1, media: (mapped.content as any).reference_mapping?.media ?? [], website_origins: [...new Set(previousOrigins)] } }
        : retargetWebsite(mapped.content, previousOrigins, `https://${host}`);
      frozen = { ...frozen, site_url: `https://${host}`, site: { ...frozen.site, domain: host }, media: mapped.media, media_manifest: mapped.manifest, ...(mapped.logoAnimations ? { logo_animations: mapped.logoAnimations } : {}) };
      if (impactSnapshot) {
        frozen.source_impact_snapshot = impactSnapshot;
        await store.updateDoc(jobPath, { build_impact: compareImpact(prior?.source_impact_snapshot, impactSnapshot, false, null, impactLegacy) });
      } else {
        delete frozen.source_impact_snapshot;
      }
      const previousMedia = [...(prior?.retained_media_manifests ?? []), ...((prior?.media_manifest?.delivery === 'static' || prior?.media_manifest?.media_host === prior?.media_manifest?.website_host) && prior?.media_manifest ? [prior.media_manifest] : [])];
      const selection = selectRetainedMedia(previousMedia, frozen.media_manifest, frozen, mapped.libraryIds, mapped.forwardedMediaIds);
      // Not read past this point: the library's media records, and the content `frozen` was built from (a whole copy when its
      // links were retargeted). Released before the publication identity and the snapshot are written.
      Object.assign(mapped, { sourceMedia: [], content: null });
      const retained = selection.manifests;
      if (selection.warnings.length) { warnings.push(...selection.warnings); await store.updateDoc(jobPath, { warnings }); }
      frozen.media_replacement_redirects = replacedMediaRedirects(retained, frozen.media_manifest, frozen.redirects, prior?.media_replacement_redirects);
      frozen.redirects = [...frozen.redirects ?? [], ...frozen.media_replacement_redirects.filter((rule: any) => !frozen.redirects?.some((existing: any) => existing.from_path === rule.from_path))];
      // Deleted files that forward (lib/media/forwarding.ts): their website addresses become site redirects, their media host
      // addresses Bulk Redirect items of the main publication. What cannot be forwarded is a warning, never a failure.
      const previousForwards = new Set((frozen.media_forward_redirects ?? []).map((rule: any) => rule.id));
      frozen.redirects = (frozen.redirects ?? []).filter((rule: any) => !previousForwards.has(rule.id));
      const forwards = await measurePublicationStep('redirect_plan', () => mediaForwardRedirects(args.orgId, args.siteId, { manifest: frozen.media_manifest, websiteHost: host, domains,
        mediaHosts: args.versionId === 'main' ? 'redirect' : 'skip', authored: frozen.redirects }));
      frozen.media_forward_redirects = forwards.website;
      frozen.redirects = [...frozen.redirects, ...forwards.website];
      const hostForwards = await measurePublicationStep('redirect_prepare', () => supportedForwardHosts(args.orgId, group.id, cfConnection.cloudflare!.account_id, forwards.hosts));
      if (hostForwards.rules.length) frozen.media_forward_host_redirects = hostForwards.rules;
      else delete frozen.media_forward_host_redirects;
      if (forwards.warnings.length || hostForwards.warnings.length) { warnings.push(...forwards.warnings, ...hostForwards.warnings); await store.updateDoc(jobPath, { warnings }); }
      // Images served from the organization media host leave the Pages deployment; old website addresses redirect there.
      const movedMedia = moveWebsiteMediaToMediaHost(retainDistinctMediaManifests(retained, frozen.media_manifest), frozen.media_manifest);
      frozen.retained_media_manifests = movedMedia.retained;
      frozen.media_host_redirects = movedMedia.redirects.filter(rule => !frozen.redirects?.some((existing: any) => existing.from_path === rule.from_path));
      const pathRedirects = mediaPathRedirects(frozen, [...collapseMediaHostChains(frozen.redirects ?? [], frozen.media_host_redirects, host),
        ...frozen.media_host_redirects.map(({ media_path_prefix: _prefix, ...rule }: any) => rule)], [...retained, ...(prior?.media_manifest ? [prior.media_manifest] : [])]);
      frozen.media_path_redirects = pathRedirects.generated;
      const mediaRedirects = freezeMediaRedirects(pathRedirects.redirects, frozen.settings?.trailing_slash, frozen);
      frozen.redirects = mediaRedirects.redirects;
      if (mediaRedirects.omitted.length) frozen.media_redirect_omissions = mediaRedirects.omitted;
      else delete frozen.media_redirect_omissions;
      // Addresses that stopped being published forward at once, also where Cloudflare keeps an old copy of the page.
      const unforwarded = freezeRemovedPageRedirects(frozen, { previousPaths, previous: prior?.removed_page_redirects, now: contentCutoff });
      if (unforwarded.length) { warnings.push(...unforwarded); await store.updateDoc(jobPath, { warnings }); }
      frozen.previous_website_hosts = args.versionId === 'main'
        ? previousWebsiteHosts(savedDomains, host, prior?.site_url ? new URL(prior.site_url).hostname : undefined) : [];
      // Compressed HTML only on the website host, and only with Typeroll's verified Configuration Rule in its zone.
      // A domain preparation with automatic DNS verifies the rule for its future host now, so the switched publication
      // drops no-transform; otherwise it keeps no-transform until the host is live. The clone of the prior snapshot drops it.
      delete frozen.transport_compression;
      delete frozen.pages_dev_compression;
      // The project's own pages.dev and version addresses are decided apart from the website host: no zone rule applies there.
      const pagesProject = site?.publishing_migration?.project ?? (site?.hosting_project?.hosting_group_id === group.id ? site.hosting_project.project : generated.pages_project!);
      const pagesDev = args.dryRun ? undefined : await measurePublicationStep('compression_prepare', () =>
        pagesDevCompression(() => cloudflareClient(args.orgId, fetch, undefined, group.id), cfConnection.cloudflare!.account_id, pagesProject));
      if (pagesDev === 'compressed') frozen.pages_dev_compression = true;
      const compression = await measurePublicationStep('compression_prepare', () => prepareTransportCompression({
        orgId: args.orgId, siteId: args.siteId, groupId: group.id, versionId: args.versionId, host, fallbackHost,
        activeHost: activePublicationDomains(savedDomains, site?.publishing_migration?.website_host).desired.website_host ?? null,
        preparingDomain: preparingDomain || job.publication_intent === 'domain_prepare', dnsMode: domains.dns_mode,
        previousHosts: Array.isArray(prior?.transport_compression?.hosts) ? prior.transport_compression.hosts : null,
        dryRun: args.dryRun === true, pagesDev, jobPath, beforeWrite: assertLease,
      }));
      if (compression.frozen) frozen.transport_compression = compression.frozen;
      // A report is part of this publication: only its lease holder records it.
      const permissionWarning = compressionPermissionWarning(compression.report);
      if (permissionWarning) warnings.push(permissionWarning);
      await assertLease();
      await store.updateDoc(jobPath, { transport_compression: { ...compression.report, ...(pagesDev ? { pages_dev: pagesDev } : {}) }, ...(permissionWarning ? { warnings } : {}) });
      const selectedProvider = await measurePublicationStep('engine_prepare', () => selectedBuildProvider(args.orgId));
      const engine = await measurePublicationStep('engine_prepare', () => readEngineConfiguration(args.orgId, selectedProvider));
      const usable = engine?.status === 'ready' || (!!engine?.previous && (engine.status === 'preparing' || engine.status === 'qualifying'));
      frozen.bulk_redirects_enabled = usable;
      freezeShareMediaFallback(frozen);
      const overflowCount = publicationRedirectOverflow(frozen).length;
      if (overflowCount && !usable) throw new ConnectionError('Finish shared build setup in Publishing → Builds before publishing static redirect overflow.', 409, 'bulk_redirect_build_engine_required');
      if (overflowCount) {
        // A domain preparation's future website host carries no traffic yet: its record stays DNS only on the old
        // website until the approved switch, which makes it proxied. Every other host must be proxied now.
        const cutover = args.versionId === 'main' && (preparingDomain || job.publication_intent === 'domain_prepare') && host !== fallbackHost &&
          host !== (savedDomains.active?.website_host ?? activePublicationDomains(savedDomains, site?.publishing_migration?.website_host).desired.website_host);
        const record = await measurePublicationStep('redirect_prepare', async () => preflightBulkRedirects(args.orgId, group.id, cfConnection.cloudflare!.account_id, host,
          await cloudflareClient(args.orgId, fetch, undefined, group.id), { cutover }));
        await store.updateDoc(jobPath, { bulk_redirect_record: { ...record, count: overflowCount, dns_mode: domains.dns_mode } });
      }
      // Fonts are planned and copied now, so no build engine needs network access, Google or the Fonts library to render them.
      // A domain-only republication keeps the fonts its content was frozen with.
      if (!(job.publication_intent === 'domain_prepare' && frozen.settings?.font_plan)) {
        const siteFonts = await measurePublicationStep('font_prepare', () => freezeSiteFonts(frozen, prior?.theme_fonts, { orgId: args.orgId, siteId: args.siteId }));
        frozen.settings = { ...frozen.settings, font_plan: siteFonts.plan };
        if (siteFonts.theme_fonts) frozen.theme_fonts = siteFonts.theme_fonts; else delete frozen.theme_fonts;
      }
      frozen.media_preparation_scope = freezeMediaPreparation(frozen, prior, Boolean(priorPublication?.static_checks_key || priorPublication?.candidate_verified_id));
      // Content identity excludes wall-clock metadata so an unchanged publication can reuse the previous build.
      const stable = { ...frozen, media_preparation_scope: { ...frozen.media_preparation_scope, reused: undefined, cursor: undefined }, published_at: undefined, publication_id: undefined,
        // An explicit domain republication gets a fresh approval/journal identity,
        // including after rollback. Retries of this same job remain deterministic.
        ...(job.publication_intent === 'domain_prepare' ? { domain_transition_id: args.jobId } : {}) };
      // Hashed piece by piece: the same digest as `digest(JSON.stringify(stable))` without the whole text.
      frozen.publication_id = jsonDigest(stable);
      if (args.dryRun) {
        await measurePublicationStep('source_tree', () => assertPublicationSourceSize(frozen));
        await finishDryRun(store, jobPath, args, 'source verified (dry-run, no Git push)', contentCutoff, frozen.pages?.length);
        terminal = true; return 'ran';
      }
      const servedHost = preparingDomain ? savedDomains.active?.website_host ?? fallback : host;
      if (acquired.last_publication && acquired.last_publication.publication_id === frozen.publication_id &&
          await probePublication(`https://${servedHost}`, '/.well-known/typeroll/publication.json', frozen.publication_id)) {
        if (frozen.previous_website_hosts?.some((host: string) => !savedDomains.previous_hosts?.some(previous =>
          previous.host === host && previous.target_host === servedHost && previous.mode === 'redirect' && previous.status === 'verified')) ||
          (!preparingDomain && args.versionId === 'main' && savedDomains.active?.website_host === servedHost &&
            implicitRedirectsPending(savedDomains, { ...domains.desired, website_host: servedHost }, [...(frozen.previous_website_hosts ?? []), ...(savedDomains.previous_hosts ?? []).map(item => item.host)]))) {
          // Permission may have been approved since an unchanged publication's
          // noindex fallback, or the www redirect is not verified yet. Finish
          // retirement and the redirect without rebuilding its artifact.
          return await finishPublication(acquired.last_publication, domains, frozen);
        }
        await store.updateDoc(jobPath, { status: 'succeeded', phase: 'unchanged', finished_at: contentCutoff, deploy_url: `https://${servedHost}` });
        terminal = true; return 'ran';
      }
      // Any Worker release may run the next step; store the renderer it will need first.
      await measurePublicationStep('renderer_freeze', () => freezePublicationRenderer(frozen.core_commit));
      publication = { hosting_group_id: group.id, hosting_group_revision: group.revision, owner: identity.owner, repo: site?.git_repository ?? generated.pages_project!, project: pagesProject, account_id: cfConnection.cloudflare!.account_id,
        branch: frozen.git_branch, publication_id: frozen.publication_id, content_cutoff: contentCutoff,
        domain_revision: domainPublicationRevision(domains), destination: {hosts: domains.desired, dns_mode: domains.dns_mode},
        ...(job.source_publication ? {source_publication_id: job.source_publication.publication_id} : {}), website_host: host, snapshot_job_id: args.jobId, ...(redirectHosts.length ? { redirect_hosts: redirectHosts } : {}),
        // A domain-only candidate is cloned from the live snapshot, so it keeps the app versions live pages already call.
        extension_versions: publicationExtensionVersions(frozen), ...publicationFormProtection(frozen), ...await measurePublicationStep('snapshot_save', () => saveSnapshot(args, frozen, { fields: COMPARISON_FIELDS })) };
      // An engine update in progress (by another publication or an admin) is awaited before the build, not refused.
      if ((site?.publishing_migration || site?.hosting_project?.hosting_group_id === group.id) && !usable) throw new ConnectionError('Restore the shared build engine before publishing this migrated site.', 409, 'shared_build_setup_required');
      if (selectedProvider === 'github' && !engine) throw new ConnectionError('Finish build setup in Publishing → Builds before deploying.', 409, 'shared_build_setup_required');
      if (engine && !usable) throw new ConnectionError('Finish shared build setup in Publishing → Builds before deploying.', 409, 'shared_build_setup_required');
      if (engine && usable) { publication.build_engine_revision = engine.revision; publication.build_provider = engine.provider ?? 'cloudflare'; }
      // Start the organization's runner now, so its provider boot overlaps the
      // Git publication; the enqueue step adopts it. Skipped while an automatic
      // engine update is due, since the update would change the revision first.
      const prewarm = engine?.status === 'ready' && (engine.provider ?? 'cloudflare') === 'cloudflare' &&
        !(engineOutdated(engine) && (await readBuildSelection(args.orgId)).auto_update)
        ? measurePublicationStep('runner_prewarm', () => prewarmBuildRunner(args.orgId, engine, args.siteId)) : undefined;
      // Domain publication replaces main immediately; DNS approval never pushes a second branch.
      await assertLease();
      await store.updateDoc(jobPath, { git_publication: publication });
      await prewarm;
      return await checkpoint('source frozen');
    }
    // Approval belongs to the exact deployed artifact, never merely its hosts.
    if (domains.candidate?.id !== publication.publication_id) domains.cutover_approved_revision = null;
    const config = githubConfiguration();
    let githubClient: Awaited<ReturnType<typeof githubInstallationClient>> | undefined;
    const github: Awaited<ReturnType<typeof githubInstallationClient>> = async (path, options) => {
      githubClient ??= await measurePublicationStep('github_auth', () => githubInstallationClient({ appId: config.appId, installationId: identity.installation_id, owner: identity.owner, privateKey: config.privateKey }));
      return githubClient(path, options);
    };
    const cloudflare = await measurePublicationStep('resume_preflight', () => cloudflareClient(args.orgId, fetch, undefined, group.id));
    if (site?.publishing_migration) {
      if (site.publishing_migration.account_id !== cfConnection.cloudflare?.account_id || site.publishing_migration.hosting_group_id !== group.id) throw new ConnectionError('The migrated Pages project belongs to a different hosting account. Restore its original Hosting Group connection.', 409, 'managed_account_mismatch');
      await measurePublicationStep('managed_project_check', () => verifyManagedProject(cloudflare, site.publishing_migration!));
    }
    const currentHost = args.versionId === 'main' && domains.desired.website_host || fallback;
    if (!preparingDomain && (publication.release_branch || publication.website_host !== currentHost)) {
      throw new ConnectionError('This older job targets future domains. Publish normally at the current address, then explicitly prepare for domain switch.', 409, 'explicit_domain_preparation_required');
    }
    if ((publication.hosting_group_id ?? 'default') !== group.id || (publication.hosting_group_revision && publication.hosting_group_revision !== group.revision) || publication.account_id !== cfConnection.cloudflare?.account_id || publication.owner !== identity.owner || (preparingDomain ? publication.domain_revision !== domainPublicationRevision(savedDomains) :
      publication.destination ? !samePublicationHosts(publication.destination.hosts, domains.desired) || !sameRedirectHosts(publication.destination.hosts, domains.desired) || publication.destination.dns_mode !== domains.dns_mode : publication.domain_revision !== domains.revision)) {
      throw new ConnectionError('Publishing accounts or domain settings changed. Start a new deployment.', 409);
    }
    // A domain preparation that has not switched traffic resumes its own checkpointed flow, which verifies the current address.
    if (job.verification_retry && (candidateVerificationRetry(job, true) || !(preparingDomain && !publication.traffic_applied))) {
      // Recovery keeps the served artifact. A path-scoped cache refresh of this
      // site's own address may run here, but never source generation, page builds,
      // uploads, DNS or a zone-wide purge.
      if (candidateVerificationRetry(job, true) && !publication.candidate_verified_id) {
        // Read the exact existing deployment, never build/upload or modify DNS.
        const root = `/accounts/${publication.account_id}/pages/projects/${publication.project}`;
        const [project, deployed] = await Promise.all([cloudflare(root), cloudflare(`${root}/deployments/${encodeURIComponent(publication.deployment_id!)}`)]);
        if (!matchingDeployment([deployed], { project: publication.project, commit: publication.commit!, branch: publication.branch }))
          throw new ConnectionError('The served deployment no longer matches this publication. Read the latest publication status.', 409, 'deployment_identity_mismatch');
        assertSuccessfulStaticDeployment(deployed, project);
        const origin = new URL(deployed.url);
        if (origin.protocol !== 'https:' || !origin.hostname.endsWith(`.${publication.project}.pages.dev`) || origin.username || origin.password || origin.port) throw new Error('Unexpected Cloudflare deployment origin');
        const serving = await observePublicationServing(jobPath, publication);
        if (serving?.state !== 'live_unverified') throw new ConnectionError('This publication is no longer served on its website address. Recovery cannot replace a newer site.', 409, 'verification_retry_unavailable');
        const verified = await verifyCustomerCandidate(args.orgId, jobPath, publication, origin.origin, !job.verification_retry.candidate_requeued);
        await store.updateDoc(jobPath, { verification_retry: { ...job.verification_retry, candidate_requeued: true } });
        if (!verified) return await waitForBuild(jobPath, args.orgId, publication.verification_task_key!);
        publication = { ...publication, candidate_verified_id: deployed.id, deployment_receipt: { id: deployed.id, url: deployed.url, uses_functions: false,
          latest_stage: deployed.latest_stage, deployment_trigger: deployed.deployment_trigger, aliases: deployed.aliases ?? [], short_id: deployed.short_id } };
        await store.updateDoc(jobPath, { git_publication: publication });
      }
      const frozen = await measurePublicationStep('snapshot_read', () => readSnapshot(args, publication!));
      const mediaHost = frozen.media_manifest?.delivery === 'static' ? frozen.media_manifest.media_host : null;
      const origins = [...new Set([`https://${publication.website_host}`, ...(mediaHost ? [`https://${mediaHost}`] : [])])];
      for (const origin of origins) {
        const markerReady = await probePublication(origin, '/.well-known/typeroll/publication.json', publication.publication_id);
        if (!markerReady || !await verifyStaticBatch(args.orgId, jobPath, publication.probe_checks_key!, origin, true, true)) {
          if (markerReady) {
            await recoverPublicationCache(args.orgId, jobPath, publication, origin);
          }
          await store.updateDoc(jobPath, { phase: 'retrying public verification' });
          return await waitForPublicationCondition(jobPath, 'retrying public verification');
        }
      }
      if (await pendingRedirect(jobPath, publication)) return await waitForPublicationCondition(jobPath, 'retrying public verification');
      // Recovery never provisions media hosts; it only proves that they serve this publication's files.
      if (!publication.public_media_receipt && frozen.media_manifest?.entries?.length) {
        const delivery = await checkPublicMediaDelivery(args.orgId, frozen.media_manifest, { preparation: publication.publication_id, domainRevision: publication.domain_revision, onProgress: mediaCheckProgress });
        const verified = await recordMediaDelivery(publication, delivery);
        if (!verified) return await continueMediaCheck(delivery);
        publication = verified;
      }
      const pages = becomesLive(publication) ? await pagesDomainGate(publication, cloudflare) : null;
      if (pages) {
        await store.updateDoc(jobPath, { phase: 'retrying public verification', verification_message: pages.activating ? pages.message : `${pages.message} Public verification will retry automatically.` });
        return await waitForPublicationCondition(jobPath, 'retrying public verification');
      }
      const bulk = await readBulkPlan(jobPath, publication.bulk_redirects);
      const redirects = bulk.length ? (await inspectBulkRedirects({ org: args.orgId, account: publication.account_id, site: args.siteId, version: sharedPreview ? SITE_PREVIEW_TARGET : args.versionId,
        host: publication.website_host, publication: publication.publication_id, job: jobPath }, bulk)).status : 'verified';
      // Checked rules are progress: continue at once. Only a batch that does not answer yet waits on the backoff.
      if (redirects === 'progress') return await schedulePublication(jobPath, 'retrying public redirect verification');
      if (redirects === 'failed') return await waitForPublicationCondition(jobPath, 'retrying public redirect verification');
      await assertLease();
      return await finishPublication(publication, domains, frozen);
    }
    const projectRoot = `/accounts/${publication.account_id}/pages/projects/${publication.project}`;
    // The account may be shared with other Organizations: operate only on a project recorded as this Organization's.
    await measurePublicationStep('resource_claim', () => claimCloudflareResource(args.orgId, publication!.account_id, 'pages_project', publication!.project, { siteId: args.siteId }));
    if (!publication.commit) {
      const frozen = await measurePublicationStep('snapshot_read', () => readSnapshot(args, publication!));
      const files = await measurePublicationStep('source_tree', () => publicationSourceTree(frozen));
      // The repository name is settled with GitHub here, not while freezing the source.
      const repo = await measurePublicationStep('repository_prepare', () => siteRepositoryName(args.orgId, args.siteId, site, github, publication!.owner));
      if (repo !== publication.repo) {
        publication = { ...publication, repo };
        await assertLease();
        await store.updateDoc(jobPath, { git_publication: publication });
      }
      // A repository outside an installation's selected repositories stops with repository_not_selected; one
      // created moments ago that GitHub does not show yet is waited for, never created twice.
      let repository = await measurePublicationStep('repository_prepare', () => prepareGithubRepository(github, {
        owner: publication!.owner, name: publication!.repo, createdAt: publication!.repository_created_at,
        create: () => createGithubRepository(args.orgId, github, identity, {
          name: publication!.repo, private: true, auto_init: true, has_issues: false, has_projects: false, has_wiki: false,
          description: generatedRepositoryDescription(args.orgId, args.siteId),
        }),
        onCreated: async createdAt => {
          publication = { ...publication!, repository_created_at: createdAt };
          await assertLease();
          await store.updateDoc(jobPath, { git_publication: publication });
        },
      }));
      if (!repository) {
        await store.updateDoc(jobPath, { phase: 'waiting for GitHub to show the new repository' });
        return await waitForPublicationCondition(jobPath, 'waiting for GitHub to show the new repository');
      }
      if (repository.private !== true || String(repository.owner?.id) !== identity.account_id || repository.archived || repository.description !== generatedRepositoryDescription(args.orgId, args.siteId)) {
        throw new ConnectionError('The generated repository does not match this organization. Check GitHub publishing access.', 409);
      }
      repository = await measurePublicationStep('repository_prepare', () => ensureGithubMainBranch(github, { owner: publication!.owner, repo: publication!.repo, repository }));
      let connectedProject = await measurePublicationStep('project_prepare', () => publication!.build_engine_revision
        ? prepareStaticProject(cloudflare, projectRoot, { project: publication!.project, owner: publication!.owner, repo: publication!.repo, repository, requireExisting: Boolean(site?.publishing_migration || site?.hosting_project?.hosting_group_id === group.id) })
        : cloudflare(projectRoot, { missing: true }));
      if (!connectedProject) {
        await store.updateDoc(jobPath, { phase: 'creating Cloudflare Pages project' });
        await cloudflare(`/accounts/${publication.account_id}/pages/projects`, { method: 'POST', body: pagesProjectBody({ owner: publication.owner, repo: publication.repo, repository, project: publication.project }) });
        connectedProject = await cloudflare(projectRoot);
      }
      // A Pages project builds this publication itself: give it the runtime the site template needs.
      if (!publication.build_engine_revision) await setPagesNodeVersion(cloudflare, projectRoot);
      if (!publication.build_engine_revision && (connectedProject.source?.type !== 'github' || String(connectedProject.source.config?.repo_id) !== String(repository.id))) throw new ConnectionError('Cloudflare is connected to a different repository.', 409);
      // Projects created before Core 0.3.66 run dependency install scripts; switch them before this push starts a build.
      if (!publication.build_engine_revision && connectedProject.build_config?.build_command === LEGACY_PAGES_BUILD_COMMAND) await setPagesBuildCommand(cloudflare, projectRoot);
      if (!publication.build_engine_revision && (frozen.media_manifest?.entries?.length || frozen.retained_media_manifests?.length)) {
        const environment = publication.branch === 'main' ? 'production' : 'preview';
        // Pages shares preview environment variables across version branches. Keep the grant stable until this build finishes.
        const buildSlot = `${paths.site(args.orgId, args.siteId)}/publishing_build_slots/${environment}`;
        await store.createDocIfMissing(buildSlot, { job_id: null });
        const previousSlot = await store.getDoc<{ job_id: string | null }>(buildSlot);
        if (previousSlot?.job_id && previousSlot.job_id !== args.jobId) {
          const previousJob = await store.getDoc<DeployJob>(paths.deploy(args.orgId, args.siteId, previousSlot.job_id));
          if (!previousJob || ['failed', 'succeeded'].includes(previousJob.status)) await store.compareAndUpdateDoc<any>(buildSlot, value => value.job_id === previousSlot.job_id, { job_id: null });
        }
        const accessSlot = await store.compareAndUpdateDoc<any>(buildSlot, value => !value.job_id || value.job_id === args.jobId, { job_id: args.jobId });
        if (!accessSlot) { await store.updateDoc(jobPath, { phase: 'waiting for the previous version build' }); return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'provider'); }
        const access = await customerBuildMediaAccess(args.orgId, args.siteId, frozen.media_manifest, frozen.publication_id, frozen.retained_media_manifests);
        await setPagesBuildMediaAccess(cloudflare, projectRoot, environment, access);
      }
      await store.updateDoc(jobPath, { phase: 'publishing to GitHub' });
      // A Pages Git build deploys this push to the live site without another step.
      if (!publication.build_engine_revision) await recheckCompression(group.id);
      await assertLease();
      // A Pages Git build (no organization build engine) reads the repository itself and has never been tried above
      // the old source limit, so it keeps it; an engine reads the source from build storage.
      const pushed = await measurePublicationStep('git_publish', () => publishTree(github, { owner: publication!.owner, repo: publication!.repo, branch: publication!.branch, files,
        message: `Publish ${args.versionId} ${publication!.publication_id.slice(0, 12)}`, ...(publication!.build_engine_revision ? {} : { maxFiles: MAX_SOURCE_FILES }) })
        .catch(error => {
          if (error instanceof PublicationFileTooLargeError) throw new ConnectionError(error.message, 409, 'build_source_file_too_large', { file: error.file, bytes: error.bytes });
          throw error;
        }));
      publication = { ...publication, commit: pushed.commit, project_prepared: true };
      // Record the Git commit before Pages setup: recovery must never capture newer CMS edits.
      await assertLease();
      await store.updateDoc(jobPath, { git_publication: publication });
      return await checkpoint(publication.build_engine_revision ? 'preparing static build' : 'connecting Cloudflare build', 'source published');
    }
    // The project is read only where a decision needs its current state. A Pages
    // Git build checks its repository and build settings on every attempt until
    // the candidate is verified. A shared engine's project was validated by
    // prepareStaticProject in this publication and is never rebuilt from Git;
    // its only later use is the static-only proof of a deployment that omits
    // uses_functions, which reads it at that point (undefined = not read yet).
    let project: any;
    if (publication.build_engine_revision && !publication.project_prepared) {
      const repository = await readGithubRepository(github, publication.owner, publication.repo, publication.repository_created_at);
      if (!repository) return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'preparing static build');
      project = await prepareStaticProject(cloudflare, projectRoot, { project: publication.project, owner: publication.owner, repo: publication.repo, repository, requireExisting: Boolean(site?.publishing_migration || site?.hosting_project?.hosting_group_id === group.id) });
    } else if (publication.deployment_receipt) project = { uses_functions: false, latest_deployment: publication.deployment_receipt };
    else if (!publication.build_engine_revision) {
      project = await measurePublicationStep('project_read', () => cloudflare(projectRoot, { missing: true }));
      if (!project) {
        const repository = await readGithubRepository(github, publication.owner, publication.repo, publication.repository_created_at);
        if (!repository) return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'connecting Cloudflare build');
        await store.updateDoc(jobPath, { phase: 'creating Cloudflare Pages project' });
        await cloudflare(`/accounts/${publication.account_id}/pages/projects`, { method: 'POST', body: pagesProjectBody({ owner: publication.owner, repo: publication.repo, repository, project: publication.project }) });
        project = await cloudflare(projectRoot);
      }
    }
    if (!publication.build_engine_revision && !publication.candidate_verified_id && (project.source?.type !== 'github' || project.source.config?.owner !== publication.owner || project.source.config?.repo_name !== publication.repo ||
        project.production_branch !== 'main' || !isPagesBuildCommand(project.build_config?.build_command))) {
      throw new ConnectionError('Cloudflare must use the generated GitHub repository and static build configuration.', 409);
    }
    if (!publication.commit) throw new Error('Frozen publication has no Git commit');
    // A completed deployment that already passed the identity and static-only
    // checks below is recorded with its id; those facts never change for that
    // id, so a resumed attempt reuses them instead of fetching it again.
    let deployment = publication.deployment_receipt ?? (publication.deployment_id && publication.deployment_checked?.id === publication.deployment_id ? publication.deployment_checked : undefined);
    // Before a shared engine's first result there is no deployment to find.
    // Finalization performs its own exact commit/branch recovery lookup.
    // Retain discovery once checks were saved: a lost finalization response
    // must recover even when the completed build receipt is no longer ready.
    if (!deployment && (!publication.build_engine_revision || publication.deployment_id || publication.static_checks_key)) {
      deployment = await measurePublicationStep('deployment_lookup', () => publication!.deployment_id
        ? readRecordedDeployment(cloudflare, projectRoot, publication!)
        : findPublicationDeployment(cloudflare, projectRoot, { project: publication!.project, commit: publication!.commit!, branch: publication!.branch, ignoreSkipped: Boolean(publication!.build_engine_revision) }));
      // Created moments ago and not readable yet: wait for it, never finalize again.
      if (!deployment && publication.deployment_id) return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'distributing static files on Cloudflare');
    }
    if (publication.build_engine_revision) {
      if (!publication.build_task_key) {
        // Nothing has been built with the bound engine yet: an outdated engine may be updated first.
        const current = await store.getDoc<GitJob>(jobPath);
        const step = await measurePublicationStep('engine_prepare', () => prepareEngineForBuild(args.orgId, publication!.build_provider ?? 'cloudflare', current?.engine_update));
        if (step.state === 'waiting') {
          await assertLease();
          await store.updateDoc(jobPath, { engine_update: step.record, phase: step.phase });
          return await waitForPublicationCondition(jobPath, 'build_engine_update');
        }
        const updates: Record<string, unknown> = {};
        if (step.record) updates.engine_update = step.record;
        if (step.warning) updates.warnings = [...((current as any)?.warnings ?? []), step.warning];
        if (step.engine.revision !== publication.build_engine_revision) {
          publication = { ...publication, build_engine_revision: step.engine.revision };
          updates.git_publication = publication;
        }
        if (Object.keys(updates).length) { await assertLease(); await store.updateDoc(jobPath, updates); }
      }
      const engine = await measurePublicationStep('resume_preflight', () => readEngineConfiguration(args.orgId, publication!.build_provider ?? 'cloudflare'));
      if (!engine || engine.status !== 'ready' || engine.revision !== publication.build_engine_revision) throw new ConnectionError('The shared build engine changed. Retry this publication.', 409);
      if (!publication.build_task_key) {
        if (!engine.static_verification) throw new ConnectionError('Update the build engine in Publishing → Builds before publishing.', 409, 'build_engine_update_required');
        // An engine on an older Node.js fails every build of this Typeroll minutes in; refuse before building.
        if (!engineRunsCurrentRuntime(engine)) {
          const update = (await store.getDoc<GitJob>(jobPath))?.engine_update;
          const autoUpdate = (await readBuildSelection(args.orgId)).auto_update;
          throw new ConnectionError(`${engineRuntimeMessage(engineRuntime(engine), false)}${update?.state === 'kept' && update.message ? ` ${update.message}` : ''} The live site is unchanged.`, 409, 'build_engine_update_required',
            { node_version: engineRuntime(engine), required_node_version: BUILD_RUNTIME, auto_update: autoUpdate });
        }
        // The build source is made from the frozen value while it is queued (enqueueBuild): one file, or parts for an engine that reads them.
        const source = frozenPublicationSource(await measurePublicationStep('snapshot_read', () => readSnapshot(args, publication!)));
        const retry = (await store.getDoc<GitJob>(jobPath))?.engine_update?.reason === 'known_failure';
        const queued = await measurePublicationStep('build_enqueue', () => enqueueBuild(engine, { org_id: args.orgId, site_id: args.siteId, version_id: args.versionId, job_id: args.jobId,
          publication_id: publication!.publication_id, commit: publication!.commit!, branch: publication!.branch }, source, 'publication', { requeueFailed: retry }));
        // A stopped background preparation means this build encodes the images itself: say why it takes longer (SE-07).
        const preparation = await measurePublicationStep('media_status', () => mediaPreparationStatus(args.orgId, args.siteId)).catch(fallBack('customer-runner/executePublicationAttempt/measurePublicationStep', null));
        if (preparation?.state === 'failed' || (preparation?.state === 'queued' && preparation.error_code)) {
          const current = await store.getDoc<GitJob>(jobPath);
          await store.updateDoc(jobPath, { media_preparation: { state: preparation.state, error_code: preparation.error_code, error: preparation.error,
            ...('failed_build_task' in preparation ? { failed_build_task: preparation.failed_build_task } : {}) },
            warnings: [...((current as any)?.warnings ?? []), `Background image preparation ${preparation.state === 'failed' ? 'stopped' : 'is waiting to retry'} (${preparation.error_code ?? 'unknown'})${preparation.error ? `: ${preparation.error}` : ''}. This publication prepares the remaining images itself, which takes longer.`] });
        }
        await assertLease();
        publication = { ...publication, build_task_key: queued.key };
        await store.updateDoc(jobPath, { git_publication: publication, execution_backend: publication.build_provider === 'github' ? 'organization_github' : 'organization_cloudflare' });
        await checkpoint(buildingPhase(publication.build_provider), 'build dispatched', 'waiting');
        return await waitForBuild(jobPath, args.orgId, queued.key);
      }
      if (!deployment || !publication.static_checks_key) {
        const result = await measurePublicationStep('build_receipt', () => completedBuild(args.orgId, publication!.build_task_key!));
        if (!result) {
          const task = await store.getDoc<BuildTask>(`${buildTasksPath(args.orgId)}/${publication.build_task_key}`);
          await store.updateDoc(jobPath, { phase: task ? buildTaskPhase(task, publication.build_provider) : buildingPhase(publication.build_provider) });
          return await waitForBuild(jobPath, args.orgId, publication.build_task_key!);
        }
        // Build engines upload the static files to Pages themselves and return a
        // receipt. An engine that returns the whole site predates that; the
        // coordinator never uploads site files itself.
        if (!result.direct) throw new ConnectionError('This build engine returned the whole site instead of a direct upload receipt. Update the build engine in Publishing → Builds, then retry the publication.', 409, 'build_engine_update_required');
        // Every release saves static checks durably before it finalizes. Checks
        // that an earlier attempt saved are therefore the record that it may
        // have reached the POST and lost the response: only then search for that
        // deployment again before creating one. A first attempt finalizes at once.
        const finalizeMayHaveStarted = Boolean(publication.static_checks_key);
        // The same lists summarized for the job: file counts and the pages changed since the previous publication (publication receipt).
        const recorded: { files?: ReturnType<typeof summarizePublishedFiles> } = {};
        const verification = await measurePublicationStep('static_verification_prepare', () => saveStaticPublicationVerification(
          args.orgId, publication!, result.files, acquired.last_publication, result.direct, engine.static_verification === true, lists => {
            recorded.files = summarizePublishedFiles(lists.checks, lists.previous, { previousPublicationId: acquired.last_publication?.publication_id ?? null,
              redirectRules: redirectRuleCount(Buffer.from(result.direct?.controls._redirects ?? '', 'base64').toString('utf8')), candidateChecks: lists.candidate_checks, candidateSampled: lists.candidate_sampled, publicProbes: lists.public_probes });
          }));
        publication = { ...publication, ...verification, previous_static_checks_key: acquired.last_publication?.static_checks_key ?? null };
        await store.updateDoc(jobPath, { git_publication: publication, phase: 'uploading static files to the Hosting Group', build_receipt_at: new Date().toISOString(), ...recorded.files,
          ...(result.task.seo_report ? { seo_report: result.task.seo_report } : {}),
          ...(result.task.render_report ? { render_report: result.task.render_report } : {}),
          ...(result.task.build_report ? { build_report: result.task.build_report } : {}) });
        /**
         * One snapshot read serves the media check and the redirect plan. The
         * plan is saved and only the media manifest is returned, so the parsed
         * snapshot (tens of MB on a large site) is released before the media
         * check streams every public file.
         */
        const planFromSnapshot = async (media: boolean, redirects: string | undefined): Promise<PublicMediaManifest | null> => {
          const snapshot = await measurePublicationStep('snapshot_read', () => readSnapshot(args, publication!));
          if (!publication!.bulk_redirects) {
            // Forwarded media addresses on media hosts join the overflow items, each on its own host (lib/media/forwarding.ts).
            const bulk = [...publicationBulkRedirects(Buffer.from(redirects ?? '', 'base64').toString('utf8'), snapshot), ...mediaForwardBulkRules(snapshot)];
            publication = { ...publication!, bulk_redirects: await measurePublicationStep('redirect_plan', () => saveBulkPlan(jobPath, bulk)) };
            await store.updateDoc(jobPath, { git_publication: publication });
          }
          return media && snapshot.media_manifest?.entries?.length ? snapshot.media_manifest : null;
        };
        const checkMedia = !deployment && !publication.public_media_receipt;
        const mediaManifest = checkMedia || !publication.bulk_redirects ? await planFromSnapshot(checkMedia, result.direct.controls._redirects) : null;
        if (mediaManifest) {
          // Attach and verify every public media host before the deployment
          // replaces the live site: a published page must never reference a
          // media host that does not serve its files yet, share copies included.
          const delivery = await measurePublicationStep('media_prepare', () => preparePublicMediaDelivery(args.orgId, mediaManifest, { reuseVerified: !preparingDomain, preparation: publication!.publication_id, domainRevision: publication!.domain_revision, onProgress: mediaCheckProgress }));
          const prepared = await measurePublicationStep('media_receipt_record', () => recordMediaDelivery(publication!, delivery, 'uploading static files to the Hosting Group'));
          if (!prepared) return await continueMediaCheck(delivery);
          publication = prepared;
        }
        const bulk = await measurePublicationStep('redirect_plan', () => readBulkPlan(jobPath, publication!.bulk_redirects));
        if (!await measurePublicationStep('redirect_prepare', () => prepareBulkRedirects({ org: args.orgId, account: publication!.account_id, site: args.siteId, version: sharedPreview ? SITE_PREVIEW_TARGET : args.versionId,
          host: publication!.website_host, publication: publication!.publication_id, job: jobPath }, bulk, cloudflare))) {
          await store.updateDoc(jobPath, { phase: 'preparing static redirect overflow' });
          return await waitForPublicationCondition(jobPath, 'preparing static redirect overflow');
        }
        if (!deployment) {
          await recheckCompression(group.id);
          await assertLease();
          deployment = await measurePublicationStep('deployment_finalize', () => finalizeDirectUpload(cloudflare, { account: publication!.account_id, project: publication!.project, branch: publication!.branch, commit: publication!.commit! }, result.direct!, { recover: finalizeMayHaveStarted }));
        }
      }
    }
    if (deployment?.id && publication.deployment_id !== deployment.id) {
      // Media hosts are prepared before an engine deployment; a Pages Git build prepares them below.
      publication = { ...publication, deployment_id: deployment.id, deployment_recorded_at: new Date().toISOString() };
      await store.updateDoc(jobPath, { git_publication: publication });
    }
    if (!deployment || deployment.latest_stage?.name !== 'deploy' || deployment.latest_stage?.status !== 'success') {
      if (deployment?.is_skipped || ['failure', 'canceled'].includes(deployment?.latest_stage?.status)) throw new ConnectionError('The Cloudflare build failed. Open the generated project in Cloudflare → Workers & Pages → Deployments for the build log.', 502, 'customer_build_failed');
      await store.updateDoc(jobPath, { status: 'running', phase: publication.build_engine_revision ? 'distributing static files on Cloudflare' : 'building on Cloudflare' });
      return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'provider');
    }
    if (!job.serving) await measurePublicationStep('serving_observation', () => observePublicationServing(jobPath, { ...publication!, website_host: preparingDomain ? savedDomains.active?.website_host ?? fallback : publication!.website_host }));
    const candidate = new URL(deployment.url);
    if (publication.candidate_verified_id !== deployment.id) {
      if (deployment.uses_functions == null) {
        const read = await readRecordedDeployment(cloudflare, projectRoot, publication);
        if (!read) return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'distributing static files on Cloudflare');
        deployment = read;
      }
      if (!matchingDeployment([deployment], { project: publication.project, commit: publication.commit!, branch: publication.branch })) throw new ConnectionError('Cloudflare returned a different deployment. Retry verification of the generated Git commit.', 409, 'deployment_identity_mismatch');
      // Only a deployment that omits uses_functions needs the project's own static flag and identity.
      if (deployment.uses_functions == null && project === undefined) project = await measurePublicationStep('project_read', () => cloudflare(projectRoot, { missing: true }));
      try { assertSuccessfulStaticDeployment(deployment, project); }
      catch { throw new ConnectionError('Cloudflare has not confirmed that this exact deployment uses static files only. Open the Cloudflare build status before retrying.', 409, 'static_build_verification_required'); }
      if (!publication.build_engine_revision) await clearBuildMediaAccess(cloudflare, projectRoot);
      await releaseBuildAccess();
      if (candidate.protocol !== 'https:' || !candidate.hostname.endsWith(`.${publication.project}.pages.dev`) || candidate.username || candidate.password || candidate.port) throw new Error('Unexpected Cloudflare deployment origin');
      // Saved with the next wait below, never alone: a resumed attempt reuses these checked facts for this id.
      const checkedUnsaved = publication.deployment_checked?.id !== deployment.id;
      if (checkedUnsaved) publication = { ...publication, deployment_checked: { id: deployment.id, url: deployment.url, project_name: deployment.project_name, environment: deployment.environment,
        uses_functions: false, latest_stage: deployment.latest_stage, deployment_trigger: deployment.deployment_trigger, aliases: Array.isArray(deployment.aliases) ? deployment.aliases : [], short_id: deployment.short_id } };
      const checkedUpdate = () => checkedUnsaved ? { git_publication: publication } : {};
      if (preparingDomain && args.versionId === 'main' && domains.cutover_approved_revision !== domains.revision) {
        // Pages has replaced main. Preserve those embedded origins even if a later
        // DNS/certificate check fails; the next content publication must not revert them.
        await assertLease();
        const hosts = { ...domains.desired, website_host: publication.website_host };
        const recorded = await store.compareAndUpdateDoc<DomainConfiguration>(siteDomainConfigPath(args.orgId, args.siteId),
          current => current.state !== 'distributing',
          { published: { hosts, dns_mode: domains.dns_mode, publication_id: publication.publication_id, job_id: args.jobId },
            media_aliases: [...savedDomains.media_aliases, ...(savedDomains.active && !savedDomains.media_aliases.some(alias => samePublicationHosts(alias, savedDomains.active!)) ? [savedDomains.active] : [])] });
        if (!recorded) throw new ConnectionError('Domain settings changed after the main publication. Refresh domain status before switching traffic.', 409, 'domain_revision_conflict');
      }
      if (!await measurePublicationStep('candidate_marker', () => probePublication(candidate.origin, '/.well-known/typeroll/publication.json', publication!.publication_id))) {
        if (checkedUnsaved) await store.updateDoc(jobPath, { git_publication: publication });
        return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'provider');
      }
      if (publication.verification_checks_key && !await measurePublicationStep('candidate_checks', () => verifyCustomerCandidate(args.orgId, jobPath, publication!, candidate.origin))) {
        await store.updateDoc(jobPath, { phase: 'verifying static output on the organization build engine', ...checkedUpdate() }); return await waitForBuild(jobPath, args.orgId, publication.verification_task_key!);
      }
      if (publication.static_checks_key && !await measurePublicationStep('candidate_checks', () => verifyStaticBatch(args.orgId, jobPath, publication!.probe_checks_key ?? publication!.static_checks_key!, candidate.origin, !!publication!.probe_checks_key))) {
        await store.updateDoc(jobPath, { phase: 'verifying static output', ...checkedUpdate() }); return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'provider');
      }
      publication = { ...publication, candidate_verified_id: deployment.id, candidate_prepared_at: publication.candidate_prepared_at ?? new Date().toISOString(),
        deployment_receipt: { id: deployment.id, url: deployment.url, uses_functions: false, latest_stage: deployment.latest_stage, deployment_trigger: deployment.deployment_trigger,
          // Cloudflare's own branch alias: long branch names are shortened, never reconstruct it.
          aliases: Array.isArray(deployment.aliases) ? deployment.aliases : [], short_id: deployment.short_id } };
      await store.updateDoc(jobPath, { git_publication: publication });
    }
    if (preparingDomain && args.versionId === 'main' && domains.cutover_approved_revision !== domains.revision)
      await store.compareAndUpdateDoc<Target>(targetPath, target => target.lease_id === lease, { last_publication: publication });
    await recordPublishingOrigin(args.orgId, args.siteId, candidate.origin, true);
    const frozen = await measurePublicationStep('snapshot_read', () => readSnapshot(args, publication!));
    // Every path passes here before a host is offered or marked live. A Pages Git
    // build stores its media while it deploys; a job resumed from before media
    // receipts existed, or whose preparation never finished, is checked now.
    if (!publication.public_media_receipt && frozen.media_manifest?.entries?.length) {
      const delivery = await measurePublicationStep('media_prepare', () => preparePublicMediaDelivery(args.orgId, frozen.media_manifest, { reuseVerified: !preparingDomain, preparation: publication!.publication_id, domainRevision: publication!.domain_revision, onProgress: mediaCheckProgress }));
      const prepared = await measurePublicationStep('media_receipt_record', () => recordMediaDelivery(publication!, delivery));
      if (!prepared) return await continueMediaCheck(delivery);
      publication = prepared;
    }
    publication = { ...publication, deployment_id: deployment.id, public_media_prepared: true };
    await assertLease();
    await store.updateDoc(jobPath, { git_publication: publication, phase: 'ready to connect domain' });
    const dnsMode = args.versionId === 'main' && domains.desired.website_host ? domains.dns_mode : group.dns_mode;
    // A resumed job's verified preparation is already bound to this unchanged
    // account/project/domain context above. Once traffic and its cache refresh
    // are recorded, public byte verification needs no fresh DNS discovery.
    // Undefined retains recoverPublicationCache's normal DNS lookup on drift;
    // null means DNS is explicitly managed externally.
    const dnsRequired = !publication.website_preparation || !publication.traffic_applied || publication.cache_purged_deployment !== deployment.id || !publication.cache_purged_hosts?.includes(publication.website_host) || becomesLive(publication);
    const dns = dnsMode === 'automatic' ? dnsRequired ? await measurePublicationStep('domain_prepare', () => hostingDns(args.orgId, group.id, publication!.website_host)) : undefined : null;
    const preparation = publication.website_preparation ?? await measurePublicationStep('domain_prepare', () => preparePagesDomain(cloudflare, { accountId: publication!.account_id, project: publication!.project,
      branch: publication!.branch, deployment: publication!.deployment_receipt ?? deployment, hostname: publication!.website_host,
      configureTraffic: !preparingDomain && domains.cutover_approved_revision !== domains.revision, dnsProvider: dns?.provider, dnsAccountId: dns?.accountId,
      dnsMode, orgId: args.orgId }));
    let mediaPreparation: import('./domain-provider').DomainPreparation | null = null;
    let mediaDns: Awaited<ReturnType<typeof hostingDns>> | null | undefined = null;
    const mediaManifest = frozen.media_manifest;
    if (mediaManifest?.delivery === 'static' && mediaManifest.media_host !== publication.website_host) {
      const mediaDnsRequired = !publication.media_preparation || !publication.traffic_applied || publication.cache_purged_deployment !== deployment.id || !publication.cache_purged_hosts?.includes(mediaManifest.media_host);
      mediaDns = domains.dns_mode === 'automatic' ? mediaDnsRequired ? await measurePublicationStep('domain_prepare', () => hostingDns(args.orgId, group.id, mediaManifest.media_host)) : undefined : null;
      const mediaAccess = mediaDns;
      mediaPreparation = publication.media_preparation ?? await measurePublicationStep('domain_prepare', () => preparePagesDomain(cloudflare, { accountId: publication!.account_id, project: publication!.project,
        branch: publication!.branch, deployment: publication!.deployment_receipt ?? deployment, hostname: mediaManifest.media_host, dnsMode: domains.dns_mode,
        dnsProvider: mediaAccess?.provider, dnsAccountId: mediaAccess?.accountId, configureTraffic: !preparingDomain && domains.cutover_approved_revision !== domains.revision, orgId: args.orgId }));
    }
    if (args.versionId === 'main' && !sameRedirectHosts({ ...domains.desired, redirect_hosts: publication.redirect_hosts }, domains.desired)) {
      publication = { ...publication, redirect_hosts: domains.desired.redirect_hosts ?? [], redirect_preparations: null };
      await store.updateDoc(jobPath, { git_publication: publication });
    }
    // Redirect hosts never reach Pages: a zone redirect rule answers them once their record is proxied.
    const redirectPreparations: RedirectPreparation[] = publication.redirect_preparations ?? (publication.redirect_hosts?.length
      ? await prepareRedirectHosts(args.orgId, group.id, { hosts: publication.redirect_hosts, target: publication.website_host, dnsMode, configureTraffic: !preparingDomain && domains.cutover_approved_revision !== domains.revision, siteId: args.siteId })
      : []);
    const redirectBlockers = redirectPreparations.map(redirectApprovalBlocker).filter((blocker): blocker is { code: string; message: string } => Boolean(blocker));
    if (preparation.action === 'verify' && preparation.certificate_ready) {
      publication = { ...publication, website_preparation: preparation, ...(mediaPreparation?.action === 'verify' && mediaPreparation.certificate_ready ? { media_preparation: mediaPreparation } : {}) };
      await store.updateDoc(jobPath, { git_publication: publication });
    }
    if (redirectPreparations.length && !publication.redirect_preparations && redirectPreparations.every(item => item.action === 'verify')) {
      publication = { ...publication, redirect_preparations: redirectPreparations };
      await store.updateDoc(jobPath, { git_publication: publication });
    }
    const requirements = [...preparation.requirements, ...redirectPreparations.flatMap(item => item.requirements)];
    if (preparingDomain && args.versionId === 'main' && domains.cutover_approved_revision !== domains.revision) {
      // Main already serves this artifact. Verify the existing address before offering DNS activation.
      const currentHost = savedDomains.active?.website_host ?? fallback;
      const currentOrigin = `https://${currentHost}`;
      const markerReady = await probePublication(currentOrigin, '/.well-known/typeroll/publication.json', publication.publication_id);
      if (!markerReady || (publication.static_checks_key && !await verifyStaticBatch(args.orgId, jobPath, publication.probe_checks_key ?? publication.static_checks_key, currentOrigin, !!publication.probe_checks_key, true))) {
        await store.updateDoc(jobPath, { phase: 'verifying replacement at the current address' });
        // The current address serves this artifact; a stale cached file there gets the same path-scoped refresh as a normal publication.
        if (markerReady) await recoverPublicationCache(args.orgId, jobPath, publication, currentOrigin);
        return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'verifying replacement at the current address');
      }
      const previousPreparations = await preparePreviousHosts(args.orgId, group.id, (frozen.previous_website_hosts ?? []).filter((host: string) => !publication?.redirect_hosts?.includes(host) && host !== domains.desired.media_host), publication.website_host, cloudflare, publication.account_id, publication.project);
      const finished = new Date().toISOString();
      const hosts = { ...domains.desired, website_host: publication.website_host };
      const matchesDesired = samePublicationHosts(savedDomains.desired, hosts) && sameRedirectHosts(savedDomains.desired, hosts);
      const windowCandidate = validationWindowAllowed(preparation);
      const ready = (!preparation.validation_blocker || windowCandidate) &&
        (preparation.certificate_ready || preparation.has_existing_traffic === false || windowCandidate) && !redirectBlockers.length &&
        (!mediaPreparation || mediaPreparation.certificate_ready || mediaPreparation.has_existing_traffic === false);
      if (!await releaseStagedBulkRedirects({ org: args.orgId, account: publication.account_id, site: args.siteId, version: sharedPreview ? SITE_PREVIEW_TARGET : args.versionId,
        host: publication.website_host, publication: publication.publication_id, job: jobPath })) {
        return await waitForPublicationCondition(jobPath, 'releasing staged static redirect overflow');
      }
      const recorded = await store.compareAndUpdateDoc<DomainConfiguration>(siteDomainConfigPath(args.orgId, args.siteId), current => current.revision === savedDomains.revision && current.state !== 'distributing', {
        published: { hosts, dns_mode: domains.dns_mode, publication_id: publication.publication_id, job_id: args.jobId },
        ...(matchesDesired ? { media_preparation: mediaPreparation, preparation, state: ready ? 'ready_to_switch' : 'preparing',
          redirect_preparations: redirectPreparations.length ? redirectPreparations : null, previous_host_preparations: previousPreparations,
          candidate: { source_publication_id: publication.source_publication_id ?? null, id: publication.publication_id, revision: publication.domain_revision, commit: publication.commit,
            deployment_id: deployment.id, sitewide_noindex: frozen.settings?.sitewide_noindex === true, robots_blocked: frozen.robots_blocked === true, verified_at: finished, job_id: args.jobId } } : {}),
        cutover_approved_revision: null, approved_preparation: null, approved_media_preparation: null, approved_redirect_preparations: null, approved_previous_host_preparations: null, approved_validation_window: null,
      });
      if (!recorded) throw new ConnectionError('Domain settings changed while publishing. Refresh the domain status before switching traffic.', 409, 'domain_revision_conflict');
      await store.compareAndUpdateDoc<Target>(targetPath, target => target.lease_id === lease, { last_publication: publication });
      await store.updateDoc(paths.version(args.orgId, args.siteId, args.versionId), { last_deployed_at: finished, last_deployed_content_at: publication.content_cutoff, deploy_url: `https://${currentHost}`, ...liveFormProtection(publication) });
      if (savedDomains.candidate?.job_id && savedDomains.candidate.job_id !== args.jobId) await store.compareAndUpdateDoc<any>(paths.deploy(args.orgId, args.siteId, savedDomains.candidate.job_id),
        previous => previous.status === 'running' && previous.phase === 'awaiting domain cutover approval',
        { status: 'succeeded', phase: 'replaced by newer publication', finished_at: finished });
      // This publication now serves the current address: check its images once.
      const media = await afterPublicationMediaCheck(currentHost, domains.desired);
      await store.updateDoc(jobPath, { phase: matchesDesired ? 'awaiting domain cutover approval' : media.failing ? MEDIA_NOT_SERVED_PHASE : 'published at current address', deploy_url: `https://${currentHost}`,
        dns_requirements: requirements, validation_blocker: windowCandidate ? preparation.validation_blocker : null, ...media.fields,
        ...(media.failing ? { verification_message: media.message } : {}),
        ...(!matchesDesired ? { status: 'succeeded', finished_at: finished } : {}) });
      await refreshLiveListsAfterPublication(args.orgId, args.siteId, args.versionId);
      terminal = !matchesDesired;
      parkedCandidate = matchesDesired;
      return 'ran';
    }
    if (!publication.bulk_redirects && publicationRedirectOverflow(frozen).length) {
      throw new ConnectionError('The publication is missing its verified static redirect overflow plan. Retry the full publication.', 409, 'bulk_redirect_plan_missing');
    }
    if (preparingDomain && !publication.traffic_applied && publication.bulk_redirects && !await prepareBulkRedirects({ org: args.orgId, account: publication.account_id,
      site: args.siteId, version: sharedPreview ? SITE_PREVIEW_TARGET : args.versionId, host: publication.website_host, publication: publication.publication_id, job: jobPath },
      await readBulkPlan(jobPath, publication.bulk_redirects), cloudflare)) {
      return await waitForPublicationCondition(jobPath, 'preparing static redirect overflow before traffic switch');
    }
    if (preparingDomain && !publication.traffic_applied) await armDomainCutover(args.orgId, args.siteId, group.id, domains);
    const approvedRedirects = preparingDomain && !publication.traffic_applied && domains.cutover_approved_revision === domains.revision && domains.dns_mode === 'automatic'
      ? (domains.approved_redirect_preparations ?? []).filter(item => item.zone_id) : [];
    const redirectDns = new Map<string, Awaited<ReturnType<typeof hostingDns>>>();
    // Rules first: they do nothing until a record is proxied, and a missing permission stops here before any traffic changes.
    for (const approved of approvedRedirects) {
      const access = await hostingDns(args.orgId, group.id, approved.hostname);
      redirectDns.set(approved.hostname, access);
      await ensureApprovedRedirectRule(journaledDomainProvider(access.provider, args.orgId, args.siteId, publication.publication_id, approved.hostname), approved);
      await recordDomainCutover(args.orgId, args.siteId, publication.publication_id, approved.hostname);
    }
    if (preparingDomain && !publication.traffic_applied && domains.cutover_approved_revision === domains.revision && domains.approved_preparation && domains.dns_mode === 'automatic') {
      await applyPreparedTraffic(journaledDomainProvider(dns!.provider, args.orgId, args.siteId, publication.publication_id, domains.approved_preparation.hostname), domains.approved_preparation, { acceptValidationWindow: domains.approved_validation_window === true });
      await recordDomainCutover(args.orgId, args.siteId, publication.publication_id, domains.approved_preparation.hostname);
    }
    if (preparingDomain && !publication.traffic_applied && domains.cutover_approved_revision === domains.revision && domains.approved_media_preparation && mediaDns) {
      await applyPreparedTraffic(journaledDomainProvider(mediaDns.provider, args.orgId, args.siteId, publication.publication_id, domains.approved_media_preparation.hostname), domains.approved_media_preparation);
      await recordDomainCutover(args.orgId, args.siteId, publication.publication_id, domains.approved_media_preparation.hostname);
    }
    for (const approved of approvedRedirects) {
      await applyRedirectTraffic(journaledDomainProvider(redirectDns.get(approved.hostname)!.provider, args.orgId, args.siteId, publication.publication_id, approved.hostname), approved);
      await recordDomainCutover(args.orgId, args.siteId, publication.publication_id, approved.hostname);
    }
    const bulkRules = await measurePublicationStep('redirect_plan', () => readBulkPlan(jobPath, publication!.bulk_redirects));
    const bulkContext = { org: args.orgId, account: publication.account_id, site: args.siteId, version: sharedPreview ? SITE_PREVIEW_TARGET : args.versionId,
      host: publication.website_host, publication: publication.publication_id, job: jobPath };
    if (!await measurePublicationStep('bulk_activate', () => prepareBulkRedirects(bulkContext, bulkRules, cloudflare, true))) {
      await store.updateDoc(jobPath, { phase: 'activating static redirect overflow' });
      return await waitForPublicationCondition(jobPath, 'activating static redirect overflow');
    }
    if (!publication.traffic_applied || !publication.bulk_activated) {
      publication = { ...publication, traffic_applied: true, bulk_activated: true };
      await store.updateDoc(jobPath, { git_publication: publication });
    }
    {
      const purgedHosts = publication.cache_purged_deployment === deployment.id ? publication.cache_purged_hosts ?? [] : [];
      const targets = [
        ...(dns && preparation.certificate_ready && preparation.zone_id ? [{ provider: dns.provider, zoneId: preparation.zone_id, host: publication.website_host }] : []),
        ...(mediaDns && mediaPreparation?.certificate_ready && mediaPreparation.zone_id ? [{ provider: mediaDns.provider, zoneId: mediaPreparation.zone_id, host: mediaPreparation.hostname }] : []),
      ];
      for (const target of targets) {
        if (purgedHosts.includes(target.host)) continue;
        if (!await purgePublicationHost(target.provider, target.zoneId, target.host)) {
          await store.updateDoc(jobPath, { phase: 'waiting for Cloudflare cache refresh' });
          return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'provider');
        }
        purgedHosts.push(target.host);
        publication = { ...publication, cache_purged_deployment: deployment.id, cache_purged_hosts: purgedHosts };
        await store.updateDoc(jobPath, { git_publication: publication });
      }
    }
    if (mediaPreparation && !await probePublication(`https://${mediaPreparation.hostname}`, '/.well-known/typeroll/publication.json', publication.publication_id)) {
      await store.updateDoc(jobPath, { phase: 'distributing media', dns_requirements: mediaPreparation.requirements });
      return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'provider');
    }
    // The host is not live while Pages does not serve it, whatever answers it now (CH-07).
    const pagesPending = becomesLive(publication) ? await pagesDomainGate(publication, cloudflare, dns && preparation.zone_id ? { provider: dns.provider, zoneId: preparation.zone_id } : null) : null;
    // A reachable pages.dev build is evidence, not the customer's public URL.
    if (pagesPending || !await measurePublicationStep('public_marker', () => probePublication(`https://${publication!.website_host}`, '/.well-known/typeroll/publication.json', publication!.publication_id, { observe: async result => {
      await store.updateDoc(jobPath, { public_probe: result });
      if (!result.ready) console.info(JSON.stringify({ event: 'customer_publication_pending', site_id: args.siteId, job_id: args.jobId, ...result }));
    } }))) {
      // A version's test address that Cloudflare has activated, with a
      // certificate, yet still does not serve a build Cloudflare serves on its
      // own branch alias, is not going to recover by waiting: say what to fix
      // instead of observing for 45 minutes. Certificate issuance itself may
      // take longer and keeps waiting.
      if (preparation.certificate_ready && !pagesPending) await assertTestAddressReachable(publication);
      const validationWindow = domains.approved_validation_window === true && domains.cutover_approved_revision === domains.revision && !preparation.certificate_ready;
      const restore = (domains.approved_preparation?.previous_records ?? []).map(record => `${record.type} ${record.name} ${record.content} (${record.proxied ? 'proxied' : 'DNS only'})`).join(', ');
      const pagesNote = pagesPending ? ` ${pagesPending.message}` : '';
      // The host already serves this publication; only Cloudflare's activation of the address is awaited.
      if (pagesPending?.activating) {
        await store.updateDoc(jobPath, { phase: addressActivatingPhase(publication.website_host), dns_requirements: preparation.requirements, verification_message: pagesPending.message });
        return await waitForPublicationCondition(jobPath, addressActivatingPhase(publication.website_host));
      }
      await store.updateDoc(jobPath, { phase: validationWindow ? `waiting for Cloudflare to validate ${publication.website_host} after the approved switch` : pagesPending ? `waiting for Cloudflare Pages to validate ${publication.website_host}` : preparation.action === 'verify' ? 'distributing' : 'awaiting domain setup', dns_requirements: preparation.requirements,
        ...(validationWindow ? { verification_message: `${publication.website_host} now points at Cloudflare Pages and does not answer until Cloudflare validates it. If it is not live within ${domains.validation_timeout_minutes ?? DEFAULT_VALIDATION_TIMEOUT_MINUTES} minutes of the traffic switch, Typeroll restores the saved records unless they have been edited since. Previous destination: ${restore || 'no previous record'}.${pagesNote} Public verification will retry automatically.` }
          : pagesPending ? { verification_message: `${pagesPending.message} Public verification will retry automatically.` } : {}) });
      return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'provider');
    }
    if (publication.static_checks_key) {
      for (const origin of [...new Set([`https://${publication.website_host}`, ...(mediaPreparation ? [`https://${mediaPreparation.hostname}`] : [])])]) {
        if (!await measurePublicationStep('public_static_checks', () => verifyStaticBatch(args.orgId, jobPath, publication!.probe_checks_key ?? publication!.static_checks_key!, origin, !!publication!.probe_checks_key, true))) {
          await store.updateDoc(jobPath, { phase: 'waiting for updated static files' });
          await recoverPublicationCache(args.orgId, jobPath, publication, origin, origin === `https://${publication.website_host}` ? dns : mediaDns);
          return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'provider');
        }
      }
    }
    if (await measurePublicationStep('redirect_verify', () => pendingRedirect(jobPath, publication!, redirectPreparations))) return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'provider');
    // An approved switch goes live only when every host answers from the platform on every probed address.
    if (preparingDomain && args.versionId === 'main' && domains.cutover_approved_revision === domains.revision &&
      await measurePublicationStep('redirect_verify', () => pendingHostProbes(jobPath, publication!))) return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'provider');
    // A preflight that deferred the proxy requirement to the cutover is enforced once traffic switched: a DNS-only
    // website record leaves every Bulk Redirect silently inactive, so the host is not marked live like that.
    const deferredProxy = (await store.getDoc<GitJob>(jobPath))?.bulk_redirect_record;
    if (bulkRules.length && deferredProxy?.status === 'proxied_at_cutover' && !deferredProxy.verified_at) {
      const issue = await measurePublicationStep('redirect_verify', () => bulkRedirectCutoverIssue(cloudflare, publication!.account_id, publication!.website_host, deferredProxy.count, dnsMode));
      if (issue) {
        await store.updateDoc(jobPath, { phase: BULK_PROXY_PHASE, verification_message: `${issue.message} ${issue.next_step}`, bulk_redirect_record: { ...deferredProxy, issue } });
        return await waitForPublicationCondition(jobPath, BULK_PROXY_PHASE);
      }
      await store.updateDoc(jobPath, { bulk_redirect_record: { ...deferredProxy, issue: null, verified_at: new Date().toISOString() }, ...(deferredProxy.issue ? { verification_message: null } : {}) });
    }
    const overflow = bulkRules.length ? await measurePublicationStep('redirect_verify', () => inspectBulkRedirects(bulkContext, bulkRules)) : null;
    const redirects = overflow?.status ?? 'verified';
    // Counts of new or changed rules checked and of rules reused from the last verified publication's receipt.
    if (overflow) await store.updateDoc(jobPath, { redirect_overflow_checks: { total: overflow.total, changed: overflow.changed, checked: overflow.changed_checked, reused: overflow.reused + overflow.sampled, sampled: overflow.sampled,
      ...(redirects === 'verified' ? { checked_at: new Date().toISOString() } : {}) },
      ...(redirects === 'verified' ? {} : { phase: overflow.phase }) });
    if (redirects !== 'verified') {
      // Checked rules are progress: continue at once. Only a batch that does not answer yet waits on the backoff.
      if (redirects === 'progress') return await schedulePublication(jobPath, 'verifying static redirect overflow');
      return await waitForPublicationCondition(jobPath, 'verifying static redirect overflow');
    }
    // Fallback when the preparation could not verify the rule ahead (external DNS, a missing permission, a host proxied
    // elsewhere or a rule that still served the live host): the switch froze no-transform. Once it makes the host live,
    // the same check as a normal publication ensures and verifies the host's Configuration Rule, so the next publication
    // is sent compressed, and records why (a missing permission exactly as a normal publication does). Never stops the switch.
    const switchedCompression = (await store.getDoc<GitJob>(jobPath))?.transport_compression;
    if (preparingDomain && becomesLive(publication) && switchedCompression?.state !== 'enabled' && switchedCompression?.state !== 'degraded') {
      try {
        const compression = await measurePublicationStep('compression_prepare', () => prepareTransportCompression({
          orgId: args.orgId, siteId: args.siteId, groupId: group.id, versionId: args.versionId, host: publication!.website_host, fallbackHost: fallback,
          activeHost: publication!.website_host, preparingDomain: false, dnsMode: domains.dns_mode, previousHosts: null, dryRun: args.dryRun === true, jobPath, beforeWrite: assertLease }));
        await assertLease();
        await store.updateDoc(jobPath, { transport_compression: { ...switchedHostCompression(compression.report, frozen.transport_compression?.hosts, publication.website_host),
          ...(switchedCompression?.pages_dev ? { pages_dev: switchedCompression.pages_dev } : {}) } });
      } catch (error) {
        if (leaseLost || (error instanceof ConnectionError && error.code === 'publication_lease_lost')) throw error;
        logSkipped('customer-runner/executePublicationAttempt/switchedHostCompression', error);
      }
    }
    // One read of the live home page, the heaviest other page and one own stylesheet or script (picked from this build's
    // file list) records whether they are sent compressed and how large they are; it never fails the publication.
    // Once per publication, never repeated. The readiness report reads what was recorded instead of measuring again.
    const compressionReport = (await store.getDoc<GitJob>(jobPath))?.transport_compression as TransportCompressionReport | null | undefined;
    if (args.versionId === 'main' && compressionReport && compressionReport.code !== 'domain_not_active' && !compressionReport.observed) {
      const observation = await measurePublicationStep('compression_prepare', async () =>
        observePublicationCompression(publication!.website_host, await publicationCompressionTargets(args.orgId, publication!.static_checks_key)));
      await assertLease();
      await store.updateDoc(jobPath, { transport_compression: withCompressionObservation(compressionReport, observation) });
    }
    // External iframes: whether each one may be shown on this host, read once. Never fails the publication.
    if (!(await store.getDoc<GitJob>(jobPath))?.embed_checks) {
      const embeds = await measurePublicationStep('compression_prepare', () => checkPublicationEmbeds(frozen, publication!.website_host).catch(fallBack('customer-runner/executePublicationAttempt/checkPublicationEmbeds', null)));
      if (embeds) { await assertLease(); await store.updateDoc(jobPath, { embed_checks: embeds }); }
    }
    return await finishPublication(publication, domains, frozen);
  } catch (caught) {
    let error: unknown = caught;
    const target = await store.getDoc<Target>(targetPath);
    if (leaseLost || target?.lease_id !== lease || target.lease_until <= Date.now()) return 'deferred';
    const failedJob = await store.getDoc<GitJob>(jobPath);
    const served = failedJob?.git_publication?.deployment_id ? await observePublicationServing(jobPath, failedJob.git_publication) : undefined;
    const transportCode = (error as any)?.code;
    const temporary = error instanceof ProviderTransportError ||
      (error instanceof ProviderError && (error.status === 429 || error.status >= 500)) ||
      // Another Worker release than the one that froze the job took this step (a gradual rollout).
      (error instanceof ConnectionError && error.code === 'publication_renderer_unavailable') ||
      [4, 8, 10, 13, 14, 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(transportCode);
    if (temporary && (failedJob?.coordinator_retries ?? 0) < 5) {
      await assertLease();
      await store.updateDoc(jobPath, { coordinator_retries: (failedJob?.coordinator_retries ?? 0) + 1 });
      console.info(JSON.stringify({ event: 'publication_retry', job_id: args.jobId, phase: failedJob?.phase, code: error instanceof ProviderTransportError ? error.code : 'publication_service_unavailable' }));
      return await waitForPublicationCondition(jobPath, (await store.getDoc<GitJob>(jobPath))?.phase ?? 'provider');
    }
    // A failure a current engine is known to fix: update the engine and build the same frozen source once more.
    const failedPublication = failedJob?.git_publication;
    if (error instanceof ConnectionError && failedPublication?.build_task_key && !failedPublication.static_checks_key && failedJob?.engine_update?.reason !== 'known_failure' &&
        await engineUpdateRetryAllowed(args.orgId, failedPublication.build_provider ?? 'cloudflare', error.code, error.details?.build_diagnostic as BuildDiagnostic | null | undefined)) {
      await assertLease();
      const { [failedPublication.build_task_key]: _signal, ...signals } = (failedJob as any).completion_signals ?? {};
      await store.updateDoc(jobPath, { git_publication: { ...failedPublication, build_task_key: null }, completion_signals: signals, coordinator_retries: 0,
        engine_update: { reason: 'known_failure', state: 'waiting_for_builds', from_revision: failedPublication.build_engine_revision ?? '', requested_at: Date.now(), failure: error.message, failure_code: error.code ?? null } satisfies EngineUpdateRecord,
        phase: 'updating the build engine after a build failure it fixes' });
      console.info(JSON.stringify({ event: 'publication_engine_update_retry', org_id: args.orgId, site_id: args.siteId, job_id: args.jobId, code: error.code }));
      return await waitForPublicationCondition(jobPath, 'build_engine_update');
    }
    let failedReport: BuildTask['seo_report'] | null = null, failedTask: BuildTask | null = null;
    if (failedJob?.git_publication?.build_task_key) {
      failedTask = await store.getDoc<BuildTask>(`${buildTasksPath(args.orgId)}/${failedJob.git_publication.build_task_key}`);
      if (failedTask?.seo_report) await store.updateDoc(jobPath, { seo_report: failedTask.seo_report });
      failedReport = failedTask?.seo_report ?? null;
    }
    // The build stopped at one picture: say which, where it is used and what to do.
    const picture = await unreadableInBuild(args, failedTask, () => readSnapshot(args, failedPublication!));
    if (picture) error = Object.assign(unreadableError([picture]), error instanceof ConnectionError && error.details?.build_diagnostic ? { details: { unreadable_media: [picture], unreadable_media_total: 1, build_diagnostic: error.details.build_diagnostic } } : {});
    const failureCode = error instanceof DerivationError ? 'publication_derivation_failed' : error instanceof ProviderTransportError ? error.code : error instanceof ConnectionError ? error.code : error instanceof ProviderError ? 'provider_request_failed' : 'publication_internal_error';
    // How to resume without building, when that is possible: the kept built site, or verification only.
    const retry = failureRetry(args.jobId, failureCode, failedTask);
    const failure = { stage: failedJob?.phase ?? 'connecting publishing accounts',
      code: failureCode, ...(retry ? { retry } : {}),
      ...(error instanceof DerivationError ? { provider: error.provider } : {}),
      ...(error instanceof ProviderError ? { provider: error.provider, http_status: error.status, provider_codes: error.codes, provider_reason: error.reason, provider_operation: error.operation, provider_error_types: error.errorTypes } : {}),
      ...(error instanceof ConnectionError && error.details?.build_diagnostic ? { diagnostic: error.details.build_diagnostic } : {}),
      ...(error instanceof ConnectionError && Array.isArray(error.details?.missing_media) ? { missing_media: error.details.missing_media, missing_media_total: error.details.missing_media_total } : {}),
      ...(error instanceof ConnectionError && Array.isArray(error.details?.unreadable_media) ? { unreadable_media: error.details.unreadable_media, unreadable_media_total: error.details.unreadable_media_total } : {}),
      ...(error instanceof ConnectionError && Array.isArray(error.details?.missing_extension_markup) ? { missing_extension_markup: error.details.missing_extension_markup } : {}),
      // Every finding that stopped validation, with page, block and field: the message names only the first.
      ...(error instanceof ConnectionError && error.code === 'publication_validation_failed' ? failureValidationIssues(error.details, failedReport) : {}),
      // What to do, and the facts behind it, for agents that read failure rather than job.error.
      ...(error instanceof ConnectionError ? connectionErrorGuidance(error) : {}),
      ...(failedJob?.git_publication ? { hosting_group_id: failedJob.git_publication.hosting_group_id ?? 'default', hosting_account_id: failedJob.git_publication.account_id, project: failedJob.git_publication.project } : {}) };
    // An unclassified error reaches the job only as publication_internal_error: log what it was (ECH7F4UqvST8aaG2uMrB).
    const errorCode = (error as { code?: unknown } | null)?.code;
    const internal = failure.code === 'publication_internal_error' && error instanceof Error ? { error_name: error.name, error_message: redactFailureText(error.message),
      ...(typeof errorCode === 'string' || typeof errorCode === 'number' ? { error_code: errorCode } : {}),
      ...(error.stack ? { stack: redactFailureText(error.stack.split('\n').slice(1, 8).join('\n')) } : {}) } : {};
    console.error(JSON.stringify({ event: 'customer_publication_failed', org_id: args.orgId, site_id: args.siteId, job_id: args.jobId, ...failure, ...internal }));
    const message = error instanceof ProviderError && error.provider === 'Cloudflare' && failure.stage === 'creating Cloudflare Pages project'
      ? projectCreationMessage(error, failedJob?.git_publication)
      : error instanceof DerivationError ? `An app could not prepare publication data (${error.provider}). ${error.message} The live site has not changed.`
      : error instanceof ConnectionError ? error.message : error instanceof ProviderError
      ? `${error.provider} returned HTTP ${error.status}${error.codes.length ? ` (code ${error.codes.join(', ')})` : ''} during ${failure.stage}. ${githubFailureHint(error) || 'Open Publishing to check the connection and retry.'}${providerRequestNote(error)}`
      : `Publishing stopped during ${failure.stage}. Retry the deployment. If it fails again, contact support with deployment ${args.jobId}.`;
    Object.assign(failure, { message });
    let rollbackMessage = '';
    if (failedJob?.git_publication) {
      const cutover = await readDomainCutover(args.orgId, args.siteId, failedJob.git_publication.publication_id);
      if (cutover?.state === 'armed') {
        const rollback = await rollbackDomainCutover(args.orgId, args.siteId, failedJob.git_publication.publication_id);
        rollbackMessage = rollback?.state === 'rolled_back' ? ' Previous DNS was restored automatically.' : ` Automatic rollback needs attention: ${rollback?.errors.join(' ')}`;
        if (rollback?.state === 'rolled_back' && failedJob.git_publication.bulk_redirects) {
          await store.updateDoc(jobPath, { bulk_rollback_required: true, bulk_rollback_error: message + rollbackMessage, failure, phase: 'restoring static redirect overflow' });
          return await waitForPublicationCondition(jobPath, 'restoring static redirect overflow');
        }
      }
    }
    const failedBuild = (await store.getDoc<GitJob>(jobPath))?.git_publication?.build_task_key;
    if (failedBuild) await new OrganizationBuildQueue().cancel(args.orgId, failedBuild);
    // The website may already serve this publication (only bookkeeping stopped): never claim it is unchanged then.
    const live = served?.state === 'live_unverified' && !rollbackMessage;
    const finalMessage = live ? `${withoutUnchangedClaim(message)} ${failedJob!.git_publication!.website_host} already serves this publication, but Typeroll stopped before recording it as live. ${
      VERIFICATION_RETRY_CODES.includes(failure.code ?? '') ? 'Retry verification to finish it.' : 'Publish again to record it.'}`
      : failure.code === 'continuation_budget_exceeded' ? `${message} The website does not serve this publication; publish again.` : message;
    Object.assign(failure, { message: finalMessage + rollbackMessage });
    await store.updateDoc(jobPath, { status: 'failed', phase: failedJob?.bulk_rollback_required ? 'rollback needs attention' : 'failed', finished_at: new Date().toISOString(),
      error: finalMessage + rollbackMessage, verification_message: failedJob?.verification_message ? finalMessage : null, failure });
    terminal = true;
    return 'ran';
  } finally {
    clearInterval(heartbeat);
    await renewal.catch(() => {});
    try { await measurePublicationStep('cleanup_cost', () => recordCustomerCompute(args.orgId, args.siteId, args.jobId, performance.now() - attemptStarted)); }
    catch { console.error(JSON.stringify({ event: 'customer_publication_cost_failed', org_id: args.orgId, site_id: args.siteId, job_id: args.jobId })); }
    if (terminal) await measurePublicationStep('cleanup_access', () => releaseBuildAccess());
    await measurePublicationStep('cleanup_lease', () => store.compareAndUpdateDoc<Target>(targetPath, target => target.lease_id === lease,
      { lease_id: null, lease_until: 0, ...(terminal || parkedCandidate ? { job_id: null } : {}) }));
    if (terminal || parkedCandidate) {
      const { wakePendingSite } = await import('../scheduling/worker');
      await measurePublicationStep('cleanup_wake', () => wakePendingSite(args.orgId, args.siteId));
    }
    // Retention runs once per finished publication, after the lease is free.
    if (terminal) {
      const { pruneSitePublicationSnapshots } = await import('./publication-retention');
      await measurePublicationStep('cleanup_retention', () => pruneSitePublicationSnapshots(args.orgId, args.siteId));
    }
  }
}

/** Drop a claim that the live site did not change; callers add what is actually served. */
export function withoutUnchangedClaim(message: string) {
  return message.replace(/\s*(?:Nothing was published and t|T)he live site (?:is unchanged|has not changed)\./g, '').replace(/;\s*the live site is unchanged(?=\.)/g, '').trim();
}

/** Name the failed provider call and its error types (no ids, paths or provider text) for support. */
function providerRequestNote(error: ProviderError): string {
  if (!error.operation) return '';
  const types = error.errorTypes.map(type => [type.resource, type.code, type.field].filter(Boolean).join(' ')).filter(Boolean);
  return ` Request: ${error.operation}${types.length ? `; ${types.join(', ')}` : ''}.`;
}

/**
 * How long a host that already answers with the publication waits for Cloudflare to report its Pages custom domain
 * active before it is marked live. Cloudflare issues a new custom domain's certificate in about a minute; its API
 * status can stay behind for longer, so the wait is bounded.
 */
export const PAGES_ACTIVATION_WAIT_MS = 3 * 60_000;
type PagesGateIssue = PagesDomainIssue & { /** The host serves the publication; only the activation of the address is awaited. */ activating?: true };
/** The job's phase while a served host waits for Cloudflare to activate its address. */
export const addressActivatingPhase = (host: string) => `activating ${host}`;
const addressActivatingMessage = (host: string, status: string) =>
  `${host} answers with this publication, and Cloudflare is still activating the address: its Pages custom domain is ${status}, so browsers may not be able to connect over HTTPS until its certificate is issued. `
  + `The publication is marked live when Cloudflare reports the address active, or after ${PAGES_ACTIVATION_WAIT_MS / 60_000} minutes at the latest. Nothing needs to be done.`;
const addressUnconfirmedMessage = (host: string, status: string) =>
  `${host} answers with this publication, but Cloudflare still reported its Pages custom domain ${status}, not active, ${PAGES_ACTIVATION_WAIT_MS / 60_000} minutes later. `
  + `If a browser cannot connect over HTTPS yet, the certificate of the address is still being issued: see Cloudflare → Workers & Pages → the project → Custom domains.`;

export const MEDIA_NOT_SERVED_PHASE = 'images not served';
/** After a switch, while Bulk Redirects wait for the website record to be proxied (bulk_redirect_record.issue). */
export const BULK_PROXY_PHASE = 'waiting for the website record to be proxied';
/** A finished publication whose previous address is neither redirected nor blocked from indexing. */
export const PREVIOUS_HOST_UNPROTECTED_PHASE = 'previous address unprotected';
/** How long maintenance after go-live waits for a previous address to show its 301 or noindex (caches, rule propagation). */
export const PREVIOUS_HOST_MAINTENANCE_WAIT_MS = 10 * 60_000;

function unprotectedPreviousMessage(hosts: Array<{ host: string; message: string }>) {
  return `The website serves this publication, but ${hosts.map(item => item.host).join(', ')} ${hosts.length === 1 ? 'is' : 'are'} neither redirected nor blocked from indexing. ${hosts[0].message} `
    + 'Check the previous addresses in Publishing → Domains, then repair them (repair_previous_host_redirects).';
}

/**
 * Once a publication serves its address, read its home page and request the
 * images it references. One check per publication, nothing scheduled: a host
 * that does not serve them (an unattached media host, a removed custom domain)
 * shows on the job at once. An inconclusive read reports nothing.
 */
async function afterPublicationMediaCheck(host: string, embedded?: { website_host: string | null; media_host: string | null }): Promise<{ failing: boolean; message: string; fields: Record<string, unknown> }> {
  // Before a domain switch the page already names its future hosts, whose DNS points elsewhere.
  const awaitingHosts = embedded?.website_host && embedded.website_host !== host ? [embedded.website_host, embedded.media_host].filter((item): item is string => !!item) : [];
  const result = await checkLiveMedia(host, ...(awaitingHosts.length ? [{ awaitingHosts }] : [])).catch(fallBack('customer-runner/afterPublicationMediaCheck/checkLiveMedia', null));
  if (!result || result.status === 'inconclusive') return { failing: false, message: '', fields: {} };
  const first = result.failing[0];
  const fields = { media_check: { status: result.status, checked: result.checked, failing: result.failing,
    ...(result.waiting?.length ? { waiting: result.waiting, message: `The sharing image is at the future address and is served once its DNS points at the site: ${result.waiting[0].url}. Nothing needs fixing.` } : {}),
    checked_at: new Date().toISOString() } };
  if (!first) return { failing: false, message: '', fields };
  return { failing: true, fields,
    message: `${result.failing.length} of ${result.checked} images on the home page are not served (${first.http_status ? `HTTP ${first.http_status}` : first.error ?? 'no response'}): ${first.url}. Check the media host in Publishing, then publish again.` };
}

/** How long an activated test address may fail while its build already answers on the branch alias. Not the build time: it starts once the build is verified. */
export const TEST_ADDRESS_GRACE_MS = 10 * 60_000;

async function assertTestAddressReachable(publication: { branch?: string; project?: string; website_host?: string; publication_id: string;
  candidate_prepared_at?: string; deployment_receipt?: any }, now = Date.now()) {
  if (!publication.branch || publication.branch === 'main' || !publication.project || !publication.website_host || !publication.candidate_prepared_at) return;
  if (now - Date.parse(publication.candidate_prepared_at) < TEST_ADDRESS_GRACE_MS) return;
  const alias = pagesBranchHost(publication.project, publication.branch, publication.deployment_receipt);
  if (!await probePublication(`https://${alias}`, '/.well-known/typeroll/publication.json', publication.publication_id)) return;
  throw new ConnectionError(`The build is published and answers at https://${alias}, but its test address ${publication.website_host} still does not serve it after ${TEST_ADDRESS_GRACE_MS / 60_000} minutes. `
    + `Point ${publication.website_host} at ${alias} (CNAME, proxied) and publish the version again. The test address was not marked live.`,
  409, 'test_address_unreachable', { test_address: publication.website_host, branch_alias: alias });
}


