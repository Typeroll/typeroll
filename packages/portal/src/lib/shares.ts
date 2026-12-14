// Cross-org site sharing — datastore helpers.
//
// A SiteShare grants an entire org access to a single site owned by a
// different org. Two writes per grant — the canonical record under the
// owner site, and a flat index entry under the recipient org's
// org_share_index/. Readers (requireSiteAccess) discover via the flat
// index then re-fetch the canonical record so a stale or half-written
// index entry can't grant access.

import { randomUUID } from 'node:crypto';
import { paths } from '@typeroll/shared';
import type { Organization, Site, SiteShare, SharePermission } from '@typeroll/shared';
import { getStore } from './datastore';
import { revokeSiteKeysMintedByOrg } from './api-keys';
import { isIdSegment } from './id-segment';
import { rotateSitePreviewEpoch } from './preview-signing';
import { accessDecisions } from './access-provider';
import { assertCoreManagesMembership } from './access-provider/managed';

export const SHARE_PERMISSIONS: SharePermission[] = ['read', 'write', 'admin'];

export type ShareResult = { ok: true; share: SiteShare } | { ok: false; error: string; status: number };

/**
 * Grant another organization access to a site. The one implementation behind
 * the settings UI (/api/sites/{siteId}/shares) and the public API
 * (/api/v1/sites/{siteId}/shares). Callers gate on admin permission on the
 * site first; the grant itself can never exceed `admin`, which is what an
 * admin caller already holds.
 */
export async function createSiteShare(input: {
  ownerOrgId: string;
  siteId: string;
  createdBy: string;
  body: unknown;
}): Promise<ShareResult> {
  // Core's own people management is off while an external access provider decides access.
  assertCoreManagesMembership();
  const body = (input.body && typeof input.body === 'object' ? input.body : {}) as {
    org_id?: unknown; org_slug?: unknown; permission?: unknown; label?: unknown;
  };
  const permission = (body.permission ?? 'write') as SharePermission;
  if (!SHARE_PERMISSIONS.includes(permission)) {
    return { ok: false, error: `permission must be one of: ${SHARE_PERMISSIONS.join(', ')}`, status: 400 };
  }
  const target = await resolveTargetOrg({
    org_id: typeof body.org_id === 'string' ? body.org_id : undefined,
    org_slug: typeof body.org_slug === 'string' ? body.org_slug : undefined,
  });
  if ('error' in target) return { ok: false, error: target.error, status: 400 };

  // Sharing with yourself is meaningless — the owning org already has
  // implicit admin access.
  if (target.orgId === input.ownerOrgId) {
    return { ok: false, error: 'Cannot share a site with its owning organization', status: 400 };
  }

  // Avoid duplicate active shares to the same recipient. An admin can update
  // an existing share; creating a second one just confuses the listing view.
  const existing = await listSharesForSite(input.ownerOrgId, input.siteId);
  if (existing.some((s) => s.shared_with_org_id === target.orgId && !s.revoked_at)) {
    return { ok: false, error: 'This organization already has access to this site', status: 409 };
  }

  const label = typeof body.label === 'string' ? body.label.trim() : '';
  const share: SiteShare = {
    id: randomUUID(),
    site_id: input.siteId,
    owner_org_id: input.ownerOrgId,
    shared_with_org_id: target.orgId,
    permission,
    created_at: Date.now(),
    created_by: input.createdBy,
    label: label || undefined,
  };
  await writeShare(share);
  return { ok: true, share };
}

/** Validate a share change: a new permission level and/or label. */
export function parseShareUpdate(
  body: unknown,
): { permission?: SharePermission; label?: string } | { error: string } {
  const input = (body && typeof body === 'object' ? body : {}) as { permission?: unknown; label?: unknown };
  const permission = input.permission as SharePermission | undefined;
  if (permission !== undefined && !SHARE_PERMISSIONS.includes(permission)) {
    return { error: `permission must be one of: ${SHARE_PERMISSIONS.join(', ')}` };
  }
  if (input.label !== undefined && typeof input.label !== 'string') return { error: 'label must be a string' };
  if (!permission && input.label === undefined) return { error: 'permission or label required' };
  return { permission, label: input.label as string | undefined };
}

/**
 * Write both the canonical share record and the flat-index mirror. The two
 * paths are not atomic in either backend; we always write canonical first
 * so the index can't dangle pointing at a missing record. A failure in the
 * second write leaves a usable share — the owner sees it in their grants
 * list; the recipient just doesn't see it in the "shared with me" list
 * until the index is repaired. Worth a future reconciliation pass.
 */
export async function writeShare(share: SiteShare): Promise<void> {
  const store = getStore();
  const { id, owner_org_id, site_id, shared_with_org_id } = share;
  const { id: _id, ...body } = share;
  await store.setDoc(paths.share(owner_org_id, site_id, id), body as unknown as Record<string, unknown>);
  await store.setDoc(
    paths.sharesWithOrgEntry(shared_with_org_id, id),
    body as unknown as Record<string, unknown>,
  );
}

/**
 * Revoke a share. Soft-deletes the canonical record (sets revoked_at so
 * the owner's audit/history view can still show "this org used to have
 * access") and hard-deletes the flat-index entry so listing shared-in
 * sites stays fast.
 */
export async function revokeShare(
  ownerOrgId: string,
  siteId: string,
  shareId: string,
): Promise<SiteShare | null> {
  // Core's own people management is off while an external access provider decides access.
  assertCoreManagesMembership();
  return endShare(ownerOrgId, siteId, shareId);
}

/**
 * Revoke a share without the people-management check. For the platform's own
 * clean-up (a site transfer past its commit), which must end every access
 * the site had whether or not Core manages people on this deployment: a
 * share left over from before a provider was bound still grants access.
 */
export async function endShare(
  ownerOrgId: string,
  siteId: string,
  shareId: string,
): Promise<SiteShare | null> {
  const store = getStore();
  const canonical = await store.getDoc<SiteShare>(paths.share(ownerOrgId, siteId, shareId));
  if (!canonical) return null;
  const now = Date.now();
  await store.updateDoc(paths.share(ownerOrgId, siteId, shareId), { revoked_at: now });
  await store.deleteDoc(paths.sharesWithOrgEntry(canonical.shared_with_org_id, shareId));
  // Access through the share ends here, including site keys its recipient
  // minted while it held admin (possible before minting became owner-only).
  if (canonical.permission === 'admin') {
    await revokeSiteKeysMintedByOrg(ownerOrgId, siteId, canonical.shared_with_org_id);
  }
  // Preview links its recipient minted end too.
  await rotateSitePreviewEpoch(ownerOrgId, siteId);
  return { ...canonical, revoked_at: now };
}

/**
 * Update an existing share's permission level. Owner-only (callers must
 * gate). Mirrors the change across both the canonical record and the
 * flat-index entry so listings on either side stay in sync.
 */
export async function updateShare(
  ownerOrgId: string,
  siteId: string,
  shareId: string,
  patch: { permission?: SharePermission; label?: string },
): Promise<SiteShare | null> {
  // Core's own people management is off while an external access provider decides access.
  assertCoreManagesMembership();
  const store = getStore();
  const canonical = await store.getDoc<SiteShare>(paths.share(ownerOrgId, siteId, shareId));
  if (!canonical || canonical.revoked_at) return null;
  const update: Record<string, unknown> = {};
  if (patch.permission !== undefined) update.permission = patch.permission;
  if (patch.label !== undefined) update.label = patch.label || undefined;
  if (Object.keys(update).length === 0) return canonical;
  await store.updateDoc(paths.share(ownerOrgId, siteId, shareId), update);
  await store.updateDoc(
    paths.sharesWithOrgEntry(canonical.shared_with_org_id, shareId),
    update,
  );
  // A site key is full admin. Lowering the share below admin also ends the
  // keys its recipient minted while it held admin.
  if (canonical.permission === 'admin' && patch.permission !== undefined && patch.permission !== 'admin') {
    await revokeSiteKeysMintedByOrg(ownerOrgId, siteId, canonical.shared_with_org_id);
  }
  if (patch.permission !== undefined && SHARE_PERMISSIONS.indexOf(patch.permission) < SHARE_PERMISSIONS.indexOf(canonical.permission)) {
    await rotateSitePreviewEpoch(ownerOrgId, siteId);
  }
  return {
    ...canonical,
    permission: patch.permission ?? canonical.permission,
    label: patch.label !== undefined ? patch.label || undefined : canonical.label,
  };
}

/**
 * The shares a caller may list: every share for the owning organization,
 * only its own for an organization the site is shared with (an admin share
 * must not learn who else the owner shares the site with).
 */
export function sharesVisibleTo<T extends Pick<SiteShare, 'shared_with_org_id'>>(
  caller: { is_owner: boolean; session: { orgId?: string } },
  shares: T[],
): T[] {
  if (caller.is_owner) return shares;
  const own = caller.session.orgId;
  return own ? shares.filter(share => share.shared_with_org_id === own) : [];
}

/** List shares granted on a single site (canonical records, including revoked). */
export async function listSharesForSite(
  ownerOrgId: string,
  siteId: string,
): Promise<SiteShare[]> {
  return getStore().listDocs<SiteShare>(paths.shares(ownerOrgId, siteId));
}

/**
 * List active shares pointing at the given recipient org. Returns the
 * flat-index entries; callers wanting the canonical record should
 * re-fetch via paths.share(owner_org_id, site_id, id).
 */
export async function listSharedWithOrg(orgId: string): Promise<SiteShare[]> {
  const all = await getStore().listDocs<SiteShare>(paths.sharesWithOrg(orgId));
  return all.filter((s) => !s.revoked_at);
}

/**
 * Resolve a sharing target to an orgId. v1 accepts a direct org id or a
 * slug; the email-of-user mode the plan mentions is deferred until a real
 * use case asks for it (it needs a global members index).
 */
export async function resolveTargetOrg(
  input: { org_id?: string; org_slug?: string },
): Promise<{ orgId: string; org: Organization } | { error: string }> {
  const store = getStore();
  if (input.org_id) {
    // The id becomes a document path segment: `a/sites/b` would read a site
    // document as an organization.
    if (!isIdSegment(input.org_id)) return { error: 'Target organization not found' };
    const org = await store.getDoc<Organization>(paths.org(input.org_id));
    if (!org) return { error: 'Target organization not found' };
    return { orgId: input.org_id, org };
  }
  if (input.org_slug) {
    if (input.org_slug.length > 128) return { error: 'Target organization not found' };
    // There is no slug → id index. The equality filter lets a store narrow
    // the scan; at worst every organization is read once per share request.
    const [match] = await store.listDocs<Organization>('organizations', {
      filters: [{ field: 'slug', op: '==', value: input.org_slug }],
      limit: 1,
    });
    if (!match || match.slug !== input.org_slug || !isIdSegment(match.id)) return { error: 'Target organization not found' };
    return { orgId: match.id, org: match };
  }
  return { error: 'org_id or org_slug required' };
}

/**
 * Hydrate flat-index share entries into `{ share, site }` pairs by reading
 * each owning site. Used by GET /api/me/shared-sites so the dashboard can
 * render the same Site cards as for owned sites. A share whose underlying
 * site no longer exists is dropped silently — it's a stale index entry the
 * recipient can't act on anyway.
 */
export async function hydrateSharedSites(
  orgId: string,
): Promise<Array<{ share: SiteShare; site: Site & { id: string } }>> {
  // Shares are Core's own grants; with an external access provider none is in effect.
  if (!accessDecisions().managesMembership) return [];
  const shares = await listSharedWithOrg(orgId);
  const out: Array<{ share: SiteShare; site: Site & { id: string } }> = [];
  for (const share of shares) {
    const site = await getStore().getDoc<Site>(paths.site(share.owner_org_id, share.site_id));
    if (!site) continue;
    out.push({ share, site });
  }
  return out;
}

/**
 * hydrateSharedSites for authorization decisions: each flat-index entry is
 * only the discovery hop, and the share it points at is re-read from the
 * owner's canonical record. An entry whose canonical record is missing,
 * revoked or names another site, owner or recipient grants nothing, and the
 * returned permission is the canonical one, never the index copy.
 */
export async function hydrateCanonicalSharedSites(
  orgId: string,
): Promise<Array<{ share: SiteShare; site: Site & { id: string } }>> {
  const out: Array<{ share: SiteShare; site: Site & { id: string } }> = [];
  for (const { share, site } of await hydrateSharedSites(orgId)) {
    const canonical = await getStore().getDoc<SiteShare>(paths.share(share.owner_org_id, share.site_id, share.id));
    if (!canonical || canonical.revoked_at || canonical.owner_org_id !== share.owner_org_id
      || canonical.site_id !== share.site_id || canonical.shared_with_org_id !== orgId
      || !SHARE_PERMISSIONS.includes(canonical.permission)) continue;
    out.push({ share: { ...canonical, id: share.id }, site });
  }
  return out;
}
