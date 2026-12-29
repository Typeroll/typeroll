import { fallBack, logSkipped } from '../runtime/error-log';
import { bulkRedirectOutlook } from './bulk-redirect-outlook';
import { readPreviousHosts, repairPreviousHostRedirects } from './previous-hosts';
import { assertSiteNotMigrating, retainedSourceProjects } from './hosting-migration-guard';
import { buildMigrationLaunchReport } from '../migration-launch-report';
import { Resolver } from 'node:dns/promises';
import { paths } from '@typeroll/shared';
import { checkPagesRedirects, PAGES_REDIRECT_LIMITS } from '@typeroll/shared';
import { getStore } from '../datastore';
import { getSiteDomains, saveSiteDomains, approveDomainCutover, DEFAULT_VALIDATION_TIMEOUT_MINUTES } from './domain-config';
import { domainChangeImpact } from './domain-impact';
import { candidateAwaitsApproval, endedDistribution, prepareDomainTransition, readSiteDomainsFresh, refreshWaitingCandidate } from './domain-transition';
import { checkPublicationHosts, liveWebsiteRecordCheck, previousHostSaasCheck, previousHostSwitchPending, siteZoneSources, withHostPlan, withPreviousHostChecks } from './host-checks';
import { clearStalePreparation, stalePreparationStatus } from './stale-preparation';
import { plannedWwwRedirectCheck, withImplicitRedirectChecks, withImplicitRedirects } from './www-redirect';
import { findPagesProjectWithDomain, findZone, pagesDomainTakenError } from './domain-provider';
import { publishingReadiness } from './readiness';
import { resolvePublicationVersion } from './publication-version';
import { cloudflarePermissionReport } from './cloudflare-capabilities';
import { siteHostingGroup } from './hosting-groups';
import { readDomainCutover, requestDomainRollback } from './domain-cutover-journal';
import { ConnectionError } from './connections';
import { ProviderError } from './providers.mjs';
import { hiddenLaunchAccepted, launchRobotsFindings, launchRobotsMessage } from './launch-robots';
import { pagesDomainAlarm, refreshServingAlarm, retryPagesValidation, servingAlarm, SERVING_CHECK_OFFSETS_MINUTES } from './serving-check';

/** `info`: a fact about the site that asks for nothing. */
type Check = { id: string; status: 'ready' | 'waiting' | 'action_required' | 'external' | 'info'; message: string; details?: unknown };

/**
 * One site-scoped contract for the portal and external agents. No read starts a publication or edits DNS.
 * A candidate that waits for approval with a preparation that is not ready is re-read from Cloudflare first
 * (readSiteDomainsFresh), so the checks and next_action never rest on a stale preparation.
 */
export async function readDomainGuide(org: string, site: string) {
  const config = await refreshServingAlarm(org, site, await readSiteDomainsFresh(org, site)), group = await siteHostingGroup(org, site);
  const checks: Check[] = [];
  const sources = await siteZoneSources(org, site);
  const checkedHosts = await withHostPlan(await checkPublicationHosts(config.desired, config.dns_mode, sources), config, sources);
  const hosts = withImplicitRedirectChecks(withPreviousHostChecks(checkedHosts, config), config);
  checks.push({ id: 'hosting_account', status: sources.some(source => source.account === 'hosting') ? 'ready' : 'action_required', message: sources.some(source => source.account === 'hosting') ? 'The Hosting Group account is connected.' : 'Connect Cloudflare in Organization → Publishing.', details: { hosting_group_id: group.id, account_id: sources.find(source => source.account === 'hosting')?.accountId ?? null } });
  checks.push({ id: 'host_requirements', status: hosts.blockers.length ? 'action_required' : hosts.warnings.length ? 'waiting' : config.desired.website_host ? 'ready' : 'action_required', message: hosts.blockers[0]?.message ?? hosts.warnings[0]?.message ?? (config.desired.website_host ? 'The website and redirect hosts are supported.' : 'Save the future website address.'), details: hosts });
  // Before a switch: what keeps the www counterpart from redirecting afterwards. Listed with its redirect below.
  const plannedWww = await plannedWwwRedirectCheck(config, sources);
  // A counterpart without a decision is a blocker of its own (host_decision below).
  const www = plannedWww && !hosts.plan?.undecided.includes(plannedWww.host) ? plannedWww : null;
  if (www) hosts.warnings.push(www);
  // Every host of the domain that answers today, with its decision. Before a switch, an undecided host blocks it.
  for (const host of hosts.plan?.hosts ?? []) {
    if (host.decision === 'website') continue;
    const undecided = hosts.plan!.undecided.includes(host.host);
    const blocker = hosts.blockers.find(item => item.code === 'host_decision_required' && item.host === host.host);
    if (host.decision === 'undecided' && !undecided) continue;
    checks.push({ id: `host_decision:${host.host}`, status: blocker ? 'action_required' : undecided ? 'waiting' : 'ready',
      message: blocker ? `${blocker.message} ${blocker.remedy}` : undecided ? `${host.host} answers today and has no decision. It must have one before the next change of the website or redirect hosts.`
        : host.decision === 'excluded' ? `${host.host} is left out of the domain switch: ${host.reason}`
        : host.decision === 'redirect' ? `${host.host} redirects to ${config.desired.website_host}${host.source === 'default' ? ' (default www redirect, verified)' : ' and switches in the same approval'}.`
        : host.decision === 'media' ? `${host.host} is the media host.` : `${host.host} is an earlier website address with its own redirect.`,
      details: { kind: host.kind, decision: host.decision, source: host.source ?? null, reason: host.reason ?? null, points_to: host.points_to, records: host.records ?? null, answers: host.answers ?? null, blocking: Boolean(blocker) } });
  }
  // A previous host's Cloudflare for SaaS hostname blocks Pages validation until it is removed there (CH-07).
  const saasHost = previousHostSwitchPending(config) ? await previousHostSaasCheck(config.desired.website_host!) : null;
  if (saasHost) {
    hosts.warnings.push(saasHost);
    checks.push({ id: `previous_host_saas:${saasHost.host}`, status: 'external', message: saasHost.message, details: { code: saasHost.code, provider: saasHost.provider } });
  }
  // A live website host with a DNS-only record under automatic DNS: a note that asks for nothing, added after
  // host_requirements was decided so it never changes that check or can_prepare.
  const dnsOnly = await liveWebsiteRecordCheck(config, sources, checkedHosts);
  if (dnsOnly) {
    hosts.notes = [dnsOnly];
    checks.push({ id: `website_record_not_proxied:${dnsOnly.host}`, status: 'info',
      message: `${dnsOnly.message} ${dnsOnly.remedy}`, details: { code: dnsOnly.code, remedy: dnsOnly.remedy ?? null, records: dnsOnly.records ?? [], zone: dnsOnly.zone?.name ?? null, blocking: false } });
  }
  for (const host of hosts.hosts) {
    const source = sources.find(source => source.account === host.zone?.account);
    if (!source || !host.zone) continue;
    const zone = await findZone(source.provider, source.accountId, host.host);
    if (!zone) continue;
    try {
      const resolver = new Resolver({ timeout: 3000, tries: 1 });
      const actual = (await resolver.resolveNs(zone.name)).map(value => value.toLowerCase().replace(/\.$/, '')).sort();
      const expected = [...zone.name_servers ?? []].map(value => value.toLowerCase().replace(/\.$/, '')).sort();
      checks.push({ id: `nameservers:${host.host}`, status: expected.length && JSON.stringify(actual) === JSON.stringify(expected) ? 'ready' : 'action_required',
        message: `At your registrar, use these nameservers for ${zone.name}: ${expected.join(', ') || 'not yet assigned'}. Keep all existing mail and website records DNS only until reviewed.`, details: { actual, expected } });
    } catch { checks.push({ id: `nameservers:${host.host}`, status: 'waiting', message: `Nameservers for ${zone.name} could not be verified. Retry the check; no registrar changes were made.` }); }
    try {
      const packs = await source.provider(`/zones/${zone.id}/ssl/verification`);
      const active = Array.isArray(packs) && packs.some((pack: any) => pack.certificate_status === 'active' && (!pack.hosts || pack.hosts.includes(host.host) || pack.hosts.includes(`*.${zone.name}`) && host.host.split('.').length === zone.name.split('.').length + 1));
      checks.push({ id: `certificate:${host.host}`, status: active ? 'ready' : 'waiting', message: active ? `Cloudflare reports an active edge certificate for ${host.host}.` : `Wait for Cloudflare to issue the edge certificate for ${host.host}. Existing traffic stays in place.` });
    } catch (error) {
      // Typeroll does not request SSL read permission, so OAuth connections are denied here. Fall back to
      // Cloudflare's documented issuance window, as redirect preparation does.
      if (!(error instanceof ProviderError && [401, 403].includes(error.status))) {
        checks.push({ id: `certificate:${host.host}`, status: 'waiting', message: `Cloudflare did not return certificate status for ${host.host}. Retry the check; existing traffic stays in place.` });
        continue;
      }
      const activated = zone.activated_on ? Date.parse(zone.activated_on) : NaN;
      const expected = Number.isFinite(activated) && Date.now() - activated > 24 * 3_600_000;
      checks.push({ id: `certificate:${host.host}`, status: expected ? 'ready' : 'waiting', details: { source: 'zone_activation' },
        message: expected
          ? `${zone.name} has been active for more than 24 hours, within which Cloudflare issues its Universal SSL certificate. This connection cannot read certificate status directly; check SSL/TLS → Edge Certificates if ${host.host} shows a certificate error.`
          : `Cloudflare issues the Universal SSL certificate within 24 hours of zone activation. This connection cannot read certificate status directly; check SSL/TLS → Edge Certificates, or retry later. Existing traffic stays in place.` });
    }
  }
  try {
    const permissions = await cloudflarePermissionReport(org, group.id);
    const relevant = permissions.capabilities.filter(item => item.capability === 'redirect_rules' && config.desired.redirect_hosts?.length);
    checks.push({ id: 'permissions', status: relevant.some(item => ['approval_required', 'not_offered', 'connection_required'].includes(item.status)) ? 'action_required' : 'ready', message: relevant.find(item => item.next_step)?.next_step ?? 'The connected account is used for all provider operations. Provider checks report missing permissions before traffic changes.', details: permissions });
  } catch (error) { logSkipped('domain-guide/readDomainGuide/cloudflarePermissionReport', error); checks.push({ id: 'permissions', status: 'waiting', message: 'Connection permissions could not be checked. Retry from Organization → Publishing.' }); }
  try {
    const readiness = await publishingReadiness(org, site);
    checks.push({ id: 'publishing_ready', status: readiness.ready ? 'ready' : 'action_required', message: readiness.ready ? 'Publishing setup is ready.' : readiness.required.map(item => item.message).join(' '), details: readiness });
  } catch (error) { checks.push({ id: 'publishing_ready', status: 'action_required', message: error instanceof Error ? error.message : 'Publishing setup could not be checked.' }); }
  let mainSettings: Record<string, unknown> | null = null;
  try {
    const publication = await resolvePublicationVersion(org, site, 'main');
    mainSettings = (publication.settings ?? {}) as Record<string, unknown>;
    // The same overflow computation and preflight as the runner, on the snapshot a domain preparation republishes.
    const { outlook, content } = await bulkRedirectOutlook(org, site, config);
    const overflow = outlook.count;
    checks.push({ id: 'redirect_capacity', status: outlook.blocker ? 'action_required' : 'ready',
      message: outlook.blocker ? outlook.message : overflow ? `${overflow} exact-path rules use static Bulk Redirects. Account capacity is checked when the list is staged before activation.` : 'Redirect rules fit Cloudflare Pages limits after expansion.',
      details: { ...checkPagesRedirects(content), bulk_redirects: overflow, source: outlook.source, limits: PAGES_REDIRECT_LIMITS, bytes: Buffer.byteLength(content), ...(outlook.blocker ? { code: outlook.blocker.code, next_step: outlook.blocker.next_step ?? null } : {}) } });
    // Bulk Redirects act only on proxied traffic: say when and by whom the website record becomes proxied.
    if (overflow) checks.push({ id: 'bulk_redirects_need_proxied_record', status: outlook.blocker ? 'action_required' : outlook.record === 'owner_must_proxy' ? 'external' : 'ready', message: outlook.message,
      details: { count: overflow, host: outlook.host, cutover: outlook.cutover, dns_mode: outlook.dns_mode, record: outlook.record, records: outlook.records, blocker: outlook.blocker } });
  } catch (error) { checks.push({ id: 'redirect_capacity', status: 'action_required', message: error instanceof Error ? error.message : 'The publication could not be exported.' }); }
  // Authored noindex would hide the site once it moves to its real host. The platform already blocks
  // indexing of the temporary address, so this is almost always left over from the migration.
  const robotsFindings = await launchRobotsFindings(org, site, config, { settings: mainSettings }).catch(fallBack('domain-guide/readDomainGuide/launchRobotsFindings', []));
  const hiddenOnPurpose = robotsFindings.length > 0 && await hiddenLaunchAccepted(org, site, config);
  const noindex = hiddenOnPurpose ? [] : robotsFindings;
  if (noindex.length) checks.push({ id: 'candidate_noindex', status: 'action_required', message: launchRobotsMessage(noindex), details: { findings: noindex, override: 'allow_noindex_launch' } });
  if (hiddenOnPurpose) checks.push({ id: 'candidate_noindex', status: 'ready', message: 'You chose to launch this site hidden from search engines (allow_noindex_launch). Turn indexing on later in Site settings and publish again.', details: { findings: robotsFindings, accepted: true } });
  const inventory = await getStore().listDocs(paths.migrationUrls(org, site));
  if (inventory.length) {
    try {
      const siteRecord = await getStore().getDoc<any>(paths.site(org, site));
      const launch = await buildMigrationLaunchReport({ store: getStore(), orgId: org, siteId: site, versionId: 'main', site: { ...siteRecord, id: site }, hostPlan: hosts.plan ?? null });
      const ready = launch.launch_ready && !noindex.length;
      const issues = [...noindex.length ? ['The site is set to noindex; see candidate_noindex.'] : [], ...launch.issues.map(issue => issue.detail)];
      checks.push({ id: 'launch_ready', status: ready ? 'ready' : 'action_required', message: ready ? 'Migration launch checks passed.' : issues.join(' '), details: launch });
    } catch (error) { logSkipped('domain-guide/readDomainGuide/getDoc', error); checks.push({ id: 'launch_ready', status: 'waiting', message: 'Migration launch evidence could not be checked. Open Migration and refresh its launch report.' }); }
  }
  const lastPublication = (await getStore().getDoc<any>(`${paths.site(org, site)}/publishing_targets/main`))?.last_publication;
  const currentJobId = config.published?.job_id ?? (config.published?.publication_id === lastPublication?.publication_id
    ? lastPublication?.snapshot_job_id ?? config.candidate?.job_id : config.candidate?.job_id);
  const job = currentJobId ? await getStore().getDoc<any>(paths.deploy(org, site, currentJobId)) :
    (await getStore().listDocs<any>(paths.deploys(org, site))).filter(item => item.publication_intent === 'domain_prepare').sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)))[0];
  // Cloudflare refuses to attach a hostname that another Pages project of the account holds: say so before a publication is spent on it.
  const hosting = sources.find(source => source.account === 'hosting');
  const futureHost = config.desired.website_host;
  if (futureHost && futureHost !== config.active?.website_host && hosting && typeof lastPublication?.project === 'string' && lastPublication.account_id === hosting.accountId) {
    try {
      const other = await findPagesProjectWithDomain(hosting.provider, hosting.accountId, futureHost, lastPublication.project);
      if (other) {
        const refusal = await pagesDomainTakenError({ accountId: hosting.accountId, project: lastPublication.project, hostname: futureHost, orgId: org }, other);
        checks.push({ id: `pages_domain_elsewhere:${futureHost}`, status: 'action_required', message: refusal.message, details: { code: refusal.code, ...refusal.details } });
      }
    } catch (error) { logSkipped('domain-guide/readDomainGuide/findPagesProjectWithDomain', error); }
  }
  const publishedMain = Boolean(config.candidate && config.published?.publication_id === config.candidate.id && lastPublication?.publication_id === config.candidate.id);
  // The candidate is built and waits for approval: action refresh re-reads Cloudflare without a build.
  const refreshable = candidateAwaitsApproval(config, lastPublication?.publication_id, config.candidate?.job_id && job?.id === config.candidate.job_id ? job : null);
  checks.push({ id: 'candidate', status: job?.status === 'failed' ? 'action_required' : publishedMain && config.state === 'ready_to_switch' ? 'ready' : 'waiting', message: job?.error || (job?.phase === 'awaiting domain cutover approval' ? 'The main site is published with the new addresses. DNS is still pending.' : job?.phase) || 'Publish the last published content again with the new addresses. This replaces main before DNS changes.', details: { candidate_id: config.candidate?.id ?? null, job_id: job?.id ?? null } });
  // Media hosts are part of the switch: name what still stops them, or what proved them.
  const mediaPending = job?.media_delivery;
  const mediaReceipt = job?.git_publication?.public_media_receipt;
  if (mediaPending) checks.push({ id: 'media_delivery', status: job.status === 'failed' ? 'action_required' : 'waiting', message: mediaPending.message,
    details: { host: mediaPending.host, issue: mediaPending.issue, url: mediaPending.url ?? null, http_status: mediaPending.http_status ?? null, error: mediaPending.error ?? null,
      progress: mediaPending.progress ?? null, checked_at: mediaPending.checked_at } });
  else if (mediaReceipt) checks.push({ id: 'media_delivery', status: 'ready', message: `Media hosts served all ${mediaReceipt.checked} checked files with the published bytes (verified ${mediaReceipt.verified_at}).` });
  const cutover = config.candidate ? await readDomainCutover(org, site, config.candidate.id) : null;
  const ended = await endedDistribution(org, site, config);
  const previousHosts = await readPreviousHosts(config, undefined, await retainedSourceProjects(org, site));
  for (const host of previousHosts) checks.push({ id: `previous:${host.host}`, status: host.status === 'verified' ? 'ready' : host.status === 'pending' ? 'waiting' : 'action_required', message: `${host.host}: ${host.message}`,
    ...(host.issue || host.next_action ? { details: { code: host.issue?.code ?? null, remedy: host.issue?.remedy ?? null, next_action: host.next_action ?? null } } : {}) });
  // The www counterpart of the website host redirects to it by default; its status is recorded once per publication or repair.
  const implicit = withImplicitRedirects(config);
  if (www) checks.push({ id: `www_redirect:${www.host}`, status: 'action_required', message: www.message,
    details: { source: 'default', target_host: config.desired.website_host, status: 'planned', code: www.code, remedy: www.remedy ?? null, next_action: null } });
  for (const item of implicit.implicit_redirects.filter(item => item.host !== www?.host)) checks.push({ id: `www_redirect:${item.host}`,
    status: item.status === 'verified' ? 'ready' : item.status === 'warning' ? (item.issue?.code === 'www_redirect_external_dns' ? 'external' : 'action_required') : 'waiting',
    message: `${item.host}: ${item.message}`, details: { source: item.source, target_host: item.target_host, status: item.status, code: item.issue?.code ?? null, remedy: item.issue?.remedy ?? null, next_action: item.next_action } });
  // The site is live; a previous address without its 301 is retried without a build or DNS change.
  const repairPrevious = config.state === 'live' && (previousHosts.some(host => host.mode !== 'redirect' && host.next_action === 'repair_previous_host_redirects') ||
    implicit.implicit_redirects.some(item => item.next_action === 'repair_previous_host_redirects'));
  // Who actually answers the live host. An alarm stands until a later check proves it served again.
  const serving = config.state === 'live' ? config.serving_check : null;
  const otherHost = servingAlarm(serving) ? serving : null;
  if (otherHost) checks.push({ id: `serving:${otherHost.issue.host}`, status: 'action_required', message: otherHost.issue.message, details: { code: otherHost.issue.code, remedy: otherHost.issue.remedy, observed: otherHost.observed ?? null, checked_at: otherHost.checked_at } });
  else if (serving?.status === 'serving') checks.push({ id: 'serving', status: 'ready', message: `${serving.website_host} serves the current publication (checked ${serving.checked_at}).` });
  else if (serving) checks.push({ id: 'serving', status: 'waiting', message: `Typeroll re-checks who serves ${serving.website_host} about ${SERVING_CHECK_OFFSETS_MINUTES.join(', ')} minutes after it went live, then daily${serving.status === 'inconclusive' ? '; the last check could not reach a conclusion and does not indicate a problem' : ''}.` });
  // Pages serves the host only while its custom domain is active.
  const pagesDown = pagesDomainAlarm(serving) ? serving : null;
  if (pagesDown) checks.push({ id: `pages_domain:${pagesDown.pages_issue.host}`, status: 'action_required', message: pagesDown.pages_issue.message,
    details: { code: pagesDown.pages_issue.code, status: pagesDown.pages_issue.status, retryable: pagesDown.pages_issue.retryable, remedy: pagesDown.pages_issue.remedy, pages_domain: pagesDown.pages_domain ?? null } });
  else if (serving?.pages_domain?.status === 'active') checks.push({ id: `pages_domain:${serving.pages_domain.host}`, status: 'ready', message: `The Cloudflare Pages custom domain ${serving.pages_domain.host} is active (checked ${serving.pages_domain.checked_at}).` });
  // A live Site that still carries a finished domain change nothing can act on any more: refresh clears it.
  const stale = config.state === 'live' ? await stalePreparationStatus(org, site, config) : null;
  const staleUnapproved = stale?.unapproved === true;
  if (staleUnapproved) checks.push({ id: 'stale_preparation', status: 'waiting',
    message: 'The site is live, but its domain settings still carry the prepared publication and DNS review of an earlier domain change that asks for an approval. That change is not the live publication, and nothing can approve, refresh or restore it any more. Clear it (guide_publishing_domain_change with action refresh, or Refresh domain setup in Publishing): no build, no publication and no DNS change. The next publication clears it too.',
    details: { candidate_id: stale.candidate_id, next_action: 'refresh' } });
  // Outside Typeroll, after a switch: search engines learn the new address fastest from its sitemap.
  const liveHost = config.state === 'live' ? config.active?.website_host ?? null : null;
  if (liveHost && !otherHost && !pagesDown) {
    const previous = previousHosts.map((item: { host: string }) => item.host).filter(Boolean);
    checks.push({ id: 'search_console_sitemap', status: 'external',
      message: `Recommended after a domain change: in Google Search Console, submit https://${liveHost}/sitemap.xml for ${liveHost}${previous.length ? `, and remove the sitemaps of the earlier ${previous.length === 1 ? 'address' : 'addresses'} (${previous.join(', ')})` : ''}. Typeroll cannot see Search Console. Every host that redirects here should also answer /sitemap.xml and /robots.txt with a 301 to ${liveHost}.`,
      details: { sitemap_url: `https://${liveHost}/sitemap.xml`, previous_hosts: previous, blocking: false } });
  }
  const canPrepare = checks.filter(check => ['hosting_account', 'host_requirements', 'publishing_ready', 'redirect_capacity', 'bulk_redirects_need_proxied_record', 'candidate_noindex'].includes(check.id) || check.id.startsWith('pages_domain_elsewhere:')).every(check => check.status !== 'action_required');
  return { ...implicit, previous_hosts: previousHosts, host_plan: hosts.plan ?? null, published_main: publishedMain, can_prepare: canPrepare, elapsed_seconds: job?.started_at ? Math.max(0, Math.round((Date.parse(job.finished_at ?? new Date().toISOString()) - Date.parse(job.started_at)) / 1000)) : null, title: `Move site to ${config.desired.website_host ?? 'your domain'}`, checks,
    current_phase: otherHost ? `Another host is serving ${otherHost.issue.host}` : pagesDown ? `Cloudflare Pages does not serve ${pagesDown.pages_issue.host} (custom domain ${pagesDown.pages_issue.status})` : repairPrevious ? 'Public traffic verified; a previous or www address still needs its redirect' : config.rollback_status === 'rolled_back' ? 'previous traffic restored' : (job?.phase === 'awaiting domain cutover approval' ? 'Published; DNS switch pending' : job?.phase) ?? ({ unconfigured: 'Save a website address to begin', declared: 'Ready to publish for the new domain', preparing: 'Preparing and checking requirements', ready_to_switch: 'Ready for your approval', distributing: 'Switching and verifying traffic', live: 'Public traffic verified', failed: 'Needs attention', outdated: 'Publish for the new domain to replace this older preparation.' }[config.state]),
    traffic_live: config.state === 'live' && !otherHost && !pagesDown, next_action: otherHost ? 'remove_other_host' : pagesDown ? (pagesDown.pages_issue.retryable ? 'retry_validation' : 'prepare') : repairPrevious ? 'repair_previous_host_redirects' : config.state === 'live' ? (staleUnapproved ? 'refresh' : 'none') : config.state === 'distributing' && !ended ? 'wait' : !lastPublication ? 'publish_first' : noindex.length ? 'resolve_noindex' : config.state === 'ready_to_switch' && publishedMain ? 'approve' : refreshable ? 'refresh' : 'prepare',
    cutover: cutover ? { state: cutover.state, deadline_at: cutover.deadline_at, errors: cutover.errors, previous_records: cutover.entries.map(entry => ({ hostname: entry.hostname, records: entry.before })) } : null,
    switch_summary: { website: config.preparation, media: config.media_preparation, redirects: config.redirect_preparations, previous_hosts: config.previous_host_preparations, validation_timeout_minutes: config.state === 'distributing' ? config.validation_timeout_minutes ?? DEFAULT_VALIDATION_TIMEOUT_MINUTES : DEFAULT_VALIDATION_TIMEOUT_MINUTES,
      interruption: config.preparation?.validation_blocker?.message ?? 'The same main publication already serves at the current address. This step changes DNS without another build or upload. DNS propagation and provider validation can still take time.',
      previous_host: saasHost ? { code: saasHost.code, message: saasHost.message, provider: saasHost.provider } : null,
      pages_validation: 'After the switch, Typeroll marks the website host live once its Cloudflare Pages custom domain is active, or once the host itself answers with this publication (Cloudflare\'s status can lag behind); such a host first waits up to 3 minutes for Cloudflare to report it active, because browsers cannot connect while the certificate of a new custom domain is issued. It retries validation while the domain is pending or deactivated; if the host neither serves this publication nor has an active Pages domain by the deadline, the switch fails with pages_domain_not_active and the previous DNS is restored.',
      rollback: config.dns_mode === 'automatic' ? 'Typeroll records the previous DNS and restores it on failed verification or deadline. This does not restore an older site publication. Later external edits stop automatic restoration and are reported.' : 'Your DNS administrator or agent applies and restores external DNS. Typeroll verifies the result.' } };
}

/** `approver.owner`: the request comes from the owning Organization; see approveDomainCutover. */
export async function domainGuideAction(org: string, site: string, input: Record<string, unknown>, approver: { owner?: boolean } = {}) {
  // Every write below refuses while a hosting migration is open (assertSiteNotMigrating).
  switch (input.action) {
    case 'check': return readDomainGuide(org, site);
    case 'preview': return domainChangeImpact(org, site, input);
    case 'save': return saveSiteDomains(org, site, input);
    case 'prepare': return prepareDomainTransition(org, site, input);
    case 'refresh': {
      // Re-read Cloudflare for the candidate that waits for approval: no build and no DNS change.
      await assertSiteNotMigrating(org, site, 'domain');
      if (await refreshWaitingCandidate(org, site)) return readDomainGuide(org, site);
      // On a live Site, refresh clears a stale candidate and its preparations; any other state refuses as before
      // (domain_refresh_not_applicable). No build, publication, provider call or DNS change either way.
      const stale_preparation = await clearStalePreparation(org, site, { revision: input.revision, candidate_id: input.candidate_id });
      return { ...await readDomainGuide(org, site), stale_preparation };
    }
    case 'approve': return approveDomainCutover(org, site, input, approver);
    case 'rollback': return requestDomainRollback(org, site, await getSiteDomains(org, site), input);
    case 'retry_validation': {
      // Idempotent: one check now, with Cloudflare's validation retry when the live host's Pages domain is pending or deactivated.
      const config = await getSiteDomains(org, site);
      if (config.state !== 'live') throw new ConnectionError(config.state === 'distributing'
        ? 'The traffic switch in progress already retries Cloudflare Pages validation. Wait for it to finish.'
        : 'Retry validation applies to a live website host. Prepare and approve the domain change first.', 409, 'pages_validation_not_applicable');
      await retryPagesValidation(org, site);
      return readDomainGuide(org, site);
    }
    case 'repair_previous_host_redirects': return repairPreviousHostRedirects(org, site);
    default: throw new ConnectionError('Choose check, preview, save, prepare, refresh, approve, rollback, retry_validation or repair_previous_host_redirects.', 400, 'invalid_domain_action');
  }
}
