// Platform administration of site DNS records (feature `site_dns`): the
// operator sees each site's DNS state, zone quota, records with their
// protection, the DNS log and who has DNS access, and may change records.
//
// Every call goes through lib/publishing/site-dns with a platform_admin
// actor, so protection, scope, quota, versions and the site's audit record
// (with the reason) are exactly those of the portal and the public API. A
// platform administrator never enables DNS or edits protection rules: that
// is the organization's decision. Cloudflare tokens and account ids never
// cross the binding.

import { withStore, type ReadWriteStore } from '../datastore';
import { isIdSegment } from '../id-segment';
import { platformDnsActor } from '../publishing/site-dns/access';
import { siteDnsFailure } from '../publishing/site-dns/errors';
import {
  createSiteDnsRecord, deleteSiteDnsRecord, listOrganizationSiteDns, listSiteDnsAccess, listSiteDnsAudit, listSiteDnsRecords,
  readOrganizationDnsRules, readSiteDnsStatus, updateSiteDnsRecord,
} from '../publishing/site-dns/service';
import {
  OperatorApiError, type OperatorActor, type OperatorSiteDnsChange, type OperatorSiteDnsRef, type OperatorSiteDnsResult,
} from './contract';

const REASON_MAX = 500;

function assertIds(...ids: unknown[]): void {
  for (const id of ids) if (typeof id !== 'string' || !isIdSegment(id)) throw new OperatorApiError('invalid_request', 'invalid id');
}

function operatorOf(operator: OperatorActor | undefined): OperatorActor {
  if (!operator || typeof operator.id !== 'string' || !operator.id.trim() || operator.id.length > 200) {
    throw new OperatorApiError('invalid_request', 'the acting platform administrator is required');
  }
  return { id: operator.id.trim(), email: typeof operator.email === 'string' ? operator.email : null };
}

function reasonOf(reason: unknown): string {
  if (typeof reason !== 'string' || !reason.trim()) throw new OperatorApiError('invalid_request', 'a reason is required');
  if (reason.length > REASON_MAX) throw new OperatorApiError('invalid_request', `a reason has at most ${REASON_MAX} characters`);
  return reason.trim();
}

/** A refusal by the shared DNS rules as a result, so the operator can show it. */
async function outcome<T>(work: () => Promise<T>): Promise<OperatorSiteDnsResult<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    const failure = siteDnsFailure(error);
    if (!failure) throw error;
    return { ok: false, status: failure.status, code: failure.body.code, error: failure.body.error, ...(failure.body.details ? { details: failure.body.details } : {}) };
  }
}

export class OperatorSiteDns {
  constructor(private readonly store?: () => ReadWriteStore) {}

  private run<T>(work: () => Promise<T>): Promise<T> {
    return this.store ? withStore(this.store(), work) : work();
  }

  async readSiteDns(ref: OperatorSiteDnsRef) {
    assertIds(ref?.orgId, ref?.siteId);
    const actor = platformDnsActor(operatorOf(ref.operator), null);
    return this.run(() => outcome(() => readSiteDnsStatus({ orgId: ref.orgId, siteId: ref.siteId }, actor)));
  }

  async listSiteDnsRecords(ref: OperatorSiteDnsRef) {
    assertIds(ref?.orgId, ref?.siteId);
    const actor = platformDnsActor(operatorOf(ref.operator), null);
    return this.run(() => outcome(() => listSiteDnsRecords({ orgId: ref.orgId, siteId: ref.siteId }, actor)));
  }

  async readSiteDnsAudit(ref: OperatorSiteDnsRef & { limit?: number }) {
    assertIds(ref?.orgId, ref?.siteId);
    const limit = ref.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new OperatorApiError('invalid_request', 'limit must be 1–500');
    const actor = platformDnsActor(operatorOf(ref.operator), null);
    return this.run(() => outcome(async () => ({ entries: await listSiteDnsAudit({ orgId: ref.orgId, siteId: ref.siteId }, actor, { limit }) })));
  }

  async listSiteDnsAccess(ref: OperatorSiteDnsRef) {
    assertIds(ref?.orgId, ref?.siteId);
    return this.run(() => outcome(async () => ({ people: await listSiteDnsAccess({ orgId: ref.orgId, siteId: ref.siteId }) })));
  }

  async listOrganizationSiteDns(orgId: string) {
    assertIds(orgId);
    return this.run(() => outcome(async () => {
      const { id: _id, ...protection } = await readOrganizationDnsRules(orgId);
      void _id;
      return { sites: await listOrganizationSiteDns(orgId), protection };
    }));
  }

  async changeSiteDnsRecord(change: OperatorSiteDnsChange) {
    assertIds(change?.orgId, change?.siteId);
    const actor = platformDnsActor(operatorOf(change.operator), reasonOf(change.reason));
    const ref = { orgId: change.orgId, siteId: change.siteId };
    if (change.action === 'create') return this.run(() => outcome(() => createSiteDnsRecord(ref, actor, change.record)));
    if (change.action === 'update') return this.run(() => outcome(() => updateSiteDnsRecord(ref, actor, change.recordId, { ...(change.record ?? {}), record_version: change.version })));
    if (change.action === 'delete') return this.run(() => outcome(() => deleteSiteDnsRecord(ref, actor, change.recordId, change.version)));
    throw new OperatorApiError('invalid_request', 'action is create, update or delete');
  }
}
