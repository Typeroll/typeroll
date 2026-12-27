import { unsavedPublicationTargets } from '../../../../../lib/deploy/unsaved';
import { retryPublicationVerification } from '../../../../../lib/publishing/verification-retry';
import { retryPublicationUpload } from '../../../../../lib/publishing/upload-retry';
import { ConnectionError } from '../../../../../lib/publishing/connections';
import { publicationTargets, requireLiveDomainConfirmation } from '../../../../../lib/publishing/publication-targets';
// POST /api/v1/sites/{siteId}/deploy
//
// Enqueue a deploy of the currently-resolved version (main by default,
// or whatever ?version=<id> resolved to). Returns { job_id } immediately;
// the agent polls GET /v1/sites/{siteId}/deploys/{jobId} for status.
// While another publication of the version runs, at most one waits: a further
// request answers with that job (joined: true), which includes everything
// saved before it starts.
//
// Body (optional): { environment: "production" | "staging" }. Default
// production — staging is reserved for the platform's own internal-test
// environment and isn't usually relevant to customer sites.
//
// A site cut over to a live custom domain publishes to that domain. A real
// deploy then needs confirm_live_domains: true; without it the call returns
// 409 live_domain_confirmation_required with the live URLs and targets.
//
// Publication checks once that every referenced media file is in the site's
// media storage (dry runs too). Files whose copy failed fail the job with
// media_missing and failure.missing_media; accept_missing_media: true
// publishes without them and leaves their references empty.
//
// { retry_upload_job_id } uploads a failed publication's kept built site again
// without building (job.failure.retry names it); { retry_verification_job_id }
// resumes only its public verification.

import type { APIRoute } from 'astro';
import { apiTriggerName } from '../../../../../lib/deploy/triggered-by';
import { apiError, apiResponse, requireApiKey, requireAnyApiKey } from '../../../../../lib/api-auth';
import { getStore } from '../../../../../lib/datastore';
import { getDeployQueue } from '../../../../../lib/deploy/queue';
import { requestPublication, type RequestedPublication } from '../../../../../lib/deploy/request-publication';
import { paths } from '@typeroll/shared';
import type { DeployEnvironment } from '@typeroll/shared';
import { publishingReadiness } from '../../../../../lib/publishing/readiness';
import { privateJson } from '../../../../../lib/publishing/http';
import { limitedPublishRefusal } from '../../../../../lib/publishing/content-limit';
import { contentLimitRefusal } from '../../../../../lib/content-limit';
import { apiSiteAuthority, canPublishSite, requireApiSiteCapability } from '../../../../../lib/site-authority';
import { logError } from '../../../../../lib/runtime/error-log';

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId, { capability: 'publish' });
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  // A person limited to some content types publishes while nothing else has changed.
  const uploaders = [ctx.personalUserId ?? '', `api-key:${ctx.keyPrefix}`];
  const limited = await limitedPublishRefusal(apiSiteAuthority(ctx), { orgId: ctx.orgId, siteId: ctx.siteId, versionId: ctx.versionId, uploaders });
  if (limited) return privateJson(limited, 409);
  // Admin permission holds every capability; a site member needs `publish`.
  if (limited === null) { /* compared above */ } else if (ctx.access === 'site_member') {
    const capable = requireApiSiteCapability(ctx, 'publish');
    if (!capable.ok) return capable.response;
  } else if (!canPublishSite(apiSiteAuthority(ctx))) {
    return apiError('Publishing requires admin permission on the site.', 403);
  }

  const body = (await request.json().catch(() => ({}))) as {
    environment?: DeployEnvironment;
    dry_run?: boolean;
    allow_unsaved?: boolean; retry_verification_job_id?: string; retry_upload_job_id?: string; approve_cache_zone_id?: string;
    confirm_live_domains?: boolean; accept_missing_media?: boolean;
  };
  if (body.retry_upload_job_id !== undefined) {
    // An earlier built site is not what was compared above.
    if (limited === null) return privateJson(contentLimitRefusal(ctx.contentTypes!), 403);
    try {
      if (typeof body.retry_upload_job_id !== 'string' || body.dry_run === true || body.retry_verification_job_id !== undefined || body.approve_cache_zone_id !== undefined)
        return privateJson({ error: 'Provide one deployment ID without dry_run.' }, 400);
      const result = await retryPublicationUpload(ctx.orgId, ctx.siteId, body.retry_upload_job_id, ctx.versionId);
      const response = apiResponse(ctx, result, 202, body);
      response.headers.set('Cache-Control', 'private, no-store');
      return response;
    } catch (error) {
      logError('request_error', error);
      return privateJson({ error: error instanceof ConnectionError ? error.message : 'Could not retry the publication upload.', code: error instanceof ConnectionError ? error.code : 'upload_retry_failed' }, error instanceof ConnectionError ? error.status : 500);
    }
  }
  if (body.retry_verification_job_id !== undefined) {
    try {
      if (typeof body.retry_verification_job_id !== 'string' || body.dry_run === true) return privateJson({ error: 'Provide a deployment ID without dry_run.' }, 400);
      if (body.approve_cache_zone_id !== undefined) {
        if (typeof body.approve_cache_zone_id !== 'string' || !body.approve_cache_zone_id) return privateJson({ error: 'Provide the exact cache zone ID from the failed job.' }, 400);
        const org = await requireAnyApiKey(request);
        if (!org.ok) return org.response;
        if (org.value.tokenSiteId !== null || org.value.tokenOrgId !== ctx.orgId) return apiError('An administrator of the owning organization must approve a zone-wide cache refresh.', 403);
      }
      const result = await retryPublicationVerification(ctx.orgId, ctx.siteId, body.retry_verification_job_id, ctx.versionId, body.approve_cache_zone_id);
      const response = apiResponse(ctx, result, 202, body);
      response.headers.set('Cache-Control', 'private, no-store');
      return response;
    } catch (error) {
      logError('request_error', error);
      return privateJson({ error: error instanceof ConnectionError ? error.message : 'Could not retry publication verification.', code: error instanceof ConnectionError ? error.code : 'verification_retry_failed' }, error instanceof ConnectionError ? error.status : 500);
    }
  }
  if (body.approve_cache_zone_id !== undefined) return privateJson({ error: 'Cache approval requires an existing failed deployment ID.' }, 400);
  const environment: DeployEnvironment = body.environment === 'staging' ? 'staging' : 'production';
  const dryRun = body.dry_run === true;
  const acceptMissingMedia = body.accept_missing_media === true;
  if (!dryRun) {
    const readiness = await publishingReadiness(ctx.orgId, ctx.siteId, ctx.versionId);
    if (!readiness.ready) return privateJson({ error: 'Set up Publishing before deploying this site.', code: 'publishing_setup_required', required: readiness.required }, 409);
  }

  const store = getStore();

  // Publishing to the temporary address ends at cutover: the same publication serves the live domain.
  const targets = await publicationTargets(ctx.orgId, ctx.siteId, ctx.versionId, environment);
  const unconfirmed = requireLiveDomainConfirmation(targets, { dry_run: dryRun, confirm_live_domains: body.confirm_live_domains });
  if (unconfirmed) return privateJson(unconfirmed, 409);

  const unsaved = await unsavedPublicationTargets(ctx.orgId, ctx.siteId, ctx.versionId);
  if (unsaved.length && body.allow_unsaved !== true) return privateJson({
    code: 'unsaved_content', error: 'Pages or shared blocks have unsaved edits. Save or discard them, or explicitly publish the saved content only.',
    unsaved, requires_confirmation: true,
  }, 409);

  // Shown beside the publication; triggered_by stays the machine-readable identity.
  const triggeredByName = await apiTriggerName(ctx);
  const named = triggeredByName ? { triggered_by_name: triggeredByName } : {};
  let job: RequestedPublication;
  try {
    // A dry run publishes nothing: it neither joins a waiting publication nor is joined.
    job = dryRun ? await startDryRun() : await requestPublication({
      orgId: ctx.orgId, siteId: ctx.siteId, versionId: ctx.versionId, environment, triggeredBy: `api-key:${ctx.keyPrefix}`,
      targets, acceptMissingMedia, contentLimit: limited === null ? { content_types: [...ctx.contentTypes!], uploaders } : null,
      fields: { dry_run: false, ...named },
    });
  } catch (error) {
    logError('request_error', error);
    // A refusal says what publishing waits for.
    if (error instanceof ConnectionError && error.status < 500) return privateJson({ error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) }, error.status);
    return apiError('Failed to enqueue deploy', 500);
  }

  async function startDryRun(): Promise<RequestedPublication> {
    const jobId = await store.addDoc(paths.deploys(ctx.orgId, ctx.siteId), {
      version_id: ctx.versionId, environment, status: 'queued', started_at: new Date().toISOString(), triggered_by: `api-key:${ctx.keyPrefix}`, ...named,
      dry_run: true, targets: targets.targets, production: targets.production, ...(acceptMissingMedia ? { accept_missing_media: true } : {}),
    });
    try { await getDeployQueue().enqueue({ jobId, orgId: ctx.orgId, siteId: ctx.siteId, versionId: ctx.versionId, environment, dryRun: true }); }
    catch (e) {
      await store.updateDoc(paths.deploy(ctx.orgId, ctx.siteId, jobId), {
        status: 'failed', phase: 'enqueue_failed', finished_at: new Date().toISOString(), error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
    return { job_id: jobId, joined: false, waiting_for_job_id: null };
  }

  return apiResponse(ctx, {
    job_id: job.job_id,
    // One publication at a time: this one starts when that one has finished, with everything saved until then.
    waiting_for_job_id: job.waiting_for_job_id,
    joined: job.joined,
    version_id: ctx.versionId,
    environment,
    dry_run: dryRun,
    ...(acceptMissingMedia ? { accept_missing_media: true } : {}),
    production: targets.production,
    live_domains: targets.live_domains,
    targets: targets.targets,
  }, 202, body);
};
