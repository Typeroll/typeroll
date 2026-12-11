// Who must wait while a hosting migration is open. Kept free of provider
// imports so publishing, domain changes and deletion can check it cheaply.

import type { Site } from '@typeroll/shared';
import { ConnectionError } from './connections';

export type HostingMigrationState = 'copying' | 'preparing' | 'ready' | 'armed' | 'switching' | 'validating' | 'live' | 'cleaning' | 'completed' | 'attention' | 'failed' | 'cancelled';

/** A migration in any other state is open: one per site, and it holds domain changes, deletion and transfers. */
export const CLOSED_STATES: readonly HostingMigrationState[] = ['completed', 'cancelled'];
/** Publishing waits in these states; once live (committed) it publishes to the new project. */
export const PUBLISH_HOLDING_STATES: readonly HostingMigrationState[] = ['copying', 'preparing', 'ready', 'armed', 'switching', 'validating', 'attention'];

type Marker = Site['hosting_migration'] | null | undefined;
export const isOpenMigration = (marker: Marker) => !!marker && !CLOSED_STATES.includes(marker.state as HostingMigrationState);
export const holdsPublishing = (marker: Marker) => !!marker && PUBLISH_HOLDING_STATES.includes(marker.state as HostingMigrationState);

/** Publishing, domain changes, deletion and transfers call this; the refusal names the migration's next step. */
export function assertNoOpenHostingMigration(site: Pick<Site, 'hosting_migration'> | null | undefined, what: 'publish' | 'domain' | 'delete' | 'transfer') {
  const marker = site?.hosting_migration;
  if (what === 'publish' ? !holdsPublishing(marker) : !isOpenMigration(marker)) return;
  const action = { publish: 'Publishing', domain: 'Changing domains', delete: 'Deleting the site', transfer: 'Transferring the site' }[what];
  throw new ConnectionError(`${action} waits while this site's hosting migration is ${marker!.state}. Finish it (guide_site_hosting_migration), or roll it back or cancel it first.`, 409, 'hosting_migration_in_progress',
    { migration_id: marker!.id, state: marker!.state, next_tool: 'guide_site_hosting_migration' });
}
