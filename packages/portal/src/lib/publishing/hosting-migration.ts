// Hosting migration: move an already published customer-publishing site to a
// Hosting Group bound to another Cloudflare account, without rebuilding it.
//
// Order, each step verified before the next and approved by the owner where
// it affects the published site:
//
//   copy     The exact built output of the live publication (its direct-upload
//            receipt) is copied to a new Pages project in the target account
//            and the new deployment is verified against the live
//            publication's static checks. No build runs; no Core renders it.
//   prepare  dns_switch: the website host is registered on the new project and
//            its record reviewed. zone_moves: the zone is created, pending, in
//            the target account and its records copied as the owner reviewed.
//   switch   Only after approve with confirm_live_domains. dns_switch changes
//            the one reviewed record; zone_moves waits for the owner to move
//            the nameservers and say so (expect_activation).
//   verify   "Who serves" proof: the new project's custom domain is active,
//            DNS points at the new project and the host serves the same
//            publication. Then the site is committed to the target group.
//   cleanup  Only on request, with confirm_live_domains and a fresh proof:
//            the old project's domain is detached, serving is proven again,
//            then the old project and the stored receipt copy are removed.
//
// Rollback is possible until cleanup. Every refusal names one next step.
// Publishing, domain changes, site deletion and other migrations wait while a
// migration is open. Nothing polls in `armed`: the owner signals the move.

import { createHash, randomUUID } from 'node:crypto';
import { paths, type Site, type SiteApps } from '@typeroll/shared';
import { getStore } from '../datastore';
import { buildStorage } from '../builds/storage';
import { completedBuild } from '../builds/jobs';
import { finalizeDirectUpload } from '../builds/upload';
import { verifyStaticBatch } from '../builds/publication';
import { validateDirectReceipt, type DirectReceipt } from '../builds/direct-upload.mjs';
import { putScheduledWork } from '../scheduling/index';
import { createSafeFetch } from '../net/safe-fetch';
import { ConnectionError, getConnection } from './connections';
import { cloudflareClient } from './cloudflare-oauth';
import { claimCloudflareResource, cloudflareResourceRecord, generatedCloudflareNames } from './cloudflare-account-claims';
import { getHostingGroup, hostingGroupId, type HostingGroup } from './hosting-groups';
import { getSiteDomains, hasPendingPublishedDomains, siteDomainConfigPath, type DomainConfiguration } from './domain-config';
import { applyPreparedTraffic, findZone, preparePagesDomain, validationWindowAllowed, type DomainPreparation, type ZoneSummary } from './domain-provider';
import { dnsRecordBody } from './domain-cutover-journal';
import { observePagesDomain, hostPointsAtProject, type PagesDomainObservation } from './pages-domain-status';
import { observeRedirectHost, observeWebsiteHost } from './serving-host';
import { scheduleServingChecks, SERVING_CHECK_OFFSETS_MINUTES } from './serving-check';
import { isHostedSite } from './site-hosting';
import { removeSitePagesProject, type PagesProjectRemoval, type SitePagesProject } from './site-unpublish';
import { publicationAddressLabel } from './site-preview';
import { artifactEntries, copyArtifactBatch, retainCopiedAssets, uniqueByHash, uploadGrant } from './hosting-migration-artifact';
import { applyDnsPlan, buildDnsPlan, copyTyperollRules, ensureTargetZone, planDigest, publicNameServers, sameNameServers, zoneRecords, type DnsPlan } from './hosting-migration-zone';
import { assertSuccessfulStaticDeployment, ProviderError, type ProviderClient } from './providers.mjs';
import { CLOSED_STATES, isOpenMigration, type HostingMigrationState } from './hosting-migration-guard';

export type HostingMigrationMode = 'zone_moves' | 'dns_switch';
export type { HostingMigrationState } from './hosting-migration-guard';
export { assertNoOpenHostingMigration, CLOSED_STATES, holdsPublishing, isOpenMigration, PUBLISH_HOLDING_STATES } from './hosting-migration-guard';

/** Minutes the owner allows for Cloudflare to validate the host after a switch (same limits as a domain switch). */
const DEFAULT_VALIDATION_MINUTES = 15;
/** Proof attempts after the old project's domain is detached at cleanup, one a minute. */
const CLEANUP_VERIFY_ATTEMPTS = 10;
/** Verification attempts of the copied deployment before the migration stops. */
const COPY_VERIFY_ATTEMPTS = 10;
const LEASE_MS = 300_000;

export interface MigrationItem { code: string; message: string; details?: Record<string, unknown> }
export interface ProofItem { id: string; ok: boolean; required: boolean; message: string }

export interface HostingMigrationHost {
  host: string;
  role: 'website' | 'redirect';
  zone_name: string;
  zone_id: string;
  zone_account_id: string;
  zone_group_id: string;
  apex: boolean;
  preparation?: DomainPreparation | null;
  /** dns_switch: the reviewed records before the switch, restored on rollback. */
  before?: any[] | null;
  switched_at?: string | null;
  pages_domain?: PagesDomainObservation | null;
}

export interface HostingMigration {
  id: string;
  org_id: string;
  site_id: string;
  mode: HostingMigrationMode;
  state: HostingMigrationState;
  step: string | null;
  revision: string;
  created_at: string;
  updated_at: string;
  source: {
    hosting_group_id: string; account_id: string; project: string; publication_id: string; deployment_id: string;
    deployment_url: string; commit: string; static_checks_key: string; build_task_key: string;
    website_host: string; redirect_hosts: string[];
  };
  target: {
    hosting_group_id: string; hosting_group_revision: string; account_id: string; project: string;
    project_created: boolean; deployment_id: string | null; deployment_url: string | null; deployment?: Record<string, unknown> | null;
  };
  receipt_key: string;
  receipt_digest: string;
  copy: { files: number; unique: number; cursor: number; uploaded: number; bytes: number; verify_attempts: number; verified_at: string | null };
  hosts: HostingMigrationHost[];
  zone?: {
    name: string; source_zone_id: string; source_account_id: string; source_group_id: string;
    source_name_servers: string[]; target_zone_id: string | null; target_status: string | null; target_name_servers: string[];
    created_by_migration: boolean; plan: DnsPlan | null; applied: { applied_at: string; created: Array<{ id: string; type: string; name: string }>; kept: number } | null;
    rules: { copied: string[]; not_copied: string[]; refused: string | null } | null;
  } | null;
  /** Steps Cloudflare refused while the target zone was pending; they run right after activation. */
  after_activation: string[];
  approval: { approved_at: string; accept_validation_window: boolean; validation_timeout_minutes: number; deadline_at: number | null } | null;
  activation: { expected_at: string; started_at: number; checks: number; next_check_at: string | null; last: { checked_at: string; zone_status: string | null; name_servers: string[] | null } | null } | null;
  proof: { checked_at: string; ok: boolean; items: ProofItem[] } | null;
  committed_at: string | null;
  journal: { previous_publication: any; previous_site: { hosting_group_id: string | null; hosting_project: Site['hosting_project'] | null } } | null;
  cleanup: { step: 'detach' | 'verify' | 'remove' | 'storage'; detached: string[]; verify_attempts: number; removal: PagesProjectRemoval | null } | null;
  warnings: string[];
  leftovers: string[];
  error: { code: string; message: string } | null;
  static_probe?: unknown;
  verification_message?: string | null;
  lease_id?: string | null;
  lease_until?: number;
  history: Array<{ at: string; state: HostingMigrationState; note: string }>;
}

/** Injected I/O, replaced in tests. */
export interface HostingMigrationRuntime {
  cloudflare(org: string, groupId: string): Promise<ProviderClient>;
  publicFetch: typeof fetch;
  assetsFetch: typeof fetch;
  servingFetch?: typeof fetch;
  nameServers(zone: string): Promise<string[] | null>;
  liveReceipt(org: string, buildTaskKey: string): Promise<DirectReceipt | null>;
  storage<T>(org: string, work: (storage: { put(key: string, bytes: Buffer): Promise<void>; read(key: string, limit?: number): Promise<Buffer>; remove(keys: string[]): Promise<{ failed: Array<{ key: string; reason: string }> }> }) => Promise<T>): Promise<T>;
  verifyStatic(org: string, path: string, checksKey: string, origin: string): Promise<boolean>;
  schedule(source: string, dueAt: number, payload: Record<string, unknown>): Promise<void>;
  now(): number;
}

const copyFetch = createSafeFetch({ label: 'Hosting migration copy', maxRedirects: 0, timeoutMs: 60_000, maxBytes: 26 * 1024 * 1024 });

const defaultRuntime: HostingMigrationRuntime = {
  cloudflare: (org, groupId) => cloudflareClient(org, fetch, undefined, groupId),
  publicFetch: copyFetch,
  assetsFetch: fetch,
  nameServers: publicNameServers,
  async liveReceipt(org, key) {
    const task = await getStore().getDoc<{ status?: string }>(`organizations/${org}/build_tasks/${key}`);
    if (task?.status !== 'completed') return null;
    try { return (await completedBuild(org, key))?.direct ?? null; }
    catch { return null; }
  },
  storage: (org, work) => buildStorage(org, storage => work(storage)),
  verifyStatic: (org, path, key, origin) => verifyStaticBatch(org, path, key, origin),
  async schedule(source, dueAt, payload) { await putScheduledWork({ kind: 'hosting_migration_run', source, due_at: dueAt, payload }); },
  now: () => Date.now(),
};
let runtime: HostingMigrationRuntime = defaultRuntime;
/** Tests replace provider, network and storage access. Pass null to restore the defaults. */
export function setHostingMigrationRuntime(value: Partial<HostingMigrationRuntime> | null) { runtime = value ? { ...defaultRuntime, ...value } : defaultRuntime; }

const identity = (value: string) => { if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new ConnectionError('Invalid identity.', 400); return value; };
export const hostingMigrationsPath = (org: string, site: string) => `${paths.site(identity(org), identity(site))}/hosting_migrations`;
export const hostingMigrationPath = (org: string, site: string, id: string) => `${hostingMigrationsPath(org, site)}/${identity(id)}`;
const receiptKey = (org: string, id: string) => `builds/${org}/hosting-migrations/${id}/receipt.json`;
const targetPath = (org: string, site: string) => `${paths.site(org, site)}/publishing_targets/main`;
const nowIso = () => new Date(runtime.now()).toISOString();
const normal = (value: unknown) => String(value ?? '').toLowerCase().replace(/\.$/, '');
const pagesDev = (project: string) => `${project}.pages.dev`;
/** Pages project names are global: the target project carries the target account in its name. */
export const targetProjectName = (org: string, site: string, accountId: string) =>
  `${generatedCloudflareNames(org, site).pages_project}-${createHash('sha256').update(accountId).digest('hex').slice(0, 8)}`;

async function readSite(org: string, site: string): Promise<Site & { id: string }> {
  const value = await getStore().getDoc<Site>(paths.site(org, site));
  if (!value) throw new ConnectionError('Site not found.', 404);
  return { ...value, id: site };
}

export async function readHostingMigration(org: string, site: string, id: string): Promise<HostingMigration | null> {
  return getStore().getDoc<HostingMigration>(hostingMigrationPath(org, site, id));
}

/** The open (or most recent) migration of the site. */
export async function currentHostingMigration(org: string, site: string): Promise<HostingMigration | null> {
  const marker = (await readSite(org, site)).hosting_migration;
  return marker ? readHostingMigration(org, site, marker.id) : null;
}

/** Save a transition and the site's marker together; a stale revision is refused. */
async function save(record: HostingMigration, changes: Partial<HostingMigration>, note?: string): Promise<HostingMigration> {
  const store = getStore(), path = hostingMigrationPath(record.org_id, record.site_id, record.id);
  const next: Partial<HostingMigration> = { ...changes, revision: randomUUID(), updated_at: nowIso() };
  if (note || (changes.state && changes.state !== record.state)) next.history = [...record.history, { at: next.updated_at!, state: changes.state ?? record.state, note: note ?? `State ${changes.state}.` }].slice(-50);
  if (!await store.compareAndUpdateDoc<HostingMigration>(path, value => value.revision === record.revision, next)) {
    throw new ConnectionError('The hosting migration changed meanwhile. Read its status again.', 409, 'hosting_migration_revision_conflict');
  }
  const saved = { ...record, ...next } as HostingMigration;
  if (changes.state && changes.state !== record.state) {
    await store.compareAndUpdateDoc<Site>(paths.site(record.org_id, record.site_id), site => site.hosting_migration?.id === record.id,
      { hosting_migration: { id: record.id, state: saved.state, updated_at: saved.updated_at } });
  }
  return saved;
}

/** One writer at a time: actions and scheduled runs take the record's lease. */
async function withLease<T>(org: string, site: string, id: string, work: (record: HostingMigration) => Promise<T>): Promise<T> {
  const store = getStore(), path = hostingMigrationPath(org, site, id), lease = randomUUID(), now = runtime.now();
  if (!await store.compareAndUpdateDoc<HostingMigration>(path, value => !value.lease_until || value.lease_until < now, { lease_id: lease, lease_until: now + LEASE_MS })) {
    if (!await store.getDoc(path)) throw new ConnectionError('Hosting migration not found.', 404, 'hosting_migration_not_found');
    throw new ConnectionError('The hosting migration is busy with another step. Read its status again in a moment.', 409, 'hosting_migration_busy');
  }
  try { return await work((await store.getDoc<HostingMigration>(path))!); }
  finally { await store.compareAndUpdateDoc<HostingMigration>(path, value => value.lease_id === lease, { lease_id: null, lease_until: 0 }); }
}

async function schedule(record: Pick<HostingMigration, 'org_id' | 'site_id' | 'id'>, delayMs = 0) {
  await runtime.schedule(hostingMigrationPath(record.org_id, record.site_id, record.id), runtime.now() + delayMs, { id: record.id, at: runtime.now() + delayMs });
}

// ─── Preflight ────────────────────────────────────────────────────────────

interface ZoneHit { zone: ZoneSummary; accountId: string; groupId: string; provider: ProviderClient }

/** The closest zone of a host among the connected accounts that may hold it. Active zones win. */
async function locateZone(org: string, host: string, groups: string[]): Promise<ZoneHit | null> {
  let fallback: ZoneHit | null = null;
  for (const groupId of [...new Set(groups)]) {
    const connection = await getConnection(org, 'cloudflare', groupId);
    if (connection.status !== 'connected' || !connection.cloudflare) continue;
    const provider = await runtime.cloudflare(org, groupId);
    const zone = await findZone(provider, connection.cloudflare.account_id, host);
    if (!zone) continue;
    const hit = { zone, accountId: connection.cloudflare.account_id, groupId, provider };
    if (zone.status === 'active') return hit;
    fallback ??= hit;
  }
  return fallback;
}

const inZone = (host: string | null | undefined, zone: string) => !!host && (normal(host) === zone || normal(host).endsWith(`.${zone}`));

/** Other sites, organization addresses and the media host that live in a zone that would move. */
async function zoneSharers(org: string, site: string, zone: string, mediaHost: string | null): Promise<MigrationItem[]> {
  const store = getStore(), items: MigrationItem[] = [];
  if (inZone(mediaHost, zone)) items.push({ code: 'media_host_zone_moves', message: `The media host ${mediaHost} is in ${zone}. Its storage stays in the organization account, so the zone cannot move with the site. Use the DNS switch mode.` });
  const groups = await store.listDocs<HostingGroup & { id: string }>(`${paths.org(org)}/hosting_groups`);
  const organization = await getHostingGroup(org, 'default');
  for (const group of [organization, ...groups]) if (inZone(group.sites_domain, zone)) items.push({ code: 'zone_shared_with_other_sites', message: `${zone} also holds the sites domain ${group.sites_domain} of Hosting Group ${group.name ?? group.id}, so it cannot move with one site. Use the DNS switch mode.` });
  for (const other of await store.listDocs<Site & { id: string }>(paths.sites(org))) {
    if (other.id === site) continue;
    const config = await store.getDoc<DomainConfiguration>(siteDomainConfigPath(org, other.id)).catch(() => null);
    const hosts = [config?.active?.website_host, config?.active?.media_host, ...(config?.active?.redirect_hosts ?? []), config?.desired?.website_host];
    if (hosts.some(host => inZone(host, zone))) items.push({ code: 'zone_shared_with_other_sites', message: `${zone} also serves the site ${other.name ?? other.id}, so it cannot move with this site. Use the DNS switch mode.` });
  }
  return items;
}

interface SourceFacts {
  site: Site & { id: string };
  config: DomainConfiguration;
  publication: any;
  target: { job_id?: string | null; lease_until?: number; last_publication?: any } | null;
}

async function sourceFacts(org: string, siteId: string): Promise<SourceFacts> {
  const store = getStore();
  const [site, config, target] = await Promise.all([readSite(org, siteId), getSiteDomains(org, siteId), store.getDoc<any>(targetPath(org, siteId))]);
  return { site, config, publication: target?.last_publication ?? null, target };
}

export interface HostingMigrationCheck {
  ready: boolean;
  mode: HostingMigrationMode | null;
  suggested_mode: HostingMigrationMode | null;
  blockers: MigrationItem[];
  warnings: MigrationItem[];
  source: { hosting_group_id: string; account_id: string | null; website_host: string | null; publication_id: string | null };
  target: { hosting_group_id: string; account_id: string | null; project: string | null } | null;
  zone: { name: string; status: string; account_id: string; in_target_account: boolean } | null;
  steps: string[];
}

/** Read-only: what a migration to `hosting_group_id` needs, with only the problems that apply to that target. */
export async function checkHostingMigration(org: string, siteId: string, input: Record<string, unknown>, opts: { forStart?: boolean } = {}): Promise<HostingMigrationCheck & { facts?: SourceFacts; receipt?: DirectReceipt; hits?: Map<string, ZoneHit> }> {
  const blockers: MigrationItem[] = [], warnings: MigrationItem[] = [];
  const block = (code: string, message: string, details?: Record<string, unknown>) => blockers.push({ code, message, ...(details ? { details } : {}) });
  const facts = await sourceFacts(org, siteId);
  const { site, config, publication } = facts;
  const sourceGroup = site.hosting_group_id ?? 'default';
  const targetGroupId = hostingGroupId(input.hosting_group_id);
  if (input.mode !== undefined && input.mode !== null && input.mode !== 'zone_moves' && input.mode !== 'dns_switch') throw new ConnectionError('Choose mode zone_moves or dns_switch.', 400, 'invalid_hosting_migration_mode');
  const requested = (input.mode ?? null) as HostingMigrationMode | null;
  const base = { source: { hosting_group_id: sourceGroup, account_id: publication?.account_id ?? null, website_host: config.active?.website_host ?? null, publication_id: publication?.publication_id ?? null } };
  const result = (extra: Partial<HostingMigrationCheck> = {}) => ({ ready: !blockers.length, mode: requested, suggested_mode: null, blockers, warnings, ...base, target: null, zone: null, steps: [], ...extra });

  if (isHostedSite(site)) { block('customer_publishing_required', 'Only sites that publish through the organization’s own accounts can move between Hosting Groups.'); return result(); }
  if (site.publishing_migration) block('migrated_project_unsupported', 'This site still publishes to the Pages project it was migrated with. Moving it to another hosting account is not supported yet.');
  if ((site as { transfer?: unknown }).transfer) block('site_transfer_in_progress', 'The site is being transferred to another organization. Wait until the transfer finishes.');
  if (opts.forStart && isOpenMigration(site.hosting_migration)) block('hosting_migration_in_progress', 'This site already has an open hosting migration. Finish, roll back or cancel it first.', { migration_id: site.hosting_migration!.id });
  let group: HostingGroup;
  try { group = await getHostingGroup(org, targetGroupId); }
  catch (error) { if (error instanceof ConnectionError && error.code === 'hosting_group_not_found') { block('hosting_group_not_found', 'Select an existing Hosting Group of this organization.'); return result(); } throw error; }
  if (group.id === sourceGroup) { block('same_hosting_group', 'The site already uses this Hosting Group.'); return result(); }
  const [sourceConnection, targetConnection] = await Promise.all([getConnection(org, 'cloudflare', sourceGroup), getConnection(org, 'cloudflare', group.id)]);
  const targetAccount = targetConnection.status === 'connected' ? targetConnection.cloudflare?.account_id ?? null : null;
  const project = targetAccount ? targetProjectName(org, siteId, targetAccount) : null;
  const targetSummary = { hosting_group_id: group.id, account_id: targetAccount, project };
  if (!targetAccount) block('target_connection_required', `Connect Cloudflare for Hosting Group ${group.name} in Organization → Publishing → Hosting Groups first.`);
  if (sourceConnection.status !== 'connected' || !sourceConnection.cloudflare) block('source_connection_required', 'The current Hosting Group’s Cloudflare connection is needed to read and later remove the old project. Reconnect it in Organization → Publishing.');
  if (targetAccount && publication?.account_id === targetAccount) block('same_hosting_account', 'The target Hosting Group uses the same Cloudflare account. Assigning it needs no migration; nothing has to move.');
  if (!group.sites_domain) block('target_sites_domain_required', `Set a sites domain for Hosting Group ${group.name} first; later publications use it for the site's generated address.`);
  if ((config.active_dns_mode ?? config.dns_mode) !== 'automatic' || group.dns_mode !== 'automatic') block('automatic_dns_required', 'A guided hosting migration needs automatic DNS in both Hosting Groups. With external DNS, move the site with your DNS administrator.');
  const website = config.active?.website_host ?? null;
  if (config.state !== 'live' || !website || !config.published) block('custom_domain_required', 'The site must be live on its own domain. A site on its generated address needs no migration: publish it once in the new Hosting Group instead.');
  else if (hasPendingPublishedDomains(config) || config.published.publication_id !== publication?.publication_id) block('domain_change_pending', 'A domain change is prepared but not finished. Finish or roll it back first.');
  if (!publication?.publication_id) block('publication_required', 'The site has no main publication to move.');
  else {
    if (!publication.build_engine_revision || !publication.build_task_key || !publication.static_checks_key) block('build_engine_required', 'Only a publication built by the shared build engine can be copied byte for byte. Publish the site with the build engine first.');
    if (publication.bulk_redirects?.count > 0) block('bulk_redirects_unsupported', `The publication uses ${publication.bulk_redirects.count} Bulk Redirects, which live in the old account. Moving such a site is not supported yet.`);
    if (!publication.deployment_receipt?.url || !publication.deployment_id || publication.candidate_verified_id !== publication.deployment_id || !publication.commit) block('publication_unverified', 'The live publication has no verified deployment to copy. Publish the site again.');
  }
  const now = runtime.now();
  const leased = !!facts.target?.job_id && (facts.target.lease_until ?? 0) > now;
  const jobs = await getStore().listDocs<{ status?: string }>(paths.deploys(org, siteId));
  if (leased || jobs.some(job => ['queued', 'running', 'pending'].includes(String(job.status)))) block('publication_in_progress', 'A publication of this site is running. Wait until it finishes.');

  let receipt: DirectReceipt | undefined;
  if (publication?.build_task_key && !blockers.some(item => item.code === 'build_engine_required')) {
    const found = await runtime.liveReceipt(org, publication.build_task_key);
    if (found) { try { receipt = validateDirectReceipt(found); } catch { /* reported below */ } }
    if (!receipt) block('artifact_unavailable', 'The exact build output of the live publication is no longer available (build artifacts are kept for 7 days). Publish the site once more with current Core — review its changes first with get_publication_impact and approve the publication as usual — then start the migration within 7 days. Typeroll never rebuilds the site silently during a migration.', { next_tool: 'get_publication_impact' });
  }

  // Zones: every live host, searched in the organization, current and target accounts.
  const hosts = website ? [website, ...(config.active?.redirect_hosts ?? [])] : [];
  const hits = new Map<string, ZoneHit>();
  for (const host of hosts) {
    const hit = await locateZone(org, host, ['default', sourceGroup, group.id]).catch(() => null);
    if (hit) hits.set(host, hit); else block('domain_zone_required', `${host} is not in a zone of a connected Cloudflare account. A guided migration needs its zone in Cloudflare.`);
  }
  const websiteHit = website ? hits.get(website) : undefined;
  const zoneSummary = websiteHit ? { name: websiteHit.zone.name, status: websiteHit.zone.status, account_id: websiteHit.accountId, in_target_account: websiteHit.accountId === targetAccount } : null;
  const apexInOther = [...hits.entries()].some(([host, hit]) => normal(host) === hit.zone.name && hit.accountId !== targetAccount);
  const suggested: HostingMigrationMode | null = !websiteHit ? null : websiteHit.accountId === targetAccount || !apexInOther ? 'dns_switch' : 'zone_moves';
  const mode = requested ?? suggested;
  if (mode === 'dns_switch') {
    for (const [host, hit] of hits) {
      if (hit.zone.status !== 'active') block('zone_not_active', `${hit.zone.name} is not active, so its records cannot be switched. Activate it first.`);
      if (normal(host) === hit.zone.name && hit.accountId !== targetAccount) block('apex_zone_in_other_account', `${host} is the zone apex. Cloudflare Pages serves an apex domain only from a project in the zone's own account, so ${hit.zone.name} must move with the site. Use mode zone_moves.`);
    }
  }
  if (mode === 'zone_moves' && websiteHit) {
    if (websiteHit.accountId === targetAccount) block('zone_already_in_target_account', `${websiteHit.zone.name} is already in the target account. Use mode dns_switch.`);
    if ([...hits.values()].some(hit => hit.zone.id !== websiteHit.zone.id)) block('hosts_in_several_zones', 'The website and redirect hosts are in several zones. Move such a site with mode dns_switch.');
    if (targetAccount) {
      const targetProvider = await runtime.cloudflare(org, group.id);
      const existing = await findZone(targetProvider, targetAccount, websiteHit.zone.name).catch(() => null);
      if (existing?.name === websiteHit.zone.name && existing.status === 'active') block('target_zone_already_active', `${websiteHit.zone.name} is already active in the target account. Use mode dns_switch.`);
    }
    for (const item of await zoneSharers(org, siteId, websiteHit.zone.name, config.active?.media_host ?? null)) block(item.code, item.message);
  }
  const apps = await getStore().getDoc<SiteApps>(paths.apps(org, siteId));
  const analytics = (apps?.apps as Record<string, any> | undefined)?.analytics;
  if (analytics?.enabled && analytics.setup?.account?.account_id && analytics.setup.account.account_id !== targetAccount) {
    warnings.push({ code: 'analytics_stays_in_old_account', message: 'Web Analytics: the copied pages keep their beacon, which reports to the Web Analytics site in the old account until the next publication. After that publication, enable Analytics again in the new account. Typeroll never deletes the old Web Analytics site; it is listed as a leftover.' });
  }
  const steps = mode === 'zone_moves'
    ? ['Copy the live output to a new Pages project in the target account and verify it.', `Create ${websiteHit?.zone.name ?? 'the zone'} pending in the target account and review its records.`, 'Apply the reviewed records; approve with confirm_live_domains.', 'Change the nameservers at the registrar, then tell Typeroll (expect_activation).', 'Typeroll proves who serves the site, then commits it to the new Hosting Group.', 'Clean up the old project when you are satisfied (confirm_live_domains).']
    : ['Copy the live output to a new Pages project in the target account and verify it.', 'Register the website host on the new project and review its record.', 'Approve with confirm_live_domains (and accept the validation window): Typeroll switches the one reviewed record.', 'Typeroll proves who serves the site, then commits it to the new Hosting Group; it restores the record if Cloudflare does not validate in time.', 'Clean up the old project when you are satisfied (confirm_live_domains).'];
  return { ...result({ mode, suggested_mode: suggested, target: targetSummary, zone: zoneSummary, steps }), facts, receipt, hits };
}

// ─── Actions ──────────────────────────────────────────────────────────────

function nextAction(record: HostingMigration | null): { next_action: string; next_step: string } {
  if (!record) return { next_action: 'check', next_step: 'Choose the target Hosting Group and check what the migration needs.' };
  const zone = record.zone;
  switch (record.state) {
    case 'copying': return { next_action: 'wait', next_step: `Copying the live output to ${pagesDev(record.target.project)} (${record.copy.cursor}/${record.copy.unique} files).` };
    case 'preparing': return { next_action: 'wait', next_step: 'Preparing the new project for the website host.' };
    case 'ready':
      if (record.mode === 'zone_moves') {
        if (!zone?.target_zone_id) return { next_action: 'create_zone', next_step: `Create ${zone?.name ?? 'the zone'} pending in the target account (create_zone). Nothing changes for visitors.` };
        if (!zone.plan || zone.plan.expires_at < runtime.now()) return { next_action: 'review_dns', next_step: 'Review the DNS records that will be copied (review_dns).' };
        if (!zone.applied) return { next_action: 'apply_dns', next_step: 'Apply the reviewed records to the pending zone (apply_dns with plan_digest).' };
      }
      return { next_action: 'approve', next_step: record.mode === 'zone_moves'
        ? 'Approve the move (approve with confirm_live_domains: true). Then change the nameservers at the registrar.'
        : `Approve the switch of ${record.source.website_host} (approve with confirm_live_domains: true${validationWindowAllowed(record.hosts[0]?.preparation) ? ' and accept_validation_window: true' : ''}).` };
    case 'armed': return record.activation?.next_check_at
      ? { next_action: 'wait', next_step: `Checking whether ${zone?.name} is active in the target account (next ${record.activation.next_check_at}). You can also run check_activation.` }
      : { next_action: 'expect_activation', next_step: `At the registrar, set the nameservers of ${zone?.name} to ${zone?.target_name_servers.join(', ') || 'the ones Cloudflare shows for the new zone'}. Then call expect_activation; Typeroll checks a few times. check_activation checks once now.` };
    case 'switching': case 'validating': return { next_action: 'wait', next_step: `Waiting until ${record.source.website_host} is proven to be served by the new project.` };
    case 'live': return { next_action: 'cleanup', next_step: 'The new account serves the site. When you are satisfied, remove the old project (cleanup with confirm_live_domains: true). Until then you can roll back.' };
    case 'cleaning': return { next_action: 'wait', next_step: 'Removing the old project after proving the new one serves.' };
    case 'attention': return { next_action: record.error?.code === 'zone_move_back_required' ? 'rollback' : 'check_activation', next_step: record.error?.message ?? 'Check the migration status.' };
    case 'failed': return { next_action: 'retry', next_step: `${record.error?.message ?? 'A step failed.'} Retry, or cancel the migration; nothing changed for visitors.` };
    default: return { next_action: 'none', next_step: record.state === 'completed' ? 'The migration is complete.' : 'The migration was cancelled.' };
  }
}

/** The response every caller gets: status, the single next step, and what was proven. */
export function hostingMigrationView(record: HostingMigration | null) {
  if (!record) return { migration: null, ...nextAction(null) };
  const { lease_id: _lease, lease_until: _until, static_probe: _probe, journal: _journal, ...rest } = record;
  return { migration: { ...rest, zone: rest.zone ? { ...rest.zone, plan: rest.zone.plan ? { ...rest.zone.plan } : null } : null }, ...nextAction(record),
    rollback_available: ['switching', 'validating', 'live', 'attention', 'armed'].includes(record.state),
    cancel_available: ['copying', 'preparing', 'ready', 'armed', 'failed'].includes(record.state) && !record.committed_at };
}

function requireConfirmation(input: Record<string, unknown>, what: string) {
  if (input.confirm_live_domains !== true) throw new ConnectionError(`${what} affects the published site. Repeat with confirm_live_domains: true after the owner approved it.`, 409, 'live_domain_confirmation_required');
}

async function startMigration(org: string, siteId: string, input: Record<string, unknown>) {
  const check = await checkHostingMigration(org, siteId, input, { forStart: true });
  if (!check.mode) throw new ConnectionError('Choose mode zone_moves or dns_switch.', 400, 'invalid_hosting_migration_mode');
  if (check.blockers.length || !check.receipt || !check.facts || !check.target?.account_id || !check.target.project) {
    throw new ConnectionError(check.blockers[0]?.message ?? 'The migration cannot start.', 409, check.blockers[0]?.code ?? 'hosting_migration_blocked', { blockers: check.blockers });
  }
  const { facts, receipt } = check;
  const publication = facts.publication, group = await getHostingGroup(org, check.target.hosting_group_id);
  const id = randomUUID(), now = nowIso();
  const bytes = Buffer.from(JSON.stringify(receipt));
  const unique = uniqueByHash(artifactEntries(receipt));
  const hosts: HostingMigrationHost[] = [...check.hits!.entries()].map(([host, hit]) => ({ host, role: host === facts.config.active!.website_host ? 'website' : 'redirect',
    zone_name: hit.zone.name, zone_id: hit.zone.id, zone_account_id: hit.accountId, zone_group_id: hit.groupId, apex: normal(host) === hit.zone.name }));
  const websiteHit = check.hits!.get(facts.config.active!.website_host!)!;
  const record: HostingMigration = {
    id, org_id: org, site_id: siteId, mode: check.mode, state: 'copying', step: 'upload', revision: randomUUID(), created_at: now, updated_at: now,
    source: { hosting_group_id: facts.site.hosting_group_id ?? 'default', account_id: publication.account_id, project: publication.project, publication_id: publication.publication_id,
      deployment_id: publication.deployment_id, deployment_url: publication.deployment_receipt.url, commit: publication.commit, static_checks_key: publication.static_checks_key,
      build_task_key: publication.build_task_key, website_host: facts.config.active!.website_host!, redirect_hosts: facts.config.active!.redirect_hosts ?? [] },
    target: { hosting_group_id: group.id, hosting_group_revision: group.revision, account_id: check.target.account_id, project: check.target.project, project_created: false, deployment_id: null, deployment_url: null },
    receipt_key: receiptKey(org, id), receipt_digest: createHash('sha256').update(bytes).digest('hex'),
    copy: { files: Object.keys(receipt.files).length, unique: unique.length, cursor: 0, uploaded: 0, bytes: 0, verify_attempts: 0, verified_at: null },
    hosts,
    zone: check.mode === 'zone_moves' ? { name: websiteHit.zone.name, source_zone_id: websiteHit.zone.id, source_account_id: websiteHit.accountId, source_group_id: websiteHit.groupId,
      source_name_servers: websiteHit.zone.name_servers ?? [], target_zone_id: null, target_status: null, target_name_servers: [], created_by_migration: false, plan: null, applied: null, rules: null } : null,
    after_activation: [], approval: null, activation: null, proof: null, committed_at: null, journal: null, cleanup: null,
    warnings: check.warnings.map(item => item.message), leftovers: [], error: null, history: [{ at: now, state: 'copying', note: `Started (${check.mode}).` }],
  };
  // The task artifact expires after 7 days; the migration keeps its own copy of the receipt until it ends.
  await runtime.storage(org, storage => storage.put(record.receipt_key, bytes));
  // The site marker serializes migrations: only one may be open.
  const store = getStore();
  if (!await store.compareAndUpdateDoc<Site>(paths.site(org, siteId), site => !isOpenMigration(site.hosting_migration) && (site.hosting_group_id ?? 'default') === record.source.hosting_group_id,
    { hosting_migration: { id, state: 'copying', updated_at: now } })) throw new ConnectionError('The site changed or another hosting migration started. Read the status again.', 409, 'hosting_migration_in_progress');
  await store.setDoc(hostingMigrationPath(org, siteId, id), record as unknown as Record<string, unknown>);
  let saved = record;
  try {
    saved = await save(saved, { target: { ...saved.target, project_created: await ensureTargetProject(saved) } }, 'Created the Pages project in the target account.');
  } catch (error) {
    saved = await save(saved, { state: 'failed', error: failure(error, 'hosting_migration_start_failed') });
    return hostingMigrationView(saved);
  }
  await schedule(saved);
  return hostingMigrationView(saved);
}

const failure = (error: unknown, code: string) => error instanceof ConnectionError ? { code: error.code ?? code, message: error.message }
  : error instanceof ProviderError ? { code, message: `Cloudflare answered HTTP ${error.status}${error.codes.length ? ` (code ${error.codes.join(', ')})` : ''}.` }
    : { code, message: error instanceof Error ? error.message : 'The step failed.' };

/** Create (or find again) the static project in the target account. Returns whether this migration created it. */
async function ensureTargetProject(record: HostingMigration): Promise<boolean> {
  const { account_id: account, project } = record.target;
  await claimCloudflareResource(record.org_id, account, 'pages_project', project, { siteId: record.site_id });
  const client = await runtime.cloudflare(record.org_id, record.target.hosting_group_id);
  const root = `/accounts/${account}/pages/projects/${project}`;
  let found = await client(root, { missing: true }), created = false;
  if (!found) {
    await client(`/accounts/${account}/pages/projects`, { method: 'POST', body: { name: project, production_branch: 'main' } });
    found = await client(root); created = true;
  }
  if (found.name !== project || found.production_branch !== 'main' || found.source) throw new ConnectionError(`The Pages project ${project} in the target account is not the static project Typeroll expects. Remove it in Cloudflare, then retry.`, 409, 'target_project_conflict');
  if (found.subdomain && normal(found.subdomain) !== pagesDev(project)) {
    if (created) await client(root, { method: 'DELETE', missing: true }).catch(() => {});
    throw new ConnectionError(`Cloudflare gave the new project the address ${found.subdomain} instead of ${pagesDev(project)}. Typeroll removed it; retry later or contact support.`, 409, 'target_project_name_unavailable');
  }
  return created || record.target.project_created;
}

export async function hostingMigrationAction(org: string, siteId: string, input: Record<string, unknown>) {
  const action = input.action;
  if (action === 'check' || action === undefined) {
    const current = await currentHostingMigration(org, siteId);
    if (input.hosting_group_id === undefined || input.hosting_group_id === null || input.hosting_group_id === '') return hostingMigrationView(current);
    const { facts: _facts, receipt: _receipt, hits: _hits, ...check } = await checkHostingMigration(org, siteId, input, { forStart: true });
    return { ...hostingMigrationView(current), check, ...(current && !CLOSED_STATES.includes(current.state) ? {} : {
      next_action: check.ready ? 'start' : 'resolve_blockers', next_step: check.ready ? `Start the migration (start with hosting_group_id and mode ${check.mode}).` : check.blockers[0].message }) };
  }
  if (action === 'start') return startMigration(org, siteId, input);
  const marker = (await readSite(org, siteId)).hosting_migration;
  if (!marker) throw new ConnectionError('This site has no hosting migration. Check and start one first.', 404, 'hosting_migration_not_found');
  if (typeof input.migration_id === 'string' && input.migration_id !== marker.id) throw new ConnectionError('That is not this site’s current hosting migration.', 409, 'hosting_migration_outdated');
  const view = (record: HostingMigration) => hostingMigrationView(record);
  return withLease(org, siteId, marker.id, async record => {
    switch (action) {
      case 'create_zone': return view(await createZone(record));
      case 'review_dns': return view(await reviewDns(record));
      case 'apply_dns': return view(await applyDns(record, input));
      case 'approve': return view(await approve(record, input));
      case 'expect_activation': return view(await expectActivation(record));
      case 'check_activation': return view(await step(record, { manual: true }));
      case 'rollback': return view(await rollback(record, input));
      case 'cleanup': return view(await startCleanup(record, input));
      case 'cancel': return view(await cancel(record));
      case 'retry': return view(await retry(record));
      default: throw new ConnectionError('Choose check, start, create_zone, review_dns, apply_dns, approve, expect_activation, check_activation, rollback, cleanup, cancel or retry.', 400, 'invalid_hosting_migration_action');
    }
  });
}

function requireState(record: HostingMigration, states: HostingMigrationState[], action: string) {
  if (!states.includes(record.state)) throw new ConnectionError(`${action} is not possible while the migration is ${record.state}. ${nextAction(record).next_step}`, 409, 'hosting_migration_state');
}

async function createZone(record: HostingMigration) {
  requireState(record, ['ready'], 'create_zone');
  if (record.mode !== 'zone_moves' || !record.zone) throw new ConnectionError('Only a migration whose zone moves creates a zone.', 409, 'hosting_migration_state');
  const provider = await runtime.cloudflare(record.org_id, record.target.hosting_group_id);
  const { zone, created } = await ensureTargetZone(provider, record.target.account_id, record.zone.name);
  return save(record, { zone: { ...record.zone, target_zone_id: zone.id, target_status: zone.status, target_name_servers: zone.name_servers ?? [], created_by_migration: record.zone.created_by_migration || created } },
    created ? `Created ${zone.name} pending in the target account.` : `Using the pending zone ${zone.name} in the target account.`);
}

async function reviewDns(record: HostingMigration) {
  requireState(record, ['ready'], 'review_dns');
  if (!record.zone?.target_zone_id) throw new ConnectionError('Create the zone in the target account first (create_zone).', 409, 'domain_zone_required');
  const source = await runtime.cloudflare(record.org_id, record.zone.source_group_id);
  const records = await zoneRecords(source, record.zone.source_zone_id);
  const { items, warnings } = buildDnsPlan({ records, zoneName: record.zone.name, websiteHost: record.source.website_host, redirectHosts: record.source.redirect_hosts, oldProject: record.source.project, newProject: record.target.project });
  const plan: DnsPlan = { digest: planDigest(items), zone_name: record.zone.name, source_zone_id: record.zone.source_zone_id, target_zone_id: record.zone.target_zone_id, items, warnings, reviewed_at: nowIso(), expires_at: runtime.now() + 3_600_000 };
  return save(record, { zone: { ...record.zone, plan, applied: null } }, `Reviewed ${items.length} records.`);
}

async function applyDns(record: HostingMigration, input: Record<string, unknown>) {
  requireState(record, ['ready'], 'apply_dns');
  const zone = record.zone;
  if (!zone?.plan || !zone.target_zone_id) throw new ConnectionError('Review the DNS plan first (review_dns).', 409, 'dns_plan_stale');
  if (input.plan_digest !== zone.plan.digest || zone.plan.expires_at < runtime.now()) throw new ConnectionError('Apply exactly the plan you reviewed: pass its plan_digest, within an hour of review_dns.', 409, 'dns_plan_stale');
  // The current zone must still hold what was reviewed; otherwise the copy would be stale.
  const source = await runtime.cloudflare(record.org_id, zone.source_group_id);
  const fresh = buildDnsPlan({ records: await zoneRecords(source, zone.source_zone_id), zoneName: zone.name, websiteHost: record.source.website_host, redirectHosts: record.source.redirect_hosts, oldProject: record.source.project, newProject: record.target.project });
  if (planDigest(fresh.items) !== zone.plan.digest) throw new ConnectionError('DNS in the current zone changed after review. Review the plan again; nothing was written.', 409, 'dns_revision_conflict');
  const target = await runtime.cloudflare(record.org_id, record.target.hosting_group_id);
  const applied = await applyDnsPlan(target, zone.target_zone_id, zone.plan.items);
  const rules = await copyTyperollRules(source, zone.source_zone_id, target, zone.target_zone_id);
  const after = new Set(record.after_activation);
  if (rules.refused) after.add('copy_rules');
  // A pending zone may refuse the Pages custom domain; then it is attached right after activation.
  if (!await attachPagesDomain(record, target)) after.add('attach_pages_domain');
  const warnings = [...new Set([...record.warnings, ...zone.plan.warnings, ...rules.not_copied.map(rule => `Not copied (not Typeroll's): ${rule}. Recreate it in the new account if you still need it.`)])];
  return save(record, { zone: { ...zone, applied: { applied_at: nowIso(), ...applied }, rules }, after_activation: [...after], warnings },
    `Copied ${applied.created.length} records${after.size ? `; after activation: ${[...after].join(', ')}` : ''}.`);
}

/** Register the website host on the new project. False when Cloudflare refuses it for now. */
async function attachPagesDomain(record: HostingMigration, target: ProviderClient): Promise<boolean> {
  const root = `/accounts/${record.target.account_id}/pages/projects/${record.target.project}/domains`;
  try {
    if (!await target(`${root}/${encodeURIComponent(record.source.website_host)}`, { missing: true })) await target(root, { method: 'POST', body: { name: record.source.website_host } });
    return true;
  } catch (error) {
    if (error instanceof ProviderError && error.status >= 400 && error.status < 500 && error.status !== 429) return false;
    throw error;
  }
}

async function approve(record: HostingMigration, input: Record<string, unknown>) {
  requireState(record, ['ready'], 'approve');
  requireConfirmation(input, 'Approving the hosting migration');
  const facts = await sourceFacts(record.org_id, record.site_id);
  if (facts.publication?.publication_id !== record.source.publication_id || facts.publication?.deployment_id !== record.source.deployment_id) {
    throw new ConnectionError('The site was published again after the copy. Cancel this migration and start a new one, so the copy matches what is live.', 409, 'hosting_migration_outdated');
  }
  if (facts.target?.job_id && (facts.target.lease_until ?? 0) > runtime.now()) throw new ConnectionError('A publication of this site is running. Wait until it finishes.', 409, 'publication_in_progress');
  const minutes = input.validation_timeout_minutes === undefined ? DEFAULT_VALIDATION_MINUTES : Number(input.validation_timeout_minutes);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 45) throw new ConnectionError('validation_timeout_minutes must be 5–45.', 400);
  if (record.mode === 'zone_moves') {
    if (!record.zone?.applied) throw new ConnectionError('Apply the reviewed DNS plan to the new zone first (apply_dns).', 409, 'dns_plan_not_applied');
    return save(record, { state: 'armed', approval: { approved_at: nowIso(), accept_validation_window: false, validation_timeout_minutes: minutes, deadline_at: null }, activation: null, error: null },
      'Approved; waiting for the nameserver change.');
  }
  const website = record.hosts.find(host => host.role === 'website')!;
  const preparation = website.preparation;
  if (!preparation) throw new ConnectionError('The website host is not prepared yet. Retry the migration.', 409, 'hosting_migration_state');
  if (!preparation.certificate_ready && !(input.accept_validation_window === true && validationWindowAllowed(preparation))) {
    throw new ConnectionError(preparation.validation_blocker?.message ?? `Cloudflare cannot validate ${website.host} for the new project before the switch. Approve with accept_validation_window: true to accept a short window in which the host may not answer.`, 409, 'validation_window_acceptance_required');
  }
  return step(await save(record, { state: 'switching', step: 'switch', approval: { approved_at: nowIso(), accept_validation_window: input.accept_validation_window === true, validation_timeout_minutes: minutes, deadline_at: null }, error: null }, 'Approved; switching the record.'));
}

async function expectActivation(record: HostingMigration) {
  requireState(record, ['armed', 'attention'], 'expect_activation');
  if (record.mode !== 'zone_moves') throw new ConnectionError('Only a migration whose zone moves waits for nameservers.', 409, 'hosting_migration_state');
  const started = runtime.now();
  const saved = await save(record, { state: record.state === 'attention' && !record.committed_at ? 'armed' : record.state,
    activation: { expected_at: nowIso(), started_at: started, checks: 0, next_check_at: new Date(started).toISOString(), last: record.activation?.last ?? null } }, 'The owner moved the nameservers; checking.');
  return step(saved);
}

async function retry(record: HostingMigration) {
  requireState(record, ['failed', 'attention'], 'retry');
  if (record.state === 'attention') { await schedule(record); return step(record, { manual: true }); }
  const state: HostingMigrationState = record.copy.verified_at ? 'preparing' : 'copying';
  const saved = await save(record, { state, step: state === 'copying' ? (record.target.project_created || record.target.deployment_id ? record.step ?? 'upload' : 'project') : null, error: null }, 'Retrying.');
  await schedule(saved);
  return saved;
}

// ─── Scheduled steps ──────────────────────────────────────────────────────

/** Scheduled-work entry point. Returns the next due time, or null when nothing is scheduled. */
export async function runScheduledHostingMigration(source: string, payload: { id?: string }, now = Date.now()): Promise<number | null> {
  const [, org, , site, , id] = source.split('/');
  if (!org || !site || !id || payload.id !== id || source !== hostingMigrationPath(org, site, id)) return null;
  try {
    const record = await withLease(org, site, id, current => step(current));
    return dueAfter(record, now);
  } catch (error) {
    if (error instanceof ConnectionError && error.code === 'hosting_migration_busy') return now + 30_000;
    if (error instanceof ConnectionError && error.code === 'hosting_migration_not_found') return null;
    throw error;
  }
}

/** When the next scheduled run is due for a saved record, or null. */
function dueAfter(record: HostingMigration, now: number): number | null {
  if (record.state === 'copying') return record.step === 'wait_deploy' ? now + 5_000 : record.step === 'verify_wait' ? now + 30_000 : now + 1_000;
  if (record.state === 'preparing' || record.state === 'switching') return now + 1_000;
  if (record.state === 'validating') return now + 60_000;
  if (record.state === 'cleaning') return record.cleanup?.step === 'verify' ? now + 60_000 : now + 1_000;
  if (record.state === 'armed' && record.activation?.next_check_at) return Math.max(now + 1_000, Date.parse(record.activation.next_check_at));
  return null;
}

/** One bounded step of the current state. Failures before traffic changed stop in `failed`. */
async function step(record: HostingMigration, opts: { manual?: boolean } = {}): Promise<HostingMigration> {
  try {
    switch (record.state) {
      case 'copying': return await copyStep(record);
      case 'preparing': return await prepareStep(record);
      case 'armed': return await activationStep(record, opts.manual === true);
      case 'switching': return await switchStep(record);
      case 'validating': case 'attention': return record.committed_at && record.state === 'attention' ? record : await validateStep(record, opts.manual === true);
      case 'cleaning': return await cleanupStep(record);
      default:
        if (opts.manual) throw new ConnectionError(`Nothing to check while the migration is ${record.state}. ${nextAction(record).next_step}`, 409, 'hosting_migration_state');
        return record;
    }
  } catch (error) {
    // A step may have saved progress before it failed: record the failure on the latest revision.
    record = (await getStore().getDoc<HostingMigration>(hostingMigrationPath(record.org_id, record.site_id, record.id))) ?? record;
    // Transient provider or network trouble keeps the state; the next run retries.
    const transient = error instanceof ConnectionError ? error.status >= 500 : error instanceof ProviderError ? error.status === 429 || error.status >= 500 : !(error instanceof ConnectionError);
    if (opts.manual && error instanceof ConnectionError && error.code === 'hosting_migration_state') throw error;
    if (transient && ['copying', 'preparing', 'validating', 'cleaning', 'switching'].includes(record.state)) {
      return save(record, { error: failure(error, 'hosting_migration_retrying') }, 'A provider was unavailable; retrying.');
    }
    if (['copying', 'preparing'].includes(record.state)) return save(record, { state: 'failed', error: failure(error, 'hosting_migration_step_failed') });
    if (record.state === 'switching' && record.mode === 'dns_switch' && !record.hosts.some(host => host.switched_at)) {
      return save(record, { state: 'ready', step: null, approval: null, error: failure(error, 'hosting_migration_switch_failed') }, 'The switch was refused; nothing changed.');
    }
    return save(record, { state: 'attention', error: failure(error, 'hosting_migration_step_failed') });
  }
}

async function copyStep(record: HostingMigration): Promise<HostingMigration> {
  const target = await runtime.cloudflare(record.org_id, record.target.hosting_group_id);
  const root = `/accounts/${record.target.account_id}/pages/projects/${record.target.project}`;
  if (record.step === 'project') return save(record, { step: 'upload', target: { ...record.target, project_created: await ensureTargetProject(record) } });
  const readReceipt = async () => {
    const bytes = await runtime.storage(record.org_id, storage => storage.read(record.receipt_key, 64 * 1024 * 1024));
    if (createHash('sha256').update(bytes).digest('hex') !== record.receipt_digest) throw new ConnectionError('The stored publication receipt changed. Cancel and start the migration again.', 409, 'artifact_receipt_invalid');
    return validateDirectReceipt(JSON.parse(bytes.toString('utf8')));
  };
  if (record.step === 'upload' || !record.step) {
    const receipt = await readReceipt();
    const unique = uniqueByHash(artifactEntries(receipt));
    const jwt = await uploadGrant(target, record.target.account_id, record.target.project);
    const origin = new URL(record.source.deployment_url).origin;
    const batch = await copyArtifactBatch({ unique, cursor: record.copy.cursor, sourceOrigin: origin, jwt, publicFetch: runtime.publicFetch, assetsFetch: runtime.assetsFetch });
    return save(record, { step: batch.done ? 'deploy' : 'upload', error: null,
      copy: { ...record.copy, cursor: batch.cursor, uploaded: record.copy.uploaded + batch.uploaded, bytes: record.copy.bytes + batch.bytes } });
  }
  if (record.step === 'deploy') {
    const receipt = await readReceipt();
    const jwt = await uploadGrant(target, record.target.account_id, record.target.project);
    await retainCopiedAssets(receipt, jwt, runtime.assetsFetch);
    const deployment = await finalizeDirectUpload(target, { account: record.target.account_id, project: record.target.project, branch: 'main', commit: record.source.commit }, receipt);
    if (!deployment?.id) throw new ConnectionError('Cloudflare did not return the new deployment.', 502);
    return save(record, { step: 'wait_deploy', target: { ...record.target, deployment_id: String(deployment.id), deployment_url: deployment.url ?? null } }, 'Deployed the copied output.');
  }
  if (record.step === 'wait_deploy') {
    const [project, deployed] = await Promise.all([target(root), target(`${root}/deployments/${encodeURIComponent(record.target.deployment_id!)}`)]);
    if (deployed?.latest_stage?.status === 'failure' || deployed?.latest_stage?.status === 'canceled') throw new ConnectionError('Cloudflare could not deploy the copied output. Retry; the live site is unchanged.', 409, 'artifact_deploy_failed');
    if (deployed?.latest_stage?.name !== 'deploy' || deployed.latest_stage.status !== 'success') return record;
    assertSuccessfulStaticDeployment(deployed, project);
    const url = new URL(deployed.url);
    if (url.protocol !== 'https:' || !url.hostname.endsWith(`.${pagesDev(record.target.project)}`)) throw new ConnectionError('Cloudflare returned an unexpected deployment address.', 502);
    return save(record, { step: 'verify', target: { ...record.target, deployment_url: url.origin, deployment: { id: deployed.id, url: deployed.url, uses_functions: false, latest_stage: deployed.latest_stage,
      deployment_trigger: deployed.deployment_trigger, aliases: deployed.aliases ?? [], short_id: deployed.short_id } } });
  }
  // verify / verify_wait: the copied deployment must pass the live publication's own static checks.
  const path = hostingMigrationPath(record.org_id, record.site_id, record.id);
  await getStore().updateDoc(path, { static_probe: null });
  const verified = await runtime.verifyStatic(record.org_id, path, record.source.static_checks_key, record.target.deployment_url!);
  const after = (await getStore().getDoc<HostingMigration>(path))!;
  record = { ...record, static_probe: after.static_probe, verification_message: after.verification_message ?? null };
  if (verified) return save(record, { state: 'preparing', step: null, copy: { ...record.copy, verified_at: nowIso() }, verification_message: null, error: null }, 'The copied deployment matches the live publication.');
  if (!after.static_probe) return save(record, { step: 'verify' });
  const attempts = record.copy.verify_attempts + 1;
  if (attempts >= COPY_VERIFY_ATTEMPTS) throw new ConnectionError(`The copied deployment does not match the live publication: ${after.verification_message ?? 'a static check failed'} Nothing changed for visitors. Cancel the migration, publish the site again and start a new migration.`, 409, 'artifact_verification_failed');
  return save(record, { step: 'verify_wait', copy: { ...record.copy, verify_attempts: attempts } });
}

async function prepareStep(record: HostingMigration): Promise<HostingMigration> {
  if (record.mode === 'zone_moves') return save(record, { state: 'ready', step: null }, 'The copy is verified. Create the zone in the target account next.');
  const target = await runtime.cloudflare(record.org_id, record.target.hosting_group_id);
  const hosts = [...record.hosts];
  for (const [index, host] of hosts.entries()) {
    if (host.role !== 'website') continue;
    const dns = await runtime.cloudflare(record.org_id, host.zone_group_id);
    const preparation = await preparePagesDomain(target, { accountId: record.target.account_id, project: record.target.project, branch: 'main', hostname: host.host, dnsMode: 'automatic',
      configureTraffic: false, dnsProvider: dns, dnsAccountId: host.zone_account_id, orgId: record.org_id, deployment: null });
    hosts[index] = { ...host, preparation, before: preparation.previous_records ?? [] };
  }
  return save(record, { state: 'ready', step: null, hosts }, 'The new project is ready for the switch.');
}

async function activationStep(record: HostingMigration, manual: boolean): Promise<HostingMigration> {
  if (!record.zone?.target_zone_id) throw new ConnectionError('The migration has no target zone.', 409, 'domain_zone_required');
  if (!manual && !record.activation?.next_check_at) return record;
  const target = await runtime.cloudflare(record.org_id, record.target.hosting_group_id);
  const zone = await findZone(target, record.target.account_id, record.zone.name);
  const nameServers = await runtime.nameServers(record.zone.name);
  const active = zone?.id === record.zone.target_zone_id && zone.status === 'active' && sameNameServers(nameServers, zone.name_servers ?? record.zone.target_name_servers);
  const activation = record.activation ?? { expected_at: nowIso(), started_at: runtime.now(), checks: 0, next_check_at: null, last: null };
  const checks = activation.checks + 1;
  const last = { checked_at: nowIso(), zone_status: zone?.status ?? null, name_servers: nameServers };
  if (active) return save(record, { state: 'switching', step: 'activate', activation: { ...activation, checks, next_check_at: null, last }, zone: { ...record.zone, target_status: 'active' } }, `${record.zone.name} is active in the target account.`);
  // The same bounded series as a domain switch's follow-up checks: now, then 2, 10 and 30 minutes after the signal.
  const next = manual ? activation.next_check_at : SERVING_CHECK_OFFSETS_MINUTES.map(minutes => activation.started_at + minutes * 60_000).find(due => due > runtime.now()) ?? null;
  return save(record, { activation: { ...activation, checks, next_check_at: next ? new Date(next).toISOString() : null, last } });
}

async function switchStep(record: HostingMigration): Promise<HostingMigration> {
  const minutes = record.approval?.validation_timeout_minutes ?? DEFAULT_VALIDATION_MINUTES;
  const deadline = runtime.now() + minutes * 60_000;
  if (record.mode === 'zone_moves') {
    const target = await runtime.cloudflare(record.org_id, record.target.hosting_group_id);
    const after = new Set(record.after_activation);
    let rules = record.zone!.rules;
    if (after.has('copy_rules')) {
      const source = await runtime.cloudflare(record.org_id, record.zone!.source_group_id);
      rules = await copyTyperollRules(source, record.zone!.source_zone_id, target, record.zone!.target_zone_id!);
      if (rules.refused) throw new ConnectionError(`${rules.refused} Grant the Hosting Group connection rule permissions for the zone, then check again.`, 409, 'rules_copy_refused');
      after.delete('copy_rules');
    }
    if (!await attachPagesDomain(record, target)) throw new ConnectionError(`Cloudflare refused to add ${record.source.website_host} to the new Pages project after activation. Check the zone in the target account, then check again.`, 409, 'pages_domain_refused');
    after.delete('attach_pages_domain');
    return save(record, { state: 'validating', step: null, after_activation: [...after], zone: { ...record.zone!, rules }, approval: { ...record.approval!, deadline_at: deadline } }, 'Activation steps done; proving who serves.');
  }
  // dns_switch: change exactly the reviewed record, as an approved domain cutover does.
  const hosts = [...record.hosts];
  for (const [index, host] of hosts.entries()) {
    if (host.role !== 'website' || host.switched_at || !host.preparation) continue;
    const dns = await runtime.cloudflare(record.org_id, host.zone_group_id);
    await applyPreparedTraffic(dns, host.preparation, { acceptValidationWindow: record.approval?.accept_validation_window === true });
    hosts[index] = { ...host, switched_at: nowIso() };
    record = await save(record, { hosts }, `Switched ${host.host} to ${pagesDev(record.target.project)}.`);
  }
  return save(record, { state: 'validating', step: null, approval: { ...record.approval!, deadline_at: deadline } }, 'Proving who serves.');
}

/** Who serves the site now: every required item must hold before commit and before cleanup. */
export async function whoServes(record: HostingMigration, opts: { requireNewDomain?: boolean } = {}): Promise<{ ok: boolean; items: ProofItem[]; pages: PagesDomainObservation | null }> {
  const items: ProofItem[] = [];
  const target = await runtime.cloudflare(record.org_id, record.target.hosting_group_id);
  const website = record.source.website_host;
  const websiteHost = record.hosts.find(host => host.role === 'website');
  const dnsZone = record.mode === 'zone_moves'
    ? { provider: target, zoneId: record.zone!.target_zone_id! }
    : { provider: await runtime.cloudflare(record.org_id, websiteHost!.zone_group_id), zoneId: websiteHost!.zone_id };
  const pages = await observePagesDomain(target, { accountId: record.target.account_id, project: record.target.project, host: website, now: runtime.now(),
    lastRetryAt: websiteHost?.pages_domain?.retried_at ?? null, dnsPointsAtProject: () => hostPointsAtProject({ host: website, project: record.target.project, zone: dnsZone }) });
  items.push({ id: `pages_domain:${website}`, required: opts.requireNewDomain !== false, ok: pages.status === 'active', message: pages.status === 'active' ? `${website} is an active custom domain of ${record.target.project}.` : `The custom domain ${website} of ${record.target.project} is ${pages.status ?? 'unknown'}${pages.error_message ? ` (${pages.error_message})` : ''}.` });
  const points = await hostPointsAtProject({ host: website, project: record.target.project, zone: dnsZone }).catch(() => null);
  items.push({ id: `dns:${website}`, required: true, ok: points === true, message: points ? `DNS sends ${website} to ${pagesDev(record.target.project)}.` : `DNS does not (yet) send ${website} to ${pagesDev(record.target.project)}.` });
  const served = await observeWebsiteHost(website, record.source.publication_id, runtime.servingFetch);
  items.push({ id: `serving:${website}`, required: true, ok: served.status === 'serving', message: served.status === 'serving' ? `${website} serves publication ${record.source.publication_id}.` : `${website} answered ${served.http_status ?? 'nothing'}${served.publication ? ` with publication ${served.publication}` : ''}.` });
  for (const host of record.source.redirect_hosts) {
    const observed = await observeRedirectHost(host, website, record.source.publication_id, runtime.servingFetch);
    items.push({ id: `redirect:${host}`, required: true, ok: observed.status === 'serving', message: observed.status === 'serving' ? `${host} redirects to ${website}.` : `${host} does not redirect to ${website} (HTTP ${observed.http_status ?? 'none'}).` });
  }
  if (record.mode === 'zone_moves') {
    const zone = await findZone(target, record.target.account_id, record.zone!.name).catch(() => null);
    const ns = await runtime.nameServers(record.zone!.name);
    items.push({ id: 'zone_active', required: true, ok: zone?.id === record.zone!.target_zone_id && zone.status === 'active', message: `${record.zone!.name} is ${zone?.status ?? 'unknown'} in the target account.` });
    items.push({ id: 'nameservers', required: true, ok: sameNameServers(ns, zone?.name_servers ?? record.zone!.target_name_servers), message: `Public nameservers: ${ns?.join(', ') ?? 'unreadable'}.` });
  }
  try {
    const source = await runtime.cloudflare(record.org_id, record.source.hosting_group_id);
    const old = await source(`/accounts/${record.source.account_id}/pages/projects/${record.source.project}/domains/${encodeURIComponent(website)}`, { missing: true });
    items.push({ id: `old_project:${website}`, required: false, ok: true, message: old ? `The old project still lists ${website} (${old.status ?? 'unknown'}); it is detached at cleanup.` : `The old project no longer lists ${website}.` });
  } catch { items.push({ id: `old_project:${website}`, required: false, ok: true, message: 'The old project could not be read; this is evidence only.' }); }
  return { ok: items.every(item => !item.required || item.ok), items, pages };
}

async function validateStep(record: HostingMigration, manual: boolean): Promise<HostingMigration> {
  const proof = await whoServes(record);
  const hosts = record.hosts.map(host => host.role === 'website' ? { ...host, pages_domain: proof.pages } : host);
  const stamped = { checked_at: nowIso(), ok: proof.ok, items: proof.items };
  if (proof.ok) return commit(await save(record, { proof: stamped, hosts, error: null }));
  const deadline = record.approval?.deadline_at ?? 0;
  if (runtime.now() < deadline || (manual && record.state === 'validating')) return save(record, { proof: stamped, hosts });
  if (record.mode === 'dns_switch') {
    const restored = await restoreDns(record);
    return save(restored, { state: 'ready', step: null, approval: null, proof: stamped, hosts: restored.hosts.map(host => ({ ...host, switched_at: null })),
      error: { code: 'validation_timeout', message: `${record.source.website_host} was not proven to be served by the new project within ${record.approval?.validation_timeout_minutes ?? DEFAULT_VALIDATION_MINUTES} minutes, so Typeroll restored the previous record. ${proof.items.filter(item => item.required && !item.ok).map(item => item.message).join(' ')}` } }, 'Deadline passed; previous DNS restored.');
  }
  return save(record, { state: 'attention', proof: stamped, hosts, error: { code: 'zone_activation_unproven', message: `The new zone is active but the new project is not proven to serve ${record.source.website_host}: ${proof.items.filter(item => item.required && !item.ok).map(item => item.message).join(' ')} Run check_activation after fixing it, or roll back (which first needs the nameservers moved back).` } });
}

/** Restore the journaled record of each switched host. Refuses when someone changed it since. */
async function restoreDns(record: HostingMigration): Promise<HostingMigration> {
  for (const host of record.hosts) {
    if (!host.switched_at || !host.before) continue;
    const dns = await runtime.cloudflare(record.org_id, host.zone_group_id);
    const current = (await dns(`/zones/${host.zone_id}/dns_records?name=${encodeURIComponent(host.host)}&per_page=100`)).filter((item: any) => ['A', 'AAAA', 'CNAME'].includes(item.type));
    const ours = current.length === 1 && current[0].type === 'CNAME' && normal(current[0].content) === pagesDev(record.target.project);
    const original = current.length === host.before.length && host.before.every(before => current.some((item: any) => item.type === before.type && item.content === before.content && Boolean(item.proxied) === Boolean(before.proxied)));
    if (original) continue;
    if (!ours || host.before.length > 1) throw new ConnectionError(`DNS for ${host.host} changed after the switch, so Typeroll did not restore it. Restore ${host.before.map(item => `${item.type} ${item.content}`).join(', ')} yourself.`, 409, 'rollback_dns_conflict');
    if (host.before.length === 0) await dns(`/zones/${host.zone_id}/dns_records/${current[0].id}`, { method: 'DELETE', missing: true });
    else await dns(`/zones/${host.zone_id}/dns_records/${current[0].id}`, { method: 'PATCH', body: dnsRecordBody({ ...host.before[0], name: host.host }) });
  }
  return record;
}

/** Proven: the site now belongs to the target Hosting Group, with the copied deployment as its live publication. */
async function commit(record: HostingMigration): Promise<HostingMigration> {
  const store = getStore(), org = record.org_id, site = record.site_id, now = runtime.now();
  const targetDoc = await store.getDoc<any>(targetPath(org, site));
  const previous = targetDoc?.last_publication;
  if (previous?.publication_id !== record.source.publication_id || previous?.deployment_id !== record.source.deployment_id) {
    throw new ConnectionError('The site was published again during the migration. Roll back, then start a new migration.', 409, 'hosting_migration_outdated');
  }
  const deployment = record.target.deployment as any;
  const migrated: Record<string, unknown> = { ...previous, hosting_group_id: record.target.hosting_group_id, hosting_group_revision: record.target.hosting_group_revision,
    account_id: record.target.account_id, project: record.target.project, deployment_id: record.target.deployment_id, candidate_verified_id: record.target.deployment_id,
    deployment_receipt: deployment, deployment_checked: null, project_prepared: true, migrated_from: { hosting_group_id: record.source.hosting_group_id, account_id: record.source.account_id,
      project: record.source.project, deployment_id: record.source.deployment_id, migration_id: record.id } };
  for (const key of ['cache_purged_deployment', 'cache_purged_hosts', 'website_preparation']) delete migrated[key];
  const site0 = await readSite(org, site);
  const journal = { previous_publication: previous, previous_site: { hosting_group_id: site0.hosting_group_id ?? null, hosting_project: site0.hosting_project ?? null } };
  record = await save(record, { journal }, 'Journaled the previous assignment.');
  if (!await store.compareAndUpdateDoc<any>(targetPath(org, site), value => (!value.job_id || (value.lease_until ?? 0) < now) &&
    value.last_publication?.publication_id === record.source.publication_id && value.last_publication?.deployment_id === record.source.deployment_id, { last_publication: migrated })) {
    throw new ConnectionError('A publication started during the migration. Wait until it finishes, then check again.', 503, 'publication_in_progress');
  }
  if (!await store.compareAndUpdateDoc<Site>(paths.site(org, site), value => (value.hosting_group_id ?? 'default') === record.source.hosting_group_id && value.hosting_migration?.id === record.id,
    { hosting_group_id: record.target.hosting_group_id, hosting_project: { hosting_group_id: record.target.hosting_group_id, account_id: record.target.account_id, project: record.target.project, migration_id: record.id } })) {
    await store.compareAndUpdateDoc<any>(targetPath(org, site), value => value.last_publication?.deployment_id === record.target.deployment_id, { last_publication: previous });
    throw new ConnectionError('The site’s Hosting Group changed during the migration. Check the site, then retry.', 409, 'hosting_group_revision_conflict');
  }
  const config = await getSiteDomains(org, site);
  await scheduleServingChecks(org, site, { publication_id: record.source.publication_id, website_host: record.source.website_host, job_id: config.published?.job_id ?? null }).catch(() => {});
  return save(record, { state: 'live', committed_at: nowIso(), error: null }, `${record.source.website_host} is served by the new account; the site now uses Hosting Group ${record.target.hosting_group_id}.`);
}

async function rollback(record: HostingMigration, input: Record<string, unknown>): Promise<HostingMigration> {
  requireState(record, ['armed', 'switching', 'validating', 'live', 'attention'], 'rollback');
  if (record.state === 'armed') return save(record, { state: 'ready', approval: null, activation: null }, 'Approval withdrawn before the nameserver change.');
  requireConfirmation(input, 'Rolling back the hosting migration');
  const store = getStore(), org = record.org_id, site = record.site_id;
  if (record.mode === 'zone_moves') {
    const ns = await runtime.nameServers(record.zone!.name);
    const old = await findZone(await runtime.cloudflare(org, record.zone!.source_group_id), record.zone!.source_account_id, record.zone!.name).catch(() => null);
    if (sameNameServers(ns, record.zone!.target_name_servers) || !sameNameServers(ns, record.zone!.source_name_servers) || old?.id !== record.zone!.source_zone_id || old.status !== 'active') {
      const error = { code: 'zone_move_back_required', message: `Rolling back needs ${record.zone!.name} served by the old account again: at the registrar, set its nameservers back to ${record.zone!.source_name_servers.join(', ')}, wait until public DNS shows them (now: ${ns?.join(', ') ?? 'unreadable'}) and the zone is active in the old account again (now: ${old?.status ?? 'not found'}; Cloudflare → the zone → Overview → Re-check nameservers), then roll back again. Cloudflare keeps a moved zone only for a limited time.` };
      await save(record, { state: 'attention', error });
      throw new ConnectionError(error.message, 409, error.code);
    }
  }
  if (record.committed_at && record.journal) {
    const targetDoc = await store.getDoc<any>(targetPath(org, site));
    if (targetDoc?.last_publication?.deployment_id !== record.target.deployment_id) throw new ConnectionError('The site was published again in the new account after the migration, so rolling back would restore an older site. Keep the new account, or publish again after moving back manually.', 409, 'rollback_superseded');
  }
  if (record.mode === 'dns_switch') record = await restoreDns(record);
  if (record.committed_at && record.journal) {
    await store.compareAndUpdateDoc<any>(targetPath(org, site), value => value.last_publication?.deployment_id === record.target.deployment_id, { last_publication: record.journal.previous_publication });
    await store.compareAndUpdateDoc<Site>(paths.site(org, site), value => value.hosting_migration?.id === record.id,
      { hosting_group_id: record.journal.previous_site.hosting_group_id ?? 'default', hosting_project: record.journal.previous_site.hosting_project ?? null });
    const config = await getSiteDomains(org, site);
    await scheduleServingChecks(org, site, { publication_id: record.source.publication_id, website_host: record.source.website_host, job_id: config.published?.job_id ?? null }).catch(() => {});
  }
  return save(record, { state: 'ready', step: null, approval: null, activation: null, committed_at: null, journal: null, proof: null,
    hosts: record.hosts.map(host => ({ ...host, switched_at: null })), error: null }, 'Rolled back; the old account serves the site again.');
}

async function startCleanup(record: HostingMigration, input: Record<string, unknown>): Promise<HostingMigration> {
  requireState(record, ['live'], 'cleanup');
  requireConfirmation(input, 'Removing the old hosting');
  const proof = await whoServes(record);
  const stamped = { checked_at: nowIso(), ok: proof.ok, items: proof.items };
  if (!proof.ok) {
    await save(record, { proof: stamped });
    throw new ConnectionError(`Typeroll could not prove now that the new account serves the site, so nothing was removed: ${proof.items.filter(item => item.required && !item.ok).map(item => item.message).join(' ')}`, 409, 'who_serves_unproven', { proof: stamped });
  }
  return step(await save(record, { state: 'cleaning', proof: stamped, cleanup: { step: 'detach', detached: [], verify_attempts: 0, removal: null } }, 'Cleanup approved.'));
}

async function cleanupStep(record: HostingMigration): Promise<HostingMigration> {
  const cleanup = record.cleanup!;
  const source = await runtime.cloudflare(record.org_id, record.source.hosting_group_id);
  const domains = `/accounts/${record.source.account_id}/pages/projects/${record.source.project}/domains`;
  if (cleanup.step === 'detach') {
    await source(`${domains}/${encodeURIComponent(record.source.website_host)}`, { method: 'DELETE', missing: true });
    return save(record, { cleanup: { ...cleanup, step: 'verify', detached: [record.source.website_host] } }, `Detached ${record.source.website_host} from the old project.`);
  }
  if (cleanup.step === 'verify') {
    const proof = await whoServes(record);
    const stamped = { checked_at: nowIso(), ok: proof.ok, items: proof.items };
    if (proof.ok) return save(record, { proof: stamped, cleanup: { ...cleanup, step: 'remove' } }, 'Proven again without the old project.');
    const attempts = cleanup.verify_attempts + 1;
    if (attempts < CLEANUP_VERIFY_ATTEMPTS) return save(record, { proof: stamped, cleanup: { ...cleanup, verify_attempts: attempts } });
    // Put the old project back exactly as it was serving, then stop for the owner.
    for (const host of cleanup.detached) await source(domains, { method: 'POST', body: { name: host } }).catch(() => {});
    return save(record, { state: 'live', proof: stamped, cleanup: null, error: { code: 'cleanup_verification_failed', message: `Without the old project, ${record.source.website_host} was not proven to be served by the new one, so Typeroll attached it to the old project again and removed nothing. ${proof.items.filter(item => item.required && !item.ok).map(item => item.message).join(' ')}` } });
  }
  if (cleanup.step === 'remove') {
    const leftovers = [...record.leftovers];
    const owner = await cloudflareResourceRecord(record.source.account_id, 'pages_project', record.source.project);
    if (owner?.org_id !== record.org_id || owner.site_id !== record.site_id) {
      leftovers.push(`The old Pages project ${record.source.project} was not created by Typeroll for this site, so it was left in the old account. Delete it in Cloudflare when you no longer need it.`);
      return save(record, { leftovers, cleanup: { ...cleanup, step: 'storage' } });
    }
    const group = await getHostingGroup(record.org_id, record.source.hosting_group_id).catch(() => null);
    const label = generatedCloudflareNames(record.org_id, record.site_id).site_label!;
    const labels = [publicationAddressLabel(label, 'main'), publicationAddressLabel(label, 'preview')];
    const old: SitePagesProject = { account_id: record.source.account_id, project: record.source.project, hosting_group_id: record.source.hosting_group_id, dns_mode: 'automatic',
      hosts: group?.sites_domain ? labels.map(item => `${item}.${group.sites_domain}`) : [], labels };
    const removal = await removeSitePagesProject(record.org_id, old, cleanup.removal, { pages: source });
    if (removal.status === 'in_progress') return save(record, { cleanup: { ...cleanup, removal } });
    if (removal.status === 'left') leftovers.push(...removal.left);
    return save(record, { leftovers, cleanup: { ...cleanup, step: 'storage', removal } }, removal.status === 'removed' ? `Removed the old Pages project ${record.source.project}.` : 'The old project was left; see leftovers.');
  }
  const leftovers = [...record.leftovers];
  const removed = await runtime.storage(record.org_id, storage => storage.remove([record.receipt_key])).catch(error => ({ failed: [{ key: record.receipt_key, reason: error instanceof Error ? error.message : 'unknown' }] }));
  if (removed.failed.length) leftovers.push(`The stored receipt copy ${record.receipt_key} could not be deleted (${removed.failed[0].reason}); it is private and harmless.`);
  if (record.warnings.some(warning => warning.startsWith('Web Analytics'))) leftovers.push('The Web Analytics site in the old account was kept. Delete it there when the new account reports visits.');
  if (record.mode === 'zone_moves') leftovers.push(`${record.zone!.name} in the old account is no longer active there; Cloudflare removes a moved zone by itself. Its non-Typeroll rules were not copied.`);
  return save(record, { state: 'completed', leftovers, cleanup: null }, 'Migration complete.');
}

async function cancel(record: HostingMigration): Promise<HostingMigration> {
  requireState(record, ['copying', 'preparing', 'ready', 'armed', 'failed'], 'cancel');
  if (record.committed_at) throw new ConnectionError('The site already moved. Roll back instead.', 409, 'hosting_migration_state');
  if (record.mode === 'zone_moves' && record.zone?.target_zone_id) {
    const ns = await runtime.nameServers(record.zone.name);
    if (sameNameServers(ns, record.zone.target_name_servers)) throw new ConnectionError(`${record.zone.name} already uses the new account's nameservers. Set them back to ${record.zone.source_name_servers.join(', ')} first.`, 409, 'zone_move_back_required');
  }
  const leftovers = [...record.leftovers];
  const target = await runtime.cloudflare(record.org_id, record.target.hosting_group_id);
  const root = `/accounts/${record.target.account_id}/pages/projects/${record.target.project}`;
  try {
    // The website host never served from the new project before approval; detach it, then remove the project.
    await target(`${root}/domains/${encodeURIComponent(record.source.website_host)}`, { method: 'DELETE', missing: true });
    const owner = await cloudflareResourceRecord(record.target.account_id, 'pages_project', record.target.project);
    if (owner?.org_id === record.org_id && owner.site_id === record.site_id) {
      let removal: PagesProjectRemoval | null = null;
      const labels = [publicationAddressLabel(generatedCloudflareNames(record.org_id, record.site_id).site_label!, 'main')];
      for (let round = 0; round < 5 && removal?.status !== 'removed' && removal?.status !== 'left'; round++) {
        removal = await removeSitePagesProject(record.org_id, { account_id: record.target.account_id, project: record.target.project, hosting_group_id: record.target.hosting_group_id, dns_mode: 'automatic', hosts: [], labels }, removal, { pages: target });
      }
      if (removal?.status !== 'removed') leftovers.push(...(removal?.left ?? [`Delete the Pages project ${record.target.project} in the target account.`]));
    }
  } catch (error) {
    leftovers.push(`The new Pages project ${record.target.project} could not be removed (${failure(error, 'cancel').message}). Delete it in the target account.`);
  }
  const removed = await runtime.storage(record.org_id, storage => storage.remove([record.receipt_key])).catch(() => ({ failed: [{ key: record.receipt_key, reason: 'unavailable' }] }));
  if (removed.failed.length) leftovers.push(`The stored receipt copy ${record.receipt_key} could not be deleted; it is private and harmless.`);
  if (record.zone?.target_zone_id) leftovers.push(`${record.zone.name} stays pending in the target account${record.zone.applied ? ' with the copied records' : ''}. Delete it there if you do not need it; it serves nothing.`);
  return save(record, { state: 'cancelled', leftovers, step: null }, 'Cancelled; the live site never changed.');
}
