// Turn a demo site into an ordinary site. The one implementation behind the
// portal's session route (/api/sites/{siteId}/promote, the "Make it a website"
// button on the Site overview) and the public API route
// (/api/v1/sites/{siteId}/promote, MCP `promote_demo_site`), so a person and
// an agent get the same rules and the same answers.
//
// A demo is an ordinary site with one marker (`Site.kind: "demo"`), so
// promoting it only clears the marker: content, publications, domains and
// access stay exactly as they are, and the site moves from Dashboard › Demo
// sites to the main list. There is no way back, by design: nothing needs one.
//
// Authorization is the caller's job and the same as archiving (owner
// organization, admin): requireSiteLifecycleChange / requireApiSiteLifecycleChange.

import { ARCHIVED_SITE_MESSAGE, SITE_TRANSFER_FROZEN_MESSAGE, isArchivedSite, isDemoSite, paths, siteTransferFrozen } from '@typeroll/shared';
import type { Site } from '@typeroll/shared';
import { getStore } from './datastore';

export interface SitePromotionOutcome {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Promote `site` when it is a demo. Idempotent: an ordinary site (or a demo
 * promoted by an earlier request) answers 200 with `promoted: false`, so a
 * retried request or a double-submitted form does not read as a failure.
 * An archived demo is refused: restore it first, like every other change.
 */
export async function promoteDemoSite(input: { ownerOrgId: string; site: Site & { id: string } }): Promise<SitePromotionOutcome> {
  const { ownerOrgId, site } = input;
  if (!isDemoSite(site)) return { status: 200, body: { site: site.id, kind: 'site', promoted: false } };
  if (isArchivedSite(site)) return { status: 409, body: { error: ARCHIVED_SITE_MESSAGE, code: 'site_archived' } };
  if (siteTransferFrozen(site)) return { status: 409, body: { error: SITE_TRANSFER_FROZEN_MESSAGE, code: 'site_transfer_in_progress' } };
  // `null` rather than a deleted key so the write is a plain field update on every datastore backend.
  await getStore().updateDoc(paths.site(ownerOrgId, site.id), { kind: null });
  return { status: 200, body: { site: site.id, kind: 'site', promoted: true } };
}

/** Where a plain form post from the Site overview returns to, with the outcome. */
export function promotionReturnUrl(siteId: string, ok: boolean): string {
  return `/app/sites/${encodeURIComponent(siteId)}?promoted=${ok ? '1' : 'failed'}`;
}
