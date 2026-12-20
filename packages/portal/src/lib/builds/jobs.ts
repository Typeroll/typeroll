import { logSkipped } from '../runtime/error-log';
import { dependencyCacheKey } from './dependency-cache-key.mjs';
import { mediaPreparationScope, type MediaPreparationScope } from '../../../../../scripts/fixtures/static-publication/media-preparation.mjs';
import { DIRECT_RECEIPT, validateDirectReceipt } from './direct-upload.mjs';
import { randomUUID } from 'node:crypto';
import { paths, type DeployJob } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';
import { validationIssuesFromReport } from '../publishing/validation-issues';
import { buildFailureMessage } from './failure-message';
import { cloudflareClient } from '../publishing/cloudflare-oauth';
import { dispatchCloudflareBuild } from './cloudflare';
import { dispatchGithubBuild, githubBuildClient, readGithubDispatch, recordGithubRunnerMissing, GITHUB_RUNNER_MISSING_CODES } from './github';
import { BUILD_PROTOCOL, BUILD_RUNTIME, CLAIM_WAIT_MS, legacySource, sha256, type BuildIdentity } from './contract.mjs';
import { assertEngineReadsSource, encodeBuildSource } from './source-size';
import { inspectArtifact } from './artifact-stream';
import { OrganizationBuildQueue, buildTasksPath, buildAttemptLimit, buildDeadline, queuedBuildExpired, expireQueuedBuild, type BuildTask } from './queue';
import { readEngineConfiguration, buildInputPath, buildRunnerPrewarmPath, selectionPath, type BuildInput, type BuildRunnerPrewarm, type BuildSelection, type EngineConfiguration } from './state';
import { buildStorage } from './storage';
import { freezeBuildMedia, mediaEntryCount, PAGED_MEDIA_ENTRIES, storeBuildMedia, storeFrozenBuildMedia } from './media-source';
import { measurePublicationSource, publicationSourceTree, publicationTemplateFiles, writePublicationSourceParts } from '../publishing/source-tree';
import { stableJson } from '../../../../../scripts/fixtures/static-publication/content.mjs';
import { preparedEntryKeyFormat } from './media-key-format';
import { describeBuildQueue, readQueueEntries, recordProviderStatus } from './queue-state';
import { readyAgentFor } from './agents';
import { releaseReplacedUploadArtifact } from './upload-artifact';

/** A frozen publication whose build source enqueueBuild makes itself: one encoded file, or parts for an engine that reads them. */
export interface FrozenPublicationSource { frozen_publication: any }
export const frozenPublicationSource = (publication: any): FrozenPublicationSource => ({ frozen_publication: publication });
const isFrozenPublication = (source: Record<string, string> | FrozenPublicationSource): source is FrozenPublicationSource =>
  Object.hasOwn(source, 'frozen_publication') && typeof (source as FrozenPublicationSource).frozen_publication === 'object';
/** A part stored within this many days is reused as is; older ones are written again before build storage expires them (seven days). */
const SOURCE_PART_REUSE_MS = 2 * 24 * 60 * 60_000;
/** Sorted keys, as the publication.json of a single-file source holds the value. */
const sortedValue = (value: unknown) => value === undefined ? undefined : JSON.parse(stableJson(value));

/**
 * Freeze a build source and queue its step. A frozen publication (frozenPublicationSource)
 * is measured first, one file at a time: within the limits every engine reads it is the
 * single encoded file as before, byte for byte. Over them, an engine that reads parts
 * (`source_parts`) gets a parts source written part by part, with its media split out of
 * publication.json when the frozen renderer reads that; any other engine is refused with
 * `build_engine_update_required` before the source is built.
 */
export async function enqueueBuild(config: EngineConfiguration, identity: Omit<BuildIdentity, 'source_sha256' | 'protocol' | 'node_version'>, source: Record<string, string> | FrozenPublicationSource, kind: BuildInput['kind'] = 'publication', options: { requeueFailed?: boolean; directUpload?: boolean; warmParent?: string } = {}) {
  let prepared: PreparedSource;
  if (isFrozenPublication(source)) {
    const measured = await measurePublicationSource(source.frozen_publication);
    if (!legacySource(measured.bytes, measured.files)) {
      if (config.source_parts === true) prepared = await preparePartsSource(config, identity, source.frozen_publication, kind);
      else {
        assertEngineReadsSource(config, measured.bytes, measured.files, (await getStore().getDoc<BuildSelection>(selectionPath(identity.org_id)))?.auto_update === true);
        prepared = await prepareSingleSource(config, identity, await publicationSourceTree(source.frozen_publication), kind);
      }
    } else prepared = await prepareSingleSource(config, identity, await publicationSourceTree(source.frozen_publication), kind);
  } else prepared = await prepareSingleSource(config, identity, source, kind);
  const { frozen, input, mediaTotal, reuse } = prepared;
  const queued = await new OrganizationBuildQueue().enqueue(frozen, config.revision, mediaTotal, kind === 'static_verification' || kind === 'media_preparation' ? kind : undefined, reuse);
  await getStore().createDocIfMissing(buildInputPath(identity.org_id, queued.key), { ...input,
    ...(options.directUpload === false ? { direct_upload: false } : {}),
    ...(kind === 'static_verification' && options.warmParent ? { warm_parent: options.warmParent } : {}) } satisfies BuildInput);
  if (options.requeueFailed && ['failed', 'cancelled'].includes(queued.task.status)) {
    // The same frozen build, retried once on an updated engine: a fresh dispatch, not the failed one's.
    await getStore().updateDoc(buildInputPath(identity.org_id, queued.key), { dispatch_id: null, dispatch_uncertain: false, dispatch_attempt: 0, dispatch_lease_until: 0, dispatch_nonce: null, provider_status: null, provider_status_at: null, storage_account_id: config.account_id });
    queued.task = (await new OrganizationBuildQueue().requeue(identity.org_id, queued.key, config.revision, { keepPreparedMedia: kind === 'publication' }))!;
  }
  // A newer publication of this Site version replaces the built site an older one kept for an upload retry.
  if (kind === 'publication') await releaseReplacedUploadArtifact(frozen, queued.key);
  try { await dispatchPendingBuild(identity.org_id, queued.key, config); }
  catch (error) { await new OrganizationBuildQueue().cancel(identity.org_id, queued.key); throw error; }
  return queued;
}

interface PreparedSource { frozen: BuildIdentity; input: BuildInput; mediaTotal: number; reuse: number }
/** What a step reads of its publication besides the source: the parsed publication.json of a single file, or the frozen value of a parts source. */
interface SourcePublication { settings: unknown; contentTypes: unknown; media_preparation_scope?: any; media_manifest?: any; retained_media_manifests?: any[] }

function renderedPublicationCheck(files: Record<string, string>, kind: BuildInput['kind']) {
  if (kind === 'publication' && !files['packages/site-template/src/lib/publication-validation.mjs'])
    throw new ConnectionError('This frozen renderer predates publication checks. Publish the site with the current Core release before preparing a domain change.', 409, 'publication_renderer_update_required');
}

/** The fields of a step's input that come from its source, the same for both source forms. */
async function sourceInput(config: EngineConfiguration, identity: Omit<BuildIdentity, 'source_sha256' | 'protocol' | 'node_version'>, kind: BuildInput['kind'],
  files: Record<string, string>, publication: SourcePublication | null, manifestFiles: () => Record<string, string>, mediaHash: string | null, verificationChecks: () => number) {
  // Domain-only publications can retain an older immutable renderer. Do not
  // send batch commands to a source template that predates that protocol.
  const validation = kind === 'publication' ? {
    validation_source_sha256: sha256(JSON.stringify(manifestFiles())),
    validation_configuration_sha256: sha256(JSON.stringify({ settings: publication!.settings, contentTypes: publication!.contentTypes })),
  } : {};
  const supportsMediaBatches = files['scripts/media.mjs']?.includes('export async function prepareMediaBatch(');
  const mediaTotal = kind === 'static_verification' ? verificationChecks() : supportsMediaBatches ? (publication?.media_manifest?.entries?.length ?? 0) + (publication?.retained_media_manifests ?? []).reduce((sum: number, manifest: any) => sum + manifest.entries.length, 0) : 0;
  const preparedScope = publication && mediaTotal && ['publication', 'media_preparation'].includes(kind) ? mediaPreparationScope(publication) : null;
  const scope = kind === 'publication' ? preparedScope : null;
  const frozenProof = scope && publication!.media_preparation_scope?.reused === true && publication!.media_preparation_scope.scope === scope.scope && publication!.media_preparation_scope.recipe === scope.recipe;
  const proven = scope && scope.total === mediaTotal && (frozenProof || await mediaPreparationProven(identity.org_id, identity.site_id, scope)) ? mediaTotal : 0;
  const reuse = proven && await mediaReuseHeld(identity.org_id, identity.site_id) ? 0 : proven;
  const dependencyScope = kind === 'publication' ? dependencyCacheKey(files, BUILD_RUNTIME) : null;
  const installScope = kind === 'publication' ? dependencyCacheKey(files, BUILD_RUNTIME, { format: 3 }) : null;
  const mediaKeyFormat = preparedEntryKeyFormat(files['scripts/media.mjs']);
  const input = { ...validation, ...(dependencyScope ? { dependency_cache_scope: dependencyScope } : {}), ...(installScope ? { dependency_cache_install_scope: installScope } : {}), kind, storage_account_id: config.account_id, provider: config.provider ?? 'cloudflare',
    ...(preparedScope && preparedScope.total === mediaTotal ? { media_scope: preparedScope } : {}),
    ...(mediaHash ? { media_source_sha256: mediaHash, media_batched: files['scripts/media.mjs']?.includes('materialize = false') === true,
      ...(mediaKeyFormat === null ? {} : { media_key_format: mediaKeyFormat }) } : {}) };
  return { input, mediaTotal, reuse };
}

/** One encoded source file (encodeSource), as every engine reads it. */
async function prepareSingleSource(config: EngineConfiguration, identity: Omit<BuildIdentity, 'source_sha256' | 'protocol' | 'node_version'>, files: Record<string, string>, kind: BuildInput['kind']): Promise<PreparedSource> {
  renderedPublicationCheck(files, kind);
  const source = encodeBuildSource(files), sourceFiles = Object.keys(files).length;
  // A source over the limits every engine reads goes only to an engine that reads it (Core 0.3.134 and later).
  if (!legacySource(source.length, sourceFiles))
    assertEngineReadsSource(config, source.length, sourceFiles, (await getStore().getDoc<BuildSelection>(selectionPath(identity.org_id)))?.auto_update === true);
  const frozen: BuildIdentity = { ...identity, source_sha256: sha256(source), protocol: BUILD_PROTOCOL, node_version: BUILD_RUNTIME };
  const sourceKey = `builds/${identity.org_id}/sources/${frozen.source_sha256}.json`;
  const parsed = ['publication', 'media_preparation'].includes(kind) ? JSON.parse(files['publication.json']) : null;
  const publication = parsed && { ...parsed, contentTypes: parsed.contentTypes ?? (kind === 'publication' ? parsed.content_files.contentTypes.map((name: string) => JSON.parse(files[name])) : undefined) };
  // A large media index is frozen in pages, so each media batch reads only its slice; a smaller one keeps the single
  // file that Core 0.3.133 and earlier read, so a rollback can still finish a queued build.
  const paged = publication ? mediaEntryCount(publication) > PAGED_MEDIA_ENTRIES : false;
  const mediaSource = publication && !paged ? freezeBuildMedia(publication, frozen.source_sha256) : null;
  let mediaHash = mediaSource ? sha256(mediaSource) : null;
  await buildStorage(identity.org_id, async storage => {
    if (storage.account !== config.account_id) throw new ConnectionError('Build storage changed. Set up the shared engine again.', 409);
    await storage.put(sourceKey, source);
    if (mediaSource) await storage.put(`builds/${identity.org_id}/sources/${mediaHash}.media.json`, mediaSource);
    if (paged) mediaHash = await storeBuildMedia(storage, identity, publication, frozen.source_sha256);
  });
  const { input, mediaTotal, reuse } = await sourceInput(config, identity, kind, files, publication, () => JSON.parse(files['publication-manifest.json']).files, mediaHash,
    () => JSON.parse(files['verification.json']).checks.length);
  return { frozen, mediaTotal, reuse, input: { ...input, source_key: sourceKey, source_bytes: source.length, source_files: sourceFiles } };
}

/**
 * A parts source (contract.mjs, `source_parts`): written part by part from the frozen
 * value, so neither the source nor its publication.json is held whole. Everything a
 * step reads besides the source is worked out from the frozen value with the values
 * and key order its single-file publication.json would hold, so the step's input
 * (validation, media scope and index, dependency scopes) is what the single file gives.
 */
async function preparePartsSource(config: EngineConfiguration, identity: Omit<BuildIdentity, 'source_sha256' | 'protocol' | 'node_version'>, frozenPublication: any, kind: BuildInput['kind']): Promise<PreparedSource> {
  const files = await publicationTemplateFiles(frozenPublication);
  renderedPublicationCheck(files, kind);
  const org = identity.org_id;
  const written = await buildStorage(org, async storage => {
    if (storage.account !== config.account_id) throw new ConnectionError('Build storage changed. Set up the shared engine again.', 409);
    const result = await writePublicationSourceParts(frozenPublication, (digest, bytes) => storage.refresh(`builds/${org}/sources/parts/${digest}.json`, bytes, SOURCE_PART_REUSE_MS));
    await storage.refresh(`builds/${org}/sources/${result.sha256}.parts.json`, result.index, SOURCE_PART_REUSE_MS);
    const mediaHash = ['publication', 'media_preparation'].includes(kind) ? await storeFrozenBuildMedia(storage, identity, frozenPublication, result.sha256) : null;
    return { ...result, mediaHash };
  });
  console.log(JSON.stringify({ event: 'build_source_parts', org_id: org, kind, source_sha256: written.sha256, files: written.files, bytes: written.bytes, parts: written.parts, written: written.written, reused: written.reused, split_media: written.split }));
  const frozen: BuildIdentity = { ...identity, source_sha256: written.sha256, protocol: BUILD_PROTOCOL, node_version: BUILD_RUNTIME };
  const publication: SourcePublication | null = ['publication', 'media_preparation'].includes(kind) ? { settings: sortedValue(frozenPublication.settings), contentTypes: sortedValue(frozenPublication.contentTypes),
    media_preparation_scope: frozenPublication.media_preparation_scope, media_manifest: frozenPublication.media_manifest, retained_media_manifests: frozenPublication.retained_media_manifests } : null;
  const { input, mediaTotal, reuse } = await sourceInput(config, identity, kind, files, publication,
    () => Object.fromEntries([...written.digests].filter(([name]) => name !== 'publication-manifest.json').sort(([a], [b]) => a < b ? -1 : 1)), written.mediaHash, () => 0);
  return { frozen, mediaTotal, reuse, input: { ...input, source_key: `builds/${org}/sources/${written.sha256}.parts.json`, source_bytes: written.bytes, source_files: written.files, source_format: 'parts' } };
}

/**
 * A publication may skip media preparation when a verified earlier
 * publication proves it (media_preparation_scope.reused). That proof cannot
 * see a prepared file removed since then: materialization then fails
 * ("Prepared media is unavailable"), and every redeploy would reuse the same
 * proof and fail the same way. So a Site whose reusing build failed in the
 * media stage is held to full preparation until a publication that prepared
 * everything completes. The hold lives in Core, so it also works with engines
 * and frozen renderers that predate it. Tasks are ordered by when they were
 * queued, so a late-read old failure cannot undo a newer full preparation.
 */
export const mediaReuseHoldPath = (org: string, site: string) => `organizations/${org}/media_preparation_holds/${site}`;
export interface MediaReuseHold { held: boolean; failed_task: string | null; failed_queued_at: number; cleared_queued_at: number }

/** Unreadable state never grants reuse: a full preparation is always correct, only slower. */
async function mediaReuseHeld(org: string, site: string) {
  try { return (await getStore().getDoc<MediaReuseHold>(mediaReuseHoldPath(org, site)))?.held === true; }
  catch (error) { logSkipped('jobs/mediaReuseHeld/getDoc', error); return true; }
}

/**
 * The frozen proof above needs an earlier publication that was verified. A
 * build whose media stage finished proves the same thing for its exact media
 * scope even when a later stage failed, and its prepared files are kept. So a
 * retry of an unchanged publication, or a new one with the same media, skips
 * preparation instead of preparing every image again. Only the newest proof
 * per Site is kept; a reusing build that finds prepared media missing removes
 * it, and the hold above applies to both proofs.
 */
export const mediaPreparationProofPath = (org: string, site: string) => `organizations/${org}/media_preparation_proofs/${site}`;
export interface MediaPreparationProof extends MediaPreparationScope { task: string; queued_at: number }

/** Unreadable state never grants reuse. */
async function mediaPreparationProven(org: string, site: string, scope: MediaPreparationScope) {
  try {
    const proof = await getStore().getDoc<MediaPreparationProof>(mediaPreparationProofPath(org, site));
    return proof?.scope === scope.scope && proof.recipe === scope.recipe && proof.total === scope.total;
  } catch (error) { logSkipped('jobs/mediaPreparationProven/getDoc', error); return false; }
}

async function recordMediaPreparationProof(org: string, key: string, task: BuildTask) {
  const prepared = (task.media_total ?? 0) > 0 && task.media_cursor === task.media_total &&
    (task.status === 'completed' || (task.status === 'failed' && !/^media_/.test(task.error_code ?? '')));
  if (!prepared || !task.identity?.site_id) return;
  const store = getStore(), input = await store.getDoc<BuildInput>(buildInputPath(org, key));
  // Static verification counts its checks in media_total; only these kinds prepare media.
  if (!input?.media_scope || !['publication', 'media_preparation'].includes(input.kind) || input.media_scope.total !== task.media_total) return;
  const path = mediaPreparationProofPath(org, task.identity.site_id), queuedAt = task.created_at ?? 0;
  const proof = await store.getDoc<MediaPreparationProof>(path);
  if (proof && proof.queued_at > queuedAt) return;
  const { scope, recipe, total } = input.media_scope;
  await store.setDoc(path, { scope, recipe, total, task: key, queued_at: queuedAt } satisfies MediaPreparationProof);
}

async function recordMediaReuseOutcome(org: string, key: string, task: BuildTask) {
  const failedReuse = task.status === 'failed' && (task.media_reused ?? 0) > 0 && /^media_/.test(task.error_code ?? '');
  const fullPreparation = task.status === 'completed' && (task.media_reused ?? 0) === 0 && (task.media_total ?? 0) > 0;
  if (!failedReuse) await recordMediaPreparationProof(org, key, task);
  if ((!failedReuse && !fullPreparation) || !task.identity?.site_id) return;
  const store = getStore(), path = mediaReuseHoldPath(org, task.identity.site_id), queuedAt = task.created_at ?? 0;
  const hold = await store.getDoc<MediaReuseHold>(path);
  if (failedReuse) {
    // A proof from before this failure may name the files that are missing now.
    const proofPath = mediaPreparationProofPath(org, task.identity.site_id), proof = await store.getDoc<MediaPreparationProof>(proofPath);
    if (proof && proof.queued_at <= queuedAt) await store.deleteDoc(proofPath);
    if (hold && (hold.cleared_queued_at > queuedAt || (hold.held && hold.failed_queued_at >= queuedAt))) return;
    await store.setDoc(path, { held: true, failed_task: key, failed_queued_at: queuedAt, cleared_queued_at: hold?.cleared_queued_at ?? 0 } satisfies MediaReuseHold);
    return;
  }
  if (!hold?.held || queuedAt < hold.failed_queued_at) return;
  // Static verification counts its checks in media_total; only a publication prepares media.
  if ((await store.getDoc<BuildInput>(buildInputPath(org, key)))?.kind !== 'publication') return;
  await store.setDoc(path, { ...hold, held: false, cleared_queued_at: queuedAt } satisfies MediaReuseHold);
}

/** Whether a runner claimed another step of this organization since `since` (it served that step instead). */
export async function runnerServedAnotherStep(org: string, key: string, since: number) {
  if (!Number.isFinite(since) || since <= 0) return false;
  const claimed = await getStore().listDocs<BuildTask>(buildTasksPath(org), { filters: [{ field: 'claimed_at', op: '>=', value: since }], limit: 10 });
  // A local build agent's claim says nothing about the provider runner this dispatch started.
  return claimed.some(task => task.id !== key && task.runner?.type !== 'agent');
}

/** Explicit dispatch is serialized separately from claims; retries never change the frozen source. */
export async function dispatchPendingBuild(org: string, key: string, config: EngineConfiguration) {
  const store = getStore(), inputPath = buildInputPath(org, key);
  const task = await store.getDoc<BuildTask>(`${buildTasksPath(org)}/${key}`);
  const input = await store.getDoc<BuildInput>(inputPath);
  if (!task || !input || !['queued', 'running'].includes(task.status) || task.lease_until > Date.now()) return;
  if (input.kind === 'static_verification' && input.warm_parent) {
    const parent = await store.getDoc<BuildTask>(`${buildTasksPath(org)}/${input.warm_parent}`);
    // A live runner renews this short reservation. If it disappears, the normal
    // durable queue starts a cold verification without changing the candidate.
    if (parent?.status === 'completed' && parent.engine_revision === config.revision && parent.warm_token_hash &&
        (parent.warm_until ?? 0) > Date.now() && (parent.warm_deadline ?? 0) > Date.now()) return;
  }
  if (queuedBuildExpired(task)) {
    await expireQueuedBuild(store, org, key);
    throw new ConnectionError('The verification runner did not start before the queue deadline. Retry verification without rebuilding.', 409, 'build_queue_timeout');
  }
  if (buildDeadline(task) <= Date.now() || task.attempt >= buildAttemptLimit(task)) throw new ConnectionError('The shared build timed out. Retry the publication.', 409, 'shared_build_timeout');
  if (await holdForBuildAgent(org, key, task, input)) return;
  if (config.provider === 'github') return dispatchPendingGithubBuild(org, key, config, task, input);
  const client = await cloudflareClient(org);
  if (input.dispatch_uncertain) {
    // A timeout can occur after Cloudflare accepted the request. Recover its identity
    // before any retry; an empty history is not permission to submit another build.
    const history = await client(`/accounts/${config.account_id}/builds/workers/${config.worker_tag}/builds`);
    const started = input.dispatch_started_at ?? 0;
    const recovered = history.find((build: any) => build.build_trigger_metadata?.commit_hash === config.runner_commit &&
      build.build_trigger_metadata?.branch === 'main' && Date.parse(build.created_on) >= started - 5000);
    if (recovered?.build_uuid) await store.compareAndUpdateDoc<BuildInput>(inputPath,
      value => value.dispatch_uncertain === true && value.dispatch_started_at === started,
      { dispatch_id: recovered.build_uuid, dispatch_uncertain: false });
    return;
  }
  if (input.dispatch_id) {
    const providerBuild = await client(`/accounts/${config.account_id}/builds/builds/${input.dispatch_id}`);
    await recordProviderStatus(org, key, input, providerBuild?.status);
    // Queued, initializing or running: the provider has the build and starts a
    // runner when the account has build capacity. Waiting is not a failure.
    if (providerBuild.status !== 'stopped') return;
    // A runner can claim another queued job in the same organization. A stopped dispatch
    // is not proof this task ran; only its attempt lease establishes ownership.
  }
  // Only the next eligible step needs a shared runner. Starting runners for
  // later steps while the account is busy can make Cloudflare stop those
  // starts and exhaust their retry limit before they have had a turn.
  const now = Date.now();
  const waiting = describeBuildQueue({ id: key, task, input },
    (await readQueueEntries(org)).filter(entry => !queuedBuildExpired(entry.task, now) && !heldForAgent(entry.input, now)), now);
  if (waiting && (waiting.ahead > 0 || waiting.running_kinds.length > 0)) return;
  // The first dispatch can use a runner started ahead of this step. It is the
  // dispatch from then on: provider status, stopped-and-redispatch and the
  // served-another-step rule apply to it unchanged, and it counts no attempt.
  if (!input.dispatch_id && !input.dispatch_attempt && await adoptPrewarmedRunner(org, key, config, now)) return;
  // Shared runners take the organization's next step, which need not be the step
  // they were started for. A dispatch whose runner claimed another step was used,
  // not lost, so only a dispatch after which no step was claimed counts toward the
  // start limit: a busy queue never fails a step that is simply waiting its turn.
  const served = !!input.dispatch_id && await runnerServedAnotherStep(org, key, input.dispatch_started_at ?? 0);
  const attempts = (input.dispatch_attempt ?? 0) + (served ? 0 : 1);
  // A verification dispatch that the provider definitively stopped is safe to
  // retry. Capacity/start failures must not turn already-served output into a
  // failed publication after just three starts. The queue deadline still bounds
  // recovery; ambiguous and running provider attempts above are never repeated.
  if (!served && (input.dispatch_attempt ?? 0) >= buildAttemptLimit(task)) {
    if (input.kind !== 'static_verification') throw new ConnectionError('Cloudflare could not start the shared runner. Open Publishing → Builds and check the build project.', 502, 'shared_runner_start_failed');
    if (!input.dispatch_id || now < verificationRedispatchAt(input)) return;
  }
  const won = await store.compareAndUpdateDoc<BuildInput>(inputPath, current =>
    (current.dispatch_lease_until ?? 0) <= now && current.dispatch_id === input.dispatch_id && !current.dispatch_uncertain,
    { dispatch_uncertain: true, dispatch_started_at: now, dispatch_lease_until: now + 120000, dispatch_attempt: attempts, provider_status: null, provider_status_at: null });
  if (!won) return;
  // Keep the lease after an uncertain provider response. Do not immediately submit a duplicate.
  try {
    const id = await dispatchCloudflareBuild(client, { account_id: config.account_id, trigger_uuid: config.trigger_uuid, runner_commit: config.runner_commit });
    await store.updateDoc(inputPath, { dispatch_id: id, dispatch_uncertain: false, dispatch_lease_until: now + 120000 });
  } catch (error) { logSkipped('jobs/dispatchPendingBuild/dispatchCloudflareBuild', error); /* Preserve uncertainty until provider history or a claimed task establishes the outcome. */ }
}

const heldForAgent = (input: BuildInput | null, now: number) => (input?.agent_hold_until ?? 0) > now;

/**
 * Keep a queued step for a local build agent instead of dispatching the cloud
 * engine: while its Site is enabled for local builds, an agent that may build
 * it is online with a free slot, no cloud dispatch is outstanding, and less
 * than `fallback_ms` passed since the step was queued. The hold is recorded
 * on the step's input (agent_hold_until), which keeps engine runners from
 * claiming it and lets the publication recheck exactly when it ends; the
 * existing continuation then dispatches the cloud engine. Returns false, and
 * releases an earlier hold, when the cloud engine should be dispatched now.
 * An agent's claim never changes dispatch_attempt.
 */
async function holdForBuildAgent(org: string, key: string, task: BuildTask, input: BuildInput, now = Date.now()): Promise<boolean> {
  const queuedAt = task.queued_at ?? task.created_at;
  const outstanding = !!input.dispatch_id || !!input.dispatch_uncertain;
  const settings = task.status === 'queued' && !task.cloud_only && !outstanding && Number.isFinite(queuedAt) ? await readyAgentFor(org, task.identity.site_id, input.kind, now) : null;
  const until = settings ? queuedAt + settings.fallback_ms : 0;
  const store = getStore(), path = buildInputPath(org, key);
  if (settings && now < until) {
    if (input.agent_hold_until !== until) await store.compareAndUpdateDoc<BuildInput>(path, current => !current.dispatch_id && !current.dispatch_uncertain, { agent_hold_until: until });
    return true;
  }
  if ((input.agent_hold_until ?? 0) > now) { await store.updateDoc(path, { agent_hold_until: 0 }); input.agent_hold_until = 0; }
  return false;
}

/**
 * A runner started ahead of a step is adopted only this long after it was
 * started. It started no earlier than that, so it still asks for work for at
 * least the remaining margin of its CLAIM_WAIT_MS, enough to claim the step.
 */
export const PREWARM_ADOPT_MS = CLAIM_WAIT_MS - 15_000;
/** An unconsumed prewarm, including one whose start is uncertain, blocks another for this long. */
export const PREWARM_RETAIN_MS = 2 * CLAIM_WAIT_MS;
const BUILD_UUID = /^[a-f0-9-]{36}$/;
const supportsPrewarm = (config: EngineConfiguration | null | undefined): config is EngineConfiguration =>
  !!config && (config.provider ?? 'cloudflare') === 'cloudflare' && config.status === 'ready' && config.claim_wait === true;

/**
 * Start the organization's Cloudflare runner before its publication is queued,
 * so the provider's queueing, container start and clone overlap the
 * coordinator's preparation. The runner asks for work while the coordinator
 * says a step is coming (buildRunnerAwaitingStep) and the step's first dispatch
 * adopts it (dispatchPendingBuild) instead of starting another.
 *
 * Only for a ready Cloudflare engine whose runner waits (claim_wait), and only
 * when the organization has no queued or running step and no unconsumed
 * prewarm. Best effort: never throws, and the publication dispatches normally
 * when this did not start a runner. The runner authenticates as this
 * organization and claims only its steps; it receives no source until it
 * claims a frozen step.
 */
export async function prewarmBuildRunner(org: string, config?: EngineConfiguration | null, siteId?: string): Promise<{ started: boolean; reason?: string; build_uuid?: string }> {
  try {
    const engine = config === undefined ? await readEngineConfiguration(org) : config;
    if (!supportsPrewarm(engine)) return { started: false, reason: 'engine_unsupported' };
    // A started runner would claim the step before a local agent could.
    if (siteId && await readyAgentFor(org, siteId, 'publication')) return { started: false, reason: 'build_agent_ready' };
    const store = getStore(), path = buildRunnerPrewarmPath(org);
    const active = await store.listDocs<BuildTask>(buildTasksPath(org), { filters: [{ field: 'status', op: 'in', value: ['queued', 'running'] }], limit: 1 });
    if (active.length) return { started: false, reason: 'runner_busy' };
    const previous = await store.getDoc<BuildRunnerPrewarm>(path), now = Date.now();
    if (previous && previous.status !== 'consumed' && Math.abs(now - previous.started_at) < PREWARM_RETAIN_MS) return { started: false, reason: 'prewarm_pending' };
    const client = await cloudflareClient(org);
    const intent: BuildRunnerPrewarm = { engine_revision: engine.revision, nonce: randomUUID(), started_at: now, status: 'dispatching', build_uuid: null };
    // The intent is durable before the provider call: a lost response leaves it
    // `dispatching`, which blocks another start until PREWARM_RETAIN_MS passes.
    if (!(previous ? await store.compareAndReplaceDoc(path, previous, intent) : await store.createDocIfMissing(path, intent))) return { started: false, reason: 'prewarm_pending' };
    let id: string;
    try { id = await dispatchCloudflareBuild(client, { account_id: engine.account_id, trigger_uuid: engine.trigger_uuid, runner_commit: engine.runner_commit }); }
    catch (error) { logSkipped('jobs/prewarmBuildRunner/dispatchCloudflareBuild', error); return { started: false, reason: 'dispatch_uncertain' }; }
    await store.compareAndUpdateDoc<BuildRunnerPrewarm>(path, current => current.nonce === intent.nonce && current.status === 'dispatching', { status: 'dispatched', build_uuid: id });
    return { started: true, build_uuid: id };
  } catch (error) { logSkipped('jobs/prewarmBuildRunner/readEngineConfiguration', error); return { started: false, reason: 'prewarm_failed' }; }
}

/** Consume the organization's fresh prewarm exactly once and make it this step's dispatch, without counting an attempt. */
async function adoptPrewarmedRunner(org: string, key: string, config: EngineConfiguration, now: number) {
  if (!supportsPrewarm(config)) return false;
  const store = getStore(), path = buildRunnerPrewarmPath(org);
  const prewarm = await store.getDoc<BuildRunnerPrewarm>(path);
  if (!prewarm || prewarm.status !== 'dispatched' || !BUILD_UUID.test(prewarm.build_uuid ?? '') || prewarm.engine_revision !== config.revision ||
      prewarm.started_at > now || now - prewarm.started_at >= PREWARM_ADOPT_MS) return false;
  if (!await store.compareAndUpdateDoc<BuildRunnerPrewarm>(path, current => current.status === 'dispatched' && current.nonce === prewarm.nonce && current.build_uuid === prewarm.build_uuid,
    { status: 'consumed', consumed_by: key, consumed_at: now })) return false;
  // Lost to a concurrent dispatch of this step: that dispatch stands, and the
  // consumed runner still serves the organization's queue or exits idle.
  await store.compareAndUpdateDoc<BuildInput>(buildInputPath(org, key), current =>
    (current.dispatch_lease_until ?? 0) <= now && !current.dispatch_id && !current.dispatch_uncertain && !current.dispatch_attempt,
    { dispatch_id: prewarm.build_uuid!, dispatch_uncertain: false, dispatch_started_at: prewarm.started_at, dispatch_lease_until: now + 120000,
      dispatch_attempt: 0, dispatch_prewarmed_at: prewarm.started_at, provider_status: null, provider_status_at: null });
  return true;
}

/**
 * Whether a runner that found nothing to claim should ask again: a prewarm of
 * this engine revision is still within the runner's wait window and has not
 * been adopted by a queued step (after adoption the step itself is claimable).
 */
export async function buildRunnerAwaitingStep(org: string, engineRevision: string, now = Date.now()) {
  const prewarm = await getStore().getDoc<BuildRunnerPrewarm>(buildRunnerPrewarmPath(org));
  return !!prewarm && ['dispatching', 'dispatched'].includes(prewarm.status) && prewarm.engine_revision === engineRevision &&
    prewarm.started_at <= now && now - prewarm.started_at < CLAIM_WAIT_MS;
}

function verificationRedispatchAt(input: BuildInput) {
  return (input.dispatch_started_at ?? 0) + Math.min(15 * 60_000, 60_000 * 2 ** Math.min(4, Math.max(0, (input.dispatch_attempt ?? 0) - 2)));
}

export async function completedBuild(org: string, key: string) {
  let task = await getStore().getDoc<BuildTask>(`${buildTasksPath(org)}/${key}`);
  if (!task) throw new ConnectionError('The frozen build was not found.', 409);
  if (queuedBuildExpired(task)) { await expireQueuedBuild(getStore(), org, key); task = (await getStore().getDoc<BuildTask>(`${buildTasksPath(org)}/${key}`))!; }
  // Best effort: it must never replace the build's own outcome or failure message.
  await recordMediaReuseOutcome(org, key, task).catch(error => console.warn(`[builds] media preparation hold for ${key} not recorded: ${error instanceof Error ? error.message : String(error)}`));
  if (['failed', 'cancelled'].includes(task.status)) {
    if (task.seo_report && !task.seo_report.passed) {
      const issue = task.seo_report.errors[0], more = Math.max(task.seo_report.error_count, task.seo_report.errors.length) - 1;
      throw new ConnectionError(`Publication validation failed: ${issue?.message ?? 'Invalid static output'} (${issue?.url ?? ''})${more > 0 ? ` and ${more} more` : ''}. ${issue?.remediation ?? 'Review the validation report.'}`, 422, 'publication_validation_failed',
        validationIssuesFromReport(task.seo_report) ?? undefined);
    }
    if (task.error_code === 'artifact_static_output_size_limit') throw new ConnectionError('The finished site exceeds this build engine’s static output limit or contains a file larger than 25 MiB. The provider log line TYPEROLL_OUTPUT_LIMIT names the limit, the totals and the largest files; reduce those before retrying. Prepared images are retained.', 413, task.error_code);
    const code = task.error_code ?? 'shared_build_failed', diagnostic = task.error_detail ?? undefined;
    throw new ConnectionError(`${buildFailureMessage(code, diagnostic)} Prepared images are retained.`, 502, code, diagnostic ? { build_diagnostic: diagnostic } : undefined);
  }
  if (task.status !== 'completed') {
    const metadata = await getStore().getDoc<BuildInput>(buildInputPath(org, key));
    const config = await readEngineConfiguration(org, metadata?.provider ?? 'cloudflare');
    if (!config || config.revision !== task.engine_revision || !['ready', 'qualifying'].includes(config.status)) throw new ConnectionError('The shared build engine changed. Retry the publication.', 409, 'build_engine_changed');
    await dispatchPendingBuild(org, key, config); return null;
  }
  // A direct-upload artifact holds only its receipt and marker. Older engines
  // without direct uploads return the whole site, which the coordinator uploads.
  const { files } = await buildStorage(org, storage => inspectArtifact(storage.stream(task.artifact_key!), task.identity, task.artifact_sha256!,
    names => names.includes(DIRECT_RECEIPT) ? name => name === DIRECT_RECEIPT : () => true));
  const direct = files[DIRECT_RECEIPT] ? validateDirectReceipt(JSON.parse(files[DIRECT_RECEIPT].toString('utf8'))) : null;
  return { task, files, direct };
}

export async function publicationStillRunning(task: BuildTask) {
  const job = await getStore().getDoc<DeployJob>(paths.deploy(task.identity.org_id, task.identity.site_id, task.identity.job_id));
  return !!job && ['queued', 'running'].includes(job.status) && job.version_id === task.identity.version_id;
}

/** One explicit GitHub run per attempt. An uncertain dispatch is never blindly repeated. */
async function dispatchPendingGithubBuild(org: string, key: string, config: EngineConfiguration, task: BuildTask, input: BuildInput) {
  const client = await githubBuildClient(config), store = getStore(), path = buildInputPath(org, key);
  if (input.dispatch_uncertain || input.dispatch_id) {
    const run = await readGithubDispatch(client, config, input);
    if (!run) return;
    if (!input.dispatch_id) {
      await store.compareAndUpdateDoc<BuildInput>(path, value => value.dispatch_nonce === input.dispatch_nonce && value.dispatch_uncertain === true,
        { dispatch_id: String(run.id), dispatch_uncertain: false });
      return;
    }
    await recordProviderStatus(org, key, input, run.status);
    if (run.status !== 'completed') return;
    if (task.provider_dispatch_id === String(run.id) && task.lease_until > Date.now()) return;
  }
  const now = Date.now(), nonce = randomUUID();
  if ((input.dispatch_attempt ?? 0) >= buildAttemptLimit(task)) {
    if (input.kind !== 'static_verification') throw new ConnectionError('GitHub could not finish this build after three attempts. Check Publishing → Builds and retry the publication.', 502, 'github_build_attempts_exhausted');
    if (!input.dispatch_id || now < verificationRedispatchAt(input)) return;
  }
  const won = await store.compareAndUpdateDoc<BuildInput>(path, value => (value.dispatch_lease_until ?? 0) <= now && value.dispatch_id === input.dispatch_id && !value.dispatch_uncertain,
    { dispatch_id: '', dispatch_nonce: nonce, dispatch_uncertain: true, dispatch_started_at: now, dispatch_lease_until: now + 120000, dispatch_attempt: (input.dispatch_attempt ?? 0) + 1, provider_status: null, provider_status_at: null });
  if (!won) return;
  try {
    const id = await dispatchGithubBuild(client, config, key, nonce);
    await store.compareAndUpdateDoc<BuildInput>(path, value => value.dispatch_nonce === nonce && (!value.dispatch_id || value.dispatch_id === id),
      { dispatch_id: id, dispatch_uncertain: false });
  } catch (error) {
    // Known pre-dispatch failures can be shown immediately; transport failures
    // preserve the nonce so history or the OIDC claim can recover the accepted run.
    if (error instanceof ConnectionError && (GITHUB_RUNNER_MISSING_CODES as readonly string[]).includes(error.code ?? '')) {
      await recordGithubRunnerMissing(org, { code: error.code!, message: error.message });
      throw error;
    }
    if (error instanceof ConnectionError && ['github_runner_changed', 'github_workflow_disabled', 'github_runner_unavailable', 'github_dispatch_rejected'].includes(error.code ?? '')) throw error;
  }
}
