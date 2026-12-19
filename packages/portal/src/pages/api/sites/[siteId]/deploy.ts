import { unsavedPublicationTargets } from '../../../../lib/deploy/unsaved';
import { retryPublicationVerification } from '../../../../lib/publishing/verification-retry';
import { retryPublicationUpload } from '../../../../lib/publishing/upload-retry';
import { ConnectionError } from '../../../../lib/publishing/connections';
import { publicationTargets, requireLiveDomainConfirmation } from '../../../../lib/publishing/publication-targets';
// Deploy entry point.
//
// Creates a DeployJob doc, hands the work to the configured DeployQueue,
// returns the job id. The client polls GET /api/sites/{id}/deploys/{jobId}
// for progress.
//
// The actual deploy runs in a separate context:
//   - Local dev / in-process: fire-and-forget Promise (DeployQueue
//     implementation = InProcessQueue).
//   - Self-host production: Firestore queue consumed by SERVICE_ROLE=worker.
//   - Typeroll Cloud: Cloud Tasks enqueues a request to
//     POST /api/internal/deploy-worker (DeployQueue = CloudTasksQueue).
//
// Either way, the job doc is the source of truth for status. Consumers
// (poll route, dashboard, deploy button) don't care which mode is active.

import type { APIRoute } from 'astro';
import { requireSiteAccess, json, requireOrganizationOwnerOrAdmin } from '../../../../lib/access';
import { canPublishSite, canPublishWithinLimit, requireSiteCapability } from '../../../../lib/site-authority';
import { limitedPublishRefusal } from '../../../../lib/publishing/content-limit';
import { contentLimitRefusal } from '../../../../lib/content-limit';
import { getStore } from '../../../../lib/datastore';
import { getDeployQueue } from '../../../../lib/deploy/queue';
import { findActiveDeploy, isDomainPreparation } from '../../../../lib/deploy/in-flight';
import { ARCHIVED_SITE_MESSAGE, isArchivedSite, paths } from '@typeroll/shared';
import type { DeployEnvironment, DeployJob } from '@typeroll/shared';
import { refreshDeploymentAvailability } from '../../../../lib/deploy/availability';
import { publishingReadiness } from '../../../../lib/publishing/readiness';
import { withUploadRecovery } from '../../../../lib/builds/public-progress';
import { withPublicationReceipt } from '../../../../lib/publishing/publication-receipt';

/** Jobs that occupy or will occupy the site (in-flight.ts). */
const ACTIVE_JOBS = { field: 'status', op: 'in' as const, value: ['queued', 'running'] };
const HISTORY_LENGTH = 20;

export const POST: APIRoute = async ({ cookies, params, request, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  // Publishing needs `publish`: admin permission holds it with built-in access; a site member, or a person an
  // external access provider grants it, holds exactly what was granted.
  const { session, site, versionId, owner_org_id } = guard.value;
  // A person limited to some content types publishes while nothing else has changed.
  const limited = await limitedPublishRefusal(guard.value, { orgId: owner_org_id, siteId: site.id, versionId, uploaders: [session.userId] });
  if (limited) return json(limited, 409);
  if (limited === undefined) {
    const adminCheck = requireSiteCapability(guard.value, 'publish', { write: true });
    if (!adminCheck.ok) return adminCheck.response;
  } else if (isArchivedSite(site)) return json({ error: ARCHIVED_SITE_MESSAGE }, 409);

  const body = (await request.json().catch(() => ({}))) as { environment?: DeployEnvironment; allow_unsaved?: boolean; retry_verification_job_id?: string; retry_upload_job_id?: string; approve_cache_zone_id?: string; confirm_live_domains?: boolean; accept_missing_media?: boolean };
  // The same upload retry as POST /api/v1/sites/{siteId}/deploy with { retry_upload_job_id } (retry_publication_upload).
  if (body.retry_upload_job_id !== undefined) {
    // An earlier built site is not what was compared above.
    if (limited === null) return json(contentLimitRefusal(guard.value.content_types!), 403);
    try {
      if (typeof body.retry_upload_job_id !== 'string' || body.retry_verification_job_id !== undefined || body.approve_cache_zone_id !== undefined)
        return json({ error: 'Provide one deployment ID.' }, 400);
      return json(await retryPublicationUpload(owner_org_id, site.id, body.retry_upload_job_id, versionId), 202);
    } catch (error) {
      return json({ error: error instanceof ConnectionError ? error.message : 'Could not retry the publication upload.', code: error instanceof ConnectionError ? error.code : 'upload_retry_failed' }, error instanceof ConnectionError ? error.status : 500);
    }
  }
  if (body.retry_verification_job_id !== undefined) {
    try {
      if (typeof body.retry_verification_job_id !== 'string') return json({ error: 'Provide a deployment ID.' }, 400);
      if (body.approve_cache_zone_id !== undefined) {
        if (typeof body.approve_cache_zone_id !== 'string' || !body.approve_cache_zone_id) return json({ error: 'Provide the exact cache zone ID from the failed job.' }, 400);
        const org = await requireOrganizationOwnerOrAdmin(cookies, 'An organization administrator must approve a zone-wide cache refresh.');
        if (!org.ok) return org.response;
        if (org.value.orgId !== owner_org_id) return json({ error: 'Only the owning organization can refresh this domain zone.' }, 403);
      }
      return json(await retryPublicationVerification(owner_org_id, site.id, body.retry_verification_job_id, versionId, body.approve_cache_zone_id), 202);
    } catch (error) {
      return json({ error: error instanceof ConnectionError ? error.message : 'Could not retry publication verification.', code: error instanceof ConnectionError ? error.code : 'verification_retry_failed' }, error instanceof ConnectionError ? error.status : 500);
    }
  }
  if (body.approve_cache_zone_id !== undefined) return json({ error: 'Cache approval requires an existing failed deployment ID.' }, 400);
  const environment: DeployEnvironment = body.environment === 'staging' ? 'staging' : 'production';

  const store = getStore();
  const readiness = await publishingReadiness(owner_org_id, site.id, versionId);
  if (!readiness.ready) return json({ error: 'Set up Publishing before deploying this site.', code: 'publishing_setup_required', required: readiness.required }, 409);

  // Already building? Hand back the running job instead of starting a second
  // one. Both builds would upload to the same Cloudflare Pages project, so the
  // last to FINISH wins — which is not necessarily the newest content.
  //
  // 200 with the existing id rather than a 409: the client's next move is to
  // poll the job either way, and a double-click should feel like one deploy,
  // not like an error.
  try {
    const existing = findActiveDeploy(
      await store.listDocs<DeployJob>(paths.deploys(owner_org_id, site.id), { filters: [ACTIVE_JOBS] }),
    );
    if (existing) {
      return json({ job_id: existing.id, already_running: true });
    }
  } catch {
    // A site with no deploys yet has no collection. Not a reason to refuse.
  }

  // The Publish controls send confirm_live_domains only after a confirmation naming the live domains.
  const targets = await publicationTargets(owner_org_id, site.id, versionId, environment);
  const unconfirmed = requireLiveDomainConfirmation(targets, { confirm_live_domains: body.confirm_live_domains });
  if (unconfirmed) return json(unconfirmed, 409);

  const unsaved = await unsavedPublicationTargets(owner_org_id, site.id, versionId);
  if (unsaved.length && body.allow_unsaved !== true) return json({
    code: 'unsaved_content', error: 'Pages or shared blocks have unsaved edits. Save or discard them, or explicitly publish the saved content only.',
    unsaved, requires_confirmation: true,
  }, 409);

  const jobId = await store.addDoc(paths.deploys(owner_org_id, site.id), {
    version_id: versionId,
    environment,
    status: 'queued',
    started_at: new Date().toISOString(),
    triggered_by: session.email ?? session.userId ?? 'unknown',
    targets: targets.targets,
    production: targets.production,
    ...(targets.production ? { live_domains_confirmed: true } : {}),
    // Publish without referenced media whose copy failed; their references stay empty.
    ...(body.accept_missing_media === true ? { accept_missing_media: true } : {}),
  });

  try {
    await getDeployQueue().enqueue({
      jobId,
      orgId: owner_org_id,
      siteId: site.id,
      versionId,
      environment,
    });
  } catch (e) {
    // If enqueueing itself fails (Cloud Tasks unreachable, misconfig), mark
    // the job as failed so the poller surfaces it rather than spinning
    // forever in 'queued'.
    await store.updateDoc(paths.deploy(owner_org_id, site.id, jobId), {
      status: 'failed',
      phase: 'enqueue_failed',
      finished_at: new Date().toISOString(),
      error: e instanceof Error ? e.message : String(e),
    });
    return json({ error: 'Failed to enqueue deploy', detail: e instanceof Error ? e.message : 'unknown' }, 500);
  }

  return json({ ok: true, jobId, production: targets.production, live_domains: targets.live_domains, targets: targets.targets });
};

/** Most recent deploy jobs for the site, newest first. Lightweight — just
 *  enough for the dashboard to show "last deploy: 3 min ago, succeeded". */
export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { site, owner_org_id, versionId } = guard.value;

  const store = getStore();
  // The page polls this while a publication runs, and a job carries its whole
  // report: read only what is shown, not the site's entire history.
  const newestFirst = (jobs: DeployJob[]) => jobs.sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? ''));
  const collection = paths.deploys(owner_org_id, site.id);
  const [recent, active] = await Promise.all([
    store.listDocs<DeployJob>(collection, { limit: HISTORY_LENGTH, newest: true }),
    store.listDocs<DeployJob>(collection, { filters: [ACTIVE_JOBS] }),
  ]);
  const sorted = newestFirst(recent);
  const ofVersion = (job: DeployJob) => job.version_id === versionId && !isDomainPreparation(job);
  // A branch may have been published last before everything in the history above.
  const older = recent.length < HISTORY_LENGTH || recent.some(ofVersion) ? [] : await store.listDocs<DeployJob>(collection, { filters: [{ field: 'version_id', op: '==', value: versionId }] });
  const jobs = await Promise.all(sorted.map(async job => withPublicationReceipt(await withUploadRecovery(owner_org_id, site.id, await refreshDeploymentAvailability(owner_org_id, site.id, job)))));
  // Return a job that completed during this request too: the already-rendered
  // page may still have hidden links and must refresh once to show them.
  const resumed = newestFirst(active).find(ofVersion);
  const latest = newestFirst([...recent, ...older]).find(ofVersion);
  const latestJob = latest ? jobs.find(job => job.id === latest.id) ?? withPublicationReceipt(await withUploadRecovery(owner_org_id, site.id, await refreshDeploymentAvailability(owner_org_id, site.id, latest))) : null;
  const activeJob = resumed ? jobs.find(job => job.id === resumed.id) ?? (resumed.id === latestJob?.id ? latestJob : await refreshDeploymentAvailability(owner_org_id, site.id, resumed)) : null;
  // Whether this person may publish (and so retry), with the same rule as POST; the UI hides actions it would refuse.
  // A limited person sees the action; what stops it right now is said when they use it.
  const canPublish = (canPublishSite(guard.value) || canPublishWithinLimit(guard.value)) && !isArchivedSite(site);
  return json({ jobs, active_job: activeJob, latest_job: latestJob, can_publish: canPublish });
};
