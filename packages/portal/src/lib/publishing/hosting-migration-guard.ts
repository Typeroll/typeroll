// Who must wait while a hosting migration is open. Kept free of provider
// imports so publishing, domain changes and deletion can check it cheaply.

import { paths, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from './connections';

export type HostingMigrationState = 'copying' | 'preparing' | 'ready' | 'armed' | 'switching' | 'validating' | 'live' | 'proven' | 'handing_over' | 'cleaning' | 'completed' | 'attention' | 'failed' | 'cancelled';

/** A migration in any other state is open: one per site, and it holds domain changes and deletion. */
export const CLOSED_STATES: readonly HostingMigrationState[] = ['completed', 'cancelled'];
/**
 * Publishing waits in these states. Once live (committed) the site publishes
 * to the new project, and cleanup and its proof follow the current
 * publication; only the short cleanup itself holds publishing again. A
 * transfer's move holds it until the site has been handed over: the receiving
 * account serves the copied publication, and the sender would publish to the
 * old project.
 */
export const PUBLISH_HOLDING_STATES: readonly HostingMigrationState[] = ['copying', 'preparing', 'ready', 'armed', 'switching', 'validating', 'proven', 'handing_over', 'cleaning', 'attention'];

type Marker = Site['hosting_migration'] | null | undefined;
export const isOpenMigration = (marker: Marker) => !!marker && !CLOSED_STATES.includes(marker.state as HostingMigrationState);
export const holdsPublishing = (marker: Marker) => !!marker && PUBLISH_HOLDING_STATES.includes(marker.state as HostingMigrationState);

type Refused = 'publish' | 'domain' | 'delete' | 'transfer';

/** Why `what` waits for the site's hosting migration, or null when it need not. */
export function hostingMigrationRefusal(site: Pick<Site, 'hosting_migration'> | null | undefined, what: Refused) {
  const marker = site?.hosting_migration;
  if (!marker || (what === 'publish' ? !holdsPublishing(marker) : !isOpenMigration(marker))) return null;
  const action = { publish: 'Publishing', domain: 'Changing domains', delete: 'Deleting the site', transfer: 'Transferring the site' }[what];
  return {
    code: 'hosting_migration_in_progress' as const,
    message: `${action} waits while this site's hosting migration is ${marker.state}. Finish it (guide_site_hosting_migration), or roll it back or cancel it first.`,
    details: { migration_id: marker.id, state: marker.state, next_tool: 'guide_site_hosting_migration' },
  };
}

/** Whether a site's migration keeps `transferId` from freezing it: any open one, except the transfer's own once it hands the site over. */
export const migrationBlocksTransfer = (marker: Marker, transferId: string) =>
  isOpenMigration(marker) && !(marker!.id === transferId && marker!.state === 'handing_over');

/**
 * Publishing, domain changes, deletion and the site transfer call this; the
 * refusal names the migration's next step. The transfer refuses to be
 * proposed or accepted (an inventory blocker) and to freeze the site; the
 * migration in turn refuses to start while the site is frozen by a transfer.
 */
export function assertNoOpenHostingMigration(site: Pick<Site, 'hosting_migration'> | null | undefined, what: Refused) {
  const refusal = hostingMigrationRefusal(site, what);
  if (refusal) throw new ConnectionError(refusal.message, 409, refusal.code, refusal.details);
}

/** The same check, reading the site: every domain write path calls it, whichever route or tool reached it. */
export async function assertSiteNotMigrating(org: string, site: string, what: Refused) {
  assertNoOpenHostingMigration(await getStore().getDoc<Site>(paths.site(org, site)), what);
}

/** An old Pages project that a committed hosting migration left in place, and the publication it still serves. */
export interface RetainedSourceProject { migration_id: string; hosting_group_id: string; account_id: string; project: string; publication_id: string }

/**
 * A hosting migration moves the website host only. The site's previous
 * addresses (its old generated address, older custom hosts) stay custom
 * domains of the old project and keep serving the copied publication, with
 * that publication's noindex header or a 301 in their zone, until cleanup
 * removes the project. A rolled-back migration (no commit) and one whose
 * cleanup removed the project hold nothing.
 */
export async function retainedSourceProjects(org: string, site: string): Promise<RetainedSourceProject[]> {
  const records = await getStore().listDocs<{ id?: string; state?: string; committed_at?: string | null; source_removed_at?: string | null;
    source?: { hosting_group_id?: string; account_id?: string; project?: string; publication_id?: string } }>(`${paths.site(org, site)}/hosting_migrations`);
  return records.filter(record => record.committed_at && !record.source_removed_at && record.state !== 'cancelled' && record.id && record.source?.project && record.source.account_id && record.source.publication_id)
    .map(record => ({ migration_id: record.id!, hosting_group_id: record.source!.hosting_group_id ?? 'default', account_id: record.source!.account_id!, project: record.source!.project!, publication_id: record.source!.publication_id! }));
}
