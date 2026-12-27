// Creating an Organization and joining one with an invitation: what the
// portal's routes (pages/api/orgs/create.ts, pages/api/orgs/invite/join.ts)
// and the Typeroll app's routes (pages/api/v1/account/) share. The caller has
// already identified the person and limited their requests; a browser route
// then selects the Organization for its session.

import { createHash } from 'node:crypto';
import { paths } from '@typeroll/shared';
import type { Organization, Member } from '@typeroll/shared';
import { getStore } from './datastore';
import { extractTokenFromInput, redeemInvite, verifyInviteToken } from './invite';
import { RESERVED_ORGANIZATION_IDS, slugifyOrgName, resolveUniqueSlug } from './org-slug';
import { initialOrganizationAccess, organizationAccessPolicy } from './organization-access';
import { ORGANIZATION_CREATION_BY_INVITATION, ORGANIZATION_CREATION_REFUSAL, organizationCreationOpen } from './organization-creation';
import { rememberOrganization } from './organization-session';
import { getHostingGroup } from './publishing/hosting-groups';
import { endSiteMembershipsIn } from './site-members';

export interface OnboardingPerson { userId: string; email: string; displayName?: string | null }
/** `orgId` is set when the person now belongs to that Organization. */
export interface OnboardingResult { status: number; body: Record<string, unknown>; orgId?: string }

/** The name a request gave, trimmed; '' when it gave none. */
export const organizationNameFrom = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

/**
 * Create an Organization owned by `person`. `idempotencyKey` (the
 * Idempotency-Key header, else the name) makes a retry finish the same
 * creation instead of starting another.
 */
export async function createOrganization(person: OnboardingPerson, name: string, idempotencyKey: string | null): Promise<OnboardingResult> {
  const { userId, email, displayName } = person;
  if (!name) return { status: 400, body: { error: 'Organization name is required' } };
  if (name.length > 80) return { status: 400, body: { error: 'Organization name must be 80 characters or fewer' } };

  const store = getStore();
  const nonce = idempotencyKey ?? name;
  if (!nonce || nonce.length > 128 || /[\x00-\x1f]/.test(nonce)) return { status: 400, body: { error: 'Invalid Idempotency-Key' } };
  const receiptPath = `organization_creation_requests/${createHash('sha256').update(JSON.stringify([userId, nonce])).digest('hex')}`;
  // ORGANIZATION_CREATION=invited: only the installation's first Organization (lib/organization-creation.ts).
  // A request that was already claimed is the retry of an interrupted creation and is finished below.
  if (!await organizationCreationOpen() && !await store.getDoc(receiptPath)) return { status: 403, body: { error: ORGANIZATION_CREATION_REFUSAL, code: ORGANIZATION_CREATION_BY_INVITATION } };
  // The receipt lives in the global object and the organization in its own,
  // so they cannot share one conditional commit. Claim the request globally
  // first; a claim without `org_id` is an interrupted creation that a retry
  // with the same key resumes.
  if (!await store.createDocIfMissing(receiptPath, { name, org_id: null, created_at: new Date().toISOString() })) {
    const prior = await store.getDoc<{ org_id: string | null; name: string; planned_org_id?: string }>(receiptPath);
    if (!prior || prior.name !== name) return { status: 409, body: { error: 'This creation key belongs to another request.' } };
    // Created, but stopped before the receipt said so: that organization is this request's.
    if (!prior.org_id && prior.planned_org_id && (await store.getDoc<Member>(`${paths.members(prior.planned_org_id)}/${userId}`))?.role === 'owner') {
      prior.org_id = prior.planned_org_id;
      await store.updateDoc(receiptPath, { org_id: prior.org_id });
    }
    if (prior.org_id) {
      if (!await store.getDoc(`${paths.members(prior.org_id)}/${userId}`)) return { status: 409, body: { error: 'This creation key belongs to another request.' } };
      // Finish setup after a failed response without creating another trial.
      await getHostingGroup(prior.org_id);
      await rememberOrganization(userId, prior.org_id);
      return { status: 200, orgId: prior.org_id, body: { ok: true, orgId: prior.org_id, requiresReauth: false, reused: true } };
    }
  }

  // Build a unique slug. List existing orgs to collect taken slugs.
  // In practice the list will be short (per org there's one doc) but we
  // avoid a separate "slug exists?" query by doing this once.
  const slugged = slugifyOrgName(name);
  const baseSlug = RESERVED_ORGANIZATION_IDS.has(slugged) ? `${slugged}-org` : slugged;
  if (!baseSlug) return { status: 400, body: { error: 'Organization name produced an empty slug; please use alphanumeric characters.' } };

  // Check if the base slug is already taken by reading that org doc directly.
  // This is cheaper than listing all orgs and avoids a full collection scan.
  const existing = await store.getDoc<Organization>(paths.org(baseSlug));
  const takenSlugs = new Set<string>(existing ? [baseSlug] : []);

  // Also try a few suffixed variants eagerly if the base is taken.
  if (takenSlugs.has(baseSlug)) {
    for (let i = 2; i <= 10; i++) {
      const c = `${baseSlug}-${i}`;
      const doc = await store.getDoc<Organization>(paths.org(c));
      if (doc) takenSlugs.add(c);
    }
  }

  const orgId = resolveUniqueSlug(baseSlug, takenSlugs);
  const now = new Date().toISOString();

  const serviceAccess = initialOrganizationAccess(organizationAccessPolicy(), new Date(now));

  await store.updateDoc(receiptPath, { planned_org_id: orgId });

  // Reserve the slug atomically so concurrent creators cannot overwrite an organization.
  const created = await store.compareAndReplaceDoc(paths.org(orgId), null, {
    name,
    slug: orgId,
    plan: 'free',
    roles_enforced: true,
    ...(serviceAccess ? { service_access: serviceAccess } : {}),
    created_at: now,
  } satisfies Omit<Organization, 'id'>, [{
    path: `${paths.members(orgId)}/${userId}`, expected: null, replace: true,
    data: { email, role: 'owner', firebase_uid: userId, ...(displayName ? { display_name: displayName } : {}), joined_at: now } satisfies Omit<Member, 'id'>,
  }]);
  if (!created) return { status: 409, body: { error: 'Organization name was just taken. Please try again.' } };
  await store.updateDoc(receiptPath, { org_id: orgId });

  await getHostingGroup(orgId);
  await rememberOrganization(userId, orgId);
  return { status: 200, orgId, body: { ok: true, orgId, requiresReauth: false } };
}

/** Join the Organization an invitation names. `rawToken` is the token or the whole invitation link. */
export async function joinOrganization(person: OnboardingPerson, rawToken: string): Promise<OnboardingResult> {
  if (!rawToken) return { status: 400, body: { error: 'Token is required' } };

  // Accept both bare token strings and full invite URLs.
  const token = extractTokenFromInput(rawToken);

  // Signature first, then the stored invite: revoked, expired, used up or
  // bound to another email address is refused. One use is consumed
  // atomically; an existing member or a retry by the same person uses none.
  const verified = verifyInviteToken(token);
  if (!verified) {
    return { status: 400, body: { error: 'Invalid or expired invite token.' } };
  }

  const { orgId } = verified;
  const store = getStore();

  // Confirm the org exists.
  const org = await store.getDoc<Organization>(paths.org(orgId));
  if (!org) {
    return { status: 404, body: { error: 'The organization this invite belongs to no longer exists.' } };
  }

  // An existing member keeps their role and spends no use. A new member gets
  // the invite's role (redeemInvite sets it from the stored invite).
  const memberPath = `${paths.members(orgId)}/${person.userId}`;
  const member: Omit<Member, 'id'> = {
    email: person.email,
    role: 'editor',
    firebase_uid: person.userId,
    ...(person.displayName ? { display_name: person.displayName } : {}),
    joined_at: new Date().toISOString(),
  };
  const redeemed = await redeemInvite(token, { userId: person.userId, email: person.email }, {
    alreadyMember: !!await store.getDoc<Member>(memberPath),
    memberPath,
    member,
  });
  if (!redeemed.ok) return { status: redeemed.status, body: { error: redeemed.error } };

  // The organization role replaces invitations to single sites. Removing the person from the organization clears
  // them as well, so a failure here leaves nothing behind for good.
  await endSiteMembershipsIn(orgId, person.userId, {
    actor: { kind: 'site_member', userId: person.userId, email: person.email }, via: 'portal', reason: 'Joined the organization',
  }).catch(error => { console.error('[invite] site memberships were not replaced:', error instanceof Error ? error.name : 'unknown error'); });

  await rememberOrganization(person.userId, orgId);
  return { status: 200, orgId, body: { ok: true, orgId, requiresReauth: false } };
}
