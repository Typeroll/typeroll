// Media work of one site that a transfer must not overlap.
//
// While a site transfer executes, the site is frozen (siteTransferFrozen):
// its migration batches and preparation rounds do not start, and upload links
// take no file. Work that started before the freeze is still running, though:
// a migration batch holding its lease, the Organization step that may queue
// this site, a preparation round holding its lease, or a preparation build on
// the Organization's build engine that writes prepared variants into the
// site's storage. A transfer waits for that work before it takes its backup.

import { getStore } from '../datastore';
import { buildTasksPath, type BuildTask } from '../builds/queue';
import { mediaMigrationPaths } from '../publishing/media-migration';
import { mediaPreparationPath, type MediaPreparationJob } from './preparation';

interface MigrationJob { state: 'queued' | 'running' | 'complete' | 'failed'; lease_until: number }

export interface SiteMediaWork { code: string; message: string; details?: Record<string, unknown> }

const inFlight = (task: Pick<BuildTask, 'status'> | null) => task?.status === 'queued' || task?.status === 'running';

/** Media work of one site that is running or has a build in flight right now: a transfer waits for it before taking its backup. Null when idle. */
export async function siteMediaWorkBusy(orgId: string, siteId: string, now = Date.now()): Promise<SiteMediaWork | null> {
  const store = getStore();
  const [siteMigration, organizationMigration, preparation] = await Promise.all([
    store.getDoc<MigrationJob>(mediaMigrationPaths.site(orgId, siteId)),
    store.getDoc<MigrationJob>(mediaMigrationPaths.organization(orgId)),
    store.getDoc<MediaPreparationJob>(mediaPreparationPath(orgId, siteId)),
  ]);
  if (siteMigration?.state === 'running' && siteMigration.lease_until > now) {
    return { code: 'media_migration_running', details: { scope: 'site', lease_until: new Date(siteMigration.lease_until).toISOString() },
      message: 'The site\'s media is being moved to the Organization\'s storage right now. The transfer continues once that batch has finished; see its progress under Publishing → Media storage.' };
  }
  // The Organization step may queue this site's migration while it runs.
  if (organizationMigration?.state === 'running' && organizationMigration.lease_until > now) {
    return { code: 'media_migration_running', details: { scope: 'organization', lease_until: new Date(organizationMigration.lease_until).toISOString() },
      message: 'The Organization\'s media migration is running and may hand work to this site. The transfer continues once it has finished; see its progress under Publishing → Media storage.' };
  }
  if (preparation) {
    // A round holding its lease may enqueue a build or write records any moment.
    if (preparation.lease_until > now) {
      return { code: 'media_preparation_running', details: { lease_until: new Date(preparation.lease_until).toISOString(), ...(preparation.task ? { build_task: preparation.task } : {}) },
        message: 'Images of this site are being prepared right now. The transfer continues once that has finished; see GET media/preparation (MCP get_media_preparation).' };
    }
    // A round's build (state running, with its task) writes prepared variants
    // into the site's storage until it ends. Its records are written after the
    // transfer (runPendingMediaPreparation skips a frozen site), so a build that
    // has ended no longer holds it up; waiting for the job's state would never end.
    if (preparation.task) {
      const task = await store.getDoc<BuildTask>(`${buildTasksPath(orgId)}/${preparation.task}`);
      if (inFlight(task)) {
        return { code: 'media_preparation_running', details: { build_task: preparation.task, build_status: task!.status, completed: task!.media_cursor ?? 0, total: task!.media_total ?? preparation.total ?? 0 },
          message: 'A build is preparing images of this site on the Organization\'s build engine. The transfer continues once that build has finished; see GET media/preparation (MCP get_media_preparation) or Publishing → Builds.' };
      }
    }
  }
  return null;
}
