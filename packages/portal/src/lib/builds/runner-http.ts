import { fallBack, ignoreError, logSkipped } from '../runtime/error-log';
import { claimWarmVerification } from './warm-verification';
import { preparationStillRunning } from '../media/preparation';
import { paths, type DeployJob, type BuildRunner } from '@typeroll/shared';
import { cloudflareClient } from '../publishing/cloudflare-oauth';
import { getConnection } from '../publishing/connections';
import { siteHostingGroup } from '../publishing/hosting-groups';
import { DIRECT_RECEIPT, MAX_PREPARED_PARTS, MAX_UPLOAD_INDEX_BYTES, MAX_UPLOAD_PARTS, validateDirectReceipt, validateUploadArtifactIndex, type PreparedPartRef } from './direct-upload.mjs';
import { randomUUID } from 'node:crypto';
import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';
import { privateJson, publishingJsonBody, connectionFailure } from '../publishing/http';
import { customerBuildMediaAccess } from '../publishing/r2-build-credentials';
import { rateLimit } from '../rate-limit';
import { OrganizationBuildQueue, buildTasksPath, buildAttemptLimit, equalToken, renderPlanRecord, renderTimeoutRetry, renderCheckpointObject, uploadRetry, uploadArtifactKey, MAX_RENDER_CONTINUATIONS, type BuildTask, type BuildClaim, type UploadArtifactRecord } from './queue';
import { recordUploadArtifactPointer, releaseCompletedUploadArtifact } from './upload-artifact';
import { measuredRenderRate } from './build-budget.mjs';
import { authorizeEngine, assertEngineConnections, readEngineConfiguration, buildInputPath, engineConfigurationPath, renderCachePath, assetCachePath, dependencyCachePath, cachePointerUsable, type CachePointerWriter, type DependencyCacheLease, type DependencyCachePointer, type AssetCachePointer, type RenderCachePointer, type BuildInput, type EngineConfiguration } from './state';
import { buildStorage } from './storage';
import { renderCacheObject, saveCachePointer, saveRenderCache } from './render-cache';
import { readBuildMedia, readBuildMediaWindow } from './media-source';
import { inspectArtifact, retainNamed } from './artifact-stream';
import { normalizeDiagnostic, transientFailureCode, rendererFailureCode } from './diagnostics.mjs';
import { CLAIM_WAIT_INTERVAL_MS, decodeSource, decodeSourceIndex, MAX_SOURCE_BYTES, MAX_SOURCE_INDEX_BYTES, MAX_RUNNER_RESULT_BYTES, sha256, renderReport, buildReport, seoReport, outputDigest, type BuildIdentity } from './contract.mjs';
import { publicationStillRunning, buildRunnerAwaitingStep } from './jobs';
import { qualificationFiles } from './qualification';
import { enginePath, type BuildEngine } from './cloudflare';
import { authorizeGithubClaim } from './github-claim';
import { authorizeAgentClaim, recordJobRunner } from './agent-claim';
import { agentVersion } from './agent-version';
import { runnerUsage, logRunnerUsage } from './runner-usage';
import { assertBuildAgentActive, buildAgentPath, type BuildAgent } from './agents';
import { wakeCompletedPublication } from './publication-wakeup';
import { claimReadsSource, refuseUnreadableSource } from './source-size';
import { recordCheckpointPhase } from './progress-phase';
import { restorePreviousEngine } from './engine-restore';
import { CLOUDFLARE_ENGINE_SOURCE } from './setup';
import { GITHUB_ENGINE_SOURCE } from './github-source';
import { preparedEntryKeyFormat } from './media-key-format';
import currentMediaSource from '../../../../../scripts/fixtures/static-publication/media.mjs?raw';

const CURRENT_PREPARED_ENTRY_KEY_FORMAT = preparedEntryKeyFormat(currentMediaSource);
/**
 * An engine narrows a media grant to the entries its own bundled media-prepared.mjs
 * cannot reuse, and the frozen source then prepares whatever its copy cannot reuse.
 * Narrowing is safe only when both use the same key format: a cloud engine running
 * exactly this Core's generated source, building a source that declares this Core's
 * format. Local build agents bundle their own executor, so they keep full grants.
 */
function engineSharesKeyFormat(engine: EngineConfiguration, agent: unknown) {
  if (agent || CURRENT_PREPARED_ENTRY_KEY_FORMAT === null) return false;
  const current = (engine.provider ?? 'cloudflare') === 'github' ? GITHUB_ENGINE_SOURCE : CLOUDFLARE_ENGINE_SOURCE;
  return engine.engine_source_sha256 === current;
}

/**
 * Prepared media metadata parts (executor.mjs storePreparedParts) live beside the attempt's artifact and
 * expire with it under the seven-day lifecycle of temporary build objects. The asset cache pointer names
 * the attempt that stored a receipt's parts: on a retried upload that is the attempt that kept the artifact.
 */
const preparedPartKey = (org: string, key: string, lease: string, digest: string) => `builds/${org}/tasks/${key}/${lease}/prepared/${digest}.json`;
type PreparedPartsPointer = AssetCachePointer & { prepared_parts?: { key: string; lease: string; refs: PreparedPartRef[] } };

/** These endpoints never use browser cookies or organization API keys. */
export async function runnerRequest(request: Request, org: string, action: string) {
  try {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(org) || !['claim', 'heartbeat', 'upload', 'complete', 'fail', 'media-checkpoint', 'direct-upload', 'media-access', 'verification-checkpoint', 'render-cache-upload', 'dependency-cache-upload', 'warm-claim', 'release', 'render-checkpoint', 'upload-artifact', 'upload-checkpoint', 'prepared-part'].includes(action)) return privateJson({ error: 'Not found' }, 404);
    // A local build agent claims with its own credential; every later call uses the step's lease token like an engine.
    const agentCredential = action === 'claim' && request.headers.get('authorization')?.startsWith('Agent ') ? request.headers.get('authorization')! : null;
    const token = agentCredential ? '' : request.headers.get('authorization')?.match(/^Bearer ([a-zA-Z0-9_.-]{1,16384})$/)?.[1] ?? '';
    if (!token && !agentCredential) return privateJson({ error: 'Build authentication required.' }, 401);
    const input = await publishingJsonBody(request, ['complete', 'fail'].includes(action) ? MAX_RUNNER_RESULT_BYTES : 8192);
    if (Boolean(agentCredential) !== (action === 'claim' && input.provider === 'agent')) return privateJson({ error: 'Build authentication required.' }, 401);
    if (input.dependency_cache_format !== undefined && input.dependency_cache_format !== 3)
      return privateJson({ error: 'Unsupported dependency cache format.' }, 400);
    if (input.dependency_cache_scope !== undefined && (input.dependency_cache_format !== 3 || typeof input.dependency_cache_scope !== 'string' || !/^[a-f0-9]{64}$/.test(input.dependency_cache_scope) || !['dependency-cache-upload', 'complete'].includes(action)))
      return privateJson({ error: 'Invalid dependency cache scope.' }, 400);
    const queue = new OrganizationBuildQueue(), store = getStore();
    if (action === 'claim' && agentCredential) {
      const agent = await authorizeAgentClaim(org, agentCredential, input, agentVersion(request.headers));
      if (!agent.claim) return privateJson(null);
      return await claimedStep(org, agent.engine, agent.claim, input, { revision: agent.engine.revision, runner: agent.runner, version: agentVersion(request.headers) });
    }
    if (action === 'claim' || action === 'warm-claim') {
      const warm = action === 'warm-claim' ? await claimWarmVerification(org, String(input.key), String(input.lease_id), token) : undefined;
      if (warm === null) return privateJson(null);
      if (warm?.pending) return privateJson({ pending: true });
      const authorized = input.provider === 'github' ? await authorizeGithubClaim(org, token, input) : null;
      const engine = warm?.engine ?? authorized?.engine ?? await authorizeEngine(org, token, String(input.revision));
      // GitHub applies its authenticated per-run limit before acquiring a lease.
      if (!warm && !authorized && !(await rateLimit(`build-claim:${org}`, 30, 60000, { scope: `organizations/${org}` })).allowed) return privateJson({ error: 'Too many build claims.' }, 429);
      const claim = warm?.claim ?? authorized?.claim ?? await queue.claim(org, engine.revision, Number(input.protocol));
      if (!claim) {
        // A runner started ahead of its publication asks again while that step is prepared.
        // Only runners that send claim_wait understand `pending`; older ones get null as before.
        const awaiting = !warm && !authorized && input.claim_wait === true && await buildRunnerAwaitingStep(org, engine.revision);
        return privateJson(awaiting ? { pending: true, retry_after_ms: CLAIM_WAIT_INTERVAL_MS } : null);
      }
      return await claimedStep(org, engine, claim, input);
    }
    const key = String(input.key), lease = String(input.lease_id);
    const task = await queue.authorize(org, key, lease, token) as BuildTask & DependencyCacheLease;
    // A revoked agent stops at its next call; giving its step back is still allowed.
    if (task.runner?.type === 'agent' && action !== 'release') await assertBuildAgentActive(org, task.runner.agent_id ?? '');
    // A local build agent never writes the Organization's shared dependency cache, and
    // the render and asset cache pointers it writes name it (cloud engines ignore them).
    const agentWriter: CachePointerWriter | null = task.runner?.type === 'agent' ? { type: 'agent', agent_id: task.runner.agent_id ?? '' } : null;
    const metadata = await store.getDoc<BuildInput>(buildInputPath(org, key));
    const provider = metadata?.provider ?? 'cloudflare';
    const engine = await readEngineConfiguration(org, provider);
    if (!engine || engine.revision !== task.engine_revision || input.revision !== engine.revision || !['ready', 'qualifying'].includes(engine.status)) throw new ConnectionError('The build engine was revoked.', 409);
    await assertEngineConnections(org, engine);
    if (!metadata || (['publication', 'static_verification'].includes(metadata.kind) && !await publicationStillRunning(task))) { await queue.cancel(org, key); throw new ConnectionError('Publication cancelled.', 409); }
    if (metadata.kind === 'media_preparation' && !await preparationStillRunning(task)) { await queue.cancel(org, key); throw new ConnectionError('Media preparation cancelled.', 409); }
    if (metadata.kind !== 'publication' && (input.dependency_cache_format !== undefined || input.dependency_cache_scope !== undefined || input.dependency_cache_sha256 !== undefined))
      throw new ConnectionError('This task has no publication dependency cache.', 409);
    const cacheScope = () => {
      if (agentWriter) throw new ConnectionError('A build agent cannot write the shared dependency cache.', 403, 'build_agent_cache_write_refused');
      const binding = task.dependency_cache_lease?.lease_id === lease ? task.dependency_cache_lease : null;
      if (input.dependency_cache_format === 3) {
        if (!binding || binding.format !== 3 || binding.scope !== metadata.dependency_cache_install_scope || input.dependency_cache_scope !== binding.scope)
          throw new ConnectionError('Dependency cache format/scope was not negotiated for this lease.', 409);
        return binding.scope;
      }
      if (binding || !/^[a-f0-9]{64}$/.test(metadata.dependency_cache_scope ?? '')) throw new ConnectionError('This lease has no legacy dependency cache.', 409);
      return metadata.dependency_cache_scope!;
    };
    // An agent's dependency cache fields are ignored: its install never becomes the shared cache.
    const dependencyScope = action === 'complete' && metadata.kind === 'publication' && !agentWriter &&
      (input.dependency_cache_format !== undefined || typeof input.dependency_cache_sha256 === 'string' && /^[a-f0-9]{64}$/.test(input.dependency_cache_sha256)) ? cacheScope() : null;
    if (action === 'heartbeat') { await queue.heartbeat(org, key, lease, token); return privateJson({ ok: true }); }
    if (action === 'release') {
      // Only a local build agent gives a step back; engines keep failing or completing it.
      if (task.runner?.type !== 'agent') throw new ConnectionError('Only a build agent can release a step.', 409, 'build_release_unsupported');
      const released = await queue.release(org, key, lease, token);
      // The job names who builds it now: nobody until the next claim records its runner.
      if (metadata.kind === 'publication') await recordJobRunner(task.identity, null);
      console.info(JSON.stringify({ event: 'build_agent_released', org_id: org, task: key, agent_id: task.runner.agent_id, kind: metadata.kind, releases: released.agent_releases, cloud_only: released.cloud_only === true }));
      return privateJson({ ok: true, released: true });
    }
    if (action === 'verification-checkpoint') {
      if (metadata.kind !== 'static_verification') throw new ConnectionError('This task has no static verification phase.', 409);
      await queue.checkpointMedia(org, key, lease, token, Number(input.cursor), input.continue_build === true, input.keep_lease === true);
      return privateJson({ ok: true });
    }
    if (action === 'media-checkpoint') {
      if (!['publication', 'media_preparation'].includes(metadata.kind)) throw new ConnectionError('This build has no media preparation phase.', 409);
      await queue.checkpointMedia(org, key, lease, token, Number(input.cursor), input.continue_build === true, input.keep_lease === true);
      // The publication's phase follows the saved checkpoint; the checkpoint stands even if that write does not.
      if (metadata.kind === 'publication') await recordCheckpointPhase(org, key).catch(error =>
        console.warn(JSON.stringify({ event: 'checkpoint_phase_not_recorded', org_id: org, task: key, error: error instanceof Error ? error.message : String(error) })));
      return privateJson({ ok: true });
    }
    if (action === 'render-checkpoint') {
      // Batched rendering (build-budget.mjs, queue.checkpointRender). `plan` only records the run's render plan for progress.
      if (metadata.kind !== 'publication') throw new ConnectionError('This build has no rendering phase.', 409);
      const plan = renderPlanRecord(input.plan);
      if (input.mode === 'plan') {
        if (!plan) throw new ConnectionError('Invalid render plan.', 400);
        await queue.recordRenderPlan(org, key, lease, token, plan);
        return privateJson({ ok: true, checkpointed: false });
      }
      const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 20000;
      if (['portion', 'saved'].includes(String(input.mode)) && (!count(input.remaining) || !(input.remaining as number) || !count(input.rendered) || !count(input.routes) ||
          (input.cache_sha256 !== null && !(typeof input.cache_sha256 === 'string' && /^[a-f0-9]{64}$/.test(input.cache_sha256))))) throw new ConnectionError('Invalid render checkpoint.', 400);
      if (input.mode === 'saved') {
        // The run goes on with the next portion; this one is safe if the run stops.
        if (!plan || input.cache_sha256 === null) throw new ConnectionError('Invalid render checkpoint.', 400);
        const result = await queue.saveRender(org, key, lease, token, { cache_sha256: input.cache_sha256 as string, remaining: input.remaining as number, routes: input.routes as number, plan });
        console.info(JSON.stringify({ event: 'build_render_portion_saved', org_id: org, task: key, saved: result.saved, rendered: input.rendered, remaining: input.remaining, routes: input.routes, ms_per_page: plan.ms_per_page }));
        return privateJson({ ok: true, ...result });
      }
      if (input.mode !== 'portion' && input.mode !== 'restart') throw new ConnectionError('Invalid render checkpoint.', 400);
      const result = await queue.checkpointRender(org, key, lease, token, { mode: input.mode, plan,
        ...(input.mode === 'portion' ? { cache_sha256: input.cache_sha256 as string | null, by_digest: input.by_digest === true, remaining: input.remaining as number, routes: input.routes as number } : {}) });
      if (result.checkpointed) {
        console.info(JSON.stringify({ event: 'build_render_checkpoint', org_id: org, task: key, mode: input.mode, remaining: input.remaining ?? null, routes: input.routes ?? null, batching: result.batching }));
        await recordCheckpointPhase(org, key).catch(error =>
          console.warn(JSON.stringify({ event: 'checkpoint_phase_not_recorded', org_id: org, task: key, error: error instanceof Error ? error.message : String(error) })));
      }
      return privateJson({ ok: true, ...result });
    }
    if (action === 'upload-artifact' || action === 'upload-checkpoint') {
      // Retained upload artifacts (P37, direct-upload.mjs): only for engines that claimed with `upload_retry`.
      if (metadata.kind !== 'publication' || metadata.direct_upload === false || !task.runner_usage?.capabilities?.includes('upload_retry'))
        throw new ConnectionError('This step keeps no upload artifact.', 409, 'upload_artifact_unsupported');
      const record = task.upload_artifact ?? null;
      if (action === 'upload-artifact') {
        const index = input.index === undefined || input.index === null ? null : Number(input.index);
        if (!['index', 'part', 'manifest'].includes(String(input.object)) || (input.object === 'index') !== (index === null) ||
            (index !== null && (!Number.isSafeInteger(index) || index < 0 || index >= MAX_UPLOAD_PARTS))) throw new ConnectionError('Invalid upload artifact object.', 400);
        const name = input.object === 'index' ? 'index.json' : input.object === 'part' ? `part-${index}.bin` : `manifest-${index}.json`;
        let objectKey: string;
        if (input.read === true) {
          // A retry reads the artifact the coordinator recorded, and only while it retries.
          const uploaded = index === null ? undefined : record?.uploaded?.[String(index)];
          if (!record || !task.upload_retry_pending || (input.object === 'part' && index! >= record.parts) || (input.object === 'manifest' && !uploaded))
            throw new ConnectionError('No retained upload artifact to read.', 409, 'upload_artifact_unavailable');
          objectKey = uploadArtifactKey(org, key, input.object === 'manifest' ? uploaded!.lease : record.lease, name);
        } else {
          // An attempt writes only under its own lease: a recorded artifact is never replaced, only its run manifests are added.
          if (input.object === 'manifest' ? !record : record) throw new ConnectionError('This step already keeps an upload artifact.', 409, 'upload_artifact_exists');
          objectKey = uploadArtifactKey(org, key, lease, name);
        }
        return await buildStorage(org, async storage => {
          if (storage.account !== metadata.storage_account_id) throw new ConnectionError('Build storage changed.', 409);
          return privateJson({ url: await storage.grant(objectKey, input.read !== true, 'application/octet-stream') });
        });
      }
      if (input.mode === 'part') {
        await queue.recordUploadedPart(org, key, lease, token, Number(input.index), String(input.manifest_sha256));
        return privateJson({ ok: true });
      }
      if (input.mode !== 'artifact') throw new ConnectionError('Invalid upload checkpoint.', 400);
      if (record) throw new ConnectionError('This step already keeps an upload artifact.', 409, 'upload_artifact_exists');
      const parts = Number(input.parts), indexSha = String(input.index_sha256);
      if (!/^[a-f0-9]{64}$/.test(indexSha) || !Number.isSafeInteger(parts) || parts < 1 || parts > MAX_UPLOAD_PARTS) throw new ConnectionError('Invalid upload checkpoint.', 400);
      // Fail closed: the index must belong to this frozen step and to the output its validation approved,
      // and every part must be stored, before a retry may upload it without building.
      const { recorded, validation } = await buildStorage(org, async storage => {
        if (storage.account !== metadata.storage_account_id) throw new ConnectionError('Build storage changed.', 409);
        const bytes = await storage.read(uploadArtifactKey(org, key, lease, 'index.json'), MAX_UPLOAD_INDEX_BYTES);
        if (sha256(bytes) !== indexSha) throw new ConnectionError('The upload artifact index changed.', 409, 'upload_artifact_mismatch');
        let index;
        try {
          index = validateUploadArtifactIndex(JSON.parse(bytes.toString('utf8')), task.identity,
            { source_sha256: metadata.validation_source_sha256, configuration_sha256: metadata.validation_configuration_sha256 });
        } catch { throw new ConnectionError('The upload artifact does not match the validated publication.', 409, 'upload_artifact_mismatch'); }
        if (index.parts.length !== parts) throw new ConnectionError('The upload artifact is incomplete.', 409, 'upload_artifact_mismatch');
        for (const [i, part] of index.parts.entries()) {
          const stored = await storage.head(uploadArtifactKey(org, key, lease, `part-${i}.bin`));
          if (stored.bytes !== part.bytes) throw new ConnectionError('The upload artifact is incomplete.', 409, 'upload_artifact_mismatch');
        }
        return { validation: seoReport(index.validation, task.identity.publication_id), recorded: { lease, index_sha256: indexSha, tree_sha256: index.tree_sha256, parts,
          part_sha256: index.parts.map(part => part.sha256), files: Object.keys(index.files).length, bytes: index.parts.reduce((total, part) => total + part.bytes, 0),
          recorded_at: Date.now(), uploaded: {} } satisfies UploadArtifactRecord };
      });
      await queue.recordUploadArtifact(org, key, lease, token, recorded, validation);
      await recordUploadArtifactPointer(task.identity, key, recorded);
      console.info(JSON.stringify({ event: 'build_upload_artifact_retained', org_id: org, task: key, parts, files: recorded.files, bytes: recorded.bytes }));
      return privateJson({ ok: true, retained: true });
    }
    if (action === 'prepared-part') {
      // Prepared media metadata too large for the receipt (executor.mjs storePreparedParts): content-addressed parts
      // under this attempt's lease. Only engines that claim with `prepared_parts` ask; the next build checks each digest.
      if (metadata.kind !== 'publication' || metadata.direct_upload === false) throw new ConnectionError('This step keeps no prepared media metadata.', 409, 'prepared_parts_unsupported');
      const digest = String(input.sha256);
      if (!/^[a-f0-9]{64}$/.test(digest)) throw new ConnectionError('Invalid prepared metadata part.', 400);
      return await buildStorage(org, async storage => {
        if (storage.account !== metadata.storage_account_id) throw new ConnectionError('Build storage changed.', 409);
        return privateJson({ url: await storage.grant(preparedPartKey(org, key, lease, digest), true, 'application/octet-stream') });
      });
    }
    if (action === 'media-access') {
      if (!['publication', 'media_preparation'].includes(metadata.kind)) throw new ConnectionError('This task has no media.', 409);
      const cursor = Number(input.cursor);
      if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor >= (task.media_total ?? 0)) throw new ConnectionError('Invalid media access cursor.', 400);
      const materializeOnly = metadata.kind === 'publication' && metadata.media_batched === true && task.media_cursor === task.media_total;
      const subset = Object.hasOwn(input, 'entry_indices');
      const indices = input.entry_indices;
      if (subset && (!materializeOnly || !Array.isArray(indices) || !indices.length || indices.length > 100 ||
          indices.some(index => !Number.isSafeInteger(index) || index < cursor || index >= Math.min(cursor + 100, task.media_total ?? 0)) ||
          new Set(indices).size !== indices.length)) throw new ConnectionError('Invalid media access subset.', 400);
      return await buildStorage(org, async storage => {
        if (storage.account !== metadata.storage_account_id) throw new ConnectionError('Build storage changed.', 409);
        // A slice can span the retained manifests and the current one; each entry is granted with its own manifest,
        // as the engine prepares it. A paged index reads only the pages holding this batch.
        const { scoped, others } = await readBuildMediaWindow(storage, metadata, task.identity,
          { total: task.media_total ?? 0, cursor, ...(subset ? { indices: indices as number[] } : {}) });
        // Completion is coordinator-owned. Old engines get the same read-only
        // materialization grants without needing a new capability handshake.
        return privateJson(await customerBuildMediaAccess(org, task.identity.site_id, scoped, task.identity.publication_id, others, materializeOnly));
      });
    }
    if (action === 'direct-upload') {
      if (metadata.kind !== 'publication' || metadata.direct_upload === false) throw new ConnectionError('This task has no static hosting target.', 409);
      const job = await store.getDoc<DeployJob & { git_publication?: { build_task_key?: string; publication_id: string; commit?: string; branch: string; hosting_group_id?: string; hosting_group_revision?: string; account_id: string; project: string } }>(paths.deploy(org, task.identity.site_id, task.identity.job_id));
      const publication = job?.git_publication;
      const group = await siteHostingGroup(org, task.identity.site_id);
      const connection = await getConnection(org, 'cloudflare', group.id);
      if (!publication || publication.build_task_key !== key || publication.publication_id !== task.identity.publication_id ||
          publication.commit !== task.identity.commit || publication.branch !== task.identity.branch ||
          (publication.hosting_group_id ?? 'default') !== group.id || publication.hosting_group_revision !== group.revision ||
          connection.status !== 'connected' || publication.account_id !== connection.cloudflare?.account_id)
        throw new ConnectionError('The static hosting target changed.', 409);
      const client = await cloudflareClient(org, fetch, undefined, group.id);
      const grant = await client(`/accounts/${publication.account_id}/pages/projects/${publication.project}/upload-token`);
      if (typeof grant.jwt !== 'string') throw new ConnectionError('Cloudflare did not issue an asset upload grant.', 502);
      return privateJson({ jwt: grant.jwt, target: { account: publication.account_id, project: publication.project } });
    }
    if (action === 'dependency-cache-upload') {
      if (agentWriter) throw new ConnectionError('A build agent cannot write the shared dependency cache.', 403, 'build_agent_cache_write_refused');
      if (metadata.kind !== 'publication') throw new ConnectionError('This task has no dependency cache.', 409);
      cacheScope();
      return await buildStorage(org, async storage => {
        if (storage.account !== metadata.storage_account_id) throw new ConnectionError('Build storage changed.', 409);
        return privateJson({ url: await storage.grant(`builds/${org}/tasks/${key}/${lease}/dependencies.bin`, true, 'application/octet-stream') });
      });
    }
    if (action === 'render-cache-upload') {
      if (metadata.kind !== 'publication') throw new ConnectionError('This task has no render cache.', 409);
      const checkpoint = input.checkpoint_sha256;
      if (checkpoint !== undefined && !(typeof checkpoint === 'string' && /^[a-f0-9]{64}$/.test(checkpoint))) throw new ConnectionError('Invalid render checkpoint.', 400);
      return await buildStorage(org, async storage => {
        if (storage.account !== metadata.storage_account_id) throw new ConnectionError('Build storage changed.', 409);
        return privateJson({ url: await storage.grant(checkpoint ? renderCheckpointObject(org, key, { lease, sha256: checkpoint, by_digest: true }) : `builds/${org}/tasks/${key}/${lease}/render-cache.json`, true) });
      });
    }
    if (action === 'upload') return await buildStorage(org, async storage => {
      if (input.artifact_format !== undefined && input.artifact_format !== 2) throw new ConnectionError('Unsupported artifact format.', 400);
      if (storage.account !== metadata.storage_account_id) throw new ConnectionError('Build storage changed.', 409);
      await queue.heartbeat(org, key, lease, token);
      const contentType = input.artifact_format === 2 ? 'application/octet-stream' : 'application/json';
      return privateJson({ artifact_url: await storage.grant(`builds/${org}/tasks/${key}/${lease}/artifact.json`, true, contentType), content_type: contentType });
    });
    if (action === 'fail') {
      const reportedCode = typeof input.code === 'string' && /^[a-z0-9_]{1,80}$/.test(input.code) ? input.code : 'shared_build_failed';
      const reportedStage = typeof input.stage === 'string' && /^[a-z_]{1,30}$/.test(input.stage) ? input.stage : 'build';
      // Core 0.3.62 engines named the final artifact callback "complete".
      // Installed engines must retain bounded transfer recovery after an upgrade.
      const stage = reportedStage === 'complete' ? 'artifact' : reportedStage;
      const validation = input.seo_report ? seoReport(input.seo_report, task.identity.publication_id) : undefined;
      const diagnostic = normalizeDiagnostic(input.diagnostic) ?? null;
      const code = rendererFailureCode(stage, transientFailureCode(stage, reportedCode, diagnostic), diagnostic);
      // The upload of a retained artifact stopped: upload the same artifact again, without building.
      const retryUploadOnly = metadata.kind === 'publication' ? uploadRetry(task, stage, code) : null;
      const retryMedia = !retryUploadOnly && ((metadata.kind !== 'qualification' && stage === 'media' && ['build_process_timeout', 'media_transfer_interrupted'].includes(code)) ||
        (metadata.kind === 'static_verification' && stage === 'verification' && code === 'static_verification_pending')) && task.attempt < buildAttemptLimit(task);
      // Build storage refusing the finished artifact (R2 HTTP 5xx or a dropped
      // connection, after the engine's own retries; older engines do not retry),
      // or a request to the coordinator or storage timing out while the built
      // site is handed over, says nothing about the site. Run the same frozen
      // build once more: it keeps its prepared media, the live site changes only
      // when a build completes, and a second failure fails the publication.
      // An engine's verification build is retried the same way: one dropped
      // hand-over otherwise discarded the whole engine update (2026-11-16).
      const retryUpload = !retryUploadOnly && !retryMedia && stage === 'artifact' && ['artifact_upload_failed', 'transfer_timeout'].includes(code) &&
        !task.artifact_upload_retried && task.attempt < buildAttemptLimit(task);
      // A build agent's container that exited or was killed (usually out of memory) says
      // nothing about the site: give the step back once, to the cloud engine only.
      const retryAgent = !retryMedia && !retryUpload && task.runner?.type === 'agent' && ['build_agent_container_exit', 'build_agent_container_killed'].includes(reportedCode) &&
        !task.agent_failure_retried && task.attempt < buildAttemptLimit(task);
      // A render that ran out of time is queued again to render in (smaller) portions
      // on an engine with render checkpoints, instead of failing the publication.
      const retryRender = !retryMedia && !retryUpload && !retryAgent && metadata.kind === 'publication' && stage === 'rendering' &&
        ['build_render_timeout', 'build_validation_timeout'].includes(code) ? renderTimeoutRetry(task) : null;
      const retry = Boolean(retryUploadOnly) || retryMedia || retryUpload || retryAgent || Boolean(retryRender);
      await store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${key}`, value => value.status === 'running' && value.lease_id === lease && value.token_hash === task.token_hash && value.lease_until > Date.now() && value.deadline > Date.now(),
        // A retry waits its own queue window; keeping the first attempt's queue time
        // expired it within minutes and replaced the cause with a queue timeout.
        { ...(validation ? { seo_report: validation } : {}), status: retry ? 'queued' : 'failed', ...(retry ? { queued_at: Date.now() } : {}), ...(retryUpload ? { artifact_upload_retried: true } : {}), ...(retryAgent ? { cloud_only: true, agent_failure_retried: true, runner: null } : {}),
          ...(retryRender ?? {}), ...(retryUploadOnly ?? {}), token_hash: null, error_code: `${stage}_${code}`, error_detail: diagnostic, lease_until: 0 });
      if (retryUploadOnly) console.warn(JSON.stringify({ event: 'build_upload_retry', org_id: org, task: key, reason: code, attempt: task.attempt, upload_retries: retryUploadOnly.upload_retries }));
      if (retryUpload) console.warn(JSON.stringify({ event: 'build_artifact_upload_retry', org_id: org, task: key, kind: metadata.kind, attempt: task.attempt }));
      if (retryRender) console.warn(JSON.stringify({ event: 'build_render_timeout_retry', org_id: org, task: key, code, attempt: task.attempt,
        render_timeouts: retryRender.render_timeouts, render_rate_floor: retryRender.render_rate_floor }));
      if (metadata.kind === 'qualification' && !retry) {
        const disabled = await store.compareAndUpdateDoc<EngineConfiguration>(engineConfigurationPath(org, provider), value => value.revision === engine.revision && value.status === 'qualifying', { status: 'disabled' });
        if (disabled) {
          const issue = { code: 'build_qualification_failed', message: `Build verification failed during ${stage} (${code})${diagnostic?.cause ? `: ${diagnostic.cause}` : ''}. Set up the shared engine again to retry.` };
          if (!await restorePreviousEngine(org, disabled, issue)) await store.updateDoc(enginePath(org, provider), { state: 'error', enabled: false, issue });
        }
      }
      logRunnerUsage('failed', org, { kind: metadata.kind, site_id: task.identity.site_id, attempt: task.attempt, claimed_at: task.claimed_at }, task.runner_usage, { code, stage, retry });
      await wakeCompletedPublication(org, key, metadata.kind);
      return privateJson({ ok: true });
    }
    const artifactKey = `builds/${org}/tasks/${key}/${lease}/artifact.json`;
    let cacheableAssets = false, preparedParts: PreparedPartRef[] | undefined;
    const validation = metadata.kind === 'publication' ? seoReport(input.seo_report, task.identity.publication_id) : undefined;
    if (validation && (validation.source_sha256 !== metadata.validation_source_sha256 || validation.configuration_sha256 !== metadata.validation_configuration_sha256)) throw new ConnectionError('Validation belongs to different frozen source or settings.', 409);
    if (validation && !validation.passed) throw new ConnectionError('Static publication validation failed.', 409);
    // A retried upload completes only with exactly the tree its retained artifact was recorded with.
    if (validation && task.upload_retry_pending && task.upload_artifact && validation.artifact_tree_sha256 !== task.upload_artifact.tree_sha256)
      throw new ConnectionError('The retried upload belongs to different output.', 409, 'upload_artifact_mismatch');
    await buildStorage(org, async storage => {
      if (storage.account !== metadata.storage_account_id) throw new ConnectionError('Build storage changed.', 409);
      // Validated as it streams; only receipt-sized files are kept, never the site itself.
      const { entries, files } = await inspectArtifact(storage.stream(artifactKey), task.identity, String(input.sha256), retainNamed(
        DIRECT_RECEIPT, 'verification.json', 'preparation.json', ...(metadata.kind === 'qualification' ? Object.keys(qualificationFiles(task.identity.publication_id)) : [])));
      const count = entries.length;
      if (metadata.kind === 'static_verification') {
        const expected = JSON.stringify({ publication_id: task.identity.publication_id, source_sha256: task.identity.source_sha256, completed: task.media_total });
        if (task.media_cursor !== task.media_total || count !== 2 || files['verification.json']?.toString('utf8') !== expected)
          throw new ConnectionError('Static verification returned an incomplete receipt.', 409);
      }
      if (metadata.kind === 'media_preparation') {
        const expected = JSON.stringify({ publication_id: task.identity.publication_id, completed: task.media_total });
        if (task.media_cursor !== task.media_total || count !== 2 || files['preparation.json']?.toString('utf8') !== expected)
          throw new ConnectionError('Media preparation returned an incomplete receipt.', 409);
      }
      if (['publication', 'static_verification'].includes(metadata.kind) && files[DIRECT_RECEIPT]) {
        if (count !== 2) throw new ConnectionError('Invalid static upload receipt.', 409);
        const receipt = validateDirectReceipt(JSON.parse(files[DIRECT_RECEIPT].toString('utf8')));
        cacheableAssets = Boolean(receipt.target);
        preparedParts = receipt.prepared_parts;
        if (receipt.files['.well-known/typeroll/publication.json']?.sha256 !== sha256(files['.well-known/typeroll/publication.json']))
          throw new ConnectionError('The static upload marker does not match its manifest.', 409);
      }
      if (validation) {
        const tree = files[DIRECT_RECEIPT] ? validateDirectReceipt(JSON.parse(files[DIRECT_RECEIPT].toString('utf8'))).files
          : Object.fromEntries(entries.map(entry => [entry.name, { sha256: entry.sha256, size: entry.size }]));
        if (validation.artifact_tree_sha256 !== outputDigest(tree)) throw new ConnectionError('Validation belongs to different output.', 409);
      }
      if (metadata.kind === 'qualification') {
        const expected = qualificationFiles(task.identity.publication_id);
        const hashes = new Map(entries.map(entry => [entry.name, entry.sha256]));
        if (key !== engine.qualification_key || count !== Object.keys(expected).length || Object.entries(expected).some(([name, value]) => hashes.get(name) !== sha256(value)))
          throw new ConnectionError('Build verification returned a different artifact.', 409);
      }
    });
    // Warm verification would let the agent's runner claim the cloud verification step outside the agent controls.
    const keepWarm = metadata.kind === 'publication' && input.keep_warm === true && !agentWriter;
    await queue.complete(org, key, lease, token, { sha256: String(input.sha256), key: artifactKey, keep_warm: keepWarm,
      ...(metadata.kind === 'publication' ? { render_report: renderReport(input.render_report), build_report: buildReport(input.build_report), seo_report: { ...validation!, artifact_sha256: String(input.sha256) } } : {}) });
    if (metadata.kind === 'static_verification') {
      const report = input.verification_report as Record<string, unknown> | undefined;
      if (report && Number.isSafeInteger(report.duration_ms) && Number(report.duration_ms) >= 0 && Number(report.duration_ms) <= 24 * 3600000 && report.checked === task.media_total) {
        const path = paths.deploy(org, task.identity.site_id, task.identity.job_id);
        const job = await store.getDoc<DeployJob>(path);
        if (job?.build_report && (job as any).git_publication?.verification_task_key === key)
          await store.compareAndUpdateDoc<DeployJob>(path, current => (current as any).git_publication?.verification_task_key === key,
            { build_report: { ...job.build_report, verification: { execution: task.provider_dispatch_id?.startsWith('warm:') ? 'warm' : 'cold', duration_ms: Number(report.duration_ms), checked: task.media_total! } } });
      }
    }
    if (dependencyScope && typeof input.dependency_cache_sha256 === 'string' && /^[a-f0-9]{64}$/.test(input.dependency_cache_sha256)) {
      const pointer: DependencyCachePointer = { scope: dependencyScope, key, lease, sha256: input.dependency_cache_sha256,
        account: metadata.storage_account_id, created_at: task.created_at };
      try {
        const path = dependencyCachePath(org, pointer.scope);
        await store.createDocIfMissing(path, pointer);
        await store.compareAndUpdateDoc<DependencyCachePointer>(path, value => value.created_at <= pointer.created_at, pointer);
      } catch { console.warn('[dependency-cache] optional pointer could not be saved'); }
    }
    if (metadata.kind === 'publication' && cacheableAssets) {
      // A retried upload copies the parts the attempt that kept its artifact stored, under that attempt's lease.
      const partsLease = task.upload_retry_pending && task.upload_artifact ? task.upload_artifact.lease : lease;
      const pointer: PreparedPartsPointer = { key, lease, sha256: String(input.sha256), identity: task.identity, account: metadata.storage_account_id, created_at: task.created_at,
        ...(agentWriter ? { writer: agentWriter, writer_agent_id: agentWriter.agent_id } : {}),
        ...(preparedParts ? { prepared_parts: { key, lease: partsLease, refs: preparedParts } } : {}) };
      try {
        await saveCachePointer<PreparedPartsPointer>(assetCachePath(task.identity), pointer);
      } catch (error) { logSkipped('runner-http/runnerRequest/saveCachePointer', error); /* The completed artifact remains valid without an optional cache pointer. */ }
    }
    if (metadata.kind === 'publication' && typeof input.render_cache_sha256 === 'string' && /^[a-f0-9]{64}$/.test(input.render_cache_sha256)) {
      // Publish only a completed attempt, scoped to its organization/site/version.
      // A late older build cannot replace a newer baseline. The latest file is
      // kept until the next one; integrity is verified by the next executor.
      const pointer: RenderCachePointer = { key, lease, sha256: input.render_cache_sha256, account: metadata.storage_account_id, created_at: task.created_at, site_id: task.identity.site_id,
        ...(agentWriter ? { writer: agentWriter, writer_agent_id: agentWriter.agent_id } : {}),
        ...(renderReport(input.render_report)?.cache ? { diagnostics: renderReport(input.render_report)!.cache } : {}) };
      try {
        await saveRenderCache(renderCachePath(task.identity), pointer);
      } catch {
        const report = renderReport(input.render_report);
        if (report?.cache) await store.updateDoc(`${buildTasksPath(org)}/${key}`, { render_report: { ...report, cache: { ...report.cache, storage: 'pointer_failed' } } }).catch(ignoreError('runner-http/runnerRequest/updateDoc'));
        console.warn('[render-cache] optional baseline pointer could not be saved');
      }
    }
    if (metadata.kind === 'qualification') {
      const activated = await store.compareAndUpdateDoc<EngineConfiguration>(engineConfigurationPath(org, provider), value => value.revision === engine.revision && value.status === 'qualifying', { status: 'ready' });
      if (activated) await store.updateDoc(enginePath(org, provider), { revision: randomUUID(), state: 'ready', enabled: true, checked_at: new Date().toISOString(),
        issue: null } satisfies Partial<BuildEngine>);
    }
    if (keepWarm) {
      await store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${key}`, current => current.status === 'completed' && current.warm_token_hash === task.token_hash,
        { warm_until: Date.now() + 15000, warm_deadline: Date.now() + 180000 });
    }
    if (metadata.kind === 'publication' && task.upload_artifact) await releaseCompletedUploadArtifact(org, key, { ...task, status: 'completed' });
    logRunnerUsage('completed', org, { kind: metadata.kind, site_id: task.identity.site_id, attempt: task.attempt, claimed_at: task.claimed_at }, task.runner_usage);
    try { await wakeCompletedPublication(org, key, metadata.kind); }
    catch { console.warn('[build completion] immediate publication continuation unavailable; durable completion work remains indexed'); }
    return privateJson({ ok: true, ...(keepWarm ? { warm_verification: true } : {}) });
  } catch (error) { return connectionFailure(error, { route: 'build_runner', org_id: org, action }); }
}

/**
 * The claimed step with its grants: the same response for every runner. A
 * local agent also gets the engine revision its later calls send and its
 * recorded runner; engine responses are unchanged.
 */
async function claimedStep(org: string, engine: EngineConfiguration, claim: BuildClaim, input: Record<string, unknown>, agent?: { revision: string; runner: BuildRunner; version?: string | null }) {
  const queue = new OrganizationBuildQueue(), store = getStore();
  const task = await queue.authorize(org, claim.key, claim.lease_id, claim.token);
  const metadata = await store.getDoc<BuildInput>(buildInputPath(org, claim.key));
  if (metadata?.kind === 'media_preparation' && (engine.status !== 'ready' || !await preparationStillRunning(task))) { await queue.cancel(org, claim.key); throw new ConnectionError('Media preparation cancelled.', 409); }
  if (!metadata || metadata.storage_account_id !== engine.account_id || (['publication', 'static_verification'].includes(metadata.kind) && (engine.status !== 'ready' || !await publicationStillRunning(task)))) {
    await queue.cancel(org, claim.key); throw new ConnectionError('This publication is no longer eligible to build.', 409);
  }
  // A source over the limits every engine reads goes only to a runner that advertises `source_bytes` for it.
  if (!claimReadsSource(input, metadata)) {
    const message = await refuseUnreadableSource(org, claim, metadata, !!agent);
    if (agent) return privateJson(null);
    await wakeCompletedPublication(org, claim.key, metadata.kind);
    throw new ConnectionError(message, 409, 'build_engine_update_required');
  }
  // A retry after an agent lost its lease may run on the engine: the job names who builds it now.
  if (metadata.kind === 'publication' && (agent || task.attempt > 1)) await recordJobRunner(task.identity, agent?.runner ?? null);
  const agentRecord = agent?.runner.agent_id ? await store.getDoc<BuildAgent>(buildAgentPath(org, agent.runner.agent_id)) : null;
  const usage = runnerUsage(engine, input, agent && { runner: agent.runner, version: agent.version, platform: agentRecord?.platform, arch: agentRecord?.arch, sandbox: agentRecord?.last_state?.container.sandbox ?? undefined });
  // Kept on the step so its completion is attributed to the same method and versions.
  await store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${claim.key}`, current => current.lease_id === claim.lease_id, { runner_usage: usage });
  logRunnerUsage('claimed', org, { kind: metadata.kind, site_id: task.identity.site_id, attempt: task.attempt }, usage);
  // An agent neither restores nor binds the Organization's shared dependency cache: its install
  // (another OS or architecture) must never replace or read a cloud engine's cache.
  const installScope = !agent && metadata.kind === 'publication' && input.dependency_cache === true && input.dependency_cache_format === 3 &&
    /^[a-f0-9]{64}$/.test(metadata.dependency_cache_install_scope ?? '') ? metadata.dependency_cache_install_scope : undefined;
  if (installScope) {
    const bound = await store.compareAndUpdateDoc<BuildTask & DependencyCacheLease>(`${buildTasksPath(org)}/${claim.key}`,
      current => current.status === 'running' && current.lease_id === claim.lease_id && current.lease_until > Date.now() &&
        current.deadline > Date.now() && current.identity.source_sha256 === claim.identity.source_sha256 && equalToken(claim.token, current.token_hash),
      { dependency_cache_lease: { lease_id: claim.lease_id, format: 3, scope: installScope } });
    if (!bound) throw new ConnectionError('Build dependency cache lease changed.', 409);
  }
  return await buildStorage(org, async storage => {
    if (storage.account !== metadata.storage_account_id) throw new ConnectionError('Build storage changed.', 409);
    let mediaAccess, batchedAccess = false;
    if (['publication', 'media_preparation'].includes(metadata.kind)) {
      let publication;
      if (metadata.media_batched !== undefined) batchedAccess = input.media_batch_access === true && metadata.media_batched;
      else {
        const source = decodeSource(await storage.read(metadata.source_key, MAX_SOURCE_BYTES), claim.identity.source_sha256);
        batchedAccess = input.media_batch_access === true && source['scripts/media.mjs']?.includes('materialize = false');
        publication = JSON.parse(source['publication.json']);
      }
      if (!batchedAccess) {
        publication ??= await readBuildMedia(storage, metadata, claim.identity);
        if (publication.media_manifest?.entries?.length || publication.retained_media_manifests?.length)
          mediaAccess = await customerBuildMediaAccess(org, claim.identity.site_id, publication.media_manifest, claim.identity.publication_id, publication.retained_media_manifests);
      }
    }
    let renderCache, assetCache: { url: string; sha256: string; identity: BuildIdentity; prepared_parts?: Array<{ sha256: string; url: string }> } | undefined, dependencyCache, renderRate;
    let renderCacheState = 'pointer_missing';
    // A batched publication continues from its own render checkpoint, not from the site's baseline.
    const checkpoint = metadata.kind === 'publication' && input.render_cache === true && input.render_checkpoint === true ? task.render_checkpoint : null;
    if (metadata.kind === 'publication' && input.render_cache === true) {
      try {
        const cached = await store.getDoc<RenderCachePointer>(renderCachePath(claim.identity));
        // A pointer an agent wrote is missing for a cloud engine.
        if (cached && cachePointerUsable(cached, !!agent)) {
          if (cached.account !== storage.account) renderCacheState = 'account_changed';
          else if (!/^[a-f0-9]{64}$/.test(cached.key) || !/^[a-f0-9]{64}$/.test(cached.sha256) || !/^[a-f0-9-]{36}$/.test(cached.lease)) renderCacheState = 'pointer_invalid';
          else {
            if (!checkpoint) { renderCache = { url: await storage.grant(renderCacheObject(renderCachePath(claim.identity), cached)), sha256: cached.sha256 }; renderCacheState = 'available'; }
            // How fast the build that saved this baseline rendered: the next render plan starts from it.
            const previous = await store.getDoc<BuildTask>(`${buildTasksPath(org)}/${cached.key}`).catch(fallBack('runner-http/claimedStep/getDoc', null));
            if (previous?.identity?.site_id === claim.identity.site_id) renderRate = measuredRenderRate(previous.build_report, previous.render_report) ?? undefined;
          }
        }
        if (checkpoint && /^[a-f0-9]{64}$/.test(checkpoint.sha256) && /^[a-f0-9-]{36}$/.test(checkpoint.lease)) {
          renderCache = { url: await storage.grant(renderCheckpointObject(org, claim.key, checkpoint)), sha256: checkpoint.sha256 }; renderCacheState = 'available';
        }
      } catch (error) { logSkipped('runner-http/claimedStep/getDoc', error); renderCacheState = 'grant_failed'; }
    }
    // After a render ran out of time (renderTimeoutRetry): every engine with checkpoints renders a portion, planned with at least the
    // rate floor, so the portion is about half of what the failed run planned. Older executors read only ms_per_page and mode.
    const rateFloor = metadata.kind === 'publication' && input.render_checkpoint === true && Number.isSafeInteger(task.render_rate_floor) && task.render_rate_floor! > 0 ? task.render_rate_floor! : null;
    if (rateFloor) renderRate = { ms_per_page: Math.max(rateFloor, renderRate?.ms_per_page ?? 0), mode: 'full' as const, after_timeout: true };
    const renderCheckpoints = metadata.kind === 'publication' && input.render_checkpoint === true ? { render_checkpoint_supported: true, render_save_supported: true,
      ...(task.render_checkpoint && Number.isSafeInteger(task.render_remaining) ? { render_progress: { remaining: task.render_remaining, routes: task.render_routes ?? null } }
        // Forced before the first checkpoint: the routes the failed run planned for, from the site's baseline cache.
        : task.render_batching_forced ? { render_progress: { remaining: task.render_plan?.remaining ?? task.render_plan?.pages ?? 0, routes: task.render_routes ?? null } } : {}),
      // After the last allowed checkpoint the rest renders in one run.
      ...(task.render_batching_disabled || (task.render_continuations ?? 0) >= MAX_RENDER_CONTINUATIONS ? { render_batching: false } : {}) } : {};
    if (metadata.kind === 'publication' && input.asset_cache === true) {
      try {
        const cached = await store.getDoc<PreparedPartsPointer>(assetCachePath(claim.identity));
        if (cached?.account === storage.account && cachePointerUsable(cached, !!agent) && /^[a-f0-9]{64}$/.test(cached.key) && /^[a-f0-9]{64}$/.test(cached.sha256) && /^[a-f0-9-]{36}$/.test(cached.lease) &&
            ['org_id', 'site_id', 'version_id'].every(key => cached.identity?.[key as keyof typeof cached.identity] === claim.identity[key as keyof typeof claim.identity])) {
          assetCache = { url: await storage.grant(`builds/${org}/tasks/${cached.key}/${cached.lease}/artifact.json`), sha256: cached.sha256, identity: cached.identity };
          // Read grants for the receipt's prepared metadata parts, only for engines that read them (and only this pointer's own).
          const parts = cached.prepared_parts;
          if (input.prepared_parts === true && parts?.key === cached.key && /^[a-f0-9-]{36}$/.test(parts.lease) && Array.isArray(parts.refs) && parts.refs.length <= MAX_PREPARED_PARTS &&
              parts.refs.every(ref => /^[a-f0-9]{64}$/.test(ref?.sha256 ?? '')))
            assetCache.prepared_parts = await Promise.all(parts.refs.map(async ref => ({ sha256: ref.sha256, url: await storage.grant(preparedPartKey(org, cached.key, parts.lease, ref.sha256)) })));
        }
      } catch (error) { logSkipped('runner-http/claimedStep/getDoc', error); /* Expired or unavailable receipts fall back to ordinary downloads. */ }
    }
    const dependencyScope = installScope ?? metadata.dependency_cache_scope;
    if (!agent && metadata.kind === 'publication' && input.dependency_cache === true && /^[a-f0-9]{64}$/.test(dependencyScope ?? '')) {
      try {
        const cached = await store.getDoc<DependencyCachePointer>(dependencyCachePath(org, dependencyScope!));
        if (cached?.account === storage.account && cached.scope === dependencyScope && /^[a-f0-9]{64}$/.test(cached.key) &&
            /^[a-f0-9]{64}$/.test(cached.sha256) && /^[a-f0-9-]{36}$/.test(cached.lease))
          dependencyCache = { scope: cached.scope, sha256: cached.sha256, url: await storage.grant(`builds/${org}/tasks/${cached.key}/${cached.lease}/dependencies.bin`) };
      } catch (error) { logSkipped('runner-http/claimedStep/getDoc', error); /* Optional; npm ci is the authoritative fallback. */ }
    }
    // The source can be tens of megabytes; opening it here exhausted the memory of the
    // process that answers claims. Steps queued before the format was stored keep full grants.
    // Retained upload artifacts (P37): engines that claim with `upload_retry` keep one; a step queued to
    // retry its upload gets the recorded digests, and reads each object through a fresh grant.
    const uploadRetrySupported = metadata.kind === 'publication' && metadata.direct_upload !== false && input.upload_retry === true;
    const retained = uploadRetrySupported && task.upload_retry_pending && task.upload_artifact ? task.upload_artifact : null;
    const uploadRetryAnswer = retained ? { upload_retry: { index_sha256: retained.index_sha256, tree_sha256: retained.tree_sha256, parts: retained.part_sha256,
      uploaded: Object.fromEntries(Object.entries(retained.uploaded ?? {}).map(([index, entry]) => [index, entry.sha256])) } } : {};
    const mediaAccessSubset = input.media_access_subset === true && metadata.kind === 'publication' && batchedAccess && metadata.media_batched === true &&
      engineSharesKeyFormat(engine, agent) && metadata.media_key_format === CURRENT_PREPARED_ENTRY_KEY_FORMAT;
    // A parts source: a read grant for its index and for every part it lists, in index order. Only runners that
    // claimed with `source_parts` get here (claimReadsSource); the index is read, never the parts.
    const sourceParts = metadata.source_format === 'parts' ? { source_format: 'parts', source_parts: await Promise.all(
      decodeSourceIndex(await storage.read(metadata.source_key, MAX_SOURCE_INDEX_BYTES), claim.identity.source_sha256).parts
        .map(async part => ({ sha256: part.sha256, url: await storage.grant(`builds/${org}/sources/parts/${part.sha256}.json`) }))) } : {};
    return privateJson({ ...claim, kind: metadata.kind, ...(agent ? { revision: agent.revision, runner: agent.runner } : {}), source_url: await storage.grant(metadata.source_key), ...sourceParts,
      // Its size sets the download's time limit in engines from Core 0.3.134; older engines ignore it.
      ...(Number.isSafeInteger(metadata.source_bytes) ? { source_bytes: metadata.source_bytes } : {}),
      storage_account_id: storage.account, media_access_batched: batchedAccess, direct_upload: metadata.kind === 'publication' && metadata.direct_upload !== false,
      ...(mediaAccessSubset ? { media_access_subset: true } : {}),
      ...(input.render_cache === true && metadata.kind === 'publication' ? { render_cache_supported: true, render_cache: renderCache, render_cache_state: renderCacheState } : {}),
      ...renderCheckpoints, ...(renderRate ? { render_rate: renderRate } : {}),
      ...(uploadRetrySupported ? { upload_retry_supported: true } : {}), ...uploadRetryAnswer,
      // Engines from Core 0.3.134 keep large prepared media metadata in parts; older engines never see the field.
      ...(metadata.kind === 'publication' && metadata.direct_upload !== false && input.prepared_parts === true ? { prepared_parts_supported: true } : {}),
      ...(assetCache ? { asset_cache: assetCache } : {}),
      ...(dependencyCache ? { dependency_cache: dependencyCache } : {}),
      ...(installScope ? { dependency_cache_format: 3, dependency_cache_scope: installScope } : {}),
      ...(mediaAccess ? { media_access: mediaAccess } : {}) });
  });
}
