import { readDesignTokenAudit } from './design-token-audit';
import { redirectChainWarnings, type RedirectWarning } from './redirect-write';
import { paths } from '@typeroll/shared';
import type { DeployJob, Site, SiteApps } from '@typeroll/shared';
import type { ReadWriteStore } from './datastore';
import { checkInternalLinks } from './internal-link-check';
import type { StoredSiteParityEvidence } from './wp/url-parity';
import { analyzeCoverage } from './wp/url-inventory';
import { publicUrlsFor } from './site-public-urls';
import { auditMigrationScripts, scriptAuditIssues, type ScriptFinding } from './migration-script-audit';
import { vstore } from './version-store';
import { missingTemplates, type MissingTemplate } from './missing-template';
import { siteDomainConfigPath, type DomainConfiguration } from './publishing/domain-config';
import type { HostPlan } from './publishing/host-plan';

export interface MigrationSeoAcceptance {
  status: 'accepted' | 'rejected';
  checked_at: string;
  recorded_at: string;
  dataset: string;
  source_origin: string;
  target_origin: string;
  checked_pages: number;
  differences: {
    total: number;
    intentional: number;
    unresolved: number;
  };
  notes?: string;
  /** Human/agent-reviewed evidence, separate from HTTP availability checks. */
  fidelity?: {
    desktop: boolean;
    mobile: boolean;
    shared_data: boolean;
    integrations: boolean;
    evidence: string;
  };
  deployment_job_id?: string;
  deployment_finished_at?: string;
}

export interface MigrationLaunchReport {
  design_tokens: Awaited<ReturnType<typeof readDesignTokenAudit>>;
  generated_at: string;
  version_id: string;
  launch_ready: boolean;
  issues: Array<{ id: string; detail: string }>;
  /** Findings to fix that do not block launch, such as `broken_fragment_links`. */
  warnings: Array<{ id: string; detail: string }>;
  redirect_warnings: RedirectWarning[];
  inventory: {
    summary: Awaited<ReturnType<typeof analyzeCoverage>>['summary'];
    exclusions_without_reason: number;
  };
  internal_links: Awaited<ReturnType<typeof checkInternalLinks>>;
  deployment: {
    status: 'current' | 'missing';
    job_id: string | null;
    finished_at: string | null;
    deploy_url: string | null;
  };
  deployed_url_parity: {
    status: 'current' | 'stale' | 'missing' | 'incomplete' | 'failed';
    evidence: StoredSiteParityEvidence | null;
    untested_variants: number | null;
  };
  seo_parity: {
    status: 'current' | 'stale' | 'missing' | 'rejected';
    evidence: MigrationSeoAcceptance | null;
  };
  /** Copied source-platform scripts and tracking that bypasses consent (migration-script-audit.ts). */
  scripts: {
    status: 'clean' | 'issues';
    findings: ScriptFinding[];
  };
  /** Content types whose pages repeat one layout without a template. */
  missing_templates: MissingTemplate[];
  /**
   * The hosts of the site's domain. Before the switch every host that answers today needs a decision; once the site
   * is live every host must be verified as answered by the platform. `not_configured`: no website host is saved.
   */
  hosts: {
    status: 'verified' | 'decided' | 'undecided' | 'unverified' | 'not_configured';
    undecided: string[];
    unverified: Array<{ host: string; detail: string }>;
  };
}

/**
 * Whether every host of the domain is settled: decided before the switch, verified once the site is live. A live
 * host with a standing serving alarm, or a default www redirect that is not fully in place, is not verified.
 */
async function launchHosts(args: { store: ReadWriteStore; orgId: string; siteId: string; hostPlan?: HostPlan | null }): Promise<MigrationLaunchReport['hosts']> {
  const config = await args.store.getDoc<DomainConfiguration>(siteDomainConfigPath(args.orgId, args.siteId));
  if (!config?.desired?.website_host) return { status: 'not_configured', undecided: [], unverified: [] };
  let plan = args.hostPlan;
  if (plan === undefined) {
    try {
      const [{ buildHostPlan }, { siteZoneSources }] = await Promise.all([import('./publishing/host-plan'), import('./publishing/host-checks')]);
      plan = await buildHostPlan(config, await siteZoneSources(args.orgId, args.siteId));
    } catch { plan = null; }
  }
  const undecided = plan?.switch_ahead ? plan.undecided : [];
  const unverified: Array<{ host: string; detail: string }> = [];
  if (config.state === 'live') {
    const check = config.serving_check;
    if (check?.issue && (check.status === 'other_host' || check.status === 'other_publication')) unverified.push({ host: check.issue.host, detail: check.issue.message });
    for (const item of config.www_redirect === false ? [] : config.implicit_redirects ?? []) {
      if (item.target_host === config.active?.website_host && item.status === 'warning' && item.issue && !unverified.some(entry => entry.host === item.host)) unverified.push({ host: item.host, detail: `${item.issue.message} ${item.issue.remedy}` });
    }
  }
  const live = config.state === 'live' && !plan?.switch_ahead;
  return { status: undecided.length ? 'undecided' : unverified.length ? 'unverified' : live ? 'verified' : 'decided', undecided, unverified };
}

export async function buildMigrationLaunchReport(args: {
  store: ReadWriteStore;
  orgId: string;
  siteId: string;
  versionId: string;
  site: Site & { id: string };
  now?: () => Date;
  /** The plan of the domain's hosts when the caller already read it; read here otherwise. Null: it could not be read. */
  hostPlan?: HostPlan | null;
}): Promise<MigrationLaunchReport> {
  const { store, orgId, siteId, versionId, site } = args;
  const [{ urls, summary }, internalLinks, deploys, urlEvidence, seoEvidence] = await Promise.all([
    analyzeCoverage(store, orgId, siteId, versionId),
    checkInternalLinks({ store, orgId, siteId, versionId, site }),
    store.listDocs<DeployJob>(paths.deploys(orgId, siteId)),
    store.getDoc<StoredSiteParityEvidence>(paths.migrationVerification(orgId, siteId, versionId)),
    store.getDoc<MigrationSeoAcceptance>(paths.migrationSeoAcceptance(orgId, siteId, versionId)),
  ]);
  const chainWarnings = redirectChainWarnings(await vstore.redirects(orgId, siteId, versionId));
  const layouts = missingTemplates(await vstore.contentTypes(orgId, siteId, versionId), await vstore.pages(orgId, siteId, versionId));
  const scriptFindings = await loadScriptFindings(store, orgId, siteId, versionId);
  const issues: Array<{ id: string; detail: string }> = [];
  for (const warning of chainWarnings.filter(entry => entry.code === 'redirect_loop')) issues.push({ id: warning.code, detail: `${warning.from_path} follows ${warning.via.join(' → ')} → ${warning.final_target}. Review the final target and shorten the chain.` });
  const exclusionsWithoutReason = urls.filter(
    (entry) => entry.status === 'excluded' && !entry.notes?.trim(),
  ).length;
  if (summary.total === 0) issues.push({ id: 'inventory_empty', detail: 'The migration inventory is empty.' });
  if (summary.matched_draft > 0) issues.push({ id: 'inventory_matched_draft', detail: `${summary.matched_draft} inventory URL(s) match unpublished Pages; publish them before launch.` });
  const draftSources = new Set(internalLinks.draft_sources ?? []);
  const unpublishedLiveTargets = internalLinks.unpublished_targets?.filter(entry => !draftSources.has(entry.from)) ?? [];
  const liveBroken = internalLinks.broken.filter(entry => !draftSources.has(entry.from));
  // A missing #fragment still lands on the right Page: a warning, not a blocker.
  const brokenLiveLinks = liveBroken.filter(entry => entry.reason !== 'missing_fragment');
  const brokenFragments = liveBroken.length - brokenLiveLinks.length;
  const warnings: MigrationLaunchReport['warnings'] = [];
  if (brokenFragments) warnings.push({ id: 'broken_fragment_links', detail: `${brokenFragments} link(s) point to a #fragment that does not exist on the target Page; the Page opens at the top.` });
  for (const entry of layouts) warnings.push({ id: 'content_type_without_template', detail: `${entry.same_shape} of ${entry.pages} ${entry.label} pages are built with the same blocks but have no template. Put the shared layout in a page template, and what differs in fields.` });
  if (unpublishedLiveTargets.length) issues.push({ id: 'unpublished_internal_targets', detail: `${unpublishedLiveTargets.length} link(s) target unpublished Pages.` });
  if (summary.unhandled > 0) issues.push({ id: 'inventory_unhandled', detail: `${summary.unhandled} inventory URL(s) are unhandled.` });
  if (exclusionsWithoutReason > 0) {
    issues.push({ id: 'exclusions_without_reason', detail: `${exclusionsWithoutReason} excluded URL(s) have no recorded reason.` });
  }
  if (brokenLiveLinks.length > 0) {
    issues.push({ id: 'broken_internal_links', detail: `${brokenLiveLinks.length} internal link(s) are broken.` });
  }
  issues.push(...scriptAuditIssues(scriptFindings));

  const latestDeploy = deploys
    .filter((job) => job.version_id === versionId && job.status === 'succeeded' && job.dry_run !== true)
    .sort((a, b) => (b.finished_at ?? b.started_at).localeCompare(a.finished_at ?? a.started_at))[0];
  const deployFinishedAt = latestDeploy?.finished_at ?? null;
  if (!latestDeploy || !deployFinishedAt) {
    issues.push({ id: 'deployment_missing', detail: 'No completed hosted deploy exists for this version.' });
  }

  const currentOrigins = new Set(
    Object.values(publicUrlsFor(site)).filter((value): value is string => Boolean(value)).map(normalizeOrigin),
  );
  let urlStatus: MigrationLaunchReport['deployed_url_parity']['status'] = 'missing';
  if (!urlEvidence) {
    issues.push({ id: 'url_parity_missing', detail: 'No complete deployed URL parity run has been recorded.' });
  } else if (urlEvidence.complete !== true || urlEvidence.truncated
    || urlEvidence.checked < (urlEvidence.expected_checks ?? urlEvidence.inventory_total)) {
    urlStatus = 'incomplete';
    issues.push({ id: 'url_parity_incomplete', detail: 'The latest deployed URL parity run did not cover the full inventory.' });
  } else if (!deployFinishedAt || urlEvidence.deployment_job_id !== latestDeploy?.id
    || urlEvidence.checked_at < deployFinishedAt
    || !currentOrigins.has(normalizeOrigin(urlEvidence.target_origin))) {
    urlStatus = 'stale';
    issues.push({ id: 'url_parity_stale', detail: 'The URL parity evidence predates the latest deploy or targets an old origin.' });
  } else if (urlEvidence.summary.missing > 0 || urlEvidence.summary.broken_redirect > 0 || urlEvidence.summary.error > 0) {
    urlStatus = 'failed';
    issues.push({
      id: 'url_parity_failed',
      detail: `The deployed run has ${urlEvidence.summary.missing} missing, ${urlEvidence.summary.broken_redirect} broken redirect and ${urlEvidence.summary.error} inconclusive result(s).`,
    });
  } else {
    urlStatus = 'current';
  }

  const fidelity = seoEvidence?.fidelity;
  if (!fidelity?.desktop || !fidelity.mobile || !fidelity.shared_data || !fidelity.integrations || !fidelity.evidence?.trim()) {
    issues.push({ id: 'fidelity_review_missing', detail: 'Record desktop/mobile review against the source for preserve or the approved design for renew, plus shared-data and integration checks. Include the intent and approved differences in the evidence. HTTP and SEO checks alone do not verify migration fidelity.' });
  }

  let seoStatus: MigrationLaunchReport['seo_parity']['status'] = 'missing';
  if (!seoEvidence) {
    issues.push({ id: 'seo_parity_missing', detail: 'No reviewed SEO/content parity evidence has been recorded.' });
  } else if (seoEvidence.status === 'rejected' || seoEvidence.differences.unresolved > 0) {
    seoStatus = 'rejected';
    issues.push({ id: 'seo_parity_rejected', detail: `${seoEvidence.differences.unresolved} SEO/content difference(s) remain unresolved.` });
  } else if (!deployFinishedAt || seoEvidence.deployment_job_id !== latestDeploy?.id
    || seoEvidence.checked_at < deployFinishedAt
    || !currentOrigins.has(normalizeOrigin(seoEvidence.target_origin))) {
    seoStatus = 'stale';
    issues.push({ id: 'seo_parity_stale', detail: 'The SEO/content review predates the latest deploy or targets an old origin.' });
  } else {
    seoStatus = 'current';
  }

  const hosts = await launchHosts(args);
  for (const host of hosts.undecided) issues.push({ id: 'host_decision_required', detail: `${host} answers today and has no decision in the domain switch. Add it to the redirect hosts, or exclude it with a reason, in the site's domain settings.` });
  for (const item of hosts.unverified) issues.push({ id: 'host_not_verified', detail: item.detail });

  return {
    hosts,
    design_tokens: await readDesignTokenAudit(orgId, siteId, versionId),
    generated_at: (args.now?.() ?? new Date()).toISOString(),
    version_id: versionId,
    launch_ready: issues.length === 0,
    redirect_warnings: chainWarnings,
    issues,
    warnings,
    inventory: { summary, exclusions_without_reason: exclusionsWithoutReason },
    internal_links: internalLinks,
    deployment: {
      status: latestDeploy && deployFinishedAt ? 'current' : 'missing',
      job_id: latestDeploy?.id ?? null,
      finished_at: deployFinishedAt,
      deploy_url: latestDeploy?.deploy_url ?? null,
    },
    deployed_url_parity: {
      status: urlStatus,
      evidence: urlEvidence ?? null,
      untested_variants: urlEvidence
        ? Math.max(0, (urlEvidence.expected_checks ?? urlEvidence.inventory_total) - urlEvidence.checked)
        : null,
    },
    seo_parity: { status: seoStatus, evidence: seoEvidence ?? null },
    scripts: { status: scriptFindings.length ? 'issues' : 'clean', findings: scriptFindings },
    missing_templates: layouts,
  };
}

/** Every surface that ships a script: settings, apps, live pages, partials, templates and site block types. */
async function loadScriptFindings(store: ReadWriteStore, orgId: string, siteId: string, versionId: string): Promise<ScriptFinding[]> {
  const [settings, apps, pages, partials, templates, blockTypes] = await Promise.all([
    vstore.settings(orgId, siteId, versionId),
    store.getDoc<SiteApps>(paths.apps(orgId, siteId)),
    vstore.pages(orgId, siteId, versionId),
    vstore.partials(orgId, siteId, versionId),
    vstore.pageTemplates(orgId, siteId, versionId),
    vstore.blockTypes(orgId, siteId, versionId),
  ]);
  const sources = [
    ...pages.filter(page => page.status === 'published' || page.status === 'unlisted')
      .map(page => ({ location: `page:${page.path ?? page.id}`, html: JSON.stringify(page) })),
    ...partials.map(partial => ({ location: `partial:${partial.id}`, html: JSON.stringify(partial) })),
    ...templates.map(template => ({ location: `page_template:${template.id}`, html: JSON.stringify(template) })),
    ...blockTypes.filter(type => type.origin !== 'core')
      .map(type => ({ location: `block_type:${type.id}`, html: type.template, script: type.script })),
  ];
  return auditMigrationScripts({ settings, apps, sources });
}

function normalizeOrigin(value: string): string {
  try {
    return new URL(value).origin.toLowerCase();
  } catch {
    return value.replace(/\/+$/, '').toLowerCase();
  }
}
