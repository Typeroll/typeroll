// One way to ask for a publication, for every trigger.
//
// Publications of a site run one at a time. A publication reads the saved
// content when it starts, not when it was asked for, so at most one needs to
// wait behind the running one: it includes everything saved until then.
// Another request joins it instead of adding a build of the same content.

import { paths, type DeployJob } from '@typeroll/shared';
import { generateDocId, getStore } from '../datastore';
import { isDomainPreparation } from './in-flight';
import { getDeployQueue } from './queue';

/** The phase of a publication that waits for the one before it. */
export const WAITING_PHASE = 'waiting for the previous publication';
/** A request nobody has picked up for this long, and that waits for nothing, is not joined. */
const UNCLAIMED_AFTER_MS = 5 * 60_000;
/** Requests that may start a publication ahead of this one before it stops waiting for its turn. */
const CREATE_ATTEMPTS = 5;
/**
 * Names the publication the latest request started. A new publication is
 * created only while this still holds what the request read before it looked
 * for one to join, so of the requests that arrive at the same moment one
 * creates and the others see its publication when they look again.
 */
const latestRequestPath = (orgId: string, siteId: string) => `${paths.site(orgId, siteId)}/publication_slots/latest`;

type RequestedJob = DeployJob & { publication_intent?: string; source_publication?: unknown; git_publication?: { release_branch?: unknown } };

export interface PublicationRequest {
  orgId: string;
  siteId: string;
  versionId: string;
  environment: 'staging' | 'production';
  triggeredBy: string;
  /** The addresses this publication serves, after the person confirmed them. */
  targets?: { targets: unknown; production: boolean };
  acceptMissingMedia?: boolean;
  /** What a person limited to some content types may publish (publishing/content-limit.ts). */
  contentLimit?: DeployJob['content_limit'];
  /** Further fields of a new job. */
  fields?: Record<string, unknown>;
}

export interface RequestedPublication {
  job_id: string;
  /** True when the request joined a publication that had not started. */
  joined: boolean;
  waiting_for_job_id: string | null;
}

/** A publication of the same version that has not read its content yet. */
export function canJoin(job: RequestedJob, request: Pick<PublicationRequest, 'versionId' | 'environment'>, now = Date.now()): boolean {
  return job.status === 'queued' && job.version_id === request.versionId && job.environment === request.environment
    && job.dry_run !== true && !isDomainPreparation(job) && !job.source_publication && !job.git_publication
    && (!!job.waiting_for_job_id || now - (Date.parse(job.started_at ?? '') || 0) < UNCLAIMED_AFTER_MS);
}

const unique = (values: string[]) => [...new Set(values)];
const oldestFirst = (a: RequestedJob, b: RequestedJob) => (a.started_at ?? '').localeCompare(b.started_at ?? '') || a.id.localeCompare(b.id);

function live(request: PublicationRequest) {
  return request.targets ? { targets: request.targets.targets, production: request.targets.production,
    ...(request.targets.production ? { live_domains_confirmed: true } : {}) } : {};
}

async function activeJobs(request: PublicationRequest): Promise<RequestedJob[]> {
  return getStore().listDocs<RequestedJob>(paths.deploys(request.orgId, request.siteId), { filters: [{ field: 'status', op: 'in', value: ['queued', 'running'] }] });
}

/** Requests that may join the same publication ahead of this one before it tries the next. */
const JOIN_ATTEMPTS = 5;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

async function join(request: PublicationRequest, jobs: RequestedJob[]): Promise<RequestedPublication | null> {
  const store = getStore();
  for (const listed of jobs.filter(item => canJoin(item, request)).sort(oldestFirst)) {
    const path = paths.deploy(request.orgId, request.siteId, listed.id);
    let job: RequestedJob | null = listed;
    for (let attempt = 1; job && canJoin(job, request) && attempt <= JOIN_ATTEMPTS; attempt++) {
      const seen: RequestedJob = job;
      // Saved only while the job has not started, so its content is read after this request, and
      // only onto the people and limit this was worked out from, so two who join at once are both kept.
      const joined = await store.compareAndUpdateDoc<RequestedJob>(path,
        current => canJoin(current, request) && same(current.joined_by, seen.joined_by) && same(current.content_limit, seen.content_limit), {
          ...live(request),
          ...(request.acceptMissingMedia ? { accept_missing_media: true } : {}),
          ...(request.triggeredBy === seen.triggered_by ? {} : { joined_by: unique([...(seen.joined_by ?? []), request.triggeredBy]).slice(-20) }),
          // Somebody who may publish everything lifts the limit; two limited people may publish what either may.
          ...(seen.content_limit ? { content_limit: request.contentLimit ? {
            content_types: unique([...seen.content_limit.content_types, ...request.contentLimit.content_types]),
            uploaders: unique([...seen.content_limit.uploaders, ...request.contentLimit.uploaders]),
          } : null } : {}),
        } as Partial<RequestedJob>);
      if (joined) return { job_id: seen.id, joined: true, waiting_for_job_id: seen.waiting_for_job_id ?? null };
      job = await store.getDoc<RequestedJob>(path);
    }
  }
  return null;
}

/** Join the publication that waits, or null when none does. Creates nothing. */
export async function joinWaitingPublication(request: PublicationRequest): Promise<RequestedPublication | null> {
  return join(request, await activeJobs(request));
}

/** Join the publication that waits, or start one. Throws, with the job marked failed, when it cannot be queued. */
export async function requestPublication(request: PublicationRequest): Promise<RequestedPublication> {
  const store = getStore(), { orgId, siteId, versionId, environment } = request;
  const latestPath = latestRequestPath(orgId, siteId);
  let jobId = '', running: RequestedJob | undefined;
  for (let attempt = 1; ; attempt++) {
    // Read before the jobs: a publication created after this changes it, and the write below then fails.
    const latest = await store.getDoc<{ job_id: string }>(latestPath);
    const active = await activeJobs(request);
    const found = await join(request, active);
    if (found) return found;
    running = active.find(job => job.status === 'running' && job.version_id === versionId && job.dry_run !== true && job.phase !== 'awaiting domain cutover approval');
    jobId = generateDocId();
    const path = paths.deploy(orgId, siteId, jobId), data = {
      ...request.fields,
      version_id: versionId, environment, status: 'queued', started_at: new Date().toISOString(), triggered_by: request.triggeredBy,
      ...live(request),
      // Publish without referenced media whose copy failed; their references stay empty.
      ...(request.acceptMissingMedia ? { accept_missing_media: true } : {}),
      // The limit was checked against what is saved now; others can save more while this waits.
      ...(running ? { waiting_for_job_id: running.id, phase: WAITING_PHASE, ...(request.contentLimit ? { content_limit: request.contentLimit } : {}) } : {}),
    };
    // One commit: the job exists exactly when it became the latest request. The job is the
    // first write, so a store that writes one file at a time never names a job that is not there yet.
    if (await store.compareAndReplaceDoc(path, null, data, [{ path: latestPath, data: { job_id: jobId }, expected: latest, replace: true }])) break;
    // Another request started a publication meanwhile: look again and join it.
    if (attempt < CREATE_ATTEMPTS) continue;
    // Requests that cannot join each other (other versions) kept winning. A second publication is harmless, a refused one is not.
    await store.setDoc(path, data);
    break;
  }
  try {
    await getDeployQueue().enqueue({ jobId, orgId, siteId, versionId, environment });
  } catch (error) {
    // The poller then shows the failure instead of a job that is queued forever.
    await store.updateDoc(paths.deploy(orgId, siteId, jobId), {
      status: 'failed', phase: 'enqueue_failed', finished_at: new Date().toISOString(), error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
  return { job_id: jobId, joined: false, waiting_for_job_id: running?.id ?? null };
}
