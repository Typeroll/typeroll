// What Organizations still keep in the platform's storage (feature
// `platform_storage_leftovers`): a report, and the removal of earlier copies
// that are no longer needed.
//
// Platform storage is temporary. Once an Organization has connected its own
// storage, its files are copied there and verified, and the platform's earlier
// copy is removed after a grace period by the Site's media chain
// (lib/publishing/platform-leftovers.ts). This is the same review, run by a
// platform administrator for what was left behind before that removal
// existed, or to see why something is still there.
//
// A call is a dry run unless `apply` is true: it counts leftovers by provider
// and kind, how many may be removed now and how many are blocked and why, and
// writes and deletes nothing. With `apply` it removes what is eligible, starts
// the grace period of copies that never had one, and asks the Site's media
// chain to move what is still stored on the platform although the
// Organization is connected. A Site left with copies whose grace period is
// still running is put down for its follow-up at that time
// (scheduleSourceCleanup), so they are removed without a second call. `ignoreGrace` (only with `apply`) removes copies
// whose grace period is not over; every other condition still holds.
//
// Only this review weighs earlier copies in the platform's legacy public
// bucket: they go when no publication of the Site can still show the file
// from there, and are `still_published` otherwise.
//
// Bounded and resumable: one call reads at most `limit` pages of media records
// (PLATFORM_LEFTOVER_PAGE records each), over one Site, one Organization or
// all of them, and returns `next`; pass it as `cursor` to continue. Applying
// twice is harmless: a removed copy is marked and never looked for again.
// Bucket names, keys and credentials never cross the binding.

import { paths, type Site } from '@typeroll/shared';
import { getStore, withStore, type ReadWriteStore } from '../datastore';
import { isIdSegment } from '../id-segment';
import { addLeftoverTotals, connectedOrganizationStorage, reviewSiteLeftovers, type LeftoverTotals } from '../publishing/platform-leftovers';
import { logWarning } from '../runtime/error-log';
import { OperatorApiError, type OperatorActor, type OperatorPlatformLeftoversRequest, type OperatorPlatformLeftoversResult } from './contract';

/** Pages of media records one call reads at most. */
export const LEFTOVER_PAGES_PER_CALL = 20;

function operatorOf(operator: OperatorActor | undefined): OperatorActor {
  if (!operator || typeof operator.id !== 'string' || !operator.id.trim() || operator.id.length > 200) {
    throw new OperatorApiError('invalid_request', 'the acting platform administrator is required');
  }
  return { id: operator.id.trim(), email: typeof operator.email === 'string' ? operator.email : null };
}

/** `<organization>/<site>/<media record>`: the Site a call stopped in and where in it; the last two may be empty. */
function parseCursor(cursor: unknown): { orgId: string; siteId: string; after: string } | null {
  if (cursor === undefined || cursor === null || cursor === '') return null;
  if (typeof cursor !== 'string' || cursor.length > 1024) throw new OperatorApiError('invalid_request', 'cursor must be the next value of a previous call');
  const [orgId = '', siteId = '', ...after] = cursor.split('/');
  if (!isIdSegment(orgId) || (siteId && !isIdSegment(siteId)) || after.length > 1 || (after[0] && !isIdSegment(after[0]))) {
    throw new OperatorApiError('invalid_request', 'cursor must be the next value of a previous call');
  }
  return { orgId, siteId, after: after[0] ?? '' };
}

export class OperatorPlatformLeftovers {
  constructor(private readonly store?: () => ReadWriteStore) {}

  private run<T>(work: () => Promise<T>): Promise<T> {
    return this.store ? withStore(this.store(), work) : work();
  }

  reviewPlatformStorageLeftovers(request: OperatorPlatformLeftoversRequest): Promise<OperatorPlatformLeftoversResult> {
    return this.run(async () => {
      const operator = operatorOf(request?.operator);
      const { orgId, siteId } = request;
      if (orgId !== undefined && (typeof orgId !== 'string' || !isIdSegment(orgId))) throw new OperatorApiError('invalid_request', 'invalid organization id');
      if (siteId !== undefined && (typeof siteId !== 'string' || !isIdSegment(siteId) || !orgId)) throw new OperatorApiError('invalid_request', 'a site needs its organization id and a valid site id');
      for (const flag of ['apply', 'ignoreGrace'] as const) {
        if (request[flag] !== undefined && typeof request[flag] !== 'boolean') throw new OperatorApiError('invalid_request', `${flag} must be true or false`);
      }
      const apply = request.apply === true;
      if (request.ignoreGrace === true && !apply) throw new OperatorApiError('invalid_request', 'ignoreGrace only applies together with apply');
      const ignoreGrace = request.ignoreGrace === true;
      if (request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1)) throw new OperatorApiError('invalid_request', 'limit must be a positive whole number');
      const budget = Math.min(LEFTOVER_PAGES_PER_CALL, request.limit ?? LEFTOVER_PAGES_PER_CALL);
      const start = parseCursor(request.cursor);
      if (start && ((orgId && start.orgId !== orgId) || (siteId && start.siteId && start.siteId !== siteId))) throw new OperatorApiError('invalid_request', 'cursor belongs to another organization or site');

      const store = getStore();
      const result: OperatorPlatformLeftoversResult = { dry_run: !apply, ignore_grace: ignoreGrace, organizations: 0, sites: 0, totals: [], by_organization: [], grace_started: 0, migrations_requested: 0, next: null };
      const organizations = orgId ? [orgId] : (await store.listDocs<{ id: string }>('organizations')).map(organization => organization.id).sort();
      let pages = 0;
      for (const organization of organizations) {
        if (start && organization < start.orgId) continue;
        const resumed = start?.orgId === organization ? start : null;
        const sites = siteId ? [siteId] : (await store.listDocs<Site>(paths.sites(organization))).map(site => site.id).sort();
        const summary: OperatorPlatformLeftoversResult['by_organization'][number] = { org_id: organization, connected: Boolean(await connectedOrganizationStorage(organization)), sites: 0, totals: [] };
        for (const site of sites) {
          if (resumed?.siteId && site < resumed.siteId) continue;
          let after: string | null = resumed?.siteId === site && resumed.after ? resumed.after : null;
          let moving = false, dueAt: number | null = null;
          for (;;) {
            if (pages >= budget) { result.next = `${organization}/${site}/${after ?? ''}`; break; }
            const page = await reviewSiteLeftovers(organization, site, { apply, ignoreGrace, includeLegacy: true, after });
            pages++;
            addLeftoverTotals(summary.totals, page.totals);
            result.grace_started += page.grace_started;
            moving ||= page.totals.some(entry => (entry.blocked_by.not_moved ?? 0) > 0);
            if (page.next_due_at !== null) dueAt = Math.min(dueAt ?? page.next_due_at, page.next_due_at);
            after = page.next;
            if (after === null) break;
          }
          // Copies waiting out their grace period, also when the call stops inside this Site:
          // the Site's own follow-up removes them when it is over.
          if (apply && dueAt !== null) {
            try {
              const { scheduleSourceCleanup } = await import('../publishing/media-migration');
              await scheduleSourceCleanup(organization, site, dueAt);
            } catch (error) { logWarning('platform_leftover_follow_up_failed', error, { org_id: organization, site_id: site }); }
          }
          if (result.next) break;
          summary.sites++;
          // Files still stored on the platform although the Organization is connected: the Site's own media chain moves them.
          if (apply && moving) {
            try {
              const { requestMediaMigration } = await import('../publishing/media-migration');
              await requestMediaMigration(organization, site);
              result.migrations_requested++;
            } catch (error) { logWarning('platform_leftover_migration_request_failed', error, { org_id: organization, site_id: site }); }
          }
        }
        if (summary.totals.length) result.by_organization.push(summary);
        addLeftoverTotals(result.totals, summary.totals);
        result.sites += summary.sites;
        if (result.next) break;
        result.organizations++;
      }
      if (apply) {
        console.info(JSON.stringify({ event: 'platform_leftovers_reviewed', operator: operator.id, org_id: orgId ?? null, site_id: siteId ?? null, ignore_grace: ignoreGrace,
          removed: result.totals.reduce((sum: number, entry: LeftoverTotals) => sum + entry.removed, 0), failed: result.totals.reduce((sum: number, entry: LeftoverTotals) => sum + entry.failed, 0),
          grace_started: result.grace_started, next: result.next }));
      }
      return result;
    });
  }
}
