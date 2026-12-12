// Who must wait while a hosting migration is open. Kept free of provider
// imports so publishing, domain changes and deletion can check it cheaply.

import { paths, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from './connections';

export type HostingMigrationState = 'copying' | 'preparing' | 'ready' | 'armed' | 'switching' | 'validating' | 'live' | 'cleaning' | 'completed' | 'attention' | 'failed' | 'cancelled';

/** A migration in any other state is open: one per site, and it holds domain changes and deletion. */
export const CLOSED_STATES: readonly HostingMigrationState[] = ['completed', 'cancelled'];
/**
 * Publishing waits in these states. Once live (committed) the site publishes
 * to the new project, and cleanup and its proof follow the current
 * publication; only the short cleanup itself holds publishing again.
 */
export const PUBLISH_HOLDING_STATES: readonly HostingMigrationState[] = ['copying', 'preparing', 'ready', 'armed', 'switching', 'validating', 'cleaning', 'attention'];

type Marker = Site['hosting_migration'] | null | undefined;
export const isOpenMigration = (marker: Marker) => !!marker && !CLOSED_STATES.includes(marker.state as HostingMigrationState);
export const holdsPublishing = (marker: Marker) => !!marker && PUBLISH_HOLDING_STATES.includes(marker.state as HostingMigrationState);

/**
 * Publishing, domain changes and deletion call this; the refusal names the
 * migration's next step. `transfer` is for the site transfer to another
 * organization (#305), which does not exist on this branch yet: nothing calls
 * it with `transfer` until that lands. The migration itself already refuses
 * to start while `site.transfer` is set.
 */
export function assertNoOpenHostingMigration(site: Pick<Site, 'hosting_migration'> | null | undefined, what: 'publish' | 'domain' | 'delete' | 'transfer') {
  const marker = site?.hosting_migration;
  if (what === 'publish' ? !holdsPublishing(marker) : !isOpenMigration(marker)) return;
  const action = { publish: 'Publishing', domain: 'Changing domains', delete: 'Deleting the site', transfer: 'Transferring the site' }[what];
  throw new ConnectionError(`${action} waits while this site's hosting migration is ${marker!.state}. Finish it (guide_site_hosting_migration), or roll it back or cancel it first.`, 409, 'hosting_migration_in_progress',
    { migration_id: marker!.id, state: marker!.state, next_tool: 'guide_site_hosting_migration' });
}

/** The same check, reading the site: every domain write path calls it, whichever route or tool reached it. */
export async function assertSiteNotMigrating(org: string, site: string, what: 'publish' | 'domain' | 'delete' | 'transfer') {
  assertNoOpenHostingMigration(await getStore().getDoc<Site>(paths.site(org, site)), what);
}
