import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';
import { type ProviderClient } from '../publishing/providers.mjs';
import { buildStorage } from './storage';
import { measurePublicationStep } from '../publishing/coordinator-timing';
import { sha256 } from './contract.mjs';
import type { DirectReceipt } from './direct-upload.mjs';
import { staticManifestChecks, staticChecks, verifyStaticResponse, ProbeByteBudgetError, type RetainedImmutable, type RetainedRemoval, type StaticCheck, type StaticObservation } from './verification';
import { staticControlsHash, changedStaticChecks, sampleStaticChecks, selectStaticProbes, publicStaticChecks, needsArtifactRetentionEvidence, PROBE_FILE_BYTES, PROBE_BYTES, PROBE_FILES } from './static-verifier.mjs';
import { enqueueBuild, completedBuild } from './jobs';
import { readEngineConfiguration, type BuildProvider } from './state';
import { buildTasksPath, type BuildTask } from './queue';

export interface CustomerVerification {
  account_id: string; project: string; website_host: string; domain_revision: string;
  commit?: string | null; branch?: string;
  static_checks_key?: string | null; static_controls_sha256?: string | null;
  verification_checks_key?: string | null; probe_checks_key?: string | null;
  verification_task_key?: string | null; build_task_key?: string | null; build_provider?: BuildProvider;
}

/**
 * What the engine checks at the exact candidate. Everything, on the first
 * publication the engine checks and when the account, project or a domain
 * changed: then nothing proves that this hosting serves the site. Otherwise a
 * sample of the changes (sampleStaticChecks). Changed redirects or headers do
 * not need a full check: every address a redirect rule captures is in the sample.
 */
function customerVerificationPlan(current: CustomerVerification, direct: DirectReceipt, checks: StaticCheck[], old: StaticCheck[], previous?: CustomerVerification | null) {
  const controls = staticControlsHash(direct.controls);
  const sameHosting = !!previous?.static_checks_key && !!previous.static_controls_sha256 &&
    ['account_id', 'project', 'website_host', 'domain_revision'].every(key => current[key as keyof CustomerVerification] === previous[key as keyof CustomerVerification]);
  const changed = changedStaticChecks(checks, old, sameHosting);
  const probes = selectStaticProbes(checks, changed);
  if (!probes.some(check => check.route === '/.well-known/typeroll/publication.json')) throw new ConnectionError('The publication marker exceeds the coordinator probe budget.', 409);
  const checked = sameHosting ? sampleStaticChecks(checks, changed, Buffer.from(direct.controls._redirects ?? '', 'base64').toString('utf8'), probes) : changed;
  const routes = new Set(checked.map(check => check.route));
  return { controls, checked, probes, sampled: changed.some(check => !routes.has(check.route)) };
}

function staticCheckObject(org: string, value: StaticCheck[]) {
  const bytes = Buffer.from(JSON.stringify(value));
  return { bytes, key: `builds/${org}/checks/${sha256(bytes)}.json` };
}

async function persistCheckObjects(storage: { put: (key: string, bytes: Buffer) => Promise<void> }, objects: Array<ReturnType<typeof staticCheckObject>>) {
  // Immutable content addresses permit independent writes. Drain siblings before
  // returning a failure so no storage client is closed under an active request.
  const unique = new Map(objects.map(object => [object.key, object]));
  const results = await Promise.allSettled([...unique.values()].map(object => storage.put(object.key, object.bytes)));
  const failure = results.find(result => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}

export async function saveCustomerVerification(org: string, current: CustomerVerification, direct: DirectReceipt, previous?: CustomerVerification) {
  return buildStorage(org, async storage => {
    const checks = JSON.parse((await storage.read(current.static_checks_key!, 32 * 1024 * 1024)).toString('utf8')) as StaticCheck[];
    const old = previous?.static_checks_key ? JSON.parse((await storage.read(previous.static_checks_key, 32 * 1024 * 1024)).toString('utf8')) as StaticCheck[] : [];
    const plan = customerVerificationPlan(current, direct, checks, old, previous);
    const changed = staticCheckObject(org, plan.checked), probes = staticCheckObject(org, plan.probes);
    await persistCheckObjects(storage, [changed, probes]);
    return { static_controls_sha256: plan.controls, verification_checks_key: changed.key, probe_checks_key: probes.key };
  });
}

/** What the saved lists hold, for the job's file summary: the full list, the previous one and the checked shares. */
export interface StaticListsObserved { checks: StaticCheck[]; previous: StaticCheck[] | null; candidate_checks: number | null; candidate_sampled: boolean; public_probes: number | null }

/**
 * Compute all lists from the same authoritative prior read before publishing any checkpoint.
 * `observe` receives the lists after they are saved, so the caller can summarize them without reading them again.
 */
export async function saveStaticPublicationVerification(org: string, current: CustomerVerification, files: Record<string, Buffer>, previous?: CustomerVerification | null, direct?: DirectReceipt | null, verify = false,
  observe?: (lists: StaticListsObserved) => void) {
  return buildStorage(org, async storage => {
    // Prior entries are also needed for removals when account/domain/control
    // changes prohibit reusing their verification proofs.
    const old = previous?.static_checks_key ? JSON.parse((await storage.read(previous.static_checks_key, 32 * 1024 * 1024)).toString('utf8')) as StaticCheck[] : [];
    const checks = direct ? staticManifestChecks(direct.files, Buffer.from(direct.controls._redirects ?? '', 'base64').toString('utf8'), old) : staticChecks(files, old);
    const full = staticCheckObject(org, checks);
    const plan = direct && verify ? customerVerificationPlan(current, direct, checks, old, previous) : null;
    const changed = plan ? staticCheckObject(org, plan.checked) : null, probes = plan ? staticCheckObject(org, plan.probes) : null;
    const others = [changed, probes].filter((value): value is NonNullable<typeof value> => !!value && value.key !== full.key);
    const results = await Promise.allSettled([
      measurePublicationStep('static_checks_save', () => storage.put(full.key, full.bytes)),
      ...(plan ? [measurePublicationStep('verification_plan_save', () => persistCheckObjects(storage, others))] : []),
    ]);
    const failure = results.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    observe?.({ checks, previous: previous?.static_checks_key ? old : null, candidate_checks: plan ? plan.checked.length : null, candidate_sampled: plan?.sampled ?? false, public_probes: plan ? plan.probes.length : null });
    return { static_checks_key: full.key, ...(plan ? { static_controls_sha256: plan.controls, verification_checks_key: changed!.key, probe_checks_key: probes!.key } : {}) };
  });
}

/** The customer engine owns exhaustive candidate checks; the coordinator consumes only its receipt. */
export async function verifyCustomerCandidate(org: string, jobPath: string, current: CustomerVerification, origin: string, requeueFailed = false) {
  const store = getStore(), task = await store.getDoc<BuildTask>(`${buildTasksPath(org)}/${current.build_task_key}`);
  const config = await readEngineConfiguration(org, current.build_provider);
  if (!task || !config || config.revision !== task.engine_revision || !config.static_verification) throw new ConnectionError('Update the build engine in Publishing → Builds before publishing.', 409, 'build_engine_update_required');
  let key = current.verification_task_key;
  if (!key || requeueFailed) {
    if (!current.commit || !current.branch) throw new ConnectionError('Verification requires the committed publication identity.', 409, 'publication_commit_required');
    const checks = await buildStorage(org, async storage => JSON.parse((await storage.read(current.verification_checks_key!, 32 * 1024 * 1024)).toString('utf8')));
    // A domain promotion retains the built artifact but publishes a new commit on main.
    // Its verification callback must identify that promoted deployment, not the source branch.
    const identity = { ...task.identity, commit: current.commit, branch: current.branch };
    const queued = await enqueueBuild(config, identity, { 'verification.json': JSON.stringify({ publication_id: task.identity.publication_id, origin, checks }) }, 'static_verification', { requeueFailed, ...((task.warm_until ?? 0) > Date.now() && !requeueFailed ? { warmParent: current.build_task_key! } : {}) });
    key = queued.key; current.verification_task_key = key;
    await store.updateDoc(jobPath, { git_publication: current });
  }
  return !!await completedBuild(org, key);
}

export async function prepareStaticProject(client: ProviderClient, root: string, expected: { project: string; owner: string; repo: string; repository: any; requireExisting?: boolean }) {
  let project = await client(root, { missing: true });
  if (!project && expected.requireExisting) throw new ConnectionError('The migrated Pages project is unavailable. Restore access to the existing project before publishing.', 409, 'managed_project_missing');
  if (!project) { await client(root.slice(0, root.lastIndexOf('/')), { method: 'POST', body: { name: expected.project, production_branch: 'main' } }); project = await client(root); }
  if (project.name !== expected.project || project.production_branch !== 'main') throw new ConnectionError('The static hosting project does not match this site.', 409);
  if (project.source) {
    if (project.source.type !== 'github' || String(project.source.config?.repo_id) !== String(expected.repository.id) || project.source.config?.owner !== expected.owner || project.source.config?.repo_name !== expected.repo)
      throw new ConnectionError('Cloudflare is connected to a different source repository.', 409);
    if (project.source.config.production_deployments_enabled !== false || project.source.config.preview_deployment_setting !== 'none') {
      await client(root, { method: 'PATCH', body: { source: { type: 'github', config: { production_deployments_enabled: false, preview_deployment_setting: 'none' } } } });
      project = await client(root);
      if (project.source?.config?.production_deployments_enabled !== false || project.source?.config?.preview_deployment_setting !== 'none') throw new ConnectionError('Disable automatic Pages builds before using the shared engine.', 409);
    }
  }
  return project;
}

export async function saveStaticChecks(org: string, files: Record<string, Buffer>, previousKey?: string, direct?: DirectReceipt | null) {
  return buildStorage(org, async storage => {
    const previous = previousKey ? JSON.parse((await storage.read(previousKey, 32 * 1024 * 1024)).toString('utf8')) as StaticCheck[] : [];
    const bytes = Buffer.from(JSON.stringify(direct ? staticManifestChecks(direct.files, Buffer.from(direct.controls._redirects ?? '', 'base64').toString('utf8'), previous) : staticChecks(files, previous)));
    const key = `builds/${org}/checks/${sha256(bytes)}.json`;
    await storage.put(key, bytes); return key;
  });
}

/** Durable, bounded checks let the normal publication queue wait for public distribution. */
export async function verifyStaticBatch(org: string, jobPath: string, checksKey: string, origin: string, bounded = false, allowPagesRetention = false) {
  const store = getStore();
  let pagesRetention = false;
  if (allowPagesRetention) {
    const job = await store.getDoc<{ git_publication?: { project?: string; deployment_id?: string; candidate_verified_id?: string; static_checks_key?: string;
      deployment_receipt?: { id: string; url: string; uses_functions: boolean; latest_stage?: { name: string; status: string } } } }>(jobPath);
    const pub = job?.git_publication, receipt = pub?.deployment_receipt;
    // Never infer this proof from a marker or from a successful upload. The
    // exact deployment must already have passed candidate verification, and
    // the candidate URL itself always keeps the strict absence checks.
    let publicHost = false;
    try {
      const candidate = new URL(receipt?.url ?? ''), target = new URL(origin);
      publicHost = !!pub?.project && candidate.protocol === 'https:' && candidate.hostname.endsWith(`.${pub.project}.pages.dev`) &&
        candidate.origin !== target.origin && target.protocol === 'https:';
    } catch { /* Missing candidate identity keeps strict verification. */ }
    pagesRetention = publicHost && !!pub?.deployment_id && pub.candidate_verified_id === pub.deployment_id &&
      !!pub.static_checks_key && receipt?.id === pub.deployment_id && receipt.uses_functions === false &&
      receipt.latest_stage?.name === 'deploy' && receipt.latest_stage.status === 'success';
  }
  const checkPath = `${jobPath}/build_verifications/${sha256(`${checksKey}\0${origin}\0public-v5\0${pagesRetention}`)}`;
  const state = await store.getDoc<{ cursor: number; complete: boolean; retained?: RetainedImmutable[]; retained_removed?: RetainedRemoval[]; checked_at?: string }>(checkPath);
  const scope = allowPagesRetention ? 'public' : 'candidate';
  if (state?.complete) {
    // Replaying a completed checkpoint must also replay its durable warnings:
    // the Worker may have stopped between saving progress and updating the job.
    if (state.retained?.length) await recordRetainedImmutable(jobPath, origin, state.retained);
    if (state.retained_removed?.length) await recordRetainedRemovals(jobPath, origin, state.retained_removed);
    await recordStaticVerification(jobPath, { origin, scope, checked: state.cursor, checked_at: state.checked_at ?? new Date().toISOString() });
    return true;
  }
  const savedChecks = await buildStorage(org, async storage => JSON.parse((await storage.read(checksKey, 32 * 1024 * 1024)).toString('utf8')) as StaticCheck[]);
  // Apply the policy at consumption too so in-flight publications with older
  // persisted probe lists can recover through the normal coordinator.
  let currentChecks = savedChecks;
  if (bounded && Array.isArray(savedChecks) && needsArtifactRetentionEvidence(savedChecks)) {
    const job = await store.getDoc<{ git_publication?: { static_checks_key?: string } }>(jobPath);
    const fullKey = job?.git_publication?.static_checks_key;
    if (fullKey && fullKey !== checksKey) {
      currentChecks = await buildStorage(org, async storage => JSON.parse((await storage.read(fullKey, 32 * 1024 * 1024)).toString('utf8')) as StaticCheck[]);
      if (!Array.isArray(currentChecks)) throw new ConnectionError('Static verification data is missing.', 409);
    }
  }
  const checks = Array.isArray(savedChecks) ? publicStaticChecks(savedChecks, currentChecks) as StaticCheck[] : savedChecks;
  if (!Array.isArray(checks) || !checks.length) throw new ConnectionError('Static verification data is missing.', 409);
  if (bounded && checks.length > PROBE_FILES) throw new ConnectionError('Coordinator probe count exceeds its limit.', 409);
  let downloaded = 0;
  // Selection keeps the expected bytes within PROBE_BYTES. Each probe stops at
  // its own file size, so this ceiling only stops a runaway transfer; retried
  // transport failures return their bytes before the next attempt.
  const observeBytes = bounded ? (bytes: number) => { downloaded += bytes; if (downloaded > 2 * PROBE_BYTES) throw new ProbeByteBudgetError(); } : undefined;
  let cursor = state?.cursor ?? 0;
  const retained: RetainedImmutable[] = cursor ? [...(state?.retained ?? [])] : [];
  const removed: RetainedRemoval[] = cursor ? [...(state?.retained_removed ?? [])] : [];
  const limit = Math.min(checks.length, cursor + 1024), deadline = Date.now() + 20000;
  // Image libraries produce thousands of static files. Drain healthy checks
  // within the same time budget instead of paying queue backoff every 64 files.
  do {
    const batch = checks.slice(cursor, Math.min(cursor + 8, limit));
    const observations: StaticObservation[] = [];
    const results = await Promise.all(batch.map(check => verifyStaticResponse(origin, check, { maxBytes: bounded ? PROBE_FILE_BYTES : undefined, observeBytes, observe: result => { observations.push(result); }, onRetained: item => { retained.push(item); },
      pagesRetention, onRetainedRemoval: item => { removed.push(item); } })));
    if (!results.every(Boolean)) {
      const failure = observations.sort((a, b) => a.route.localeCompare(b.route))[0];
      await store.setDoc(checkPath, { cursor: 0, complete: false, failure: failure ?? null });
      if (failure) await store.updateDoc(jobPath, {
        static_probe: { origin, ...failure, checked_at: new Date().toISOString() },
        verification_message: `${staticFailureMessage(failure)} Public verification will retry automatically.`,
      });
      return false;
    }
    cursor += batch.length;
    const complete = cursor >= checks.length;
    const checkedAt = complete ? new Date().toISOString() : undefined;
    await store.setDoc(checkPath, { cursor, complete, ...(checkedAt ? { checked_at: checkedAt } : {}), ...(retained.length ? { retained: retained.slice(0, 50) } : {}), ...(removed.length ? { retained_removed: removed.slice(0, 50) } : {}) });
    if (complete) {
      await recordStaticVerification(jobPath, { origin, scope, checked: cursor, checked_at: checkedAt! });
      if (bounded) console.info(JSON.stringify({ event: 'coordinator_static_probes', files: checks.length, downloaded_bytes: downloaded }));
      if (retained.length) await recordRetainedImmutable(jobPath, origin, retained);
      if (removed.length) await recordRetainedRemovals(jobPath, origin, removed);
      await store.updateDoc(jobPath, { verification_message: null, static_probe: null }); return true;
    }
  } while (cursor < limit && Date.now() < deadline);
  return false;
}

type StaticVerification = NonNullable<import('@typeroll/shared').DeployJob['static_verifications']>[number];

/** The job keeps one entry per address and scope: the last completed byte check there (publication receipt). */
async function recordStaticVerification(jobPath: string, entry: StaticVerification) {
  const store = getStore(), job = await store.getDoc<import('@typeroll/shared').DeployJob>(jobPath);
  const others = (job?.static_verifications ?? []).filter(item => item.origin !== entry.origin || item.scope !== entry.scope);
  await store.updateDoc(jobPath, { static_verifications: [...others, entry].slice(-8) });
}

/** A successful new publication does not claim immediate removal from Pages' regional caches. */
async function recordRetainedRemovals(jobPath: string, origin: string, removed: RetainedRemoval[]) {
  const store = getStore(), job = await store.getDoc<import('@typeroll/shared').DeployJob>(jobPath);
  const known = new Set((job?.pages_cache_retention ?? []).map(item => `${item.origin}${item.route}`));
  const checked_at = new Date().toISOString();
  const added = removed.filter(item => !known.has(`${origin}${item.route}`)).map(item => ({ origin, ...item, checked_at }));
  if (!added.length) return;
  const sample = added.slice(0, 3).map(item => item.route).join(', ');
  console.info(JSON.stringify({ event: 'publication_pages_cache_retention', origin, routes: added.slice(0, 10).map(item => item.route) }));
  await store.updateDoc(jobPath, {
    pages_cache_retention: [...(job?.pages_cache_retention ?? []), ...added].slice(0, 50),
    warnings: [...(job?.warnings ?? []), `Cloudflare still showed old content at removed addresses on ${origin} (${sample}${added.length > 3 ? ', …' : ''}). The files are gone from the new version, but immediate public removal is not confirmed. Old files can stay in Cloudflare's cache for up to one week. Publishing again will not clear that cache.`],
  });
}

/** Removed content-addressed files an edge cache still serves: verified, reported, never purged zone-wide. */
async function recordRetainedImmutable(jobPath: string, origin: string, retained: RetainedImmutable[]) {
  const store = getStore(), job = await store.getDoc<{ warnings?: string[]; retained_immutable?: Array<RetainedImmutable & { origin: string }> }>(jobPath);
  const known = new Set((job?.retained_immutable ?? []).map(item => `${item.origin}${item.route}`));
  const added = retained.filter(item => !known.has(`${origin}${item.route}`)).map(item => ({ origin, ...item }));
  if (!added.length) return;
  console.info(JSON.stringify({ event: 'publication_retained_immutable', origin, routes: added.slice(0, 10).map(item => item.route), cf_rays: added.slice(0, 10).map(item => item.cf_ray) }));
  const sample = added.slice(0, 3).map(item => item.route).join(', ');
  await store.updateDoc(jobPath, {
    retained_immutable: [...(job?.retained_immutable ?? []), ...added].slice(0, 50),
    warnings: [...(job?.warnings ?? []), `${added.length} removed file${added.length === 1 ? '' : 's'} at ${origin} (${sample}${added.length > 3 ? ', …' : ''}) ${added.length === 1 ? 'is' : 'are'} still served from Cloudflare's edge cache. The deployment no longer contains ${added.length === 1 ? 'it' : 'them'} and the cached bytes match the content hash in the file name, so no page shows changed content. Cloudflare keeps such immutable files until they expire; Typeroll does not purge other sites to remove them.`],
  });
}

/** One sentence naming the actual cause of a failed static probe. */
export function staticFailureMessage(failure: StaticObservation): string {
  const attempts = failure.attempts && failure.attempts > 1 ? ` after ${failure.attempts} attempts` : '';
  switch (failure.reason) {
    case 'status_mismatch': return `The hosting service still returns HTTP ${failure.actual_status} at ${failure.route}; this deployment requires HTTP ${failure.expected_status}.`;
    case 'content_mismatch': return `The hosting service returns different content at ${failure.route}.`;
    case 'timeout': return `The hosting service did not finish sending ${failure.route} within 10 seconds${attempts}.`;
    case 'connection_failed': return `The connection to the hosting service failed while reading ${failure.route}${attempts}${failure.error_code ? ` (${failure.error_code})` : ''}.`;
    case 'probe_byte_budget': return `Verification stopped at ${failure.route} because the probes downloaded more than their byte limit.`;
    case 'redirect_offsite': return `${failure.route} redirects to another host, so its content cannot be verified.`;
    case 'redirect_without_location': return `${failure.route} returns a redirect without a destination.`;
    case 'redirect_limit': return `${failure.route} redirects more than three times.`;
    default: return `The hosting service could not be verified at ${failure.route}.`;
  }
}
