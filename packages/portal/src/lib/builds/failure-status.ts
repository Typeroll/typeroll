import { logSkipped } from '../runtime/error-log';
import { paths, type DeployJob } from '@typeroll/shared';
import { getStore } from '../datastore';
import { buildTasksPath, queuedBuildExpired, expireQueuedBuild, uploadRetry, renderResume, type BuildTask } from './queue';
import { failureRetry } from '../publishing/upload-retry';
import { buildInputPath, readEngineConfiguration, type BuildInput } from './state';
import { cloudflareClient } from '../publishing/cloudflare-oauth';
import { githubBuildClient, readGithubDispatch } from './github';
import { dispatchPendingBuild } from './jobs';
import { ConnectionError } from '../publishing/connections';
import { buildFailureMessage } from './failure-message';
import { validationIssuesFromReport } from '../publishing/validation-issues';
import { recordProviderStatus } from './queue-state';
import { observePublicationServing } from '../publishing/publication-serving';
import { resumeStoppedPreviousHostVerification } from '../publishing/verification-retry';

export { buildFailureMessage } from './failure-message';

/** Report a revoked execution on demand; never dispatch a replacement build. */
export async function refreshBuildFailure(org: string, site: string, job: DeployJob): Promise<DeployJob> {
  if (job.status === 'failed' && !job.serving && (job as any).git_publication?.deployment_id) {
    const serving = await observePublicationServing(paths.deploy(org, site, job.id), (job as any).git_publication);
    job = { ...job, serving };
  }
  if (job.status === 'failed' && await resumeStoppedPreviousHostVerification(org, site, job as any)) return (await getStore().getDoc<DeployJob>(paths.deploy(org, site, job.id))) ?? job;
  if (!['queued', 'running'].includes(job.status)) return job;
  // An explicit retry is waiting for the coordinator to requeue its old failed
  // verification task. A status poll must not cancel that durable continuation.
  const recovery = (job as any).verification_retry;
  if (recovery?.candidate === true && !recovery.candidate_requeued) return job;
  const publication = (job as any).git_publication;
  const key = publication?.verification_task_key ?? publication?.build_task_key;
  if (!key) return job;
  const store = getStore(), taskPath = `${buildTasksPath(org)}/${key}`;
  let task = await store.getDoc<BuildTask>(taskPath);
  if (!task || task.identity.org_id !== org || task.identity.site_id !== site || task.identity.job_id !== job.id) return job;
  const now = Date.now();
  if (queuedBuildExpired(task, now)) { await expireQueuedBuild(store, org, key, now); task = await store.getDoc<BuildTask>(taskPath); }
  if (!task) return job;
  // A running attempt whose heartbeat lease expired cannot authorize another
  // upload or result. Surface that loss; elapsed build duration is irrelevant.
  // A run that ended while it uploaded a retained artifact is queued to upload it again, without building.
  // A run that ended after it saved a rendered portion is queued to continue from that portion.
  const lost = task.status === 'running' && task.lease_until <= now;
  const resumeUpload = lost ? uploadRetry(task, 'artifact', 'build_connection_lost', now) : null;
  const resume = resumeUpload ? { ...resumeUpload, status: 'queued' as const, queued_at: now, token_hash: null, lease_id: null, lease_until: 0, provider_dispatch_id: null, error_code: 'artifact_build_connection_lost' }
    : lost ? renderResume(task, now) : null;
  if (resume) {
    const leaseId = task.lease_id;
    const requeued = await store.compareAndUpdateDoc<BuildTask>(taskPath, current => current.status === 'running' && current.lease_id === leaseId && current.lease_until <= now, resume);
    if (requeued) {
      console.warn(JSON.stringify(resumeUpload ? { event: 'build_upload_retry', org_id: org, task: key, reason: 'lease_expired', attempt: task.attempt, upload_retries: resumeUpload.upload_retries }
        : { event: 'build_render_resume', org_id: org, task: key, attempt: task.attempt, remaining: task.render_remaining ?? null }));
      try {
        const input = await store.getDoc<BuildInput>(buildInputPath(org, key));
        const engine = input && await readEngineConfiguration(org, input.provider ?? 'cloudflare');
        if (engine && engine.revision === task.engine_revision) await dispatchPendingBuild(org, key, engine);
      } catch (error) { logSkipped('failure-status/refreshBuildFailure/getDoc', error); /* The publication's own continuation dispatches the queued step. */ }
      return (await getStore().getDoc<DeployJob>(paths.deploy(org, site, job.id))) ?? job;
    }
    task = await store.getDoc<BuildTask>(taskPath);
    if (!task) return job;
  }
  if (task.status === 'running' && task.lease_until <= now) {
    await store.compareAndUpdateDoc<BuildTask>(taskPath, current => current.status === 'running' && current.lease_id === task!.lease_id && current.lease_until <= now,
      { status: 'failed', token_hash: null, error_code: 'build_connection_lost', completed_at: now });
    task = await store.getDoc<BuildTask>(taskPath);
  }
  if (task?.status === 'queued' && task.attempt === 0) {
    // This read is requested by the editor/API caller, not a background timer.
    // A provider run may fail before it can claim work or send a callback.
    try {
      const input = await store.getDoc<BuildInput>(buildInputPath(org, key));
      const engine = input && await readEngineConfiguration(org, input.provider ?? 'cloudflare');
      if (input && engine && engine.revision === task.engine_revision && (input.dispatch_id || input.dispatch_uncertain)) {
        if (input.provider === 'github') {
          // A GitHub run claims only the task it was dispatched for, so a
          // completed run that never claimed it lost this build.
          if (input.kind === 'static_verification') {
            await dispatchPendingBuild(org, key, engine);
          } else if ((await readGithubDispatch(await githubBuildClient(engine), engine, input))?.status === 'completed') {
            await store.compareAndUpdateDoc<BuildTask>(taskPath, current => current.status === 'queued' && current.attempt === task!.attempt,
              { status: 'failed', token_hash: null, error_code: 'build_result_missing', completed_at: now });
            task = await store.getDoc<BuildTask>(taskPath);
          }
        } else if (input.dispatch_id && await cloudflareBuildStatus(org, key, engine.account_id, input) === 'stopped') {
          // A shared Cloudflare runner claims the oldest eligible task in the
          // organization, and Cloudflare may stop a queued build when another
          // one starts. A stopped dispatch beside a still-unclaimed task means
          // this build never ran: start a runner for it again (serialized and
          // bounded by dispatchPendingBuild) instead of reporting a lost result.
          try { await dispatchPendingBuild(org, key, engine); }
          catch (error) {
            if (!(error instanceof ConnectionError)) throw error;
            await store.compareAndUpdateDoc<BuildTask>(taskPath, current => current.status === 'queued' && current.attempt === task!.attempt,
              { status: 'failed', token_hash: null, error_code: error.code ?? 'shared_runner_start_failed', completed_at: now });
            task = await store.getDoc<BuildTask>(taskPath);
          }
        }
      }
    } catch (error) { logSkipped('failure-status/refreshBuildFailure/getDoc', error); /* An unavailable provider is not evidence that a build failed. */ }
  }
  if (!task || !['failed', 'cancelled'].includes(task.status)) return job;
  if (publication.deployment_id) await observePublicationServing(paths.deploy(org, site, job.id), publication);
  const code = task.error_code ?? 'shared_build_failed', diagnostic = task.error_detail ?? undefined;
  // Carry the validation report with the failure. This read can mark the job
  // failed before the publication runner copies the report over, and a caller
  // that stops at the first terminal status would otherwise never see why.
  const patch = { status: 'failed', finished_at: new Date(now).toISOString(),
    error: buildFailureMessage(code, diagnostic),
    failure: { stage: job.phase ?? 'building', code, ...(diagnostic ? { diagnostic } : {}), ...(validationIssuesFromReport(task.seo_report) ?? {}),
      ...(failureRetry(job.id, code, task) ? { retry: failureRetry(job.id, code, task) } : {}) },
    ...(task.seo_report ? { seo_report: task.seo_report } : {}) };
  await store.compareAndUpdateDoc<any>(paths.deploy(org, site, job.id), current => ['queued', 'running'].includes(current.status) &&
    (current.git_publication?.verification_task_key ?? current.git_publication?.build_task_key) === key, patch);
  return (await store.getDoc<DeployJob>(paths.deploy(org, site, job.id))) ?? job;
}

/** Read the dispatched Cloudflare build and keep its status for queue reporting. */
async function cloudflareBuildStatus(org: string, key: string, account: string, input: BuildInput) {
  const status = (await (await cloudflareClient(org))(`/accounts/${account}/builds/builds/${input.dispatch_id}`))?.status;
  await recordProviderStatus(org, key, input, status);
  return status;
}
