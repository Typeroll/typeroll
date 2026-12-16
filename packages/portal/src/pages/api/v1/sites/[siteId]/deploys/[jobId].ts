import { publicationStatus } from '../../../../../../lib/builds/public-progress';
import { refreshBuildFailure } from '../../../../../../lib/builds/failure-status';
import { attachBuildFailureLog } from '../../../../../../lib/builds/failure-log';
import { attachBuildPerformance } from '../../../../../../lib/builds/performance';
// GET /api/v1/sites/{siteId}/deploys/{jobId}
//
// One deploy job's status. queued → running → succeeded | failed. The
// agent polls this until status leaves the running set.
//
// Adds visibility for stuck-queued cases (MCP-FEEDBACK-2): the
// response includes queued_for_seconds + a soft staleness signal so an
// agent can decide whether to retry or give up. Auto-flips status to
// failed:queue_timeout if the job has been in queued for more than
// QUEUE_TIMEOUT_SECONDS — Cloud Tasks normally dispatches within
// seconds, so anything >5 min means the worker isn't being called.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { getStore } from '../../../../../../lib/datastore';
import { publicUrlsFor } from '../../../../../../lib/site-public-urls';
import { paths } from '@typeroll/shared';
import type { DeployJob } from '@typeroll/shared';
import { refreshDeploymentAvailability } from '../../../../../../lib/deploy/availability';
import { publicationReceipt } from '../../../../../../lib/publishing/publication-receipt';

// 5 minutes. Real deploys dispatch in seconds; 5 min in queued means
// the Cloud Tasks worker isn't being invoked (auth, networking, or
// queue config issue). Letting the job hang forever made agents poll
// indefinitely — flipping it to failed gives them a terminal state.
const QUEUE_TIMEOUT_SECONDS = 5 * 60;

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const jobId = params.jobId;
  if (!jobId) return apiError('Missing jobId');
  const store = getStore();
  const jobPath = paths.deploy(ctx.orgId, ctx.siteId, jobId);
  let doc = await store.getDoc<DeployJob>(jobPath);
  if (!doc) return apiError('Not found', 404);
  doc = await refreshBuildFailure(ctx.orgId, ctx.siteId, doc);
  doc = await attachBuildFailureLog(ctx.orgId, ctx.siteId, doc);
  if (['1', 'true'].includes(new URL(request.url).searchParams.get('diagnostics') ?? '')) doc = await attachBuildPerformance(ctx.orgId, ctx.siteId, { ...doc, id: jobId });
  doc = await refreshDeploymentAvailability(ctx.orgId, ctx.siteId, doc);

  // Compute waited-time + auto-fail if it's been queued too long.
  const queuedAt = doc.started_at ? new Date(doc.started_at).getTime() : null;
  const queuedFor = queuedAt
    ? Math.floor((Date.now() - queuedAt) / 1000)
    : null;

  if (doc.status === 'queued' && !doc.waiting_for_job_id && queuedFor !== null && queuedFor > QUEUE_TIMEOUT_SECONDS) {
    const finishedAt = new Date().toISOString();
    const patch: Partial<DeployJob> = {
      status: 'failed',
      phase: 'queue_timeout',
      error: `Cloud Tasks worker didn't pick up the job within ${QUEUE_TIMEOUT_SECONDS}s. The queue or worker auth is likely misconfigured. Re-trigger the deploy after checking the deploy-worker route.`,
      finished_at: finishedAt,
    };
    await store.compareAndUpdateDoc<DeployJob>(jobPath, current => current.status === 'queued' && !current.waiting_for_job_id && current.started_at === doc!.started_at, patch as Record<string, unknown>);
    doc = (await store.getDoc<DeployJob>(jobPath)) ?? doc;
  }

  const siteUrls = publicUrlsFor(ctx.site);
  // job.phase and coordinator_observed_at follow the build step's saved progress, read once with build_progress.
  const status = await publicationStatus(ctx.orgId, ctx.siteId, { ...doc, id: jobId });
  return apiResponse(ctx, {
    job: status.job,
    build_progress: status.build_progress,
    // Once the job succeeded: what Typeroll verified and what remains for a reviewer (null until then).
    publication_receipt: publicationReceipt(status.job),
    queued_for_seconds: queuedFor,
    waiting_for_job_id: doc.waiting_for_job_id ?? null,
    supersedes_previous: false,
    // Hint for agents polling: stop after this many seconds in queued
    // — at that point we'll auto-flip to failed anyway, so a poll
    // afterwards returns the terminal state.
    queue_timeout_seconds: doc.waiting_for_job_id ? null : QUEUE_TIMEOUT_SECONDS,
    // When the job deploy_url is null (main-branch deploy), the site's
    // public URL is still available here so agents know where to look.
    site_urls: siteUrls,
  });
};
