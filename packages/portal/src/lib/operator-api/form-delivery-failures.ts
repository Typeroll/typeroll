// Forms that visitors could not send (feature `form_delivery_failures`).
//
// A published form reports it when a visitor cannot send it
// (lib/forms/delivery-failures.ts), and each report writes a
// `form_client_failure` log line. This lists the forms with such reports in
// the last seven days, across Organizations, so an installation's operator
// can see where it happens without reading each site.
//
// Read-only, bounded and resumable: one call reads at most `limit` Sites
// (FAILURE_SITES_PER_CALL by default and at most), over one Site, one
// Organization or all of them, and returns `next`; pass it as `cursor` to
// continue. Only counts cross the binding: no visitor, no answer.

import { paths, type Site } from '@typeroll/shared';
import { getStore, withStore, type ReadWriteStore } from '../datastore';
import { isIdSegment } from '../id-segment';
import { listFormDeliveryFailures } from '../forms/delivery-failures';
import { OperatorApiError, type OperatorFormDeliveryFailuresRequest, type OperatorFormDeliveryFailuresResult } from './contract';

/** Sites one call reads at most. */
export const FAILURE_SITES_PER_CALL = 200;

/** `<organization>/<site>`: the Site a call stopped before. */
function parseCursor(cursor: unknown): { orgId: string; siteId: string } | null {
  if (cursor === undefined || cursor === null || cursor === '') return null;
  const [orgId = '', siteId = '', ...rest] = typeof cursor === 'string' && cursor.length <= 512 ? cursor.split('/') : [];
  if (!isIdSegment(orgId) || !isIdSegment(siteId) || rest.length) throw new OperatorApiError('invalid_request', 'cursor must be the next value of a previous call');
  return { orgId, siteId };
}

export class OperatorFormDeliveryFailures {
  constructor(private readonly store?: () => ReadWriteStore) {}

  private run<T>(work: () => Promise<T>): Promise<T> {
    return this.store ? withStore(this.store(), work) : work();
  }

  listFormDeliveryFailures(request: OperatorFormDeliveryFailuresRequest): Promise<OperatorFormDeliveryFailuresResult> {
    return this.run(async () => {
      const operator = request?.operator;
      if (!operator || typeof operator.id !== 'string' || !operator.id.trim() || operator.id.length > 200) throw new OperatorApiError('invalid_request', 'the acting platform administrator is required');
      const { orgId, siteId } = request;
      if (orgId !== undefined && (typeof orgId !== 'string' || !isIdSegment(orgId))) throw new OperatorApiError('invalid_request', 'invalid organization id');
      if (siteId !== undefined && (typeof siteId !== 'string' || !isIdSegment(siteId) || !orgId)) throw new OperatorApiError('invalid_request', 'a site needs its organization id and a valid site id');
      if (request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1)) throw new OperatorApiError('invalid_request', 'limit must be a positive whole number');
      const budget = Math.min(FAILURE_SITES_PER_CALL, request.limit ?? FAILURE_SITES_PER_CALL);
      const start = parseCursor(request.cursor);
      if (start && ((orgId && start.orgId !== orgId) || (siteId && start.siteId !== siteId))) throw new OperatorApiError('invalid_request', 'cursor belongs to another organization or site');

      const store = getStore();
      const result: OperatorFormDeliveryFailuresResult = { sites: 0, forms: [], next: null };
      const organizations = orgId ? [orgId] : (await store.listDocs<{ id: string }>('organizations')).map(organization => organization.id).sort();
      for (const organization of organizations) {
        if (start && organization < start.orgId) continue;
        const sites = siteId ? [siteId] : (await store.listDocs<Site>(paths.sites(organization))).map(site => site.id).sort();
        for (const site of sites) {
          if (start && organization === start.orgId && site < start.siteId) continue;
          if (result.sites >= budget) { result.next = `${organization}/${site}`; return result; }
          result.sites++;
          for (const failures of await listFormDeliveryFailures(organization, site)) result.forms.push({ org_id: organization, site_id: site, ...failures });
        }
      }
      return result;
    });
  }
}
