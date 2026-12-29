// Take the preview of a branch offline when the branch no longer exists.
//
// A branch publishes to a preview address in the Organization's Cloudflare
// account. Deleting the branch used to remove only its content in Typeroll, so
// the preview kept serving pages of a branch nobody could open or edit any
// more, with images that later stopped loading. This removes what Core
// published for it:
//
//   - the shared preview of the Site (`_site-preview`: one address per Site,
//     the branch published last owns it) when its branch is gone; and
//   - an older per-branch preview (`publishing_targets/<version id>`, the
//     `v-<hash>-site-…` address and the `version-<id>` branch) when its branch
//     is gone, or when that branch has since published to the shared preview.
//
// Removed, in this order, each step idempotent: the DNS record Core made for
// the preview address, that address on the Pages project, and the preview
// deployments of the branch (their `<id>.<project>.pages.dev` addresses go
// with them). Main, the Pages project itself, the Git repository and media are
// never touched.
//
// Only what Core can tie to this Site is removed: the project must be the
// Site's own (generated from its identity, or saved on the Site), Core's
// ownership record for it must not name another Site, the account must be the
// one the Site's Hosting Group is connected to, the address must be one Core
// generates for the Site, and a deployment must be a preview deployment of
// exactly the recorded branch. Anything else is left and reported.

import { randomUUID } from 'node:crypto';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { DeployJob, Site, SiteVersion } from '@typeroll/shared';
import { getStore } from '../datastore';
import { findActiveDeploy } from '../deploy/in-flight';
import { cloudflareClient } from './cloudflare-oauth';
import { cloudflareResourceRecord, generatedCloudflareNames } from './cloudflare-account-claims';
import { ConnectionError, connectionPath, type Connection } from './connections';
import { getHostingGroup } from './hosting-groups';
import { isHostedSite } from './site-hosting';
import { publicationAddressLabel, SITE_PREVIEW_TARGET } from './site-preview';
import { removeTrafficRecords, retryableProviderFailure } from './site-unpublish';
import { digest, ProviderError, type ProviderClient } from './providers.mjs';

import { SITE_PREVIEW_BRANCH, versionGitBranch } from '../../../../../scripts/lib/static-publication.mjs';

/** Preview deployments one call deletes; more are left to the next call. */
export const PREVIEW_DEPLOYMENT_BATCH = 20;
const LISTED_PAGES = 4;
const PAGE_SIZE = 25;
const LEASE_MS = 120_000;
/** How long one pass starts new removals; a person waits for the pass that follows a deletion. */
const PASS_BUDGET_MS = 30_000;
const DELETION_BUDGET_MS = 8_000;
/** The owner a removal writes on the target while it works; never a deploy job id. */
const REMOVAL_OWNER = 'preview-removal';

export interface PreviewRemoval {
  /** `pending` means a later call continues (more deployments, a running publication, or a provider failure worth retrying). */
  status: 'none' | 'removed' | 'left' | 'pending';
  /** What was taken offline, for the person. */
  removed: string[];
  /** What Typeroll left, with what to do. */
  left: string[];
}

interface Publication { project?: string; account_id?: string; branch?: string; website_host?: string; hosting_group_id?: string }
interface Target {
  id: string;
  job_id?: string | null;
  lease_id?: string | null;
  lease_until?: number;
  last_publication?: Publication | null;
  preview_version_id?: string | null;
  preview_removal?: { status: 'left'; left: string[]; updated_at: string } | null;
}
interface Orphan { target: Target; versionId: string; shared: boolean }

const targetsPath = (orgId: string, siteId: string) => `${paths.site(orgId, siteId)}/publishing_targets`;
const firstLabel = (host: string) => host.toLowerCase().replace(/\.$/, '').split('.')[0] ?? '';

function servesFrom(url: unknown, label: string): boolean {
  if (typeof url !== 'string') return false;
  try { return firstLabel(new URL(url).hostname) === label; } catch { return false; }
}

async function orphans(orgId: string, siteId: string): Promise<Orphan[]> {
  const store = getStore();
  const targets = await store.listDocs<Target>(targetsPath(orgId, siteId));
  if (!targets.some(target => target.id !== MAIN_VERSION_ID)) return [];
  const versions = new Map((await store.listDocs<SiteVersion>(paths.versions(orgId, siteId))).map(version => [version.id, version]));
  const sharedLabel = publicationAddressLabel(generatedCloudflareNames(orgId, siteId).site_label!, SITE_PREVIEW_TARGET);
  const found: Orphan[] = [];
  for (const target of targets) {
    if (target.id === MAIN_VERSION_ID) continue;
    if (target.id === SITE_PREVIEW_TARGET) {
      const owner = target.preview_version_id;
      if (owner && target.last_publication && !versions.has(owner)) found.push({ target, versionId: owner, shared: true });
      continue;
    }
    const version = versions.get(target.id);
    // A branch that exists keeps its older address until it provably serves from the shared preview:
    // any other address (also one Core cannot read) is left alone.
    if (!version || servesFrom(version.deploy_url, sharedLabel)) found.push({ target, versionId: target.id, shared: false });
  }
  return found;
}

/** Whether a later call has something to remove. Reads Core's records only. */
export async function hasRemovablePreviews(orgId: string, siteId: string): Promise<boolean> {
  return (await orphans(orgId, siteId)).some(orphan => !orphan.target.preview_removal);
}

interface Deployment {
  id?: string;
  project_name?: string;
  environment?: string;
  deployment_trigger?: { metadata?: { branch?: string } };
}

/** Delete one batch of the branch's preview deployments. Returns how many went and whether more may remain. */
async function deleteBranchDeployments(pages: ProviderClient, root: string, project: string, branch: string): Promise<{ deleted: number; more: boolean }> {
  // Read before deleting so offset pagination remains stable.
  const ids: string[] = [];
  let full = false;
  for (let page = 1; page <= LISTED_PAGES; page++) {
    const rows: Deployment[] = await pages(`${root}/deployments?env=preview&per_page=${PAGE_SIZE}&page=${page}`);
    for (const row of rows) {
      if (row.id && /^[a-f0-9-]{36}$/i.test(row.id) && row.project_name === project && row.environment === 'preview' &&
        row.deployment_trigger?.metadata?.branch === branch) ids.push(row.id);
    }
    full = rows.length === PAGE_SIZE && page === LISTED_PAGES;
    if (rows.length < PAGE_SIZE) break;
  }
  for (const id of ids.slice(0, PREVIEW_DEPLOYMENT_BATCH)) {
    // `force` lets Cloudflare delete a preview deployment that still holds the branch alias.
    await pages(`${root}/deployments/${encodeURIComponent(id)}?force=true`, { method: 'DELETE', missing: true });
  }
  return { deleted: Math.min(ids.length, PREVIEW_DEPLOYMENT_BATCH), more: ids.length > PREVIEW_DEPLOYMENT_BATCH || full };
}

type Outcome = { status: 'removed' | 'left' | 'pending'; removed: string[]; left: string[] };

async function removeOne(orgId: string, site: Site & { id: string }, orphan: Orphan, pagesOverride?: ProviderClient): Promise<Outcome> {
  const removed: string[] = [], left: string[] = [];
  const publication = orphan.target.last_publication;
  // A target that never finished a publication has nothing online.
  if (!publication?.project || !publication.account_id || !publication.branch) return { status: 'removed', removed, left };
  const { project, account_id: accountId, branch } = publication;
  const host = (publication.website_host ?? '').toLowerCase();
  const where = `the preview deployments of branch ${branch} in the Cloudflare Pages project ${project}`;
  const leave = (reason: string): Outcome => ({ status: 'left', removed, left: [...left, `${reason} Delete ${where}${host ? `, and the address ${host},` : ''} in Cloudflare to take the preview offline.`] });

  const names = generatedCloudflareNames(orgId, site.id);
  const own = [names.pages_project, site.hosting_project?.project, site.hosting_config?.pages_project, site.publishing_migration?.project];
  if (!own.includes(project)) return leave(`The preview was published to a project Typeroll cannot tie to this site, so Typeroll left it.`);
  if (branch !== (orphan.shared ? SITE_PREVIEW_BRANCH : versionGitBranch(orphan.versionId))) return leave('The preview was published from a branch Typeroll does not recognise, so Typeroll left it.');
  let record: Awaited<ReturnType<typeof cloudflareResourceRecord>>;
  try {
    record = await cloudflareResourceRecord(accountId, 'pages_project', project);
  } catch (error) {
    if (!(error instanceof ConnectionError) || error.status >= 500) throw error;
    record = null;
  }
  if (record && (record.org_id !== orgId || record.site_id !== site.id)) return leave('The project of the preview is recorded for another site, so Typeroll left it.');
  const groupId = publication.hosting_group_id ?? site.hosting_group_id ?? 'default';
  const connection = await getStore().getDoc<Connection>(connectionPath(orgId, 'cloudflare', groupId));
  if (connection?.status !== 'connected' || connection.cloudflare?.account_id !== accountId) {
    return leave('The preview is in a Cloudflare account that is not connected to this site now, so Typeroll could not remove it.');
  }
  let group: Awaited<ReturnType<typeof getHostingGroup>>;
  try {
    group = await getHostingGroup(orgId, groupId);
  } catch (error) {
    if (error instanceof ConnectionError && error.code === 'hosting_group_not_found') return leave('The Hosting Group of the preview no longer exists, so Typeroll could not remove it.');
    throw error;
  }

  const expectedLabel = orphan.shared ? publicationAddressLabel(names.site_label!, orphan.versionId)
    : `v-${digest(orphan.versionId).slice(0, 8)}-${names.site_label}`;
  const generatedHost = host && firstLabel(host) === expectedLabel ? host : null;
  const pages = pagesOverride ?? await cloudflareClient(orgId, fetch, undefined, group.id);
  const root = `/accounts/${accountId}/pages/projects/${project}`;
  try {
    // DNS first, so visitors stop reaching the preview before it goes.
    if (generatedHost) {
      const traffic = await removeTrafficRecords(orgId, { dns_mode: group.dns_mode, hosting_group_id: group.id, project }, generatedHost);
      removed.push(...traffic.removed);
      left.push(...traffic.left);
    }
    const found = await pages(root, { missing: true });
    if (!found) return { status: left.length ? 'left' : 'removed', removed, left };
    if (found.name && found.name !== project) return leave(`Cloudflare returned another project for ${project}, so Typeroll left it.`);
    if (generatedHost) {
      const domains: Array<{ name?: string }> = await pages(`${root}/domains`);
      if (domains.some(domain => String(domain.name ?? '').toLowerCase() === generatedHost)) {
        await pages(`${root}/domains/${encodeURIComponent(generatedHost)}`, { method: 'DELETE', missing: true });
        removed.push(`Preview address ${generatedHost}`);
      }
    }
    const deployments = await deleteBranchDeployments(pages, root, project, branch);
    if (deployments.deleted) removed.push(`${deployments.deleted} preview deployment${deployments.deleted === 1 ? '' : 's'} of branch ${branch} in ${project}`);
    if (deployments.more) return { status: 'pending', removed, left };
  } catch (error) {
    if (retryableProviderFailure(error)) return { status: 'pending', removed, left };
    if (error instanceof ProviderError) return leave(`Cloudflare refused the removal (HTTP ${error.status}${error.codes.length ? `, code ${error.codes.join(', ')}` : ''}).`);
    throw error;
  }
  return { status: left.length ? 'left' : 'removed', removed, left };
}

/**
 * One bounded pass over the Site's previews whose branch is gone. Safe to
 * repeat. `retryLeft` also tries the ones an earlier pass had to leave (a
 * person asked, or the connection may have changed). `pages` replaces the
 * Cloudflare client in tests.
 */
export async function removeOrphanedPreviews(orgId: string, siteId: string,
  options: { retryLeft?: boolean; pages?: ProviderClient; now?: number; budgetMs?: number } = {}): Promise<PreviewRemoval> {
  const store = getStore();
  const result: PreviewRemoval = { status: 'none', removed: [], left: [] };
  const site = await store.getDoc<Site>(paths.site(orgId, siteId));
  // A deleted Site's project is removed as a whole (site-unpublish.ts); a hosted Site has no branch previews.
  if (!site || isHostedSite(site)) return result;
  const rank = { none: 0, removed: 1, left: 2, pending: 3 } as const;
  const raise = (status: PreviewRemoval['status']) => { if (rank[status] > rank[result.status]) result.status = status; };

  const started = Date.now();
  for (const orphan of await orphans(orgId, siteId)) {
    const { target } = orphan;
    // A Site can hold many targets of deleted branches (every dry run leaves one): the rest waits for the next pass.
    if (Date.now() - started > (options.budgetMs ?? PASS_BUDGET_MS)) { raise('pending'); break; }
    // Never published: nothing is online, so the record alone goes, unless a publication holds it right now.
    if (!target.last_publication && !target.preview_removal) {
      if ((target.lease_until ?? 0) < (options.now ?? Date.now())) await store.deleteDoc(`${targetsPath(orgId, siteId)}/${target.id}`);
      else raise('pending');
      continue;
    }
    if (target.preview_removal && !options.retryLeft) {
      result.left.push(...target.preview_removal.left);
      raise('left');
      continue;
    }
    const path = `${targetsPath(orgId, siteId)}/${target.id}`;
    const now = options.now ?? Date.now();
    // A publication still working on this target could deploy again after the removal.
    if (target.job_id && target.job_id !== REMOVAL_OWNER) {
      const job = await store.getDoc<DeployJob>(paths.deploy(orgId, siteId, target.job_id));
      if (job && !['succeeded', 'failed'].includes(job.status)) { raise('pending'); continue; }
    }
    const lease = randomUUID();
    const held = await store.compareAndUpdateDoc<Target>(path,
      value => (value.lease_until ?? 0) < now && (value.job_id ?? null) === (target.job_id ?? null) &&
        (value.preview_version_id ?? null) === (target.preview_version_id ?? null),
      { job_id: REMOVAL_OWNER, lease_id: lease, lease_until: now + LEASE_MS });
    if (!held) { raise('pending'); continue; }
    let outcome: Outcome;
    try {
      outcome = await removeOne(orgId, { ...site, id: siteId }, orphan, options.pages);
    } catch (error) {
      await store.compareAndUpdateDoc<Target>(path, value => value.lease_id === lease, { job_id: null, lease_id: null, lease_until: 0 });
      throw error;
    }
    result.removed.push(...outcome.removed);
    result.left.push(...outcome.left);
    raise(outcome.status);
    if (outcome.status === 'removed') {
      // Still ours: a publication cannot have taken the target while the lease ran.
      if (await store.compareAndUpdateDoc<Target>(path, value => value.lease_id === lease, { lease_until: now + LEASE_MS })) await store.deleteDoc(path);
      // The published-pages record of a branch (lib/published-pages.ts) goes with its preview.
      await store.deleteDoc(`${paths.site(orgId, siteId)}/live_files/published-${orphan.versionId}`).catch(() => undefined);
      continue;
    }
    await store.compareAndUpdateDoc<Target>(path, value => value.lease_id === lease, {
      job_id: null, lease_id: null, lease_until: 0,
      preview_removal: outcome.status === 'left' ? { status: 'left', left: outcome.left, updated_at: new Date(now).toISOString() } : null,
    });
  }
  return result;
}

/** The publication of this branch that is queued or running, if any. */
export async function runningVersionPublication(orgId: string, siteId: string, versionId: string): Promise<DeployJob | null> {
  const jobs = await getStore().listDocs<DeployJob>(paths.deploys(orgId, siteId));
  return findActiveDeploy(jobs.filter(job => job.version_id === versionId));
}

/** How long a removal keeps retrying on its own before it waits for the next publication or deletion. */
const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;

/** Hand the removal to scheduled work, which retries until nothing is pending. */
export async function schedulePreviewRemoval(orgId: string, siteId: string, now = Date.now()): Promise<void> {
  const { putScheduledWork } = await import('../scheduling');
  await putScheduledWork({ kind: 'preview_removal', source: paths.site(orgId, siteId), due_at: now, payload: { requested_at: now } });
}

/** Scheduled delivery: the next time to run, or null when done. */
export async function runScheduledPreviewRemoval(source: string, payload: Record<string, any>, now: number): Promise<number | null> {
  const [, orgId, , siteId] = source.split('/');
  if (!orgId || !siteId) return null;
  let status: PreviewRemoval['status'];
  try {
    status = (await removeOrphanedPreviews(orgId, siteId, { now })).status;
  } catch (error) {
    console.warn(JSON.stringify({ event: 'preview_removal_failed', site_id: siteId, ...(error instanceof ProviderError ? { status: error.status, codes: error.codes } : {}) }));
    status = 'pending';
  }
  if (status !== 'pending') return null;
  return now - Number(payload.requested_at ?? now) > RETRY_WINDOW_MS ? null : now + RETRY_MS;
}

/**
 * The removal a person waits for when they delete a branch: one pass now, the
 * rest in the background. Never throws: the branch is already deleted.
 */
export async function removePreviewsAfterVersionDelete(orgId: string, siteId: string): Promise<PreviewRemoval> {
  let result: PreviewRemoval;
  try {
    result = await removeOrphanedPreviews(orgId, siteId, { retryLeft: true, budgetMs: DELETION_BUDGET_MS });
  } catch (error) {
    console.warn(JSON.stringify({ event: 'preview_removal_failed', site_id: siteId, ...(error instanceof ProviderError ? { status: error.status, codes: error.codes } : {}) }));
    result = { status: 'pending', removed: [], left: [] };
  }
  if (result.status === 'pending') await schedulePreviewRemoval(orgId, siteId).catch(() => undefined);
  return result;
}
