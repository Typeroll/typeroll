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
//   prepare  dns_switch: the website host's one record is reviewed. zone_moves:
//            the zone is created, pending, in the target account and its
//            records copied as the owner reviewed (with everything that does
//            not move listed for acknowledgement). Nothing is registered on
//            the new Pages project before approval, so the old project's
//            custom domain is never disturbed by a migration that waits.
//   switch   Only after approve with confirm_live_domains. dns_switch registers
//            the host on the new project and changes the one reviewed record;
//            zone_moves registers it (or the owner accepts the gap until
//            activation) and waits for the owner to move the nameservers and
//            say so (expect_activation), then checks for up to a day.
//   verify   "Who serves" proof: the new project's custom domain is active,
//            DNS points at the new project and the host serves the same
//            publication. Then the site is committed to the target group.
//   cleanup  Only on request, with confirm_live_domains and a fresh proof:
//            the old project's domain is detached, serving is proven again,
//            then the old project and the stored receipt copy are removed.
//
// Rollback is possible until cleanup; `finish` ends a committed migration
// without cleanup. Every refusal names one next step. Domain changes, site
// deletion and other migrations wait while a migration is open; publishing
// waits until it is live and again during cleanup (checked at enqueue and when
// the job runs). Nothing polls in `armed` until the owner signals the move.
//
// Scheduling: every state the scheduler advances (copying, preparing,
// switching, validating, cleaning, and armed once the owner signalled the
// move) has one pending `hosting_migration_run`. The runner chains itself
// (its next due time); every action and every status read calls ensureRun,
// which schedules a run when none is pending, so a transition cannot leave a
// migration without one and a migration stranded that way recovers on its
// next read. There is no sweep over migrations.
//
// A site transfer that takes the domain along (lib/site-transfer/domain-move.ts)
// runs this same machine with its target in the receiving Organization
// (`transfer_id`, `target.org_id`). Nothing is assigned to the site then: a
// proven move stops in `proven`, and the hand-over transfers the site.

import { fallBack, ignoreError, logSkipped } from '../runtime/error-log';
import { RENEWED_LEASE_MS, renewWhileRunning } from '../runtime/lease-renewal';
import { createHash, randomUUID } from 'node:crypto';
import { paths, type Site, type SiteApps } from '@typeroll/shared';
import { getStore } from '../datastore';
import { buildStorage } from '../builds/storage';
import { completedBuild } from '../builds/jobs';
import { finalizeDirectUpload } from '../builds/upload';
import { verifyStaticBatch } from '../builds/publication';
import { validateDirectReceipt, type DirectReceipt } from '../builds/direct-upload.mjs';
import { putScheduledWork, workPath, type ScheduledWork } from '../scheduling/index';
import { workLocation } from '../scheduling/objects';
import { createSafeFetch } from '../net/safe-fetch';
import { ConnectionError, getConnection } from './connections';
import { cloudflareClient } from './cloudflare-oauth';
import { claimCloudflareResource, cloudflareResourceRecord, generatedCloudflareNames } from './cloudflare-account-claims';
import { getHostingGroup, hostingGroupId, type HostingGroup } from './hosting-groups';
import { getOrganizationDomains, getSiteDomains, hasPendingPublishedDomains, siteDomainConfigPath, type DomainConfiguration } from './domain-config';
import { applyPreparedTraffic, findZone, preparePagesDomain, trafficFingerprint, validationWindowAllowed, type DomainPreparation, type ZoneSummary } from './domain-provider';
import { dnsRecordBody } from './domain-cutover-journal';
import { observePagesDomain, hostPointsAtProject, type PagesDomainObservation } from './pages-domain-status';
import { observeRedirectHost, observeWebsiteHost } from './serving-host';
import { scheduleServingChecks, SERVING_CHECK_OFFSETS_MINUTES } from './serving-check';
import { isHostedSite } from './site-hosting';
import { removeSitePagesProject, type PagesProjectRemoval, type SitePagesProject } from './site-unpublish';
import { publicationAddressLabel } from './site-preview';
import { artifactEntries, copyArtifactBatch, retainCopiedAssets, uniqueByHash, uploadGrant } from './hosting-migration-artifact';
import { applyDnsPlan, buildDnsPlan, certificateCover, copyTyperollRules, dnssecBlockers, ensureTargetZone, moveBackSteps, nameServerSteps, pendingZoneExpiry, planDigest, publicDsRecords, publicNameServers, readRegistrar, reviewTargetRecords, sameNameServers, zoneInventory, zoneRecords, type DnsPlan, type RegistrarInfo } from './hosting-migration-zone';
import { assertSuccessfulStaticDeployment, ProviderError, type ProviderClient } from './providers.mjs';
import { CLOSED_STATES, isOpenMigration, type HostingMigrationState } from './hosting-migration-guard';
import { implicitRedirectHosts } from './www-redirect';
import { siteDomainHosts } from './domain-config';
import { siteMediaPrefix } from '../media-keys';
import { sitesSharingMediaId } from '../media/site-media-sweep';
import { connectionSummary } from './connections';
import { attachMediaHosts, copyMediaBatch, detachMediaHosts, proveMediaHosts, removeMediaCopies, startLiveMirror, stopLiveMirror, syncLiveFiles, type MediaMove, type MovingMediaHost } from './media-host-move';
import { observeRemovedPreviousHost, previousHostSummary, type PreviousHost, type RetiredPreviousHost } from './previous-hosts';
import { resumeStoppedPreviousHostVerification } from './verification-retry';
import { DEPLOYMENT_READ_GRACE_MS } from './customer-runner';

export type HostingMigrationMode = 'zone_moves' | 'dns_switch';
export type { HostingMigrationState } from './hosting-migration-guard';
export { assertNoOpenHostingMigration, CLOSED_STATES, holdsPublishing, isOpenMigration, PUBLISH_HOLDING_STATES } from './hosting-migration-guard';

/** Minutes the owner allows for Cloudflare to validate the host after a switch (same limits as a domain switch). */
const DEFAULT_VALIDATION_MINUTES = 15;
/** Proof attempts after the old project's domain is detached at cleanup, one a minute. */
const CLEANUP_VERIFY_ATTEMPTS = 10;
/** Verification attempts of the copied deployment before the migration stops. */
const COPY_VERIFY_ATTEMPTS = 10;
/** Status reads of the copied deployment (5 s apart) before the copy stops. */
const DEPLOY_WAIT_LIMIT = 120;
/** Consecutive provider outages a scheduled step absorbs, with growing pauses, before it stops for the owner. */
const MAX_TRANSIENT_FAILURES = 8;
/**
 * How long after the approved window redirect hosts may still lack their certificate: Cloudflare issues a new
 * zone's Universal SSL within 15 minutes to 24 hours of its activation.
 */
const CERTIFICATE_WAIT_MS = 24 * 3_600_000;
/** One step's hold on the record or the publishing target, renewed while the step runs. */
const LEASE_MS = RENEWED_LEASE_MS;
/**
 * Activation checks after the owner signalled the nameserver change: the
 * domain switch's follow-up offsets, then hourly until a day has passed.
 * Bounded; check_activation and expect_activation start again at any time.
 */
export const ACTIVATION_CHECK_OFFSETS_MINUTES = [...SERVING_CHECK_OFFSETS_MINUTES, ...Array.from({ length: 24 }, (_, hour) => (hour + 1) * 60)];

export interface MigrationItem { code: string; message: string; details?: Record<string, unknown> }
export interface ProofItem { id: string; ok: boolean; required: boolean; message: string }

export interface HostingMigrationHost {
  host: string;
  role: 'website' | 'redirect';
  zone_name: string;
  zone_id: string;
  zone_account_id: string;
  zone_group_id: string;
  /** The Organization whose connection reaches the zone, when it is not the migration's own (a transfer's receiver). */
  zone_org_id?: string;
  apex: boolean;
  preparation?: DomainPreparation | null;
  /** dns_switch: the reviewed records before the switch, restored on rollback. */
  before?: any[] | null;
  /** dns_switch: fingerprint of the reviewed records; the switch refuses if DNS changed since. */
  fingerprint?: string | null;
  switched_at?: string | null;
  pages_domain?: PagesDomainObservation | null;
}

/** The receiving side when a site transfer moves the domain: its Organization and the id reserved for the site there. */
export interface MoveTarget { transfer_id: string; org_id: string; site_id: string }
/** Something visitors can notice between the new zone's activation and the moment Cloudflare has finished it. */
export interface ActivationGapItem { code: 'attach_pages_domain' | 'copy_rules' | 'validate_pages_domain' | 'edge_certificate' | 'attach_media_domain' | 'validate_media_domain' | 'media_host_stays'; hosts: string[]; message: string }

export interface HostingMigration {
  id: string;
  org_id: string;
  site_id: string;
  /** The site transfer this migration belongs to (its own id); its actions go through the transfer. */
  transfer_id?: string | null;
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
    /** The www counterpart that redirects by default (www-redirect.ts); proven like the chosen redirect hosts when the zone moves. */
    implicit_redirect_hosts?: string[];
    /** The domain settings revision at start; a domain change since stops the migration. */
    domain_revision?: string | null;
  };
  target: {
    /** Set for a site transfer: the receiving Organization and the site's id there. */
    org_id?: string; site_id?: string;
    hosting_group_id: string; hosting_group_revision: string; account_id: string; project: string;
    project_created: boolean; deployment_id: string | null; deployment_url: string | null; deployment?: Record<string, unknown> | null;
    /** When deployment_id was saved: Cloudflare may not find a deployment it created moments ago. Absent on older migrations. */
    deployment_recorded_at?: string | null;
    /** The website host was registered on the new project by this migration (only from approval on). */
    domain_attached?: boolean;
  };
  receipt_key: string;
  receipt_digest: string;
  copy: { files: number; unique: number; cursor: number; uploaded: number; bytes: number; verify_attempts: number; verified_at: string | null; deploy_waits?: number };
  hosts: HostingMigrationHost[];
  zone?: {
    name: string; source_zone_id: string; source_account_id: string; source_group_id: string;
    source_name_servers: string[]; target_zone_id: string | null; target_status: string | null; target_name_servers: string[];
    created_by_migration: boolean; plan: DnsPlan | null; applied: { applied_at: string; created: Array<{ id: string; type: string; name: string }>; kept: number } | null;
    rules: { copied: string[]; not_copied: string[]; refused: string | null } | null;
    /** How the domain is registered (read at check); decides how its nameservers change. */
    registrar?: RegistrarInfo | null;
    /** The last refusal of create_zone, so the status names what to do. */
    target_created_on?: string | null; target_plan?: string | null;
    create_refusal?: { code: string; message: string; at: string; retry_after_seconds: number | null } | null;
  } | null;
  /** Transfers: the site's own media hosts and files that move with the zone. */
  media?: MediaMove | null;
  /** Transfers: the site's own media hosts in a zone that stays where it is (one record is switched). */
  media_hosts_stay?: string[];
  /** Steps Cloudflare refused while the target zone was pending; they run right after activation. */
  after_activation: string[];
  /** Everything Cloudflare finishes only after activation, as the owner sees and accepts it. */
  activation_gap?: ActivationGapItem[];
  /** The new zone was first seen active then. */
  activated_at?: string | null;
  /** Transfers: when the receiving account was proven to serve. */
  proven_at?: string | null;
  approval: { approved_at: string; accept_validation_window: boolean; accept_activation_gap?: boolean; validation_timeout_minutes: number; deadline_at: number | null } | null;
  activation: { expected_at: string; started_at: number; checks: number; next_check_at: string | null; last: { checked_at: string; zone_status: string | null; name_servers: string[] | null; registrar?: RegistrarCheck | null } | null } | null;
  proof: { checked_at: string; ok: boolean; items: ProofItem[] } | null;
  committed_at: string | null;
  journal: { previous_publication: any; previous_site: { hosting_group_id: string | null; hosting_project: Site['hosting_project'] | null } } | null;
  cleanup: { step: 'detach' | 'verify' | 'remove' | 'previous' | 'storage'; detached: string[]; verify_attempts: number; removal: PagesProjectRemoval | null;
    /** Checks of the previous addresses after the old project was removed. */
    previous_attempts?: number } | null;
  /**
   * The site's previous addresses at start. They are not moved: they stay custom domains of the old
   * project and keep serving the copied publication there until cleanup removes it.
   */
  previous_hosts?: Array<{ host: string; mode: string; status: string; issue: string | null }>;
  /** Cleanup removed the old project; its previous addresses were verified redirected or gone. */
  source_removed_at?: string | null;
  warnings: string[];
  leftovers: string[];
  error: { code: string; message: string } | null;
  /** Consecutive transient failures of scheduled steps; reset by progress. */
  transient_failures?: number;
  static_probe?: unknown;
  verification_message?: string | null;
  lease_id?: string | null;
  lease_until?: number;
  history: Array<{ at: string; state: HostingMigrationState; note: string }>;
}

/** What Cloudflare Registrar lists as the domain's nameservers, compared with the new zone's (Cloudflare Registrar domains only). */
export interface RegistrarCheck { account: 'target' | 'source' | null; name_servers: string[] | null; matches_target: boolean | null; message: string }

/** Injected I/O, replaced in tests. */
export interface HostingMigrationRuntime {
  cloudflare(org: string, groupId: string): Promise<ProviderClient>;
  publicFetch: typeof fetch;
  assetsFetch: typeof fetch;
  servingFetch?: typeof fetch;
  nameServers(zone: string): Promise<string[] | null>;
  /** DS records the registrar publishes for a zone; null when unreadable. */
  dsRecords(zone: string): Promise<string[] | null>;
  liveReceipt(org: string, buildTaskKey: string): Promise<DirectReceipt | null>;
  storage<T>(org: string, work: (storage: { put(key: string, bytes: Buffer): Promise<void>; read(key: string, limit?: number): Promise<Buffer>; remove(keys: string[]): Promise<{ failed: Array<{ key: string; reason: string }> }> }) => Promise<T>): Promise<T>;
  verifyStatic(org: string, path: string, checksKey: string, origin: string): Promise<boolean>;
  schedule(source: string, dueAt: number, payload: Record<string, unknown>): Promise<void>;
  /** Due time of the migration's pending scheduled run, or null when none is pending or the one there is being delivered. */
  pendingRun(source: string): Promise<number | null>;
  now(): number;
}

const copyFetch = createSafeFetch({ label: 'Hosting migration copy', maxRedirects: 0, timeoutMs: 60_000, maxBytes: 26 * 1024 * 1024 });

const defaultRuntime: HostingMigrationRuntime = {
  cloudflare: (org, groupId) => cloudflareClient(org, fetch, undefined, groupId),
  publicFetch: copyFetch,
  assetsFetch: fetch,
  nameServers: publicNameServers,
  dsRecords: zone => publicDsRecords(zone),
  async liveReceipt(org, key) {
    const task = await getStore().getDoc<{ status?: string }>(`organizations/${org}/build_tasks/${key}`);
    if (task?.status !== 'completed') return null;
    try { return (await completedBuild(org, key))?.direct ?? null; }
    catch (error) { logSkipped('hosting-migration/liveReceipt/completedBuild', error); return null; }
  },
  storage: (org, work) => buildStorage(org, storage => work(storage)),
  verifyStatic: (org, path, key, origin) => verifyStaticBatch(org, path, key, origin),
  async schedule(source, dueAt, payload) { await putScheduledWork({ kind: 'hosting_migration_run', source, due_at: dueAt, payload }); },
  async pendingRun(source) {
    const { store } = await workLocation(source);
    const work = await store.getDoc<ScheduledWork>(workPath(source, 'hosting_migration_run'));
    // A delivered entry is parked at MAX_SAFE_INTEGER. A leased one is being delivered: its run may end in a
    // state without a next run, and the worker then parks it. That is not pending; a new generation replaces
    // it (the park then changes nothing) and the migration's own lease keeps the two runs apart.
    if (!work || !Number.isFinite(work.due_at) || work.due_at >= Number.MAX_SAFE_INTEGER || (work.lease_until ?? 0) > Date.now()) return null;
    return work.due_at;
  },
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
/** The Organization (and site id) that holds the new project: the site's own, or a transfer's receiver. */
const targetOrg = (record: HostingMigration) => record.target.org_id ?? record.org_id;
const targetSite = (record: HostingMigration) => record.target.site_id ?? record.site_id;
const targetClient = (record: HostingMigration) => runtime.cloudflare(targetOrg(record), record.target.hosting_group_id);
const hostClient = (record: HostingMigration, host: HostingMigrationHost) => runtime.cloudflare(host.zone_org_id ?? record.org_id, host.zone_group_id);
/** Every host that must answer with a redirect to the website host. */
const redirectHosts = (record: HostingMigration) => [...new Set([...record.source.redirect_hosts, ...(record.source.implicit_redirect_hosts ?? [])])];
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
  const record = marker ? await readHostingMigration(org, site, marker.id) : null;
  if (record && record.state !== marker!.state) await syncMarker(record);
  return record;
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

/** The site marker follows the record; a marker left behind by an interrupted save is brought up to date. */
async function syncMarker(record: HostingMigration | null) {
  if (!record) return;
  await getStore().compareAndUpdateDoc<Site>(paths.site(record.org_id, record.site_id), site => site.hosting_migration?.id === record.id && site.hosting_migration.state !== record.state,
    { hosting_migration: { id: record.id, state: record.state, updated_at: record.updated_at } });
}

/** One writer at a time: actions and scheduled runs take the record's lease. */
async function withLease<T>(org: string, site: string, id: string, work: (record: HostingMigration) => Promise<T>): Promise<T> {
  const store = getStore(), path = hostingMigrationPath(org, site, id), lease = randomUUID(), now = runtime.now();
  if (!await store.compareAndUpdateDoc<HostingMigration>(path, value => !value.lease_until || value.lease_until < now, { lease_id: lease, lease_until: now + LEASE_MS })) {
    if (!await store.getDoc(path)) throw new ConnectionError('Hosting migration not found.', 404, 'hosting_migration_not_found');
    throw new ConnectionError('The hosting migration is busy with another step. Read its status again in a moment.', 409, 'hosting_migration_busy');
  }
  const stopRenewing = renewWhileRunning(async () => {
    const at = runtime.now();
    return !!await store.compareAndUpdateDoc<HostingMigration>(path, value => value.lease_id === lease && (value.lease_until ?? 0) > at, { lease_until: at + LEASE_MS });
  });
  try { return await work((await store.getDoc<HostingMigration>(path))!); }
  finally {
    await stopRenewing();
    await store.compareAndUpdateDoc<HostingMigration>(path, value => value.lease_id === lease, { lease_id: null, lease_until: 0 });
    await syncMarker(await store.getDoc<HostingMigration>(path)).catch(ignoreError('hosting-migration/withLease/syncMarker'));
  }
}

/**
 * Make sure a state the scheduler advances has a pending run. Called after
 * every action and on every status read, so no transition can strand a
 * migration and one stranded before this existed resumes on its next read.
 * The run is due one interval after the record's last change (now, when that
 * has passed). A pending run due no later is kept, so frequent reads never
 * postpone it. Returns the due time of the pending run, or null when the
 * migration waits for the owner or has ended: nothing is scheduled then.
 */
async function ensureRun(record: HostingMigration | null): Promise<number | null> {
  if (!record) return null;
  const now = runtime.now(), changed = Date.parse(record.updated_at);
  const due = dueAfter(record, Number.isFinite(changed) ? Math.min(changed, now) : now);
  if (due === null) return null;
  const at = Math.max(due, now), source = hostingMigrationPath(record.org_id, record.site_id, record.id);
  const pending = await runtime.pendingRun(source);
  if (pending !== null && pending <= at) return pending;
  await runtime.schedule(source, at, { id: record.id, at });
  return at;
}

// ─── Preflight ────────────────────────────────────────────────────────────

interface ZoneHit { zone: ZoneSummary; accountId: string; groupId: string; orgId: string; provider: ProviderClient }

/** The closest zone of a host among the connected accounts that may hold it. Active zones win. */
async function locateZone(org: string, host: string, groups: string[]): Promise<ZoneHit | null> {
  let fallback: ZoneHit | null = null;
  for (const groupId of [...new Set(groups)]) {
    const connection = await getConnection(org, 'cloudflare', groupId);
    if (connection.status !== 'connected' || !connection.cloudflare) continue;
    const provider = await runtime.cloudflare(org, groupId);
    const zone = await findZone(provider, connection.cloudflare.account_id, host);
    if (!zone) continue;
    const hit = { zone, accountId: connection.cloudflare.account_id, groupId, orgId: org, provider };
    if (zone.status === 'active') return hit;
    fallback ??= hit;
  }
  return fallback;
}

const inZone = (host: string | null | undefined, zone: string) => !!host && (normal(host) === zone || normal(host).endsWith(`.${zone}`));

/** Other sites, organization addresses and the media host that live in a zone that would move. */
async function zoneSharers(org: string, site: string, zone: string, mediaHost: string | null): Promise<MigrationItem[]> {
  const store = getStore(), items: MigrationItem[] = [];
  for (const host of new Set([mediaHost, (await getOrganizationDomains(org)).media_host])) {
    if (inZone(host, zone)) items.push({ code: 'media_host_zone_moves', message: `The media host ${host} is in ${zone}. Its storage stays in the organization account, so the zone cannot move with the site. Use the DNS switch mode.` });
  }
  const groups = await store.listDocs<HostingGroup & { id: string }>(`${paths.org(org)}/hosting_groups`);
  const organization = await getHostingGroup(org, 'default');
  for (const group of [organization, ...groups]) if (inZone(group.sites_domain, zone)) items.push({ code: 'zone_shared_with_other_sites', message: `${zone} also holds the sites domain ${group.sites_domain} of Hosting Group ${group.name ?? group.id}, so it cannot move with one site. Use the DNS switch mode.` });
  for (const other of await store.listDocs<Site & { id: string }>(paths.sites(org))) {
    if (other.id === site) continue;
    const config = await store.getDoc<DomainConfiguration>(siteDomainConfigPath(org, other.id)).catch(fallBack('hosting-migration/zoneSharers/getDoc', null));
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
  /** Transfers: which ways the domain can move; both when a person may choose. */
  modes?: { zone_moves: boolean; dns_switch: boolean };
  /** Transfers: the site's own media hosts and what happens to them. */
  media_hosts?: { hosts: string[]; move: boolean };
  steps: string[];
}

/** Read-only: what a migration to `hosting_group_id` needs, with only the problems that apply to that target. */
export async function checkHostingMigration(org: string, siteId: string, input: Record<string, unknown>, opts: { forStart?: boolean; target?: MoveTarget } = {}): Promise<HostingMigrationCheck & { facts?: SourceFacts; receipt?: DirectReceipt; hits?: Map<string, ZoneHit>; media?: MediaMove | null }> {
  const blockers: MigrationItem[] = [], warnings: MigrationItem[] = [];
  const block = (code: string, message: string, details?: Record<string, unknown>) => blockers.push({ code, message, ...(details ? { details } : {}) });
  const move = opts.target ?? null, receiver = move?.org_id ?? org;
  const facts = await sourceFacts(org, siteId);
  const { site, config, publication } = facts;
  const sourceGroup = site.hosting_group_id ?? 'default';
  const targetGroupId = hostingGroupId(input.hosting_group_id);
  if (input.mode !== undefined && input.mode !== null && input.mode !== 'zone_moves' && input.mode !== 'dns_switch') throw new ConnectionError('Choose mode zone_moves or dns_switch.', 400, 'invalid_hosting_migration_mode');
  const requested = (input.mode ?? null) as HostingMigrationMode | null;
  const base = { source: { hosting_group_id: sourceGroup, account_id: publication?.account_id ?? null, website_host: config.active?.website_host ?? null, publication_id: publication?.publication_id ?? null } };
  const result = (extra: Partial<HostingMigrationCheck> = {}) => ({ ready: !blockers.length, mode: requested, suggested_mode: null, blockers, warnings, ...base, target: null, zone: null, steps: [], ...extra });

  if (isHostedSite(site)) { block('customer_publishing_required', move ? 'Only a site that publishes through the Organization’s own accounts can move with its domain. Transfer this site without the domain; Typeroll’s hosting service keeps serving it and its domain.' : 'Only sites that publish through the organization’s own accounts can move between Hosting Groups.'); return result(); }
  if (site.publishing_migration) block('migrated_project_unsupported', 'This site still publishes to the Pages project it was migrated with. Moving it to another hosting account is not supported yet.');
  if ((site as { transfer?: unknown }).transfer) block('site_transfer_in_progress', 'The site is being transferred to another organization. Wait until the transfer finishes.');
  if (opts.forStart && isOpenMigration(site.hosting_migration) && (!move || site.hosting_migration!.id !== move.transfer_id)) block('hosting_migration_in_progress', 'This site already has an open hosting migration. Finish, roll back or cancel it first.', { migration_id: site.hosting_migration!.id });
  let group: HostingGroup;
  try { group = await getHostingGroup(receiver, targetGroupId); }
  catch (error) { if (error instanceof ConnectionError && error.code === 'hosting_group_not_found') { block('hosting_group_not_found', move ? 'Select an existing Hosting Group of the receiving Organization.' : 'Select an existing Hosting Group of this organization.'); return result(); } throw error; }
  if (!move && group.id === sourceGroup) { block('same_hosting_group', 'The site already uses this Hosting Group.'); return result(); }
  const [sourceConnection, targetConnection] = await Promise.all([getConnection(org, 'cloudflare', sourceGroup), getConnection(receiver, 'cloudflare', group.id)]);
  const targetAccount = targetConnection.status === 'connected' ? targetConnection.cloudflare?.account_id ?? null : null;
  // The receiver's own generated name: its later publications use this project without any saved assignment.
  const project = !targetAccount ? null : move ? generatedCloudflareNames(move.org_id, move.site_id).pages_project! : targetProjectName(org, siteId, targetAccount);
  const targetSummary = { hosting_group_id: group.id, account_id: targetAccount, project };
  if (!targetAccount) block('target_connection_required', `Connect Cloudflare for Hosting Group ${group.name}${move ? ' of the receiving Organization' : ''} in Organization → Publishing → Hosting Groups first.`);
  if (sourceConnection.status !== 'connected' || !sourceConnection.cloudflare) block('source_connection_required', 'The current Hosting Group’s Cloudflare connection is needed to read and later remove the old project. Reconnect it in Organization → Publishing.');
  if (targetAccount && publication?.account_id === targetAccount) block('same_hosting_account', move ? 'Both Organizations use the same Cloudflare account, so the domain does not have to move. Transfer the site without the domain, publish it in the receiving Organization and switch the domain there (guide_publishing_domain_change).' : 'The target Hosting Group uses the same Cloudflare account. Assigning it needs no migration; nothing has to move.');
  if (!group.sites_domain) block('target_sites_domain_required', `Set a sites domain for Hosting Group ${group.name} first; later publications use it for the site's generated address.`);
  // A transfer finds each zone in one of the two Organizations' accounts instead, whatever the saved DNS mode.
  if (!move && (config.active_dns_mode ?? config.dns_mode) !== 'automatic' || !move && group.dns_mode !== 'automatic') block('automatic_dns_required', 'A guided hosting migration needs automatic DNS in both Hosting Groups. With external DNS, move the site with your DNS administrator.');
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
    let hit = await locateZone(org, host, move ? ['default', sourceGroup] : ['default', sourceGroup, group.id]).catch(fallBack('hosting-migration/checkHostingMigration/locateZone', null));
    if (move && hit?.zone.status !== 'active') hit = await locateZone(receiver, host, [group.id, 'default']).catch(fallBack('hosting-migration/checkHostingMigration/locateZone', null)) ?? hit;
    if (hit) hits.set(host, hit); else block('domain_zone_required', `${host} is not in a zone of a connected Cloudflare account. A guided migration needs its zone in Cloudflare.`);
  }
  const websiteHit = website ? hits.get(website) : undefined;
  let registrar: RegistrarInfo | null = null;
  const apexInOther = [...hits.entries()].some(([host, hit]) => normal(host) === hit.zone.name && hit.accountId !== targetAccount);
  const byAddress: HostingMigrationMode | null = !websiteHit ? null : websiteHit.accountId === targetAccount || !apexInOther ? 'dns_switch' : 'zone_moves';
  // A transfer: media hosts of the site's own in the same zone can only be served by the receiver if the zone moves
  // too (R2 needs the zone in the bucket's account), so then that is proposed also for a subdomain, when it can.
  const media = move && websiteHit && websiteHit.orgId === org ? await movingMediaHosts(org, siteId, websiteHit.zone.name, config, website) : [];
  let modes: HostingMigrationCheck['modes'], suggested = byAddress;
  if (move && websiteHit) {
    const obstacles = websiteHit.orgId !== org || websiteHit.accountId === targetAccount ? [{ code: 'zone' }]
      : [...(await zoneSharers(org, siteId, websiteHit.zone.name, null)).filter(item => item.code !== 'media_host_zone_moves'), ...await dnssecBlockers(websiteHit.provider, websiteHit.zone.id, websiteHit.zone.name, runtime.dsRecords)];
    modes = { zone_moves: apexInOther || !obstacles.length, dns_switch: !apexInOther };
    if (media.length && modes.zone_moves) suggested = 'zone_moves';
  }
  let mediaMove: MediaMove | null = null;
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
    if (websiteHit.orgId !== org) block('source_zone_not_connected', `${websiteHit.zone.name} is in an account that only the receiving Organization is connected to. Connect that Cloudflare account in the sending Organization, so Typeroll can read the zone.`);
    if (targetAccount) {
      const targetProvider = await runtime.cloudflare(receiver, group.id);
      const existing = await findZone(targetProvider, targetAccount, websiteHit.zone.name).catch(fallBack('hosting-migration/checkHostingMigration/findZone', null));
      if (existing?.name === websiteHit.zone.name && existing.status === 'active') block('target_zone_already_active', `${websiteHit.zone.name} is already active in the target account. Use mode dns_switch.`);
    }
    for (const item of await zoneSharers(org, siteId, websiteHit.zone.name, config.active?.media_host ?? null)) {
      // The receiver's storage takes over the site's media hosts (media-host-move.ts).
      if (move && item.code === 'media_host_zone_moves') continue;
      block(item.code, item.code === 'zone_shared_with_other_sites' && move ? item.message.replace(' Use the DNS switch mode.', ' Move or remove what else uses it first.') : item.message);
    }
    if (move && media.length) {
      const planned = await planMediaMove(org, siteId, move, media, targetAccount);
      for (const item of planned.blockers) block(item.code, item.message);
      mediaMove = planned.move;
    }
    for (const item of await dnssecBlockers(websiteHit.provider, websiteHit.zone.id, websiteHit.zone.name, runtime.dsRecords)) block(item.code, item.message);
    registrar = await readRegistrar(websiteHit.provider, websiteHit.accountId, websiteHit.zone.name);
    if (registrar.registrar === 'cloudflare') {
      if (registrar.move_ineligible.length) block('registrar_move_ineligible', `${websiteHit.zone.name} is registered with Cloudflare Registrar, and Cloudflare does not allow moving it to another account now (${registrar.move_ineligible.join('; ')}). Resolve that in the current account (Domain Registration), then check again.`);
      warnings.push({ code: 'cloudflare_registrar_move', message: nameServerSteps(websiteHit.zone.name, [], 'cloudflare'), details: { registrar: registrar.current_registrar } });
    } else if (registrar.registrar === 'unknown') {
      warnings.push({ code: 'registrar_unverified', message: `Typeroll could not read how ${websiteHit.zone.name} is registered (${registrar.error ?? 'unavailable'}; the connection needs Registrar read access to tell). If it is registered with Cloudflare Registrar, the nameservers change by moving the domain between Cloudflare accounts, not at a registrar.` });
    }
  }
  if (move && mode === 'dns_switch' && media.length) {
    warnings.push({ code: 'media_host_stays', message: `${media.map(item => item.host).join(', ')} ${media.length === 1 ? 'stays' : 'stay'} with the sending Organization, because the zone does not move. Images and live lists keep answering there. After the receiver has published the site its pages use its own media host, and nothing new is written to the old one: files people subscribe to there, such as calendars, stop changing.${modes?.zone_moves ? ' Move the whole zone instead to keep these addresses.' : ''}` });
  }
  if (move) {
    // The receiver must be free to serve these hosts: no site of its own may hold them already.
    const wanted = new Set(hosts.map(normal));
    for (const other of await getStore().listDocs<Site & { id: string }>(paths.sites(receiver))) {
      const theirs = await getStore().getDoc<DomainConfiguration>(siteDomainConfigPath(receiver, other.id));
      const clash = theirs ? [...siteDomainHosts(theirs).exclusive].find(host => wanted.has(normal(host))) : undefined;
      if (clash) block('domain_host_in_use', `${clash} is already in the domain settings of the site ${other.name ?? other.id} in the receiving Organization. Remove it there first.`);
    }
  }
  const apps = await getStore().getDoc<SiteApps>(paths.apps(org, siteId));
  const analytics = (apps?.apps as Record<string, any> | undefined)?.analytics;
  if (analytics?.enabled && analytics.setup?.account?.account_id && analytics.setup.account.account_id !== targetAccount) {
    warnings.push({ code: 'analytics_stays_in_old_account', message: 'Web Analytics: the copied pages keep their beacon, which reports to the Web Analytics site in the old account until the next publication. After that publication, enable Analytics again in the new account. Typeroll never deletes the old Web Analytics site; it is listed as a leftover.' });
  }
  // Previous addresses are not moved; name them, and any recorded reason why one has no 301, before approval.
  const previous = website && config.published ? previousHostSummary(config) : [];
  if (previous.length && publication?.project) {
    const protection = (item: PreviousHost) => item.mode === 'redirect' && item.status === 'verified' ? `301 to ${item.target_host}` : item.mode === 'noindex' && item.status === 'warning' ? 'noindex, no 301' : 'protection not verified';
    warnings.push({ code: 'previous_hosts_stay_on_old_project',
      message: `Previous addresses are not moved: ${previous.map(item => `${item.host} (${protection(item)})`).join(', ')} ${previous.length === 1 ? 'stays a custom domain' : 'stay custom domains'} of the old Pages project ${publication.project} and keep${previous.length === 1 ? 's' : ''} serving the copied publication there, with its noindex header or the 301 in ${previous.length === 1 ? 'its' : 'their'} zone. Publications after the switch accept that protection. Cleanup removes the old project and then checks that each address is redirected or gone: an address Typeroll generated stops answering; another custom domain keeps the old project, which is then listed as a leftover.`,
      details: { hosts: previous.map(item => ({ host: item.host, mode: item.mode, status: item.status, issue: item.issue?.code ?? null })) } });
    for (const code of [...new Set(previous.map(item => item.issue?.code).filter((code): code is NonNullable<typeof code> => !!code))]) {
      const affected = previous.filter(item => item.issue?.code === code), issue = affected[0].issue!;
      warnings.push({ code: `previous_host_${code}`,
        message: `${affected.map(item => item.host).join(', ')} ${affected.length === 1 ? 'answers' : 'answer'} with noindex instead of a 301 (recorded ${affected[0].checked_at ?? 'at the last publication'}): ${issue.message} The migration does not change this. ${issue.remedy.replace(/ Then run repair_previous_host_redirects\.$/, '')} Then the next publication after the switch adds the 301; until cleanup the address stays blocked from indexing.`,
        details: { hosts: affected.map(item => item.host), remedy: issue.remedy } });
    }
  }
  const zoneSummary = websiteHit ? { name: websiteHit.zone.name, status: websiteHit.zone.status, account_id: websiteHit.accountId, in_target_account: websiteHit.accountId === targetAccount, ...(registrar ? { registrar } : {}) } : null;
  const steps = mode === 'zone_moves'
    ? ['Copy the live output to a new Pages project in the target account and verify it.', `Create ${websiteHit?.zone.name ?? 'the zone'} pending in the target account and review its records.`, 'Acknowledge what does not move (rules, settings, products), apply the reviewed records; approve with confirm_live_domains.', registrar?.registrar === 'cloudflare'
      ? 'Move the domain to the target Cloudflare account (Cloudflare Registrar: start the move in the current account, accept it in the target account within 5 days), then tell Typeroll (expect_activation); it checks for up to a day. Leave DNSSEC off until the migration has committed.'
      : 'Change the nameservers at the registrar, then tell Typeroll (expect_activation); it checks for up to a day.', 'Typeroll proves who serves the site, then commits it to the new Hosting Group.', 'Clean up the old project when you are satisfied (confirm_live_domains).']
    : ['Copy the live output to a new Pages project in the target account and verify it.', 'Review the website host\'s one DNS record.', 'Approve with confirm_live_domains and accept the validation window: Typeroll registers the host on the new project and switches the one reviewed record.', 'Typeroll proves who serves the site, then commits it to the new Hosting Group; it restores the record if Cloudflare does not validate in time.', 'Clean up the old project when you are satisfied (confirm_live_domains).'];
  return { ...result({ mode, suggested_mode: suggested, target: targetSummary, zone: zoneSummary, ...(modes ? { modes } : {}), ...(media.length ? { media_hosts: { hosts: media.map(item => item.host), move: mode === 'zone_moves' } } : {}), steps: move ? moveSteps(mode, websiteHit?.zone.name ?? 'the zone', website ?? 'the website host', registrar) : steps }), facts, receipt, hits, media: mediaMove };
}

/** The site's own media hosts in a zone, live or kept from earlier publications, that the sender's storage serves. */
async function movingMediaHosts(org: string, siteId: string, zone: string, config: DomainConfiguration, website: string | null): Promise<MovingMediaHost[]> {
  const shared = normal((await getOrganizationDomains(org)).media_host);
  const candidates = [...new Set([config.active?.media_host, ...(config.media_aliases ?? []).map(alias => alias.media_host), shared || null].map(host => normal(host)).filter(host => host && host !== normal(website) && inZone(host, zone)))];
  if (!candidates.length) return [];
  const connection = await getConnection(org, 'cloudflare'), cloudflare = connection.cloudflare;
  if (!connectionSummary(connection).media_ready || !cloudflare?.public_bucket) return candidates.map(host => ({ host, rooted: host === shared }));
  const provider = await runtime.cloudflare(org, 'default'), found: MovingMediaHost[] = [];
  for (const host of candidates) {
    // An address of an earlier publication whose R2 domain is gone answers nothing today either.
    if (host === normal(config.active?.media_host) || await provider(`/accounts/${cloudflare.account_id}/r2/buckets/${cloudflare.public_bucket}/domains/custom/${encodeURIComponent(host)}`, { missing: true })) found.push({ host, rooted: host === shared });
  }
  return found;
}

/** Where the site's public files are and where they go, or why the receiver's storage cannot take them. */
async function planMediaMove(org: string, siteId: string, target: MoveTarget, hosts: MovingMediaHost[], targetAccount: string | null): Promise<{ move: MediaMove | null; blockers: MigrationItem[] }> {
  const blockers: MigrationItem[] = [], names = hosts.map(item => item.host).join(', ');
  const [from, to] = await Promise.all([getConnection(org, 'cloudflare'), getConnection(target.org_id, 'cloudflare')]);
  if (!connectionSummary(from).media_ready) blockers.push({ code: 'source_media_storage_unavailable', message: `${names} ${hosts.length === 1 ? 'is' : 'are'} served from the sending Organization's media storage, which is not connected. Reconnect it in Publishing, so the files can be copied.` });
  if (!connectionSummary(to).media_ready) blockers.push({ code: 'target_media_storage_required', message: `The site has its own media host ${names}. The receiving Organization connects its media storage in Publishing first, so its storage can take over the images.` });
  else if (targetAccount && to.cloudflare!.account_id !== targetAccount) blockers.push({ code: 'media_account_mismatch', message: `Cloudflare serves ${names} only from storage in the account that receives the domain. The receiving Organization's media storage is in another account than this Hosting Group. Choose the Hosting Group that uses the same account as the media storage.` });
  if (hosts.some(item => item.rooted)) {
    const others = (await getStore().listDocs<Site & { id: string }>(paths.sites(org))).filter(other => other.id !== siteId && !isHostedSite(other));
    if (others.length) blockers.push({ code: 'organization_media_host_in_zone', message: `${hosts.find(item => item.rooted)!.host} is the shared media host of the sending Organization and also serves ${others.slice(0, 3).map(other => other.name ?? other.id).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''}. Their images would break when the zone moves. Give the Organization another shared media host and publish those sites first.` });
  }
  const prefix = await siteMediaPrefix(org, siteId);
  const sharing = (await sitesSharingMediaId(org, siteId, prefix.slice('media/'.length))).filter(other => other.org_id === target.org_id && other.site_id !== target.site_id);
  if (sharing.length) blockers.push({ code: 'media_prefix_in_use', message: `The site ${sharing[0].site_id} of the receiving Organization uses the same media namespace, so its files would be mixed with this site's. Contact support.` });
  if (blockers.length) return { move: null, blockers };
  return { blockers, move: { hosts, prefix, source: { org_id: org, account_id: from.cloudflare!.account_id, bucket: from.cloudflare!.public_bucket! },
    target: { org_id: target.org_id, account_id: to.cloudflare!.account_id, bucket: to.cloudflare!.public_bucket! }, cursor: null, checked: 0, copied: 0, bytes: 0, copied_at: null } };
}

/** The steps of a move with a site transfer, as both parties read them before deciding. */
function moveSteps(mode: HostingMigrationMode | null, zone: string, website: string, registrar: RegistrarInfo | null): string[] {
  const start = 'Typeroll copies the live site to a new project in the receiving account and checks it on a temporary address. Visitors notice nothing.';
  const end = ['The site is handed over: backup, copy, check, then removal from the sender (an owner of the sender, confirm_live_domains).', 'The receiver publishes the site once. Then the old deployment is removed.'];
  if (mode !== 'zone_moves') return [start, `An owner of the sender approves the switch of the one DNS record of ${website} (confirm_live_domains).`, 'Typeroll proves that the receiving account serves the site.', ...end];
  return [start, `The receiver adds ${zone} to its account, reviews the DNS records and copies them. The new zone answers nobody yet.`,
    `An owner of the sender approves the move, with everything that Cloudflare finishes only after activation (confirm_live_domains, accept_activation_gap).`,
    registrar?.registrar === 'cloudflare' ? `The sender starts the move of ${zone} in Cloudflare and the receiver accepts it within 5 days. The old deployment serves until then.` : `The nameservers of ${zone} are changed at its registrar. The old deployment serves until then.`,
    'Typeroll sees the new zone become active and proves that the receiving account serves the site.', ...end];
}

// ─── Actions ──────────────────────────────────────────────────────────────

function nextAction(record: HostingMigration | null): { next_action: string; next_step: string } {
  if (!record) return { next_action: 'check', next_step: 'Choose the target Hosting Group and check what the migration needs.' };
  const zone = record.zone;
  switch (record.state) {
    case 'copying': if (record.step === 'media') return { next_action: 'wait', next_step: `Copying the public files of ${record.media!.hosts.map(item => item.host).join(', ')} to the receiver's storage (${record.media!.checked} checked).` };
      return { next_action: 'wait', next_step: `Copying the live output to ${pagesDev(record.target.project)} (${record.copy.cursor}/${record.copy.unique} files).` };
    case 'preparing': return { next_action: 'wait', next_step: 'Reviewing the website host’s DNS record.' };
    case 'ready':
      if (reviewOutdated(record)) return { next_action: 'retry', next_step: `${record.error!.message.replace(/ Nothing was switched;.*$/, '')} Nothing was switched. Review the record again (retry), then approve the new review.` };
      if (record.mode === 'zone_moves') {
        if (!zone?.target_zone_id) {
          const refusal = zone?.create_refusal;
          return { next_action: 'create_zone', next_step: refusal ? `create_zone was refused at ${refusal.at}: ${refusal.message}` : `Create ${zone?.name ?? 'the zone'} pending in the target account (create_zone). Nothing changes for visitors.` };
        }
        if (!zone.plan || zone.plan.expires_at < runtime.now()) return { next_action: 'review_dns', next_step: 'Review the DNS records that will be copied and what does not move (review_dns).' };
        if (!zone.applied) return { next_action: 'apply_dns', next_step: `Apply the reviewed records to the pending zone (apply_dns with plan_digest${zone.plan.manual?.length ? ` and acknowledge_manual_items: true for the ${zone.plan.manual.length} items you handle yourself` : ''}).` };
      }
      return { next_action: 'approve', next_step: (record.mode === 'zone_moves'
        ? `Approve the move (approve with confirm_live_domains: true${record.after_activation.length || record.activation_gap?.length ? ' and accept_activation_gap: true, which accepts everything in activation_gap' : ''}). Then ${zone?.registrar?.registrar === 'cloudflare' ? 'move the domain to the target Cloudflare account (Cloudflare Registrar)' : 'change the nameservers at the registrar'}.`
        : `Approve the switch of ${record.source.website_host} (approve with confirm_live_domains: true and accept_validation_window: true).`) + previousNote(record) };
    case 'armed':
      if (record.activation?.next_check_at) return { next_action: 'wait', next_step: `Checking whether ${zone?.name} is active in the target account (next ${record.activation.next_check_at}). You can also run check_activation.` };
      if (record.activation?.checks) return { next_action: 'check_activation', next_step: `Typeroll checked for a day and ${zone?.name} is not active in the target account yet (zone ${record.activation.last?.zone_status ?? 'unknown'}; public nameservers ${record.activation.last?.name_servers?.join(', ') ?? 'unreadable'}).${record.activation.last?.registrar ? ` ${record.activation.last.registrar.message}` : ''} ${zone?.registrar?.registrar === 'cloudflare' ? `Check that the domain move was accepted in the target account and that the registration uses ${zone?.target_name_servers.join(', ')}` : `Check the nameservers at the registrar (${zone?.target_name_servers.join(', ')})`}, then run expect_activation or check_activation, or withdraw with rollback.` };
      return { next_action: 'expect_activation', next_step: nameServerSteps(zone?.name ?? 'the zone', zone?.target_name_servers ?? [], zone?.registrar?.registrar) };
    case 'switching': case 'validating': return { next_action: 'wait', next_step: `Waiting until ${record.source.website_host} is proven to be served by the new project.` };
    case 'live': return { next_action: 'cleanup', next_step: `The new account serves the site and publishing works again. When you are satisfied, remove the old project (cleanup with confirm_live_domains: true). Until then you can roll back; finish ends the migration and keeps the old project.${previousNote(record)}${zone?.registrar?.registrar === 'cloudflare' ? ` DNSSEC can now be enabled in the new zone of ${zone.name} (Cloudflare Registrar adds the DS record); enabling it makes a rollback need DNSSEC off again first.` : ''}` };
    case 'proven': return { next_action: 'hand_over', next_step: `The receiving account serves ${record.source.website_host}. Hand the site over (hand_over with confirm_live_domains: true): it is backed up, copied, checked and then removed from the sender. Until access is revoked the domain can still be rolled back.${previousNote(record)}` };
    case 'handing_over': return { next_action: 'wait', next_step: 'The site is moving to the receiving Organization. Its domain is already served there.' };
    case 'cleaning': return { next_action: 'wait', next_step: 'Removing the old project after proving the new one serves. Publishing waits until this ends.' };
    case 'attention': return { next_action: record.error?.code === 'zone_move_back_required' ? 'rollback' : record.committed_at ? 'retry' : 'check_activation', next_step: `${record.error?.message ?? 'Check the migration status.'}${record.committed_at ? ' Then retry, roll back, or finish to keep the new account.' : ''}` };
    case 'failed': return { next_action: 'retry', next_step: `${record.error?.message ?? 'A step failed.'} Retry, or cancel the migration; nothing changed for visitors.` };
    default: return { next_action: 'none', next_step: record.state === 'completed' ? 'The migration is complete.' : 'The migration was cancelled.' };
  }
}

/** The previous addresses stay with the old project; say so wherever the owner decides. */
function previousNote(record: HostingMigration) {
  const hosts = record.previous_hosts ?? [];
  if (!hosts.length) return '';
  return ` ${hosts.map(item => item.host).join(', ')} ${hosts.length === 1 ? 'stays' : 'stay'} on the old project ${record.source.project} until cleanup${hosts.some(item => item.issue) ? ', without a 301 (see warnings)' : ''}.`;
}

/** The response every caller gets: status, the single next step, and what was proven. */
export function hostingMigrationView(record: HostingMigration | null, nextRunAt: number | null = null) {
  if (!record) return { migration: null, ...nextAction(null), next_run_at: null };
  const expires = pendingZoneExpiry(record.zone);
  const { lease_id: _lease, lease_until: _until, static_probe: _probe, journal: _journal, ...rest } = record;
  return { migration: { ...rest, zone: rest.zone ? { ...rest.zone, plan: rest.zone.plan ? { ...rest.zone.plan } : null } : null }, ...nextAction(record),
    /** When Cloudflare deletes the pending zone if it is not activated (Free plan, or a plan it does not name). */
    ...(expires ? { pending_zone_expires_at: expires } : {}),
    /** When Typeroll next advances the migration by itself; null while it waits for the owner or has ended. */
    next_run_at: nextRunAt === null ? null : new Date(nextRunAt).toISOString(),
    rollback_available: ['switching', 'validating', 'live', 'proven', 'attention', 'armed'].includes(record.state),
    cancel_available: ['copying', 'preparing', 'ready', 'armed', 'failed'].includes(record.state) && !record.committed_at,
    finish_available: !!record.committed_at && ['live', 'attention'].includes(record.state) };
}

function requireConfirmation(input: Record<string, unknown>, what: string) {
  if (input.confirm_live_domains !== true) throw new ConnectionError(`${what} affects the published site. Repeat with confirm_live_domains: true after the owner approved it.`, 409, 'live_domain_confirmation_required');
}

/** Whether a publication of the site holds its target or is queued or running. */
async function publicationRunning(org: string, siteId: string): Promise<boolean> {
  const store = getStore();
  const target = await store.getDoc<any>(targetPath(org, siteId));
  if (target?.job_id && (target.lease_until ?? 0) > runtime.now()) return true;
  const jobs = await store.listDocs<{ status?: string }>(paths.deploys(org, siteId));
  return jobs.some(job => ['queued', 'running', 'pending'].includes(String(job.status)));
}

async function startMigration(org: string, siteId: string, input: Record<string, unknown>, move?: MoveTarget) {
  const check = await checkHostingMigration(org, siteId, input, { forStart: true, target: move });
  if (!check.mode) throw new ConnectionError('Choose mode zone_moves or dns_switch.', 400, 'invalid_hosting_migration_mode');
  if (check.blockers.length || !check.receipt || !check.facts || !check.target?.account_id || !check.target.project) {
    throw new ConnectionError(check.blockers[0]?.message ?? 'The migration cannot start.', 409, check.blockers[0]?.code ?? 'hosting_migration_blocked', { blockers: check.blockers });
  }
  const { facts, receipt } = check;
  const publication = facts.publication, group = await getHostingGroup(move?.org_id ?? org, check.target.hosting_group_id);
  // A transfer's migration has the transfer's id, so a start that stopped half-way finds its own marker again.
  const id = move?.transfer_id ?? randomUUID(), now = nowIso();
  const bytes = Buffer.from(JSON.stringify(receipt));
  const unique = uniqueByHash(artifactEntries(receipt));
  const hosts: HostingMigrationHost[] = [...check.hits!.entries()].map(([host, hit]) => ({ host, role: host === facts.config.active!.website_host ? 'website' : 'redirect',
    zone_name: hit.zone.name, zone_id: hit.zone.id, zone_account_id: hit.accountId, zone_group_id: hit.groupId, ...(hit.orgId !== org ? { zone_org_id: hit.orgId } : {}), apex: normal(host) === hit.zone.name }));
  const websiteHit = check.hits!.get(facts.config.active!.website_host!)!;
  const record: HostingMigration = {
    id, org_id: org, site_id: siteId, ...(move ? { transfer_id: move.transfer_id } : {}), mode: check.mode, state: 'copying', step: 'upload', revision: randomUUID(), created_at: now, updated_at: now,
    source: { hosting_group_id: facts.site.hosting_group_id ?? 'default', account_id: publication.account_id, project: publication.project, publication_id: publication.publication_id,
      deployment_id: publication.deployment_id, deployment_url: publication.deployment_receipt.url, commit: publication.commit, static_checks_key: publication.static_checks_key,
      build_task_key: publication.build_task_key, website_host: facts.config.active!.website_host!, redirect_hosts: facts.config.active!.redirect_hosts ?? [],
      ...(check.mode === 'zone_moves' ? { implicit_redirect_hosts: (facts.config.implicit_redirects ?? []).filter(item => item.status === 'verified' && normal(item.target_host) === normal(facts.config.active!.website_host)
        && implicitRedirectHosts(facts.config, facts.config.active).includes(item.host)).map(item => item.host) } : {}),
      domain_revision: facts.config.revision ?? null },
    target: { ...(move ? { org_id: move.org_id, site_id: move.site_id } : {}), hosting_group_id: group.id, hosting_group_revision: group.revision, account_id: check.target.account_id, project: check.target.project, project_created: false, deployment_id: null, deployment_url: null, domain_attached: false },
    receipt_key: receiptKey(org, id), receipt_digest: createHash('sha256').update(bytes).digest('hex'),
    copy: { files: Object.keys(receipt.files).length, unique: unique.length, cursor: 0, uploaded: 0, bytes: 0, verify_attempts: 0, verified_at: null, deploy_waits: 0 },
    hosts,
    zone: check.mode === 'zone_moves' ? { name: websiteHit.zone.name, source_zone_id: websiteHit.zone.id, source_account_id: websiteHit.accountId, source_group_id: websiteHit.groupId,
      source_name_servers: websiteHit.zone.name_servers ?? [], target_zone_id: null, target_status: null, target_name_servers: [], created_by_migration: false, plan: null, applied: null, rules: null,
      registrar: (check.zone as { registrar?: RegistrarInfo } | null)?.registrar ?? null } : null,
    ...(check.media ? { media: check.media } : {}), ...(check.media_hosts && !check.media_hosts.move ? { media_hosts_stay: check.media_hosts.hosts } : {}),
    after_activation: [], approval: null, activation: null, proof: null, committed_at: null, journal: null, cleanup: null,
    warnings: check.warnings.map(item => item.message), leftovers: [], error: null, transient_failures: 0, history: [{ at: now, state: 'copying', note: `Started (${check.mode}).` }],
    previous_hosts: previousHostSummary(facts.config).map(item => ({ host: item.host, mode: item.mode, status: item.status, issue: item.issue?.code ?? null })),
  };
  // The task artifact expires after 7 days; the migration keeps its own copy of the receipt until it ends.
  await runtime.storage(org, storage => storage.put(record.receipt_key, bytes));
  // The site marker serializes migrations and from now on holds publishing and domain writes.
  const store = getStore();
  const previousMarker = facts.site.hosting_migration ?? null;
  if (!await store.compareAndUpdateDoc<Site>(paths.site(org, siteId), site => (!isOpenMigration(site.hosting_migration) || (!!move && site.hosting_migration?.id === id)) && (site.hosting_group_id ?? 'default') === record.source.hosting_group_id
      && !(site as { transfer?: unknown }).transfer && !site.publishing_migration,
    { hosting_migration: { id, state: 'copying', updated_at: now } })) {
    await runtime.storage(org, storage => storage.remove([record.receipt_key])).catch(ignoreError('hosting-migration/startMigration/storage'));
    throw new ConnectionError('The site changed or another hosting migration started. Read the status again.', 409, 'hosting_migration_in_progress');
  }
  // Checked again with the marker set: a publication or domain change that began
  // after the preflight is seen here, and none can begin from now on.
  const [config, target, running] = await Promise.all([getSiteDomains(org, siteId), store.getDoc<any>(targetPath(org, siteId)), publicationRunning(org, siteId)]);
  const raced = config.revision !== facts.config.revision ? { code: 'domain_change_pending', message: 'The domain settings changed while the migration started. Check again.' }
    : running || target?.last_publication?.publication_id !== publication.publication_id || target?.last_publication?.deployment_id !== publication.deployment_id
      ? { code: 'publication_in_progress', message: 'A publication started while the migration started. Wait until it finishes, then check again.' } : null;
  if (raced) {
    await store.compareAndUpdateDoc<Site>(paths.site(org, siteId), site => site.hosting_migration?.id === id, { hosting_migration: previousMarker });
    await runtime.storage(org, storage => storage.remove([record.receipt_key])).catch(ignoreError('hosting-migration/startMigration/storage'));
    throw new ConnectionError(raced.message, 409, raced.code);
  }
  await store.setDoc(hostingMigrationPath(org, siteId, id), record as unknown as Record<string, unknown>);
  let saved = record;
  try {
    saved = await save(saved, { target: { ...saved.target, project_created: await ensureTargetProject(saved) } }, 'Created the Pages project in the target account.');
  } catch (error) {
    saved = await save(saved, { state: 'failed', error: failure(error, 'hosting_migration_start_failed') });
    return hostingMigrationView(saved);
  }
  return hostingMigrationView(saved, await ensureRun(saved));
}

const failure = (error: unknown, code: string) => error instanceof ConnectionError ? { code: error.code ?? code, message: error.message }
  : error instanceof ProviderError ? { code, message: `Cloudflare answered HTTP ${error.status}${error.codes.length ? ` (code ${error.codes.join(', ')})` : ''}.` }
    : { code, message: error instanceof Error ? error.message : 'The step failed.' };

/** Create (or find again) the static project in the target account. Returns whether this migration created it. */
async function ensureTargetProject(record: HostingMigration): Promise<boolean> {
  const { account_id: account, project } = record.target;
  await claimCloudflareResource(targetOrg(record), account, 'pages_project', project, { siteId: targetSite(record) });
  const client = await targetClient(record);
  const root = `/accounts/${account}/pages/projects/${project}`;
  let found = await client(root, { missing: true }), created = false;
  if (!found) {
    await client(`/accounts/${account}/pages/projects`, { method: 'POST', body: { name: project, production_branch: 'main' } });
    found = await client(root); created = true;
  }
  if (found.name !== project || found.production_branch !== 'main' || found.source) throw new ConnectionError(`The Pages project ${project} in the target account is not the static project Typeroll expects. Remove it in Cloudflare, then retry.`, 409, 'target_project_conflict');
  if (found.subdomain && normal(found.subdomain) !== pagesDev(project)) {
    if (created) await client(root, { method: 'DELETE', missing: true }).catch(ignoreError('hosting-migration/ensureTargetProject/client'));
    throw new ConnectionError(`Cloudflare gave the new project the address ${found.subdomain} instead of ${pagesDev(project)}. Typeroll removed it; retry later or contact support.`, 409, 'target_project_name_unavailable');
  }
  return created || record.target.project_created;
}

/** Start the domain move of a site transfer (lib/site-transfer/domain-move.ts authorizes and records it). */
export async function startTransferMigration(org: string, siteId: string, input: Record<string, unknown>, target: MoveTarget) {
  const existing = await readHostingMigration(org, siteId, target.transfer_id);
  if (existing) return hostingMigrationView(existing, await ensureRun(existing));
  return startMigration(org, siteId, input, target);
}

/** Set a transfer's proven migration to the hand-over, or back when the hand-over is cancelled before it commits. */
export async function setHandOver(org: string, siteId: string, id: string, handing: boolean): Promise<HostingMigration> {
  return withLease(org, siteId, id, async record => {
    const want: HostingMigrationState = handing ? 'handing_over' : 'proven';
    if (record.state === want) return record;
    // Ending a hand-over that never took the migration (it was rolled back in the same moment) changes nothing.
    if (!handing && record.state !== 'handing_over') return record;
    if (handing) requireState(record, ['proven'], 'hand_over');
    return save(record, { state: want }, handing ? 'The hand-over was approved.' : 'The hand-over was cancelled; the domain is still served by the receiving account.');
  });
}

/** Prove now, on request, that the receiving account serves; saved on the migration either way. */
export async function proveTransferMigration(org: string, siteId: string, id: string): Promise<{ record: HostingMigration; ok: boolean; items: ProofItem[] }> {
  let result: { ok: boolean; items: ProofItem[] } = { ok: false, items: [] };
  const record = await withLease(org, siteId, id, async current => {
    requireState(current, ['proven'], 'hand_over');
    const proof = await whoServes(current);
    result = { ok: proof.ok, items: proof.items };
    return save(current, { proof: { checked_at: nowIso(), ok: proof.ok, items: proof.items } });
  });
  return { record, ...result };
}

/** Remove the private receipt copy a transfer's migration kept; harmless when it is gone. */
export async function removeMigrationReceipt(record: HostingMigration): Promise<void> {
  await runtime.storage(record.org_id, storage => storage.remove([record.receipt_key])).catch(fallBack('hosting-migration/removeMigrationReceipt', null));
}

export async function hostingMigrationAction(org: string, siteId: string, input: Record<string, unknown>, opts: { transfer?: string } = {}) {
  const action = input.action;
  if (action === 'check' || action === undefined) {
    const current = await currentHostingMigration(org, siteId);
    // Reading the status recovers a migration whose run went missing.
    const nextRun = current && !CLOSED_STATES.includes(current.state) ? await ensureRun(current) : null;
    if (current?.committed_at) await resumeStoppedPublication(org, siteId);
    if (input.hosting_group_id === undefined || input.hosting_group_id === null || input.hosting_group_id === '') return hostingMigrationView(current, nextRun);
    const { facts: _facts, receipt: _receipt, hits: _hits, ...check } = await checkHostingMigration(org, siteId, input, { forStart: true });
    return { ...hostingMigrationView(current, nextRun), check, ...(current && !CLOSED_STATES.includes(current.state) ? {} : {
      next_action: check.ready ? 'start' : 'resolve_blockers', next_step: check.ready ? `Start the migration (start with hosting_group_id and mode ${check.mode}).` : check.blockers[0].message }) };
  }
  if (action === 'start') return startMigration(org, siteId, input);
  const marker = (await readSite(org, siteId)).hosting_migration;
  if (!marker) throw new ConnectionError('This site has no hosting migration. Check and start one first.', 404, 'hosting_migration_not_found');
  if (typeof input.migration_id === 'string' && input.migration_id !== marker.id) throw new ConnectionError('That is not this site’s current hosting migration.', 409, 'hosting_migration_outdated');
  let saved: HostingMigration;
  try {
    saved = await withLease(org, siteId, marker.id, async record => {
      if ((record.transfer_id ?? null) !== (opts.transfer ?? null)) {
        throw new ConnectionError('This site is moving to another Organization with its domain. Continue in that transfer (guide_site_transfer_domain), where the two Organizations decide.', 409, 'site_transfer_move', { transfer_id: record.transfer_id ?? null, next_tool: 'guide_site_transfer_domain' });
      }
      switch (action) {
        case 'create_zone': return createZone(record);
        case 'review_dns': return reviewDns(record);
        case 'apply_dns': return applyDns(record, input);
        case 'approve': return approve(record, input);
        case 'expect_activation': return expectActivation(record);
        case 'check_activation': return step(record, { manual: true });
        case 'rollback': return rollback(record, input);
        case 'cleanup': return startCleanup(record, input);
        case 'finish': return finish(record, input);
        case 'cancel': return cancel(record);
        case 'retry': return retry(record);
        default: throw new ConnectionError('Choose check, start, create_zone, review_dns, apply_dns, approve, expect_activation, check_activation, rollback, cleanup, finish, cancel or retry.', 400, 'invalid_hosting_migration_action');
      }
    });
  } catch (error) {
    // A refused action may have saved a step before it stopped; whatever state it left gets its run.
    await readHostingMigration(org, siteId, marker.id).then(ensureRun).catch(ignoreError('hosting-migration/hostingMigrationAction/then'));
    throw error;
  }
  // Every action hands work to the scheduler the same way: approve (switching →
  // validating), expect_activation and check_activation (armed → switching),
  // cleanup (cleaning), retry (copying, preparing, cleaning, validating).
  return hostingMigrationView(saved, await ensureRun(saved));
}

/** After the switch, the site's latest publication may have stopped only on a previous address of the old project; resume it. */
async function resumeStoppedPublication(org: string, siteId: string) {
  const jobs = await getStore().listDocs<any>(paths.deploys(org, siteId));
  const latest = jobs.filter(job => job.version_id === 'main' && !job.dry_run).sort((a, b) => String(b.started_at ?? '').localeCompare(String(a.started_at ?? '')))[0];
  if (latest) await resumeStoppedPreviousHostVerification(org, siteId, { ...latest, id: latest.id }).catch(fallBack('hosting-migration/resumeStoppedPublication/resumeStoppedPreviousHostVerification', false));
}

function requireState(record: HostingMigration, states: HostingMigrationState[], action: string) {
  if (!states.includes(record.state)) throw new ConnectionError(`${action} is not possible while the migration is ${record.state}. ${nextAction(record).next_step}`, 409, 'hosting_migration_state');
}

async function createZone(record: HostingMigration) {
  requireState(record, ['ready'], 'create_zone');
  if (record.mode !== 'zone_moves' || !record.zone) throw new ConnectionError('Only a migration whose zone moves creates a zone.', 409, 'hosting_migration_state');
  const provider = await targetClient(record);
  let ensured: Awaited<ReturnType<typeof ensureTargetZone>>;
  try { ensured = await ensureTargetZone(provider, record.target.account_id, record.zone.name); }
  catch (error) {
    // A refusal is recorded on the migration, so its status says what to do next.
    if (error instanceof ConnectionError && error.code) {
      const retryAfter = typeof error.details?.retry_after_seconds === 'number' ? error.details.retry_after_seconds : null;
      await save(record, { zone: { ...record.zone, create_refusal: { code: error.code, message: error.message, at: nowIso(), retry_after_seconds: retryAfter } } }, `create_zone refused (${error.code}): ${error.message}`).catch(ignoreError('hosting-migration/createZone/save'));
    }
    throw error;
  }
  const { zone, created } = ensured;
  return save(record, { zone: { ...record.zone, target_zone_id: zone.id, target_status: zone.status, target_name_servers: zone.name_servers ?? [], target_created_on: zone.created_on ?? null, target_plan: zone.plan ?? null, created_by_migration: record.zone.created_by_migration || created, create_refusal: null } },
    created ? `Created ${zone.name} pending in the target account.` : `Using the pending zone ${zone.name} in the target account.`);
}

/** The reviewed copy and everything that does not move with the zone. */
async function zonePlan(record: HostingMigration) {
  const zone = record.zone!;
  const source = await runtime.cloudflare(record.org_id, zone.source_group_id);
  const records = await zoneRecords(source, zone.source_zone_id);
  const { items, warnings } = buildDnsPlan({ records, zoneName: zone.name, websiteHost: record.source.website_host, redirectHosts: redirectHosts(record), oldProject: record.source.project, newProject: record.target.project, mediaHosts: record.media?.hosts.map(item => item.host) });
  const manual = await zoneInventory(source, zone.source_zone_id, records.filter(item => !record.media?.hosts.some(host => normal(item.name) === host.host)));
  let missing: string[] = [];
  // What the pending target zone already holds (a zone added outside Typeroll may have records) is part of the review.
  if (zone.target_zone_id) {
    const staged = reviewTargetRecords(await zoneRecords(await targetClient(record), zone.target_zone_id), items, zone.name, record.media?.hosts.map(item => item.host));
    manual.push(...staged.manual); warnings.push(...staged.warnings); missing = staged.missing;
  }
  return { source, items, manual, warnings, missing, digest: planDigest(items, manual) };
}

async function reviewDns(record: HostingMigration) {
  requireState(record, ['ready'], 'review_dns');
  if (!record.zone?.target_zone_id) throw new ConnectionError('Create the zone in the target account first (create_zone).', 409, 'domain_zone_required');
  const { items, manual, warnings, missing, digest } = await zonePlan(record);
  const plan: DnsPlan = { digest, zone_name: record.zone.name, source_zone_id: record.zone.source_zone_id, target_zone_id: record.zone.target_zone_id, items, manual, warnings, missing, reviewed_at: nowIso(), expires_at: runtime.now() + 3_600_000 };
  return save(record, { zone: { ...record.zone, plan, applied: null } }, `Reviewed ${items.length} records${manual.length ? ` and ${manual.length} items that do not move` : ''}.`);
}

async function applyDns(record: HostingMigration, input: Record<string, unknown>) {
  requireState(record, ['ready'], 'apply_dns');
  const zone = record.zone;
  if (!zone?.plan || !zone.target_zone_id) throw new ConnectionError('Review the DNS plan first (review_dns).', 409, 'dns_plan_stale');
  if (input.plan_digest !== zone.plan.digest || zone.plan.expires_at < runtime.now()) throw new ConnectionError('Apply exactly the plan you reviewed: pass its plan_digest, within an hour of review_dns.', 409, 'dns_plan_stale');
  const manual = zone.plan.manual ?? [];
  if (manual.length && input.acknowledge_manual_items !== true) {
    throw new ConnectionError(`${manual.length} things in ${zone.name} do not move with the zone (${manual.slice(0, 3).map(item => item.item).join('; ')}${manual.length > 3 ? '; …' : ''}). Set them up in the new account yourself, and repeat apply_dns with acknowledge_manual_items: true once the owner has accepted that.`, 409, 'manual_items_acknowledgement_required', { manual });
  }
  // The current zone must still hold what was reviewed; otherwise the copy would be stale.
  const fresh = await zonePlan(record);
  if (fresh.digest !== zone.plan.digest) throw new ConnectionError('The current zone or the records already in the new zone changed after review. Review the plan again; nothing was written.', 409, 'dns_revision_conflict');
  const target = await targetClient(record);
  const applied = await applyDnsPlan(target, zone.target_zone_id, zone.plan.items, zone.name, record.media?.hosts.map(item => item.host));
  const rules = await copyTyperollRules(fresh.source, zone.source_zone_id, target, zone.target_zone_id);
  const after = new Set(record.after_activation);
  if (rules.refused) after.add('copy_rules'); else after.delete('copy_rules');
  const warnings = [...new Set([...record.warnings, ...zone.plan.warnings])];
  const gap = await activationGap(record, target, after);
  return save(record, { zone: { ...zone, applied: { applied_at: nowIso(), ...applied }, rules }, after_activation: [...after], activation_gap: gap, warnings },
    `Copied ${applied.created.length} records${after.size ? `; after activation: ${[...after].join(', ')}` : ''}.`);
}

/**
 * What visitors can notice at the zone's activation, for the owner to accept: steps Cloudflare refuses while the
 * zone is pending, and the certificate of every other proxied host. Certificates do not follow a zone to another
 * account; the website host has its own from Pages, a redirect host has only the zone's.
 */
async function activationGap(record: HostingMigration, target: ProviderClient, after: Set<string>): Promise<ActivationGapItem[]> {
  const zone = record.zone!, website = record.source.website_host, gap: ActivationGapItem[] = [];
  if (after.has('attach_pages_domain')) gap.push({ code: 'attach_pages_domain', hosts: [website], message: `Cloudflare does not accept adding ${website} to the new Pages project while the new zone is pending, so Typeroll does it right after the zone becomes active. Until then (usually minutes) ${website} may not answer.` });
  if (after.has('copy_rules')) gap.push({ code: 'copy_rules', hosts: redirectHosts(record), message: 'Cloudflare does not accept Typeroll’s redirect and HTML rules while the new zone is pending, so Typeroll writes them right after activation. Until then redirect hosts may not redirect.' });
  if (record.media) {
    const hosts = record.media.hosts.map(item => item.host), one = hosts.length === 1;
    const avoid = 'To avoid it, let the site use a shared media host in another domain and publish it before the move; its pages then do not depend on this address.';
    if (after.has('attach_media_domain')) gap.push({ code: 'attach_media_domain', hosts, message: `Cloudflare does not accept connecting ${hosts.join(', ')} to the receiver's storage while the new zone is pending, so Typeroll does it right after the zone becomes active. Until Cloudflare has confirmed ${one ? 'it' : 'them'} and issued a certificate (usually minutes) images, live lists and files on ${one ? 'that address' : 'those addresses'} may not answer. ${avoid}` });
    else gap.push({ code: 'validate_media_domain', hosts, message: `All files of ${hosts.join(', ')} are in the receiver's storage already. Cloudflare confirms ${one ? 'the address' : 'the addresses'} there only once the new zone is active. The sender's storage keeps ${one ? 'it' : 'them'} meanwhile, but Cloudflare does not promise that it answers: images, live lists and files there may be missing for a short time. ${avoid}` });
  }
  if (record.transfer_id && !after.has('attach_pages_domain')) gap.push({ code: 'validate_pages_domain', hosts: [website], message: `Cloudflare confirms ${website} for the new project only once the new zone is active. The old project keeps the address meanwhile, but Cloudflare does not promise that it answers. Expect a possible short interruption.` });
  const proxied = [...new Set([...redirectHosts(record), ...(zone.plan?.items ?? []).filter(item => item.action !== 'skip' && item.record.proxied === true).map(item => normal(item.record.name))])].filter(host => host !== normal(website));
  if (proxied.length) {
    const cover = await certificateCover(target, zone.target_zone_id!, proxied);
    if (cover.missing.length) gap.push({ code: 'edge_certificate', hosts: cover.missing, message: `${cover.missing.join(', ')} ${cover.missing.length === 1 ? 'uses' : 'use'} the certificate of the zone, and certificates do not move between accounts. Cloudflare issues a new one 15 minutes to 24 hours after activation; until then browsers show a certificate error there. To avoid it, order an advanced certificate for ${zone.name} in the new account first (SSL/TLS → Edge Certificates), then review the DNS records again.${cover.readable ? '' : ' Typeroll could not read the certificates of the new zone, so it cannot tell whether one is ready.'}` });
  }
  return gap;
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

const mediaStaysMessage = (hosts: string[]) => `${hosts.join(', ')} ${hosts.length === 1 ? 'stays' : 'stay'} with the sender, because the zone does not move. Images and live lists keep answering there. Once the receiver has published the site, nothing new is written there: files people subscribe to on that address, such as calendars, stop changing. To avoid it, move the whole zone.`;

/** Bring the receiver's live files level with the sender's and record when. */
async function syncMedia(record: HostingMigration): Promise<HostingMigration> {
  if (!record.media) return record;
  const result = await syncLiveFiles(record.media);
  return save(record, { media: { ...record.media, synced_at: nowIso() } }, result.copied.length || result.removed.length ? `Brought ${result.copied.length} live file(s) over and removed ${result.removed.length} from the receiver's storage.` : undefined);
}

/** Remove the website host from the new project again (rollback, cancel, a refused or timed-out switch). */
async function detachTargetDomain(record: HostingMigration): Promise<HostingMigration> {
  if (record.media?.attached) {
    await detachMediaHosts(await runtime.cloudflare(targetOrg(record), 'default'), record.media, record.media.target);
    record = await save(record, { media: { ...record.media, attached: false } }, `Removed ${record.media.hosts.map(item => item.host).join(', ')} from the receiver's storage.`);
  }
  if (!record.target.domain_attached) return record;
  const target = await targetClient(record);
  await target(`/accounts/${record.target.account_id}/pages/projects/${record.target.project}/domains/${encodeURIComponent(record.source.website_host)}`, { method: 'DELETE', missing: true });
  return save(record, { target: { ...record.target, domain_attached: false } }, `Removed ${record.source.website_host} from the new project.`);
}

/** Approvals refer to the publication and domain settings the copy was made from. */
async function assertUnchangedSource(record: HostingMigration) {
  const facts = await sourceFacts(record.org_id, record.site_id);
  if (facts.publication?.publication_id !== record.source.publication_id || facts.publication?.deployment_id !== record.source.deployment_id) {
    throw new ConnectionError('The site was published again after the copy. Cancel this migration and start a new one, so the copy matches what is live.', 409, 'hosting_migration_outdated');
  }
  if (record.source.domain_revision && facts.config.revision !== record.source.domain_revision) throw new ConnectionError('The site’s domain settings changed after the migration started. Cancel it and start again.', 409, 'domain_change_pending');
  if (await publicationRunning(record.org_id, record.site_id)) throw new ConnectionError('A publication of this site is running. Wait until it finishes.', 409, 'publication_in_progress');
}

async function approve(record: HostingMigration, input: Record<string, unknown>) {
  requireState(record, ['ready'], 'approve');
  requireConfirmation(input, 'Approving the hosting migration');
  await assertUnchangedSource(record);
  const minutes = input.validation_timeout_minutes === undefined ? DEFAULT_VALIDATION_MINUTES : Number(input.validation_timeout_minutes);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 45) throw new ConnectionError('validation_timeout_minutes must be 5–45.', 400);
  if (record.mode === 'zone_moves') {
    const zone = record.zone!;
    if (!zone.applied) throw new ConnectionError('Apply the reviewed DNS plan to the new zone first (apply_dns).', 409, 'dns_plan_not_applied');
    const source = await runtime.cloudflare(record.org_id, zone.source_group_id);
    // The new zone must hold everything reviewed at the moment it may go live, and the current zone nothing newer.
    const fresh = await zonePlan(record);
    if (planDigest(fresh.items) !== planDigest(zone.plan!.items)) {
      await save(record, { zone: { ...zone, plan: null, applied: null } });
      throw new ConnectionError(`The DNS records of ${zone.name} changed after they were copied. Nothing was approved. Review them again (review_dns), so the new zone gets the change too.`, 409, 'dns_revision_conflict');
    }
    if (fresh.missing.length) {
      await save(record, { zone: { ...zone, plan: null, applied: null } });
      throw new ConnectionError(`The new zone ${zone.name} does not have ${fresh.missing.length === 1 ? 'this record' : `these ${fresh.missing.length} records`} any more: ${fresh.missing.slice(0, 5).join('; ')}${fresh.missing.length > 5 ? '; …' : ''}. Nothing was approved; mail or other services would stop. Review the DNS records again (review_dns) and copy them.`, 409, 'target_zone_records_missing', { missing: fresh.missing });
    }
    const signed = await dnssecBlockers(source, zone.source_zone_id, zone.name, runtime.dsRecords);
    if (signed.length) throw new ConnectionError(signed[0].message, 409, signed[0].code, { blockers: signed });
    // Nothing is registered on the new project before approval; now it is, or listed for right after activation.
    const target = await targetClient(record);
    record = await save(record, { target: { ...record.target, domain_attached: true } });
    const after = new Set(record.after_activation);
    if (await attachPagesDomain(record, target)) after.delete('attach_pages_domain'); else after.add('attach_pages_domain');
    if (record.media) {
      record = await syncMedia(record);
      record = await save(record, { media: { ...record.media!, attached: true } });
      if (await attachMediaHosts(await runtime.cloudflare(targetOrg(record), 'default'), record.media!, zone.target_zone_id!)) after.delete('attach_media_domain'); else after.add('attach_media_domain');
    }
    let rules = zone.rules;
    if (after.has('copy_rules')) {
      rules = await copyTyperollRules(source, zone.source_zone_id, target, zone.target_zone_id!);
      if (!rules.refused) after.delete('copy_rules');
    }
    const shown = record.activation_gap ?? [];
    const gap = await activationGap(record, target, after);
    record = await save(record, { after_activation: [...after], activation_gap: gap, zone: { ...zone, rules } });
    // A transfer's owner accepts exactly the list shown; something new in it needs a new decision.
    const added = gap.filter(item => !shown.some(old => old.code === item.code && item.hosts.every(host => old.hosts.includes(host))));
    if (record.transfer_id && gap.length && (input.accept_activation_gap !== true || added.length)) {
      throw new ConnectionError(`${gap.map(item => item.message).join(' ')} ${added.length && input.accept_activation_gap === true ? 'This list changed since it was shown. ' : ''}Approve with accept_activation_gap: true to accept this.`, 409, 'activation_gap_acceptance_required', { activation_gap: gap, after_activation: [...after] });
    }
    const uncovered = gap.find(item => item.code === 'edge_certificate');
    if (!record.transfer_id && uncovered && !after.size && input.accept_activation_gap !== true) {
      throw new ConnectionError(`${uncovered.message} Approve with accept_activation_gap: true to accept that.`, 409, 'activation_gap_acceptance_required', { activation_gap: gap, after_activation: [] });
    }
    if (after.size && input.accept_activation_gap !== true) {
      const what = [...after].map(item => item === 'attach_pages_domain' ? `adding ${record.source.website_host} to the new Pages project` : 'Typeroll’s redirect and HTML rules').join(' and ');
      throw new ConnectionError(`Cloudflare does not accept ${what} while the new zone is pending, so Typeroll does it right after the zone becomes active. Until then (usually minutes) ${record.source.website_host} may not answer${after.has('copy_rules') ? ' and redirect hosts may not redirect' : ''}. Approve with accept_activation_gap: true to accept that gap, or wait.`, 409, 'activation_gap_acceptance_required', { after_activation: [...after] });
    }
    return save(record, { state: 'armed', approval: { approved_at: nowIso(), accept_validation_window: false, accept_activation_gap: gap.length > 0, validation_timeout_minutes: minutes, deadline_at: null }, activation: null, error: null },
      zone.registrar?.registrar === 'cloudflare' ? 'Approved; waiting for the domain to move between the Cloudflare accounts.' : 'Approved; waiting for the nameserver change.');
  }
  if (record.media_hosts_stay?.length) {
    const gap: ActivationGapItem[] = [{ code: 'media_host_stays', hosts: record.media_hosts_stay, message: mediaStaysMessage(record.media_hosts_stay) }];
    const shown = record.activation_gap?.some(item => item.code === 'media_host_stays');
    if (!shown) record = await save(record, { activation_gap: gap });
    if (!shown || input.accept_activation_gap !== true) throw new ConnectionError(`${gap[0].message} Approve with accept_activation_gap: true to accept this.`, 409, 'activation_gap_acceptance_required', { activation_gap: gap, after_activation: [] });
  }
  // Cloudflare validates the host for the new project only after its record points there.
  if (input.accept_validation_window !== true) {
    throw new ConnectionError(`Typeroll registers ${record.source.website_host} on the new project only at the switch, and Cloudflare validates it only once its record points there. Expect a short window in which ${record.source.website_host} may not answer; if it is not proven within ${minutes} minutes, Typeroll restores the previous record. Approve with accept_validation_window: true to accept that window.`, 409, 'validation_window_acceptance_required');
  }
  return step(await save(record, { state: 'switching', step: 'switch', approval: { approved_at: nowIso(), accept_validation_window: true, validation_timeout_minutes: minutes, deadline_at: null }, error: null }, 'Approved; switching the record.'));
}

async function expectActivation(record: HostingMigration) {
  requireState(record, ['armed', 'attention'], 'expect_activation');
  if (record.mode !== 'zone_moves') throw new ConnectionError('Only a migration whose zone moves waits for nameservers.', 409, 'hosting_migration_state');
  const started = runtime.now();
  const saved = await save(record, { state: record.state === 'attention' && !record.committed_at ? 'armed' : record.state,
    activation: { expected_at: nowIso(), started_at: started, checks: 0, next_check_at: new Date(started).toISOString(), last: record.activation?.last ?? null } }, 'The owner moved the nameservers; checking.');
  return step(saved);
}

/** A dns_switch whose switch was refused because the reviewed record changed: retry reviews it again. */
const reviewOutdated = (record: HostingMigration) => record.state === 'ready' && record.mode === 'dns_switch' && record.error?.code === 'dns_revision_conflict';

async function retry(record: HostingMigration) {
  if (reviewOutdated(record)) {
    // Read the website record again; the new review replaces the old one and needs a new approval.
    return save(record, { state: 'preparing', step: null, error: null, transient_failures: 0, hosts: record.hosts.map(host => ({ ...host, preparation: null, switched_at: null })) }, 'Reviewing the website record again.');
  }
  requireState(record, ['failed', 'attention'], 'retry');
  if (record.state === 'attention') {
    // A committed migration resumes where it stopped: cleanup if one was under way, otherwise live.
    if (record.committed_at) {
      return save(record, { state: record.cleanup ? 'cleaning' : 'live', error: null, transient_failures: 0 }, 'Retrying.');
    }
    return step(await save(record, { transient_failures: 0 }), { manual: true });
  }
  const state: HostingMigrationState = record.copy.verified_at && (!record.media || record.media.copied_at) ? 'preparing' : 'copying';
  const saved = await save(record, { state, step: state === 'copying' ? (record.copy.verified_at ? 'media' : record.target.project_created || record.target.deployment_id ? record.step ?? 'upload' : 'project') : null, error: null, transient_failures: 0,
    copy: { ...record.copy, deploy_waits: 0, verify_attempts: 0 } }, 'Retrying.');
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

/** When the next scheduled run is due for a saved record, or null. Provider outages back off. */
function dueAfter(record: HostingMigration, now: number): number | null {
  const pause = record.transient_failures ? Math.min(600_000, 5_000 * 2 ** record.transient_failures) : 0;
  const after = (ms: number) => now + Math.max(ms, pause);
  if (record.state === 'copying') return after(record.step === 'wait_deploy' ? 5_000 : record.step === 'verify_wait' ? 30_000 : 1_000);
  if (record.state === 'preparing' || record.state === 'switching') return after(1_000);
  // Past the approved window only a certificate is awaited (see validateStep): look less often.
  if (record.state === 'validating') return after(record.approval?.deadline_at && now > record.approval.deadline_at ? 600_000 : 60_000);
  if (record.state === 'cleaning') return after(record.cleanup?.step === 'verify' || record.cleanup?.step === 'previous' ? 60_000 : 1_000);
  if (record.state === 'armed' && record.activation?.next_check_at) return Math.max(after(1_000), Date.parse(record.activation.next_check_at));
  return null;
}

/** One bounded step of the current state. Failures before traffic changed stop in `failed`. */
async function step(record: HostingMigration, opts: { manual?: boolean } = {}): Promise<HostingMigration> {
  try {
    let result: HostingMigration;
    switch (record.state) {
      case 'copying': result = await copyStep(record); break;
      case 'preparing': result = await prepareStep(record); break;
      case 'armed': result = await activationStep(record, opts.manual === true); break;
      case 'switching': result = await switchStep(record); break;
      // Something Cloudflare refused after activation (a rule, the media or website host) is done again, not only checked.
      case 'attention': if (record.mode === 'zone_moves' && record.step === 'activate' && !record.committed_at) { result = await switchStep(record); break; }
      // fallthrough
      case 'validating': result = record.committed_at && record.state === 'attention' ? record : await validateStep(record, opts.manual === true); break;
      case 'cleaning': result = await cleanupStep(record); break;
      default:
        if (opts.manual) throw new ConnectionError(`Nothing to check while the migration is ${record.state}. ${nextAction(record).next_step}`, 409, 'hosting_migration_state');
        return record;
    }
    return result.transient_failures && result.revision !== record.revision ? save(result, { transient_failures: 0 }) : result;
  } catch (error) {
    // A step may have saved progress before it failed: record the failure on the latest revision.
    record = (await getStore().getDoc<HostingMigration>(hostingMigrationPath(record.org_id, record.site_id, record.id))) ?? record;
    if (opts.manual && error instanceof ConnectionError && error.code === 'hosting_migration_state') throw error;
    // Transient provider or network trouble keeps the state and retries with growing pauses, a bounded number of times.
    const transient = error instanceof ConnectionError ? error.status >= 500 : error instanceof ProviderError ? error.status === 429 || error.status >= 500 : !(error instanceof ConnectionError);
    let stopped = failure(error, 'hosting_migration_step_failed');
    if (transient && ['copying', 'preparing', 'validating', 'cleaning', 'switching'].includes(record.state)) {
      const failures = (record.transient_failures ?? 0) + 1;
      if (failures < MAX_TRANSIENT_FAILURES) return save(record, { transient_failures: failures, error: failure(error, 'hosting_migration_retrying') }, 'A provider was unavailable; retrying.');
      stopped = { code: 'provider_unavailable', message: `${failure(error, 'provider_unavailable').message} Typeroll tried ${failures} times and stopped. Retry when the provider answers again.` };
    }
    if (['copying', 'preparing'].includes(record.state)) return save(record, { state: 'failed', error: stopped });
    if (record.state === 'switching' && record.mode === 'dns_switch' && !record.hosts.some(host => host.switched_at)) {
      // Only when the record demonstrably does not point at the new project did nothing change for visitors.
      const switched = await websitePointsAtTarget(record).catch(fallBack('hosting-migration/step/websitePointsAtTarget', null));
      if (switched === false) {
        const detached = await detachTargetDomain(record).catch(fallBack('hosting-migration/step/detachTargetDomain', record));
        return save(detached, { state: 'ready', step: null, approval: null, error: stopped }, 'The switch was refused; nothing changed for visitors.');
      }
      const hosts = switched ? record.hosts.map(host => host.role === 'website' ? { ...host, switched_at: host.switched_at ?? nowIso() } : host) : record.hosts;
      return save(record, { state: 'attention', hosts, error: { code: stopped.code, message: `${stopped.message} ${switched ? `${record.source.website_host} already points at the new project.` : `Typeroll could not tell whether ${record.source.website_host} already points at the new project.`} Retry restores the previous record; nothing is removed from the new project before that.` } });
    }
    return save(record, { state: 'attention', error: stopped });
  }
}

async function copyStep(record: HostingMigration): Promise<HostingMigration> {
  const target = await targetClient(record);
  const root = `/accounts/${record.target.account_id}/pages/projects/${record.target.project}`;
  if (record.step === 'media') {
    // Mirrored from before the first file is copied: a save during the copy reaches both buckets.
    if (!record.media!.cursor && !record.media!.checked) await startLiveMirror(record.org_id, record.site_id, record.id, record.media!);
    const { done, ...media } = await copyMediaBatch(record.media!);
    if (!done) return save(record, { media, error: null });
    record = await syncMedia(await save(record, { media: { ...media, copied_at: nowIso() } }));
    return save(record, { state: 'preparing', step: null, error: null }, `The public files are in the receiver's storage (${media.checked} files).`);
  }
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
    return save(record, { step: 'wait_deploy', copy: { ...record.copy, deploy_waits: 0 }, target: { ...record.target, deployment_id: String(deployment.id), deployment_url: deployment.url ?? null, deployment_recorded_at: nowIso() } }, 'Deployed the copied output.');
  }
  if (record.step === 'wait_deploy') {
    const [project, deployed] = await Promise.all([target(root), target(`${root}/deployments/${encodeURIComponent(record.target.deployment_id!)}`, { missing: true })]);
    // Right after finalization Cloudflare may not find the new deployment yet (read-after-write lag): wait for it
    // within the grace period, never finalize again. After it, or without a recorded time, it is missing.
    if (!deployed) {
      const recorded = record.target.deployment_recorded_at ? Date.parse(record.target.deployment_recorded_at) : Number.NaN;
      if (!Number.isFinite(recorded) || runtime.now() - recorded >= DEPLOYMENT_READ_GRACE_MS) {
        throw new ConnectionError('Cloudflare cannot find the deployment of the copied output. Cancel the migration and start it again; the live site is unchanged.', 409, 'deployment_not_found');
      }
    }
    if (deployed?.latest_stage?.status === 'failure' || deployed?.latest_stage?.status === 'canceled') throw new ConnectionError('Cloudflare could not deploy the copied output. Retry; the live site is unchanged.', 409, 'artifact_deploy_failed');
    if (deployed?.latest_stage?.name !== 'deploy' || deployed.latest_stage.status !== 'success') {
      const waits = (record.copy.deploy_waits ?? 0) + 1;
      if (waits >= DEPLOY_WAIT_LIMIT) throw new ConnectionError('Cloudflare did not finish deploying the copied output within 10 minutes. Retry; the live site is unchanged.', 409, 'artifact_deploy_timeout');
      return save(record, { copy: { ...record.copy, deploy_waits: waits } });
    }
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
  if (verified) return save(record, { ...(record.media ? { step: 'media' } : { state: 'preparing' as const, step: null }), copy: { ...record.copy, verified_at: nowIso() }, verification_message: null, error: null }, 'The copied deployment matches the live publication.');
  if (!after.static_probe) return save(record, { step: 'verify' });
  const attempts = record.copy.verify_attempts + 1;
  if (attempts >= COPY_VERIFY_ATTEMPTS) throw new ConnectionError(`The copied deployment does not match the live publication: ${after.verification_message ?? 'a static check failed'} Nothing changed for visitors. Cancel the migration, publish the site again and start a new migration.`, 409, 'artifact_verification_failed');
  return save(record, { step: 'verify_wait', copy: { ...record.copy, verify_attempts: attempts } });
}

/** Exactly one record, a CNAME to the project: what the switch writes. */
const recordsPointAt = (records: any[], project: string) => records.length === 1 && records[0].type === 'CNAME' && normal(records[0].content) === pagesDev(project);

/** Whether the website record now points at the new project; throws when DNS cannot be read. */
async function websitePointsAtTarget(record: HostingMigration): Promise<boolean> {
  const host = record.hosts.find(item => item.role === 'website');
  if (!host) return false;
  return recordsPointAt(await addressRecords(await hostClient(record, host), host.zone_id, host.host), record.target.project);
}

const addressRecords = async (dns: ProviderClient, zoneId: string, host: string): Promise<any[]> =>
  (await dns(`/zones/${zoneId}/dns_records?name=${encodeURIComponent(host)}&per_page=100`)).filter((item: any) => ['A', 'AAAA', 'CNAME'].includes(item.type));

/** dns_switch: review the website host's one record. Nothing is registered on the new project yet. */
async function prepareStep(record: HostingMigration): Promise<HostingMigration> {
  if (record.mode === 'zone_moves') return save(record, { state: 'ready', step: null }, 'The copy is verified. Create the zone in the target account next.');
  const hosts = [...record.hosts];
  for (const [index, host] of hosts.entries()) {
    if (host.role !== 'website') continue;
    const records = await addressRecords(await hostClient(record, host), host.zone_id, host.host);
    if (records.length !== 1) throw new ConnectionError(`${host.host} has ${records.length} address records. Typeroll switches exactly one reviewed record; reduce them to one CNAME (or A record) at a quiet time, then retry.`, 409, 'website_records_unsupported');
    // That record would be what a timeout or rollback restores: it must not be the switch itself.
    if (recordsPointAt(records, record.target.project)) throw new ConnectionError(`${host.host} already points at the new project ${pagesDev(record.target.project)}, so its record cannot be reviewed as the one to restore. Point it back at ${pagesDev(record.source.project)} in Cloudflare, then retry.`, 409, 'website_record_points_at_target');
    // Everything the fingerprint covers is kept, so a restore puts back exactly the reviewed record.
    hosts[index] = { ...host, preparation: null, before: records.map(({ id, type, name, content, proxied, ttl, comment, tags, settings }: any) => ({ id, type, name, content, proxied, ttl, comment: comment ?? null, tags: tags ?? [], settings: settings ?? {} })), fingerprint: trafficFingerprint(records) };
  }
  return save(record, { state: 'ready', step: null, hosts, ...(record.media_hosts_stay?.length ? { activation_gap: [{ code: 'media_host_stays' as const, hosts: record.media_hosts_stay, message: mediaStaysMessage(record.media_hosts_stay) }] } : {}) }, 'The website record is reviewed; ready for the switch.');
}

async function activationStep(record: HostingMigration, manual: boolean): Promise<HostingMigration> {
  if (!record.zone?.target_zone_id) throw new ConnectionError('The migration has no target zone.', 409, 'domain_zone_required');
  if (!manual && !record.activation?.next_check_at) return record;
  const target = await targetClient(record);
  const zone = await findZone(target, record.target.account_id, record.zone.name);
  const nameServers = await runtime.nameServers(record.zone.name);
  const active = zone?.id === record.zone.target_zone_id && zone.status === 'active' && sameNameServers(nameServers, zone.name_servers ?? record.zone.target_name_servers);
  const activation = record.activation ?? { expected_at: nowIso(), started_at: runtime.now(), checks: 0, next_check_at: null, last: null };
  const checks = activation.checks + 1;
  const last = { checked_at: nowIso(), zone_status: zone?.status ?? null, name_servers: nameServers, registrar: await registrarCheck(record, target) };
  if (active) return save(record, { state: 'switching', step: 'activate', activated_at: record.activated_at ?? nowIso(), activation: { ...activation, checks, next_check_at: null, last }, zone: { ...record.zone, target_status: 'active' } }, `${record.zone.name} is active in the target account.`);
  // The domain switch's follow-up offsets after the owner's signal, then hourly for a day; never longer.
  const next = manual ? activation.next_check_at : ACTIVATION_CHECK_OFFSETS_MINUTES.map(minutes => activation.started_at + minutes * 60_000).find(due => due > runtime.now()) ?? null;
  return save(record, { activation: { ...activation, checks, next_check_at: next ? new Date(next).toISOString() : null, last } });
}

/**
 * For a domain registered with Cloudflare Registrar: which nameservers the
 * registration lists, read in the target account (where it is after the
 * accepted move) and otherwise in the current one, compared with the new zone's.
 * Explanatory only; activation is decided by the zone and public DNS.
 */
async function registrarCheck(record: HostingMigration, target: ProviderClient): Promise<RegistrarCheck | null> {
  const zone = record.zone!;
  if (zone.registrar?.registrar !== 'cloudflare') return null;
  const expected = zone.target_name_servers;
  let read = await readRegistrar(target, record.target.account_id, zone.name).catch(fallBack('hosting-migration/registrarCheck/readRegistrar', null));
  let account: RegistrarCheck['account'] = read?.registrar === 'cloudflare' ? 'target' : null;
  if (!account) {
    read = await readRegistrar(await runtime.cloudflare(record.org_id, zone.source_group_id), zone.source_account_id, zone.name).catch(fallBack('hosting-migration/registrarCheck/readRegistrar', null));
    account = read?.registrar === 'cloudflare' ? 'source' : null;
  }
  // The Registrar API names the account that holds the registration, not its nameservers; public DNS is checked apart.
  if (account && !read?.name_servers) {
    return { account, name_servers: null, matches_target: null, message: account === 'target' ? `The registration of ${zone.name} is in the target account.` : `The registration of ${zone.name} is still in the current account: the domain move has not been accepted in the target account yet.` };
  }
  if (!account || !read?.name_servers) return { account, name_servers: null, matches_target: null, message: `Typeroll could not read the Cloudflare Registrar registration of ${zone.name} in either account (the connections need Registrar read access), so it cannot confirm the nameservers there.` };
  const matches = sameNameServers(read.name_servers, expected);
  const where = account === 'target' ? 'in the target account' : 'still in the current account';
  return { account, name_servers: read.name_servers, matches_target: matches,
    message: matches ? `The registration (${where}) uses the new zone's nameservers ${read.name_servers.join(', ')}.`
      : `The registration is ${where} and lists ${read.name_servers.join(', ')}, not the new zone's ${expected.join(', ')}.${account === 'source' ? ' The domain move has not been accepted in the target account yet.' : ' Set the nameservers of the registration to the new zone\'s in the target account (Domain Registration → the domain → nameservers).'}` };
}

async function switchStep(record: HostingMigration): Promise<HostingMigration> {
  const minutes = record.approval?.validation_timeout_minutes ?? DEFAULT_VALIDATION_MINUTES;
  const deadline = runtime.now() + minutes * 60_000;
  if (record.mode === 'zone_moves') {
    const target = await targetClient(record);
    const after = new Set(record.after_activation);
    let rules = record.zone!.rules;
    if (after.has('copy_rules')) {
      const source = await runtime.cloudflare(record.org_id, record.zone!.source_group_id);
      rules = await copyTyperollRules(source, record.zone!.source_zone_id, target, record.zone!.target_zone_id!);
      if (rules.refused) throw new ConnectionError(`${rules.refused} Grant the Hosting Group connection rule permissions for the zone, then check again.`, 409, 'rules_copy_refused');
      after.delete('copy_rules');
    }
    if (record.media) {
      record = await syncMedia(record);
      if (!await attachMediaHosts(await runtime.cloudflare(targetOrg(record), 'default'), record.media!, record.zone!.target_zone_id!)) throw new ConnectionError(`Cloudflare refused to connect ${record.media!.hosts.map(item => item.host).join(', ')} to the receiver's storage after activation. Check R2 in the receiving account. If Cloudflare says the address is in use, remove it in the sending account under R2 → ${record.media!.source.bucket} → Settings → Custom Domains. Then check again.`, 409, 'media_domain_refused');
      after.delete('attach_media_domain');
    }
    if (!await attachPagesDomain(record, target)) throw new ConnectionError(`Cloudflare refused to add ${record.source.website_host} to the new Pages project after activation. Check the zone in the target account, then check again.`, 409, 'pages_domain_refused');
    after.delete('attach_pages_domain');
    return save(record, { state: 'validating', step: null, after_activation: [...after], zone: { ...record.zone!, rules }, approval: { ...record.approval!, deadline_at: deadline } }, 'Activation steps done; proving who serves.');
  }
  // dns_switch: register the host on the new project now, then change exactly the reviewed record.
  const target = await targetClient(record);
  const hosts = [...record.hosts];
  for (const [index, host] of hosts.entries()) {
    if (host.role !== 'website' || host.switched_at) continue;
    const dns = await hostClient(record, host);
    if (!record.target.domain_attached) record = await save(record, { target: { ...record.target, domain_attached: true } });
    const preparation = await preparePagesDomain(target, { accountId: record.target.account_id, project: record.target.project, branch: 'main', hostname: host.host, dnsMode: 'automatic',
      configureTraffic: false, dnsProvider: dns, dnsAccountId: host.zone_account_id, orgId: record.org_id, deployment: null });
    if (preparation.dns_fingerprint !== host.fingerprint) {
      // A run that wrote the record but stopped before saving switched_at left its preparation behind.
      if (host.preparation && recordsPointAt(await addressRecords(dns, host.zone_id, host.host), record.target.project)) {
        hosts[index] = { ...host, switched_at: nowIso() };
        record = await save(record, { hosts }, `${host.host} already points at ${pagesDev(record.target.project)}.`);
        continue;
      }
      throw new ConnectionError(`DNS for ${host.host} changed after it was reviewed. Nothing was switched; retry to review it again.`, 409, 'dns_revision_conflict');
    }
    // The owner accepted the validation window at approval; Cloudflare may not have reported its reason yet.
    const accepted: DomainPreparation = preparation.certificate_ready || validationWindowAllowed(preparation) || !(preparation.zone_id && preparation.previous_records?.length === 1) ? preparation
      : { ...preparation, validation_blocker: { code: 'domain_prevalidation_unavailable', resolution: 'accept_validation_window', message: 'Accepted when the hosting migration was approved.' } } as DomainPreparation;
    hosts[index] = { ...host, preparation: accepted };
    record = await save(record, { hosts }, `Registered ${host.host} on ${record.target.project}.`);
    await applyPreparedTraffic(dns, accepted, { acceptValidationWindow: record.approval?.accept_validation_window === true });
    hosts[index] = { ...hosts[index], switched_at: nowIso() };
    record = await save(record, { hosts }, `Switched ${host.host} to ${pagesDev(record.target.project)}.`);
  }
  return save(record, { state: 'validating', step: null, approval: { ...record.approval!, deadline_at: deadline } }, 'Proving who serves.');
}

/** The publication the site should serve: the copied one until commit, afterwards whatever the new account published since. */
async function expectedPublication(record: HostingMigration): Promise<string> {
  if (!record.committed_at) return record.source.publication_id;
  const current = (await getStore().getDoc<any>(targetPath(record.org_id, record.site_id)))?.last_publication;
  return current?.publication_id && current.account_id === record.target.account_id && current.project === record.target.project ? current.publication_id : record.source.publication_id;
}

/** Who serves the site now: every required item must hold before commit and before cleanup. */
export async function whoServes(record: HostingMigration, opts: { requireNewDomain?: boolean } = {}): Promise<{ ok: boolean; items: ProofItem[]; pages: PagesDomainObservation | null }> {
  const items: ProofItem[] = [];
  const target = await targetClient(record);
  const website = record.source.website_host;
  const publication = await expectedPublication(record);
  const websiteHost = record.hosts.find(host => host.role === 'website');
  const dnsZone = record.mode === 'zone_moves'
    ? { provider: target, zoneId: record.zone!.target_zone_id! }
    : { provider: await hostClient(record, websiteHost!), zoneId: websiteHost!.zone_id };
  const pages = await observePagesDomain(target, { accountId: record.target.account_id, project: record.target.project, host: website, now: runtime.now(),
    lastRetryAt: websiteHost?.pages_domain?.retried_at ?? null, dnsPointsAtProject: () => hostPointsAtProject({ host: website, project: record.target.project, zone: dnsZone }) });
  items.push({ id: `pages_domain:${website}`, required: opts.requireNewDomain !== false, ok: pages.status === 'active', message: pages.status === 'active' ? `${website} is an active custom domain of ${record.target.project}.` : `The custom domain ${website} of ${record.target.project} is ${pages.status ?? 'unknown'}${pages.error_message ? ` (${pages.error_message})` : ''}.` });
  const points = await hostPointsAtProject({ host: website, project: record.target.project, zone: dnsZone }).catch(fallBack('hosting-migration/whoServes/hostPointsAtProject', null));
  items.push({ id: `dns:${website}`, required: true, ok: points === true, message: points ? `DNS sends ${website} to ${pagesDev(record.target.project)}.` : `DNS does not (yet) send ${website} to ${pagesDev(record.target.project)}.` });
  const served = await observeWebsiteHost(website, publication, runtime.servingFetch);
  items.push({ id: `serving:${website}`, required: true, ok: served.status === 'serving', message: served.status === 'serving' ? `${website} serves publication ${publication}.` : `${website} answered ${served.http_status ?? 'nothing'}${served.publication ? ` with publication ${served.publication}` : ''}.` });
  for (const host of redirectHosts(record)) {
    const observed = await observeRedirectHost(host, website, publication, runtime.servingFetch);
    items.push({ id: `redirect:${host}`, required: true, ok: observed.status === 'serving', message: observed.status === 'serving' ? `${host} redirects to ${website}.` : `${host} does not redirect to ${website} (HTTP ${observed.http_status ?? 'none'}).` });
  }
  if (record.media) {
    const live = await syncLiveFiles(record.media).then(() => true, error => { logSkipped('hosting-migration/whoServes/syncLiveFiles', error); return false; });
    items.push({ id: 'live_files', required: true, ok: live, message: live ? 'The live files are the same in both storages.' : 'The live files could not be compared between the two storages.' });
    for (const proof of await proveMediaHosts(await runtime.cloudflare(targetOrg(record), 'default'), record.media).catch((error): Array<{ host: string; ok: boolean; message: string }> => { logSkipped('hosting-migration/whoServes/proveMediaHosts', error); return record.media!.hosts.map(({ host }) => ({ host, ok: false, message: `Typeroll could not check who serves ${host}.` })); })) {
      items.push({ id: `media:${proof.host}`, required: true, ok: proof.ok, message: proof.message });
    }
  }
  if (record.mode === 'zone_moves') {
    const zone = await findZone(target, record.target.account_id, record.zone!.name).catch(fallBack('hosting-migration/whoServes/findZone', null));
    const ns = await runtime.nameServers(record.zone!.name);
    items.push({ id: 'zone_active', required: true, ok: zone?.id === record.zone!.target_zone_id && zone.status === 'active', message: `${record.zone!.name} is ${zone?.status ?? 'unknown'} in the target account.` });
    items.push({ id: 'nameservers', required: true, ok: sameNameServers(ns, zone?.name_servers ?? record.zone!.target_name_servers), message: `Public nameservers: ${ns?.join(', ') ?? 'unreadable'}.` });
  }
  try {
    const source = await runtime.cloudflare(record.org_id, record.source.hosting_group_id);
    const old = await source(`/accounts/${record.source.account_id}/pages/projects/${record.source.project}/domains/${encodeURIComponent(website)}`, { missing: true });
    items.push({ id: `old_project:${website}`, required: false, ok: true, message: old
      ? `The old project still lists ${website} (${old.status ?? 'unknown'}). Both projects serve the same bytes, so traffic cannot tell them apart; the new project's active custom domain and DNS decide. Cleanup detaches the old one first and proves serving again by traffic.`
      : `The old project no longer lists ${website}, so the traffic check shows the new project serving.` });
  } catch (error) { logSkipped('hosting-migration/whoServes/cloudflare', error); items.push({ id: `old_project:${website}`, required: false, ok: true, message: 'The old project could not be read; this is evidence only.' }); }
  return { ok: items.every(item => !item.required || item.ok), items, pages };
}

async function validateStep(record: HostingMigration, manual: boolean): Promise<HostingMigration> {
  const deadline = record.approval?.deadline_at ?? 0;
  const expired = runtime.now() >= deadline;
  // dns_switch: the owner accepted the validation window for the chosen minutes only. Once it has
  // passed, the previous record is restored even if the new project serves by now: a run that comes
  // late (an outage, or a migration that lost its run) never commits outside the approved window.
  // A commit that started (its journal is saved) was proven in time; it is finished, never undone by a restore.
  if (record.journal && !record.committed_at) return commit(record);
  if (record.mode === 'dns_switch' && expired) return restoreAfterTimeout(record);
  const proof = await whoServes(record);
  const hosts = record.hosts.map(host => host.role === 'website' ? { ...host, pages_domain: proof.pages } : host);
  const stamped = { checked_at: nowIso(), ok: proof.ok, items: proof.items };
  if (proof.ok) return commit(await save(record, { proof: stamped, hosts, error: null }));
  if (!expired || (manual && record.state === 'validating')) return save(record, { proof: stamped, hosts });
  // The website is served; only redirect and media hosts still wait for Cloudflare, which takes up to a day for certificates.
  const failing = proof.items.filter(item => item.required && !item.ok);
  const activated = Date.parse(record.activated_at ?? '');
  if (failing.every(item => item.id.startsWith('redirect:') || item.id.startsWith('media:')) && runtime.now() < activated + CERTIFICATE_WAIT_MS) {
    return save(record, { state: 'validating', proof: stamped, hosts, error: { code: 'edge_certificate_pending', message: `The new account serves ${record.source.website_host}. ${failing.map(item => item.message).join(' ')} Cloudflare issues certificates for a new zone within 24 hours of its activation; Typeroll checks every 10 minutes until then.` } });
  }
  return save(record, { state: 'attention', proof: stamped, hosts, error: { code: 'zone_activation_unproven', message: `The new zone is active but the new project is not proven to serve ${record.source.website_host}: ${proof.items.filter(item => item.required && !item.ok).map(item => item.message).join(' ')} Run check_activation after fixing it, or roll back (which first needs the nameservers moved back).` } });
}

/**
 * dns_switch past its deadline: put the reviewed record back, give the host up
 * on the new project, then look once at the old project's custom domain, which
 * serves the host again (a validation retry if Cloudflare dropped it meanwhile).
 * The proof is evidence for the message only; the restore does not depend on it.
 */
async function restoreAfterTimeout(record: HostingMigration): Promise<HostingMigration> {
  const minutes = record.approval?.validation_timeout_minutes ?? DEFAULT_VALIDATION_MINUTES;
  // Restore only while the site still serves the copied publication from the old assignment.
  const live = (await getStore().getDoc<any>(targetPath(record.org_id, record.site_id)))?.last_publication;
  if (live?.publication_id !== record.source.publication_id || live?.deployment_id !== record.source.deployment_id) {
    return save(record, { state: 'attention', error: { code: 'hosting_migration_outdated', message: `The validation deadline passed, but the site's live publication is no longer the one this migration copied, so Typeroll did not restore the previous record of ${record.source.website_host} automatically. Check which project should serve it, then roll back or finish.` } });
  }
  const proof = await whoServes(record).catch(fallBack('hosting-migration/restoreAfterTimeout/whoServes', null));
  const restored = await detachTargetDomain(await restoreDns(record));
  const website = restored.hosts.find(host => host.role === 'website');
  const items: ProofItem[] = [...(proof?.items ?? [])];
  let oldDomain: PagesDomainObservation | null = null;
  if (website) {
    try {
      const [source, dns] = await Promise.all([runtime.cloudflare(record.org_id, record.source.hosting_group_id), hostClient(record, website)]);
      oldDomain = await observePagesDomain(source, { accountId: record.source.account_id, project: record.source.project, host: website.host, now: runtime.now(),
        dnsPointsAtProject: () => hostPointsAtProject({ host: website.host, project: record.source.project, zone: { provider: dns, zoneId: website.zone_id } }) });
    } catch (error) { logSkipped('hosting-migration/restoreAfterTimeout/all', error); oldDomain = null; }
    items.push({ id: `restored:${website.host}`, required: false, ok: oldDomain?.status === 'active', message: oldDomain?.status === 'active'
      ? `${website.host} points at ${pagesDev(record.source.project)} again, whose custom domain is active.`
      : `${website.host} points at ${pagesDev(record.source.project)} again; its custom domain there is ${oldDomain?.status ?? 'unreadable'}${oldDomain?.retry === 'requested' ? ' and Typeroll asked Cloudflare to validate it again' : ''}. Check that ${website.host} answers; otherwise retry its validation in Cloudflare → Pages → ${record.source.project} → Custom domains.` });
  }
  const unproven = proof ? proof.items.filter(item => item.required && !item.ok).map(item => item.message).join(' ') : 'Typeroll could not check who serves it.';
  const late = proof?.ok ? ` The new project serves it now, but that was not proven before the deadline, so the approval no longer covers it; approve again to switch.` : '';
  return save(restored, { state: 'ready', step: null, approval: null, proof: { checked_at: nowIso(), ok: false, items },
    hosts: restored.hosts.map(host => ({ ...host, switched_at: null, ...(host.role === 'website' && proof ? { pages_domain: proof.pages } : {}) })),
    error: { code: 'validation_timeout', message: `${record.source.website_host} was not proven to be served by the new project within ${minutes} minutes, so Typeroll restored the previous record.${late}${proof?.ok ? '' : ` ${unproven}`}${oldDomain && oldDomain.status !== 'active' ? ` ${items.at(-1)!.message}` : ''}` } },
    'Deadline passed; previous DNS restored.');
}

/** Restore the journaled record of each switched host. Refuses when someone changed it since. */
async function restoreDns(record: HostingMigration): Promise<HostingMigration> {
  for (const host of record.hosts) {
    // A saved preparation means the switch may have written the record without recording it.
    if ((!host.switched_at && !host.preparation) || !host.before) continue;
    const dns = await hostClient(record, host);
    const current = await addressRecords(dns, host.zone_id, host.host);
    const ours = current.length === 1 && current[0].type === 'CNAME' && normal(current[0].content) === pagesDev(record.target.project);
    const original = current.length === host.before.length && host.before.every(before => current.some((item: any) => item.type === before.type && item.content === before.content && Boolean(item.proxied) === Boolean(before.proxied)));
    if (original) continue;
    if (!ours || host.before.length > 1) throw new ConnectionError(`DNS for ${host.host} changed after the switch, so Typeroll did not restore it. Restore ${host.before.map(item => `${item.type} ${item.content}`).join(', ')} yourself.`, 409, 'rollback_dns_conflict');
    if (host.before.length === 0) await dns(`/zones/${host.zone_id}/dns_records/${current[0].id}`, { method: 'DELETE', missing: true });
    else {
      const body = restoredFields(host, current[0]), route = `/zones/${host.zone_id}/dns_records/${current[0].id}`;
      try { await dns(route, { method: 'PATCH', body }); }
      catch (error) {
        // Clearing a comment is cosmetic; the record must go back even if Cloudflare refuses that part.
        if (!(error instanceof ProviderError && error.status === 400 && body.comment === '')) throw error;
        const { comment: _comment, ...rest } = body;
        await dns(route, { method: 'PATCH', body: rest });
      }
    }
  }
  return record;
}

/** The comment the switch writes on the record. */
const SWITCH_COMMENT = 'Typeroll static publication';

/**
 * Only what the switch changed goes back (type, content, proxy status, TTL and
 * its comment); tags, settings and a comment the owner wrote meanwhile stay.
 * Reviews before Core 0.3.119 kept no comment: the reviewed fingerprint tells
 * whether there was none (or Typeroll's own); otherwise the comment is left.
 */
function restoredFields(host: HostingMigrationHost, current: any): Record<string, any> {
  const before = host.before![0];
  const body: Record<string, any> = dnsRecordBody({ type: before.type, name: host.host, content: before.content, proxied: before.proxied, ttl: before.ttl });
  if (current.comment !== SWITCH_COMMENT) return body;
  if ('comment' in before) body.comment = before.comment ?? '';
  else {
    const reviewed = (comment: string | null) => trafficFingerprint([{ ...current, ...before, comment }]) === host.fingerprint;
    if (!reviewed(SWITCH_COMMENT) && reviewed(null)) body.comment = '';
  }
  return body;
}

/** Proven: the site now belongs to the target Hosting Group, with the copied deployment as its live publication. */
async function commit(record: HostingMigration): Promise<HostingMigration> {
  // A transfer assigns nothing here: the site is still the sender's until it is handed over.
  if (record.transfer_id) return save(record, { state: 'proven', step: null, proven_at: nowIso(), error: null }, `${record.source.website_host} is served by the receiving account.`);
  const store = getStore(), org = record.org_id, site = record.site_id, now = runtime.now();
  const targetDoc = await store.getDoc<any>(targetPath(org, site));
  const current = targetDoc?.last_publication;
  // Idempotent: a commit stopped after any of its writes is finished by the next run.
  const moved = current?.deployment_id === record.target.deployment_id && current?.migrated_from?.migration_id === record.id;
  if (!moved && (current?.publication_id !== record.source.publication_id || current?.deployment_id !== record.source.deployment_id)) {
    throw new ConnectionError('The site was published again during the migration. Roll back, then start a new migration.', 409, 'hosting_migration_outdated');
  }
  if (!record.journal) {
    const site0 = await readSite(org, site);
    record = await save(record, { journal: { previous_publication: current, previous_site: { hosting_group_id: site0.hosting_group_id ?? null, hosting_project: site0.hosting_project ?? null } } }, 'Journaled the previous assignment.');
  }
  const previous = record.journal!.previous_publication;
  if (!moved) {
    const deployment = record.target.deployment as any;
    const migrated: Record<string, unknown> = { ...previous, hosting_group_id: record.target.hosting_group_id, hosting_group_revision: record.target.hosting_group_revision,
      account_id: record.target.account_id, project: record.target.project, deployment_id: record.target.deployment_id, deployment_recorded_at: record.target.deployment_recorded_at ?? null, candidate_verified_id: record.target.deployment_id,
      deployment_receipt: deployment, deployment_checked: null, project_prepared: true, migrated_from: { hosting_group_id: record.source.hosting_group_id, account_id: record.source.account_id,
        project: record.source.project, deployment_id: record.source.deployment_id, migration_id: record.id } };
    for (const key of ['cache_purged_deployment', 'cache_purged_hosts', 'website_preparation']) delete migrated[key];
    if (!await store.compareAndUpdateDoc<any>(targetPath(org, site), value => (!value.job_id || (value.lease_until ?? 0) < now) &&
      value.last_publication?.publication_id === record.source.publication_id && value.last_publication?.deployment_id === record.source.deployment_id, { last_publication: migrated })) {
      throw new ConnectionError('A publication started during the migration. Wait until it finishes, then check again.', 503, 'publication_in_progress');
    }
  }
  const siteDoc = await readSite(org, site);
  const assigned = siteDoc.hosting_group_id === record.target.hosting_group_id && siteDoc.hosting_project?.migration_id === record.id;
  if (!assigned && !await store.compareAndUpdateDoc<Site>(paths.site(org, site), value => (value.hosting_group_id ?? 'default') === record.source.hosting_group_id && value.hosting_migration?.id === record.id,
    { hosting_group_id: record.target.hosting_group_id, hosting_project: { hosting_group_id: record.target.hosting_group_id, account_id: record.target.account_id, project: record.target.project, migration_id: record.id } })) {
    await store.compareAndUpdateDoc<any>(targetPath(org, site), value => value.last_publication?.deployment_id === record.target.deployment_id, { last_publication: previous });
    throw new ConnectionError('The site’s Hosting Group changed during the migration. Check the site, then retry.', 409, 'hosting_group_revision_conflict');
  }
  const config = await getSiteDomains(org, site);
  await scheduleServingChecks(org, site, { publication_id: record.source.publication_id, website_host: record.source.website_host, job_id: config.published?.job_id ?? null }).catch(ignoreError('hosting-migration/commit/scheduleServingChecks'));
  return save(record, { state: 'live', committed_at: nowIso(), error: null }, `${record.source.website_host} is served by the new account; the site now uses Hosting Group ${record.target.hosting_group_id}.`);
}

/** Hold the site's publishing target, as a publication does, while the migration rewrites it. */
async function holdPublishingTarget(record: HostingMigration): Promise<() => Promise<void>> {
  const store = getStore(), path = targetPath(record.org_id, record.site_id), lease = randomUUID(), now = runtime.now();
  const running = (await store.listDocs<{ status?: string }>(paths.deploys(record.org_id, record.site_id))).some(job => ['queued', 'running', 'pending'].includes(String(job.status)));
  if (running || !await store.compareAndUpdateDoc<any>(path, value => !value.job_id || (value.lease_until ?? 0) < now,
    { job_id: `hosting-migration-${record.id}`, lease_id: lease, lease_until: now + LEASE_MS })) {
    throw new ConnectionError('A publication of this site is running. Wait until it finishes, then try again.', 409, 'publication_in_progress');
  }
  const stopRenewing = renewWhileRunning(async () => {
    const at = runtime.now();
    return !!await store.compareAndUpdateDoc<any>(path, value => value.lease_id === lease && (value.lease_until ?? 0) > at, { lease_until: at + LEASE_MS });
  });
  return async () => {
    await stopRenewing();
    await store.compareAndUpdateDoc<any>(path, value => value.lease_id === lease, { job_id: null, lease_id: null, lease_until: 0 });
  };
}

async function rollback(record: HostingMigration, input: Record<string, unknown>): Promise<HostingMigration> {
  requireState(record, ['armed', 'switching', 'validating', 'live', 'proven', 'attention'], 'rollback');
  const store = getStore(), org = record.org_id, site = record.site_id;
  if (record.state === 'armed') {
    // Withdrawing is harmless only while the old account still serves the zone.
    const [ns, targetZone] = await Promise.all([runtime.nameServers(record.zone!.name),
      findZone(await targetClient(record), record.target.account_id, record.zone!.name).catch(fallBack('hosting-migration/rollback/findZone', null))]);
    if (!ns) throw new ConnectionError(`Typeroll could not read the public nameservers of ${record.zone!.name}, so it cannot tell whether the new zone already serves. Try again in a moment.`, 503, 'nameservers_unreadable');
    if (sameNameServers(ns, record.zone!.target_name_servers) || targetZone?.status === 'active') throw new ConnectionError(`${record.zone!.name} already uses the new account's nameservers, so withdrawing would leave it without a project. Let the move finish, or first: ${moveBackSteps(record.zone!.name, record.zone!.source_name_servers, record.zone!.registrar?.registrar)}`, 409, 'zone_move_back_required');
    const detached = await detachTargetDomain(record);
    return save(detached, { state: 'ready', approval: null, activation: null }, 'Approval withdrawn before the nameserver change.');
  }
  requireConfirmation(input, 'Rolling back the hosting migration');
  if (record.mode === 'zone_moves') {
    const ns = await runtime.nameServers(record.zone!.name);
    const old = await findZone(await runtime.cloudflare(org, record.zone!.source_group_id), record.zone!.source_account_id, record.zone!.name).catch(fallBack('hosting-migration/rollback/findZone', null));
    if (sameNameServers(ns, record.zone!.target_name_servers) || !sameNameServers(ns, record.zone!.source_name_servers) || old?.id !== record.zone!.source_zone_id || old.status !== 'active') {
      const error = { code: 'zone_move_back_required', message: `Rolling back needs ${record.zone!.name} served by the old account again: ${moveBackSteps(record.zone!.name, record.zone!.source_name_servers, record.zone!.registrar?.registrar)} Then wait until public DNS shows them (now: ${ns?.join(', ') ?? 'unreadable'}) and the zone is active in the old account again (now: ${old?.status ?? 'not found'}; Cloudflare → the zone → Overview → Re-check nameservers), then roll back again. Cloudflare deletes a moved zone after 7 days (Free plan).` };
      await save(record, { state: 'attention', error });
      throw new ConnectionError(error.message, 409, error.code);
    }
  }
  let release: (() => Promise<void>) | null = null;
  if (record.journal) {
    // Also a commit that stopped part-way: the publication is the copied one, in the new or (not yet moved) old project.
    const targetDoc = await store.getDoc<any>(targetPath(org, site));
    if (![record.target.deployment_id, record.committed_at ? null : record.source.deployment_id].includes(targetDoc?.last_publication?.deployment_id)) throw new ConnectionError('The site was published again in the new account after the migration, so rolling back would restore an older site. Keep the new account: clean up, or finish to keep the old project.', 409, 'rollback_superseded');
    // As a publication would: no publication may run or start while the target is rewritten.
    release = await holdPublishingTarget(record);
  }
  try {
    if (record.mode === 'dns_switch') record = await restoreDns(record);
    if (record.journal) {
      await store.compareAndUpdateDoc<any>(targetPath(org, site), value => value.last_publication?.deployment_id === record.target.deployment_id, { last_publication: record.journal.previous_publication });
      await store.compareAndUpdateDoc<Site>(paths.site(org, site), value => value.hosting_migration?.id === record.id,
        { hosting_group_id: record.journal.previous_site.hosting_group_id ?? 'default', hosting_project: record.journal.previous_site.hosting_project ?? null });
      const config = await getSiteDomains(org, site);
      await scheduleServingChecks(org, site, { publication_id: record.source.publication_id, website_host: record.source.website_host, job_id: config.published?.job_id ?? null }).catch(ignoreError('hosting-migration/rollback/scheduleServingChecks'));
    }
  } finally { await release?.(); }
  // The new project gives the host up again, so only the old project lists it.
  const warnings = [...record.warnings];
  try { record = await detachTargetDomain(record); }
  catch (error) { warnings.push(`${record.source.website_host} could not be removed from the new project ${record.target.project} (${failure(error, 'rollback').message}); remove it there before approving again.`); }
  return save(record, { state: 'ready', step: null, approval: null, activation: null, committed_at: null, proven_at: null, activated_at: null, journal: null, proof: null, warnings,
    hosts: record.hosts.map(host => ({ ...host, switched_at: null })), error: null }, 'Rolled back; the old account serves the site again.');
}

async function startCleanup(record: HostingMigration, input: Record<string, unknown>): Promise<HostingMigration> {
  requireState(record, ['live'], 'cleanup');
  requireConfirmation(input, 'Removing the old hosting');
  if (await publicationRunning(record.org_id, record.site_id)) throw new ConnectionError('A publication of this site is running. Wait until it finishes, then clean up.', 409, 'publication_in_progress');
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
    // Only the new project lists the host now, so serving by traffic proves the new project.
    const proof = await whoServes(record);
    const stamped = { checked_at: nowIso(), ok: proof.ok, items: proof.items };
    if (proof.ok) return save(record, { proof: stamped, cleanup: { ...cleanup, step: 'remove' } }, 'Proven again without the old project.');
    const attempts = cleanup.verify_attempts + 1;
    if (attempts < CLEANUP_VERIFY_ATTEMPTS) return save(record, { proof: stamped, cleanup: { ...cleanup, verify_attempts: attempts } });
    // Put the old project back exactly as it was serving, then stop for the owner.
    const failed: string[] = [];
    for (const host of cleanup.detached) {
      try {
        await source(domains, { method: 'POST', body: { name: host } });
        if (!await source(`${domains}/${encodeURIComponent(host)}`, { missing: true })) failed.push(`${host} (not listed after attaching)`);
      } catch (error) { failed.push(`${host} (${failure(error, 'reattach').message})`); }
    }
    const unproven = proof.items.filter(item => item.required && !item.ok).map(item => item.message).join(' ');
    if (failed.length) {
      return save(record, { state: 'attention', proof: stamped, cleanup: null, error: { code: 'cleanup_reattach_failed', message: `Without the old project, ${record.source.website_host} was not proven to be served by the new one, and Typeroll could not attach it to the old project again: ${failed.join(', ')}. Attach it to the Pages project ${record.source.project} in the old account now, or fix the new project. Nothing was removed. ${unproven}` } });
    }
    return save(record, { state: 'live', proof: stamped, cleanup: null, error: { code: 'cleanup_verification_failed', message: `Without the old project, ${record.source.website_host} was not proven to be served by the new one, so Typeroll attached it to the old project again and removed nothing. ${unproven}` } });
  }
  if (cleanup.step === 'remove') {
    const leftovers = [...record.leftovers];
    const owner = await cloudflareResourceRecord(record.source.account_id, 'pages_project', record.source.project);
    if (owner?.org_id !== record.org_id || owner.site_id !== record.site_id) {
      leftovers.push(`The old Pages project ${record.source.project} was not created by Typeroll for this site, so it was left in the old account. Delete it in Cloudflare when you no longer need it.`);
      return save(record, { leftovers, cleanup: { ...cleanup, step: 'storage' } });
    }
    const group = await getHostingGroup(record.org_id, record.source.hosting_group_id).catch(fallBack('hosting-migration/cleanupStep/getHostingGroup', null));
    const label = generatedCloudflareNames(record.org_id, record.site_id).site_label!;
    const labels = [publicationAddressLabel(label, 'main'), publicationAddressLabel(label, 'preview')];
    const old: SitePagesProject = { account_id: record.source.account_id, project: record.source.project, hosting_group_id: record.source.hosting_group_id, dns_mode: 'automatic',
      hosts: group?.sites_domain ? labels.map(item => `${item}.${group.sites_domain}`) : [], labels };
    const removal = await removeSitePagesProject(record.org_id, old, cleanup.removal, { pages: source });
    if (removal.status === 'in_progress') return save(record, { cleanup: { ...cleanup, removal } });
    if (removal.status === 'left') leftovers.push(...removal.left);
    // A kept project still serves its previous addresses, which therefore keep the copied publication's protection.
    return removal.status === 'removed'
      ? save(record, { leftovers, source_removed_at: nowIso(), cleanup: { ...cleanup, step: 'previous', removal, previous_attempts: 0 } }, `Removed the old Pages project ${record.source.project}.`)
      : save(record, { leftovers, cleanup: { ...cleanup, step: 'storage', removal } }, 'The old project was left; see leftovers.');
  }
  if (cleanup.step === 'previous') return previousHostsStep(record);
  return complete(record, [...record.leftovers], 'Migration complete.');
}

/**
 * The old project is gone: every previous address must now answer with its 301 or not at all (DNS
 * removed, or an error status). A gone address is retired from the site's domain settings, so no later
 * publication waits for it. One that still serves pages after the checks is listed as a leftover.
 */
async function previousHostsStep(record: HostingMigration): Promise<HostingMigration> {
  const cleanup = record.cleanup!, store = getStore();
  const config = await getSiteDomains(record.org_id, record.site_id);
  const hosts = previousHostSummary(config);
  const publication = await expectedPublication(record);
  const observed = await Promise.all(hosts.map(async item => ({ host: item.host, target: item.target_host, state: await observeRemovedPreviousHost(item.host, item.target_host, publication, runtime.servingFetch) })));
  const served = observed.filter(item => item.state === 'served');
  const attempts = (cleanup.previous_attempts ?? 0) + 1;
  // DNS answers and edge caches outlive the removal for a few minutes.
  if (served.length && attempts < CLEANUP_VERIFY_ATTEMPTS) return save(record, { cleanup: { ...cleanup, previous_attempts: attempts } });
  const gone = observed.filter(item => item.state === 'gone').map(item => item.host);
  if (gone.length) {
    const retired: RetiredPreviousHost[] = gone.map(host => ({ host, retired_at: nowIso(), migration_id: record.id, project: record.source.project }));
    const saved = await store.compareAndUpdateDoc<DomainConfiguration>(siteDomainConfigPath(record.org_id, record.site_id), current => current.revision === config.revision,
      { retired_previous_hosts: [...(config.retired_previous_hosts ?? []).filter(item => !gone.includes(item.host)), ...retired],
        previous_hosts: (config.previous_hosts ?? []).filter(item => !gone.includes(item.host)) });
    if (!saved) throw new ConnectionError('The domain settings changed during cleanup. The previous addresses are checked again.', 503, 'domain_revision_conflict');
  }
  const leftovers = [...record.leftovers, ...served.map(item => `${item.host} still answers after the old project ${record.source.project} was removed, without a 301 to ${item.target}. Check what serves it in Cloudflare (its DNS record and Pages custom domains), then run repair_previous_host_redirects.`)];
  const redirected = observed.filter(item => item.state === 'redirect').map(item => item.host);
  return save(record, { leftovers, cleanup: { ...cleanup, step: 'storage', previous_attempts: attempts } },
    observed.length ? `Previous addresses after removal: ${[gone.length ? `gone ${gone.join(', ')}` : '', redirected.length ? `redirected ${redirected.join(', ')}` : '', served.length ? `still served ${served.map(item => item.host).join(', ')}` : ''].filter(Boolean).join('; ')}.` : undefined);
}

/** Close a committed migration: delete the receipt copy and report what stays. */
async function complete(record: HostingMigration, leftovers: string[], note: string): Promise<HostingMigration> {
  const removed = await runtime.storage(record.org_id, storage => storage.remove([record.receipt_key])).catch(error => ({ failed: [{ key: record.receipt_key, reason: error instanceof Error ? error.message : 'unknown' }] }));
  if (removed.failed.length) leftovers.push(`The stored receipt copy ${record.receipt_key} could not be deleted (${removed.failed[0].reason}); it is private and harmless.`);
  if (record.warnings.some(warning => warning.startsWith('Web Analytics'))) leftovers.push('The Web Analytics site in the old account was kept. Delete it there when the new account reports visits.');
  if (record.mode === 'zone_moves') leftovers.push(`${record.zone!.name} in the old account is no longer active there; Cloudflare removes a moved zone by itself. Its rules, settings and products listed when the records were reviewed stay there.`);
  return save(record, { state: 'completed', leftovers, cleanup: null }, note);
}

/** End a committed migration without cleanup: the new account keeps the site, the old project stays. A way out when cleanup cannot be proven. */
async function finish(record: HostingMigration, input: Record<string, unknown>): Promise<HostingMigration> {
  requireState(record, ['live', 'attention'], 'finish');
  if (!record.committed_at) throw new ConnectionError('Only a migration whose site already moved can finish without cleanup. Roll back or cancel it instead.', 409, 'hosting_migration_state');
  if (input.confirm_live_domains !== true) throw new ConnectionError('Finishing ends the rollback: the site stays with the new account and the old project is kept. Repeat with confirm_live_domains: true after the owner approved it.', 409, 'live_domain_confirmation_required');
  const leftovers = [...record.leftovers, `The old Pages project ${record.source.project} stays in the old account${record.cleanup?.detached.length ? ` (without ${record.cleanup.detached.join(', ')})` : ''}. Delete it in Cloudflare when the new account has served the site long enough.`];
  return complete(record, leftovers, 'Finished without cleanup; the old project was kept.');
}

/**
 * Cancel removes the new project, so it must not be in use: not served by live
 * DNS, not the site's publication or Hosting Group. DNS that cannot be read
 * counts as in use. Refuses before anything is changed.
 */
async function assertTargetUnused(record: HostingMigration) {
  const store = getStore(), target = record.target;
  const [site, publishing] = await Promise.all([readSite(record.org_id, record.site_id), store.getDoc<any>(targetPath(record.org_id, record.site_id))]);
  const live = publishing?.last_publication;
  const uses: string[] = [];
  if ((!record.transfer_id && site.hosting_group_id === target.hosting_group_id) || (site.hosting_project?.account_id === target.account_id && site.hosting_project?.project === target.project)) uses.push(`the site is assigned to it (Hosting Group ${target.hosting_group_id})`);
  if (live && ((live.account_id === target.account_id && live.project === target.project) || (target.deployment_id && live.deployment_id === target.deployment_id))) uses.push('the site\'s live publication is its deployment');
  let points: boolean | null;
  try { points = await websitePointsAtTarget(record); } catch (error) { logSkipped('hosting-migration/assertTargetUnused/websitePointsAtTarget', error); points = null; }
  if (points !== false) uses.push(points ? `${record.source.website_host} points at it` : `Typeroll could not read the DNS record of ${record.source.website_host}`);
  if (!uses.length) return;
  const rollback = ['armed', 'switching', 'validating', 'live', 'proven', 'attention'].includes(record.state);
  const next = points === null && uses.length === 1 ? 'Nothing was removed; cancel again when Cloudflare answers.'
    : rollback ? 'Nothing was removed. Restore the previous assignment first (rollback with confirm_live_domains: true), then cancel.'
      : `Nothing was removed. Point ${record.source.website_host} back at ${pagesDev(record.source.project)} in Cloudflare${record.hosts.find(host => host.role === 'website')?.before?.length ? ` (the reviewed record: ${record.hosts.find(host => host.role === 'website')!.before!.map(item => `${item.type} ${item.content}`).join(', ')})` : ''}, then cancel again or retry.`;
  throw new ConnectionError(`The new project ${target.project} is still in use: ${uses.join('; ')}. ${next}`, 409, points === null && uses.length === 1 ? 'target_project_unverified' : 'target_project_in_use',
    { uses, next_action: rollback && points !== null ? 'rollback' : 'restore_dns' });
}

async function cancel(record: HostingMigration): Promise<HostingMigration> {
  requireState(record, ['copying', 'preparing', 'ready', 'armed', 'failed'], 'cancel');
  if (record.committed_at) throw new ConnectionError('The site already moved. Roll back instead.', 409, 'hosting_migration_state');
  if (record.mode === 'zone_moves' && record.zone?.target_zone_id) {
    const ns = await runtime.nameServers(record.zone.name);
    if (!ns) throw new ConnectionError(`Typeroll could not read the public nameservers of ${record.zone.name}, so it cannot tell whether the new zone already serves. Nothing was removed; cancel again in a moment.`, 503, 'nameservers_unreadable');
    if (sameNameServers(ns, record.zone.target_name_servers)) throw new ConnectionError(`${record.zone.name} already uses the new account's nameservers. Set them back to ${record.zone.source_name_servers.join(', ')} first.`, 409, 'zone_move_back_required');
  }
  await assertTargetUnused(record);
  const leftovers = [...record.leftovers];
  const target = await targetClient(record);
  const root = `/accounts/${record.target.account_id}/pages/projects/${record.target.project}`;
  try {
    // The host was registered on the new project only after approval; give it up before anything else.
    if (record.target.domain_attached) await target(`${root}/domains/${encodeURIComponent(record.source.website_host)}`, { method: 'DELETE', missing: true });
    const owner = await cloudflareResourceRecord(record.target.account_id, 'pages_project', record.target.project);
    if (!record.target.project_created) {
      if (record.target.deployment_id) leftovers.push(`The Pages project ${record.target.project} existed before this migration, so Typeroll kept it (with the copied deployment). Delete it in the target account if you do not need it.`);
    } else if (owner?.org_id === targetOrg(record) && owner.site_id === targetSite(record)) {
      let removal: PagesProjectRemoval | null = null;
      const labels = [publicationAddressLabel(generatedCloudflareNames(targetOrg(record), targetSite(record)).site_label!, 'main')];
      for (let round = 0; round < 5 && removal?.status !== 'removed' && removal?.status !== 'left'; round++) {
        removal = await removeSitePagesProject(targetOrg(record), { account_id: record.target.account_id, project: record.target.project, hosting_group_id: record.target.hosting_group_id, dns_mode: 'automatic', hosts: [], labels }, removal, { pages: target });
      }
      if (removal?.status !== 'removed') leftovers.push(...(removal?.left ?? [`Delete the Pages project ${record.target.project} in the target account.`]));
    }
  } catch (error) {
    leftovers.push(`The new Pages project ${record.target.project} could not be removed (${failure(error, 'cancel').message}). Delete it in the target account.`);
  }
  if (record.media) {
    try {
      if (record.media.attached) await detachMediaHosts(await runtime.cloudflare(targetOrg(record), 'default'), record.media, record.media.target);
      // Not written there again, then removed. The copy starts once the deployment is verified, whatever it recorded.
      await stopLiveMirror(record.org_id, record.site_id);
      if (record.copy.verified_at && !await removeMediaCopies(record.media)) leftovers.push(`Copies of the site's public files are left under ${record.media.prefix}/ in ${record.media.target.bucket}. Delete them in the receiving account.`);
    } catch (error) { leftovers.push(`The copies of the site's public files under ${record.media.prefix}/ in ${record.media.target.bucket} could not be removed (${failure(error, 'cancel').message}). Delete them in the receiving account.`); }
  }
  const removed = await runtime.storage(record.org_id, storage => storage.remove([record.receipt_key])).catch(fallBack('hosting-migration/cancel/storage', { failed: [{ key: record.receipt_key, reason: 'unavailable' }] }));
  if (removed.failed.length) leftovers.push(`The stored receipt copy ${record.receipt_key} could not be deleted; it is private and harmless.`);
  if (record.zone?.target_zone_id) leftovers.push(`${record.zone.name} stays pending in the target account${record.zone.applied ? ' with the copied records' : ''}. Delete it there if you do not need it; it serves nothing.`);
  return save(record, { state: 'cancelled', leftovers, step: null, target: { ...record.target, domain_attached: false }, ...(record.media ? { media: { ...record.media, attached: false } } : {}) }, 'Cancelled; the live site never changed.');
}
