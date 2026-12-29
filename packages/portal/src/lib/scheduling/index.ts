import { createHash } from 'node:crypto';
import type { ReadWriteStore } from '../datastore';

export const WORK_COLLECTION = 'scheduled_work';
export type WorkKind = 'page_schedule' | 'site_publish' | 'publication' | 'build_result' | 'build_continue' | 'form_partial_abandoned' | 'form_webhook_retry' | 'organization_access_notice' | 'domain_serving_check' | 'workflow_chunk' | 'deploy_dispatch' | 'media_chain' | 'application_email_queue' | 'app_live_files' | 'site_transfer_upkeep' | 'site_transfer_run' | 'hosting_migration_run' | 'preview_removal';
export interface ScheduledWork {
  kind: WorkKind;
  source: string;
  generation: string;
  due_at: number;
  payload: Record<string, any>;
  lease_until?: number;
  lease_owner?: string | null;
  blocked_by?: string | null;
}
export const isScheduledSource = (p: string) => /^organizations\/[^/]+$/.test(p) || /^organizations\/[^/]+\/build_tasks\/[^/]+$/.test(p) || /^organizations\/[^/]+\/sites\/[^/]+(?:\/versions\/main\/pages\/[^/]+|\/deploys\/[^/]+|\/mail_queues\/[^/]+)?$/.test(p);
export type IndexWrite = { path: string; data: ScheduledWork | null };
export const workPath = (source: string, kind: WorkKind) => `${WORK_COLLECTION}/${createHash('sha256').update(`${kind}:${source}`).digest('hex')}`;
const time = (value: unknown): number => typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN;

/** A transactional secondary index, not a scanner over customer content. */
export function scheduledIndexWrites(source: string, before: any, after: any, now = Date.now()): IndexWrite[] {
  if (/^organizations\/[^/]+$/.test(source)) {
    return [7, 1, 0].flatMap(days => {
      const period = after?.service_access?.initial_period;
      const end = time(period?.ends_at);
      const path = workPath(`${source}/access-notices/${days}`, 'organization_access_notice');
      const data = Number.isFinite(end) && !after?.service_access?.override ? {
        kind: 'organization_access_notice' as const, source, due_at: end - days * 86400000,
        generation: createHash('sha256').update(`${source}:${end}:${days}`).digest('hex'),
        payload: { ends_at: period.ends_at, days_before: days }, lease_until: 0, lease_owner: null,
      } : null;
      if (before !== undefined) {
        const previous = scheduledIndexWrites(source, undefined, before, now).find(w => w.path === path)?.data;
        if (previous?.generation === data?.generation) return [];
      }
      return [{ path, data }];
    });
  }
  let kind: WorkKind, due = NaN, payload: Record<string, any> = {};
  if (/^organizations\/[^/]+\/sites\/[^/]+\/mail_queues\/[^/]+$/.test(source)) {
    kind = 'application_email_queue';
    if (after?.next_at !== null && Number.isFinite(after?.next_at)) due = after.next_at;
    payload = { queue_id: source.split('/').at(-1), installation_id: after?.installationId ?? null, wake_revision: after?.wake_revision ?? null };
  } else if (/^organizations\/[^/]+\/build_tasks\/[^/]+$/.test(source)) {
    kind = after?.status === 'queued' && after?.attempt > 0 ? 'build_continue' : 'build_result';
    // Running builds have no estimated restart time. Only a terminal result
    // creates the next link in the publication chain.
    if (after && (['completed', 'failed', 'cancelled'].includes(after.status) || kind === 'build_continue')) due = after.completed_at ?? after.created_at;
    payload = { identity: after?.identity ?? null, status: after?.status ?? null, attempt: after?.attempt ?? 0, cursor: after?.media_cursor ?? 0 };
  } else if (/^organizations\/[^/]+\/sites\/[^/]+\/versions\/main\/pages\/[^/]+$/.test(source)) {
    kind = 'page_schedule';
    const dates = [after?.status !== 'published' ? time(after?.publish_at) : NaN, after?.status === 'published' ? time(after?.unpublish_at) : NaN].filter(Number.isFinite);
    if (dates.length) due = Math.min(...dates);
    payload = { publish_at: after?.publish_at ?? null, unpublish_at: after?.unpublish_at ?? null, status: after?.status ?? null };
  } else if (/^organizations\/[^/]+\/sites\/[^/]+$/.test(source)) {
    kind = 'site_publish';
    const pending = time(after?.pending_deploy_at);
    const scheduled = time(after?.scheduled_publish_pending_at);
    const dates = [after?.auto_deploy?.enabled ? pending + (after.auto_deploy.debounce_minutes ?? 15) * 60000 : NaN, scheduled].filter(Number.isFinite);
    if (dates.length) due = Math.min(...dates);
    payload = { pending_deploy_at: after?.pending_deploy_at ?? null, scheduled_publish_pending_at: after?.scheduled_publish_pending_at ?? null, pending_deploy_revision: after?.pending_deploy_revision ?? null, scheduled_publish_revision: after?.scheduled_publish_revision ?? null };
  } else if (/^organizations\/[^/]+\/sites\/[^/]+\/deploys\/[^/]+$/.test(source)) {
    kind = 'publication';
    if (after && after.phase !== 'awaiting domain cutover approval') {
      if (['queued', 'running'].includes(after.status)) {
        // Persisted checkpoints are immediate events. A build wait deliberately
        // has no due time: its authenticated terminal result continues the job.
        due = time(after.continuation?.due_at);
      } else if (['succeeded', 'failed'].includes(after.status)) {
        due = time(after.finished_at ?? after.started_at);
      }
      payload = { version_id: after.version_id, environment: after.environment, dry_run: after.dry_run === true,
        token: after.continuation?.token ?? 'initial', terminal: ['succeeded', 'failed'].includes(after.status) };
    }
  } else return [];
  const path = workPath(source, kind === 'build_continue' ? 'build_result' : kind);
  const data = Number.isFinite(due) ? {
    kind, source, due_at: due,
    generation: createHash('sha256').update(JSON.stringify({ kind, source, due, payload })).digest('hex'), payload,
    lease_until: 0, lease_owner: null,
  } satisfies ScheduledWork : null;
  if (before !== undefined) {
    const previous = scheduledIndexWrites(source, undefined, before, now)[0]?.data;
    if (previous?.generation === data?.generation) return [];
  }
  return [{ path, data }];
}

/** Delivery is an acceleration; the committed index survives a transport outage. */
export async function notifyScheduledWrites(writes: IndexWrite[]): Promise<void> {
  if (!writes.some(w => w.data)) return;
  try {
    const { deliverCommitted } = await import('./transport');
    await deliverCommitted(writes);
  } catch { console.warn('[scheduled-work] delivery pending; durable event retained'); }
}

export interface WorkInput {
  kind: WorkKind;
  source: string;
  due_at: number;
  payload: Record<string, any>;
  /** Defaults to a digest of the kind, source, due time and payload. */
  generation?: string;
}

/**
 * Write the one scheduled-work entry of (kind, source) in the source's own
 * store object, replacing a pending one, and hand it to the transport.
 * `dedupe` keeps an entry that already has this generation (pending or done),
 * so repeating the same request never delivers it twice. Returns whether it wrote.
 */
export async function putScheduledWork(input: WorkInput, opts: { store?: ReadWriteStore; dedupe?: boolean } = {}): Promise<boolean> {
  const { kind, source, due_at, payload } = input;
  const generation = input.generation ?? createHash('sha256').update(JSON.stringify({ kind, source, due: due_at, payload })).digest('hex');
  const path = workPath(source, kind);
  const store = opts.store ?? (await (await import('./objects')).workLocation(source)).store;
  if (opts.dedupe && (await store.getDoc<ScheduledWork>(path))?.generation === generation) return false;
  const work: ScheduledWork = { kind, source, generation, due_at, payload, lease_until: 0, lease_owner: null, blocked_by: null };
  await store.setDoc(path, work as unknown as Record<string, unknown>);
  await notifyScheduledWrites([{ path, data: work }]);
  return true;
}
