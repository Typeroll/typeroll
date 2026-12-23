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

/**
 * A share is an offer until the recipient Organization answers it: `pending`
 * grants nothing, `accepted` grants the share's permission, `declined` is
 * ended. A record without the field was made before shares needed an answer
 * and counts as accepted.
 */
export type ShareAnswer = 'pending' | 'accepted' | 'declined';
/** What the lists show: the answer, or `revoked` once the owner ended it. */
export type ShareState = ShareAnswer | 'revoked';
/** A share as stored: the shared record plus the recipient's answer. */
export type StoredSiteShare = SiteShare & {
  status?: ShareAnswer;
  /** When, and by whom in the recipient Organization, it was accepted or declined. */
  responded_at?: number;
  responded_by?: string;
};

/** Whether the share gives its recipient access now: not ended, and accepted (or from before acceptance existed). */
export function shareGrantsAccess(share: Pick<StoredSiteShare, 'revoked_at' | 'status'>): boolean {
  return !share.revoked_at && (share.status === undefined || share.status === 'accepted');
}

export function shareState(share: Pick<StoredSiteShare, 'revoked_at' | 'status'>): ShareState {
  if (share.status === 'declined') return 'declined';
  if (share.revoked_at) return 'revoked';
  return share.status === 'pending' ? 'pending' : 'accepted';
}

export type ShareResult = { ok: true; share: StoredSiteShare } | { ok: false; error: string; status: number; code?: string };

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
  const existing = (await listSharesForSite(input.ownerOrgId, input.siteId))
    .find((s) => s.shared_with_org_id === target.orgId && !s.revoked_at);
  if (existing) {
    return {
      ok: false, status: 409,
      error: existing.status === 'pending'
        ? 'This organization already has a share of this site waiting for its answer'
        : 'This organization already has access to this site',
    };
  }

  const label = typeof body.label === 'string' ? body.label.trim() : '';
  // An offer: it grants nothing until the recipient accepts it (respondToShare).
  const share: StoredSiteShare = {
    status: 'pending',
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
export async function writeShare(share: StoredSiteShare): Promise<void> {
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
  // So do the credentials of Extensions its recipient installed (possible
  // before installing became owner-only). Whatever the share's level now: it
  // may have been lowered from admin before this was revoked with it.
  await revokeRecipientInstallationCredentials(ownerOrgId, siteId, canonical.shared_with_org_id);
  // Preview links its recipient minted end too.
  await rotateSitePreviewEpoch(ownerOrgId, siteId);
  return { ...canonical, revoked_at: now };
}

/** A pending share as its recipient sees it. Names are text chosen by the sharing side: show them as plain text. */
export interface PendingShareView {
  id: string;
  site_id: string;
  site_name: string;
  owner_org_id: string;
  owner_org_name: string;
  permission: SharePermission;
  created_at: number;
}

const plainName = (value: unknown, fallback: string) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : fallback);

/**
 * The shares offered to `orgId` that it has not answered, each checked
 * against the owner's canonical record. Nothing here grants access.
 */
export async function listPendingShares(orgId: string): Promise<PendingShareView[]> {
  if (!accessDecisions().managesMembership) return [];
  const store = getStore();
  const entries = (await store.listDocs<StoredSiteShare>(paths.sharesWithOrg(orgId)))
    .filter((entry) => entry.status === 'pending' && !entry.revoked_at);
  const out: PendingShareView[] = [];
  for (const entry of entries) {
    if (!isIdSegment(entry.owner_org_id) || !isIdSegment(entry.site_id)) continue;
    const canonical = await store.getDoc<StoredSiteShare>(paths.share(entry.owner_org_id, entry.site_id, entry.id));
    if (!canonical || canonical.revoked_at || canonical.status !== 'pending' || canonical.shared_with_org_id !== orgId
      || !SHARE_PERMISSIONS.includes(canonical.permission)) continue;
    const [site, owner] = await Promise.all([
      store.getDoc<Site>(paths.site(entry.owner_org_id, entry.site_id)),
      store.getDoc<Organization>(paths.org(entry.owner_org_id)),
    ]);
    if (!site) continue;
    out.push({
      id: entry.id, site_id: entry.site_id, site_name: plainName(site.name, entry.site_id),
      owner_org_id: entry.owner_org_id, owner_org_name: plainName(owner?.name, entry.owner_org_id),
      permission: canonical.permission, created_at: canonical.created_at,
    });
  }
  return out.sort((a, b) => b.created_at - a.created_at);
}

/**
 * The recipient Organization's answer to a share. Callers gate on an owner or
 * administrator of `recipientOrgId` first.
 *
 * Accepting makes a pending share take effect. A site id is unique within an
 * Organization only, so the accepted site may share its id with a site the
 * Organization owns or already reaches through another share. That is not
 * refused: each stays reachable by naming its owner (lib/access.ts
 * declaredSiteOwner; the dashboard links do), and refusing would keep an
 * agency from working for two clients whose sites happen to have the same
 * id. The answer says so in `same_site_id`.
 *
 * Declining ends the share, pending or accepted, exactly as a revocation by
 * the owner does, and is recorded as declined for the owner to see. An index
 * entry whose share the owner already ended (or that no record stands behind)
 * is cleared by either answer.
 */
export async function respondToShare(input: {
  recipientOrgId: string;
  shareId: string;
  actorId: string;
  action: 'accept' | 'decline';
}): Promise<ShareResult & { same_site_id?: SameSiteId }> {
  // Core's own people management is off while an external access provider decides access.
  assertCoreManagesMembership();
  const store = getStore();
  const notFound: ShareResult = { ok: false, error: 'Share not found', status: 404 };
  if (!isIdSegment(input.shareId) || !isIdSegment(input.recipientOrgId)) return notFound;
  // The index is only the discovery hop; the owner's record decides.
  const entryPath = paths.sharesWithOrgEntry(input.recipientOrgId, input.shareId);
  const entry = await store.getDoc<StoredSiteShare>(entryPath);
  if (!entry) return notFound;
  const located = isIdSegment(entry.owner_org_id) && isIdSegment(entry.site_id);
  const canonicalPath = located ? paths.share(entry.owner_org_id, entry.site_id, input.shareId) : null;
  const canonical = canonicalPath ? await store.getDoc<StoredSiteShare>(canonicalPath) : null;
  if (!canonicalPath || !canonical || canonical.revoked_at || canonical.shared_with_org_id !== input.recipientOrgId) {
    // A leftover of a share that is over: it grants nothing and there is nothing to answer. Remove it.
    await store.deleteDoc(entryPath);
    if (input.action === 'accept') return notFound;
    return { ok: true, share: { ...entry, id: input.shareId, revoked_at: canonical?.revoked_at ?? Date.now() } };
  }
  const answer = { responded_at: Date.now(), responded_by: input.actorId };

  if (input.action === 'decline') {
    const ended = await endShare(entry.owner_org_id, entry.site_id, input.shareId);
    if (!ended) return notFound;
    await store.updateDoc(canonicalPath, { status: 'declined', ...answer });
    return { ok: true, share: { ...ended, status: 'declined', ...answer } };
  }

  if (canonical.status !== 'pending') {
    return { ok: false, error: 'This share has already been accepted', status: 409, code: 'share_not_pending' };
  }
  // From the owners' records, not the index: a leftover entry is no other site.
  const [ownSite, others] = await Promise.all([
    store.getDoc<Site>(paths.site(input.recipientOrgId, entry.site_id)),
    hydrateCanonicalSharedSites(input.recipientOrgId),
  ]);
  const sameId = [
    ...(ownSite ? [input.recipientOrgId] : []),
    ...others.filter((other) => other.site.id === entry.site_id && other.share.owner_org_id !== entry.owner_org_id).map((other) => other.share.owner_org_id),
  ];
  // Canonical first, as writeShare does: the index never says more than the record.
  await store.updateDoc(canonicalPath, { status: 'accepted', ...answer });
  await store.updateDoc(entryPath, { status: 'accepted', ...answer });
  return {
    ok: true, share: { ...canonical, id: input.shareId, status: 'accepted', ...answer },
    ...(sameId.length ? { same_site_id: {
      organizations: [...new Set(sameId)].sort(),
      message: `Your Organization reaches more than one Site with the id "${entry.site_id}". Open this one from the dashboard, or name its Organization "${entry.owner_org_id}" in the Typeroll-Organization header; without that, `
        + (ownSite ? 'the id opens your own Site.' : 'the id alone is refused as ambiguous.'),
    } } : {}),
  };
}

/** Told on accepting a share whose site id the recipient also reaches elsewhere: the other owners, and how to open this one. */
export interface SameSiteId { organizations: string[]; message: string }

/** What the recipient is told of the share it answered. */
export function shareAnswer(share: StoredSiteShare) {
  return { id: share.id, site_id: share.site_id, owner_org_id: share.owner_org_id, permission: share.permission, state: shareState(share) };
}

/** Loaded on use: the Extension registry is not needed to read or list shares. */
async function revokeRecipientInstallationCredentials(ownerOrgId: string, siteId: string, recipientOrgId: string): Promise<void> {
  const { revokeInstallationCredentialsForOrg } = await import('./extensions/registry');
  await revokeInstallationCredentialsForOrg(ownerOrgId, siteId, recipientOrgId);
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
  const canonical = await store.getDoc<StoredSiteShare>(paths.share(ownerOrgId, siteId, shareId));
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
    await revokeRecipientInstallationCredentials(ownerOrgId, siteId, canonical.shared_with_org_id);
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

/** List shares granted on a single site (canonical records, including revoked, pending and declined). */
export async function listSharesForSite(
  ownerOrgId: string,
  siteId: string,
): Promise<StoredSiteShare[]> {
  return getStore().listDocs<StoredSiteShare>(paths.shares(ownerOrgId, siteId));
}

/** The shares of a site as the lists show them: each with its `state` (pending, accepted, declined or revoked). */
export function withShareState<T extends Pick<StoredSiteShare, 'revoked_at' | 'status'>>(shares: T[]): Array<T & { state: ShareState }> {
  return shares.map((share) => ({ ...share, state: shareState(share) }));
}

/**
 * List the shares in effect for the given recipient org: accepted and not
 * ended. A pending share is not among them (listPendingShares). Returns the
 * flat-index entries; callers wanting the canonical record should
 * re-fetch via paths.share(owner_org_id, site_id, id).
 */
export async function listSharedWithOrg(orgId: string): Promise<StoredSiteShare[]> {
  const all = await getStore().listDocs<StoredSiteShare>(paths.sharesWithOrg(orgId));
  return all.filter(shareGrantsAccess);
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
 * revoked, not accepted or names another site, owner or recipient grants nothing, and the
 * returned permission is the canonical one, never the index copy.
 */
export async function hydrateCanonicalSharedSites(
  orgId: string,
): Promise<Array<{ share: SiteShare; site: Site & { id: string } }>> {
  const out: Array<{ share: SiteShare; site: Site & { id: string } }> = [];
  for (const { share, site } of await hydrateSharedSites(orgId)) {
    const canonical = await getStore().getDoc<StoredSiteShare>(paths.share(share.owner_org_id, share.site_id, share.id));
    if (!canonical || !shareGrantsAccess(canonical) || canonical.owner_org_id !== share.owner_org_id
      || canonical.site_id !== share.site_id || canonical.shared_with_org_id !== orgId
      || !SHARE_PERMISSIONS.includes(canonical.permission)) continue;
    out.push({ share: { ...canonical, id: share.id }, site });
  }
  return out;
}
