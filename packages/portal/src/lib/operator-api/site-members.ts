// Platform administration of site members: the operator sees who has access
// to a site without being a member of its organization, changes roles and
// capabilities, removes members and revokes invites. It never invites anyone:
// that is the organization's decision.
//
// Every change goes through lib/site-members.ts with a platform_admin actor,
// so the rules (and the audit record on the site, with the reason) are the
// same as in the portal and the public API. The operator writes its own
// platform audit record around the call.

import { withStore, type ReadWriteStore } from '../datastore';
import { isIdSegment } from '../id-segment';
import { listSiteMemberships } from '../site-member-access';
import {
  listOrganizationSiteAccess, listSiteAccess, listSiteMemberAudit, removeSiteMember, revokeSiteInvite,
  siteMemberFailure, updateSiteMember, type SiteMemberActor,
} from '../site-members';
import {
  OperatorApiError, type OperatorSiteMemberChange, type OperatorSiteMemberRef, type OperatorSiteAccess,
  type OperatorOrganizationSiteAccess, type OperatorPersonSiteAccess, type OperatorSiteMemberAudit,
  type OperatorSiteMemberResult, type OperatorActor,
} from './contract';

const REASON_MAX = 500;

function assertIds(...ids: unknown[]): void {
  for (const id of ids) if (typeof id !== 'string' || !isIdSegment(id)) throw new OperatorApiError('invalid_request', 'invalid id');
}

function platformActor(operator: OperatorActor | undefined, reason: unknown): SiteMemberActor {
  if (!operator || typeof operator.id !== 'string' || !operator.id.trim() || operator.id.length > 200) {
    throw new OperatorApiError('invalid_request', 'the acting platform administrator is required');
  }
  if (typeof reason !== 'string' || !reason.trim()) throw new OperatorApiError('invalid_request', 'a reason is required');
  if (reason.length > REASON_MAX) throw new OperatorApiError('invalid_request', `a reason has at most ${REASON_MAX} characters`);
  return { kind: 'platform_admin', id: operator.id.trim(), email: typeof operator.email === 'string' ? operator.email : null, reason: reason.trim() };
}

/** A refusal from the shared rules as a result, so the operator can show it. */
async function outcome<T>(work: () => Promise<T>): Promise<OperatorSiteMemberResult<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    const failure = siteMemberFailure(error);
    if (!failure) throw error;
    return { ok: false, status: failure.status, code: failure.body.code, error: failure.body.error };
  }
}

export class OperatorSiteMembers {
  /**
   * `store` is the operator's injected store, if any; the shared rules read
   * theirs through getStore(), so calls run scoped to it. `now` dates the
   * changes and decides which invites are still active.
   */
  constructor(private readonly store?: () => ReadWriteStore, private readonly now: () => Date = () => new Date()) {}

  private run<T>(work: () => Promise<T>): Promise<T> {
    return this.store ? withStore(this.store(), work) : work();
  }

  private time(): number {
    return this.now().getTime();
  }

  async listSiteMembers(ref: OperatorSiteMemberRef): Promise<OperatorSiteAccess> {
    assertIds(ref?.orgId, ref?.siteId);
    return this.run(() => listSiteAccess({ orgId: ref.orgId, siteId: ref.siteId }, { now: this.time() }));
  }

  async listOrganizationSiteMembers(orgId: string): Promise<OperatorOrganizationSiteAccess> {
    assertIds(orgId);
    return this.run(() => listOrganizationSiteAccess(orgId, { now: this.time() }));
  }

  async listPersonSiteMemberships(userId: string): Promise<OperatorPersonSiteAccess> {
    assertIds(userId);
    const memberships = await this.run(() => listSiteMemberships(userId));
    return {
      sites: memberships.map(entry => ({
        org_id: entry.ownerOrgId, site_id: entry.siteId, site_name: entry.site.name ?? entry.siteId,
        role: entry.grant.role, capabilities: entry.grant.capabilities, added_at: entry.member.added_at,
      })),
    };
  }

  async readSiteMemberAudit(ref: OperatorSiteMemberRef & { limit?: number }): Promise<OperatorSiteMemberAudit> {
    assertIds(ref?.orgId, ref?.siteId);
    const limit = ref.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new OperatorApiError('invalid_request', 'limit must be 1–200');
    return { entries: await this.run(() => listSiteMemberAudit({ orgId: ref.orgId, siteId: ref.siteId }, { limit, now: this.time() })) };
  }

  async updateSiteMember(change: OperatorSiteMemberChange) {
    assertIds(change?.orgId, change?.siteId, change?.userId);
    const actor = platformActor(change.operator, change.reason);
    return this.run(() => outcome(() => updateSiteMember({
      ref: { orgId: change.orgId, siteId: change.siteId }, actor, via: 'operator', userId: change.userId!, now: this.time(),
      body: { ...(change.role !== undefined ? { role: change.role } : {}), ...(change.capabilities !== undefined ? { capabilities: change.capabilities } : {}) },
    })));
  }

  async removeSiteMember(change: OperatorSiteMemberChange) {
    assertIds(change?.orgId, change?.siteId, change?.userId);
    const actor = platformActor(change.operator, change.reason);
    return this.run(() => outcome(() => removeSiteMember({ ref: { orgId: change.orgId, siteId: change.siteId }, actor, via: 'operator', userId: change.userId!, now: this.time() })));
  }

  async revokeSiteMemberInvite(change: OperatorSiteMemberChange) {
    assertIds(change?.orgId, change?.siteId, change?.inviteId);
    const actor = platformActor(change.operator, change.reason);
    return this.run(() => outcome(() => revokeSiteInvite({ ref: { orgId: change.orgId, siteId: change.siteId }, actor, via: 'operator', inviteId: change.inviteId!, now: this.time() })));
  }
}
