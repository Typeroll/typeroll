// Forwarding for pages a transferred site's source still serves.
//
// Published pages carry the Organization in signed tokens: form tokens,
// tickets and continuation state (forms-signing.ts), analytics event tokens
// and app runtime token URLs. The source's deployment keeps serving those
// pages, unchanged, until the target publishes and moves the domain. When a
// token names a site that has moved, the public endpoints look up the
// forwarding hold the transfer left (`site_transfer_holds/{org}:{site}`) and
// continue with the site where it is now. The token was verified first, so
// forwarding only redirects an authentic request.
//
// Forwarding lasts while the source's deployment serves the site (its serving
// snapshot is not released), and ends at the later of
// SITE_TRANSFER_FORWARDING_GRACE_DAYS after the target's first successful
// production publication and SITE_TRANSFER_FORWARDING_RELEASE_MARGIN_DAYS
// after the serving release: by then the target's own pages, with its own
// tokens, serve the site. Until the target publishes, it does not end.

import { ignoreError } from '../runtime/error-log';
import { SITE_TRANSFER_FORWARDING_GRACE_DAYS, SITE_TRANSFER_FORWARDING_RELEASE_MARGIN_DAYS, paths, siteTransferPaths, type DeployJob, type SiteTransferHold } from '@typeroll/shared';
import { getStore } from '../datastore';
import { isIdSegment } from '../id-segment';

/** How often (at most) a forwarding hold looks for the target's first publication. */
const CHECK_INTERVAL_MS = 3_600_000;

export interface ForwardedSite { orgId: string; siteId: string; forwarded: boolean; previousHosts: string[] }

/**
 * Where a site named by a verified token is now. Call it only when the named
 * site does not exist: an existing site is never forwarded.
 */
export async function resolveSiteForwarding(orgId: string, siteId: string, now = Date.now()): Promise<ForwardedSite | null> {
  if (!isIdSegment(orgId) || !isIdSegment(siteId)) return null;
  const store = getStore();
  const path = siteTransferPaths.hold(orgId, siteId);
  const hold = await store.getDoc<SiteTransferHold & { checked_at?: number }>(path);
  if (!hold || hold.kind !== 'forwarding' || !hold.to_org_id || !hold.to_site_id) return null;
  const forward: ForwardedSite = { orgId: hold.to_org_id, siteId: hold.to_site_id, forwarded: true, previousHosts: hold.previous_hosts ?? [] };
  // The source's deployment still serves the site: its pages keep working.
  if (holdServes(hold)) return forward;
  if (hold.retire_after && !(Date.parse(hold.retire_after) > now)) return null;
  if (!hold.retire_after && !((hold.checked_at ?? 0) > now - CHECK_INTERVAL_MS)) {
    const published = await firstPublicationAfter(hold.to_org_id, hold.to_site_id, Date.parse(hold.completed_at ?? hold.created_at));
    const ends = forwardingEnds(hold, published);
    const retireAfter = ends === null ? null : new Date(ends).toISOString();
    await store.updateDoc(path, { checked_at: now, ...(retireAfter ? { retire_after: retireAfter } : {}) }).catch(ignoreError('forwarding/resolveSiteForwarding/updateDoc'));
    if (retireAfter && !(Date.parse(retireAfter) > now)) return null;
  }
  return forward;
}

/**
 * When forwarding ends: the later of the grace period after the target's
 * first publication and the margin after the source's deployment stopped
 * serving. A target that never publishes the site (its domain was given up, as
 * the source confirmed) starts the grace period when the serving stopped. Null
 * while neither has happened (a hold without a serving snapshot only waits for
 * the publication).
 */
export function forwardingEnds(hold: Pick<SiteTransferHold, 'serving' | 'serving_released_at'>, published: number | null): number | null {
  if (published === null && !(hold.serving && hold.serving_released_at)) return null;
  const grace = (published ?? Date.parse(hold.serving_released_at!)) + SITE_TRANSFER_FORWARDING_GRACE_DAYS * 86_400_000;
  if (!hold.serving) return grace;
  if (!hold.serving_released_at) return null;
  return Math.max(grace, Date.parse(hold.serving_released_at) + SITE_TRANSFER_FORWARDING_RELEASE_MARGIN_DAYS * 86_400_000);
}

/** When the target first published the site to production after the transfer, or null. */
export async function firstPublicationAfter(orgId: string, siteId: string, after: number): Promise<number | null> {
  const jobs = await getStore().listDocs<DeployJob>(paths.deploys(orgId, siteId), { filters: [{ field: 'status', op: '==', value: 'succeeded' }] });
  const times = jobs
    .filter(job => job.environment === 'production' && !(job as { dry_run?: boolean }).dry_run)
    .map(job => Date.parse((job as { finished_at?: string }).finished_at ?? job.started_at ?? ''))
    .filter(time => Number.isFinite(time) && time > after);
  return times.length ? Math.min(...times) : null;
}

/**
 * The site a verified public token names: itself when it exists, otherwise
 * where a transfer moved it. Null when neither.
 */
export async function siteForToken<T>(orgId: string, siteId: string): Promise<{ orgId: string; siteId: string; site: T & { id: string }; forwarded: boolean; previousHosts: string[] } | null> {
  const store = getStore();
  const site = await store.getDoc<T>(paths.site(orgId, siteId));
  if (site) return { orgId, siteId, site, forwarded: false, previousHosts: [] };
  const forwarded = await resolveSiteForwarding(orgId, siteId);
  if (!forwarded) return null;
  const moved = await store.getDoc<T>(paths.site(forwarded.orgId, forwarded.siteId));
  return moved ? { orgId: forwarded.orgId, siteId: forwarded.siteId, site: moved, forwarded: true, previousHosts: forwarded.previousHosts } : null;
}

/** A forwarding hold whose source deployment still serves: a serving snapshot that was not released. */
function holdServes(hold: SiteTransferHold | null | undefined): hold is SiteTransferHold & { serving: NonNullable<SiteTransferHold['serving']> } {
  return !!hold && hold.kind === 'forwarding' && !!hold.serving && typeof hold.serving === 'object' && !hold.serving_released_at;
}

/** Forwarding holds of an Organization whose source deployment still serves (serving snapshot present, not released). */
export async function retainedServingHolds(orgId: string): Promise<Array<SiteTransferHold & { id: string }>> {
  if (!isIdSegment(orgId)) return [];
  // The top-level collection of siteTransferPaths.hold().
  const holds = await getStore().listDocs<SiteTransferHold>('site_transfer_holds', {
    filters: [{ field: 'org_id', op: '==', value: orgId }, { field: 'kind', op: '==', value: 'forwarding' }],
  });
  return holds.filter(hold => hold.org_id === orgId && isIdSegment(hold.site_id ?? '') && holdServes(hold));
}

/** The serving snapshot of one moved site, while its source deployment still serves; null otherwise. */
export async function retainedServing(orgId: string, siteId: string): Promise<NonNullable<SiteTransferHold['serving']> | null> {
  if (!isIdSegment(orgId) || !isIdSegment(siteId)) return null;
  const hold = await getStore().getDoc<SiteTransferHold>(siteTransferPaths.hold(orgId, siteId));
  if (!holdServes(hold) || hold.org_id !== orgId || hold.site_id !== siteId) return null;
  return hold.serving;
}
