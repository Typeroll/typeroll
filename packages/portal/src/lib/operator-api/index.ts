// Entry point of the operator API (see contract.ts for the transport and the
// trust model). Runtime-neutral: nothing here imports `cloudflare:workers`.
// The portal Worker wraps it in a named entrypoint, for example:
//
//   import { WorkerEntrypoint } from 'cloudflare:workers';
//   import { createOperatorApi, type OperatorApiMethods } from './lib/operator-api';
//   export class OperatorApi extends WorkerEntrypoint<Env> implements OperatorApiMethods {
//     #api = createOperatorApi();
//     describe() { return this.#api.describe(); }
//     getDocument(path: string) { return this.#api.getDocument(path); }
//     … one delegating method per name in OPERATOR_API_METHOD_NAMES …
//   }
//
// and only the operator Worker's configuration binds it:
//   services = [{ binding = "CORE_API", service = "<portal script>", entrypoint = "OperatorApi" }]

import { DATA_SCHEMA_VERSION } from '@typeroll/shared';
import { getStore, type ReadWriteStore } from '../datastore';
import { getPortalAuth, type PortalAuth } from '../identity/portal-auth';
import { OPERATOR_API_FEATURES, OPERATOR_API_VERSION, OperatorApiError, type OperatorApiMethods } from './contract';
import { OperatorDocuments } from './documents';
import { OperatorPeople } from './people';
import { OperatorPersonas } from './personas';
import { OperatorSiteMembers } from './site-members';
import { OperatorSiteDns } from './site-dns';
import { OperatorSiteTransfers } from './site-transfers';
import { OperatorPlatformLeftovers } from './platform-leftovers';
import { OperatorFormDeliveryFailures } from './form-delivery-failures';

import type { MigrationStatus, MigrationStepRequest } from '../migration/worker-run';

export * from './contract';
export { commitScope, documentAccess } from './paths';

export interface OperatorApiDeps {
  store?: () => ReadWriteStore;
  auth?: () => PortalAuth | null;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  /** Cutover import steps; present only in the Worker when the migration bucket is bound. */
  migration?: (request: MigrationStepRequest) => Promise<MigrationStatus>;
}

export function createOperatorApi(deps: OperatorApiDeps = {}): OperatorApiMethods {
  const store = deps.store ?? getStore;
  const now = deps.now ?? (() => new Date());
  const env = deps.env ?? process.env;
  const documents = new OperatorDocuments(store);
  const people = new OperatorPeople(store, now);
  const siteMembers = new OperatorSiteMembers(deps.store, now);
  const siteDns = new OperatorSiteDns(deps.store);
  const siteTransfers = new OperatorSiteTransfers(deps.store, env);
  const platformLeftovers = new OperatorPlatformLeftovers(deps.store);
  const formDeliveryFailures = new OperatorFormDeliveryFailures(deps.store);
  const personas = new OperatorPersonas({ store, now, env, auth: deps.auth ?? (() => getPortalAuth(env)) });
  return {
    describe: async () => ({ api: 'typeroll-operator', version: OPERATOR_API_VERSION, data_schema_version: DATA_SCHEMA_VERSION, features: [...OPERATOR_API_FEATURES] }),
    getDocument: path => documents.getDocument(path),
    getDocuments: paths => documents.getDocuments(paths),
    listDocuments: (collection, options) => documents.listDocuments(collection, options),
    commit: request => documents.commit(request),
    listPeople: options => people.listPeople(options),
    getPerson: id => people.getPerson(id),
    updatePerson: update => people.updatePerson(update),
    revokePersonCredentials: id => people.revokePersonCredentials(id),
    seedE2EPersonas: request => personas.seedE2EPersonas(request),
    inspectE2EPersonas: request => personas.inspectE2EPersonas(request),
    listSiteMembers: ref => siteMembers.listSiteMembers(ref),
    listOrganizationSiteMembers: orgId => siteMembers.listOrganizationSiteMembers(orgId),
    listPersonSiteMemberships: userId => siteMembers.listPersonSiteMemberships(userId),
    readSiteMemberAudit: ref => siteMembers.readSiteMemberAudit(ref),
    updateSiteMember: change => siteMembers.updateSiteMember(change),
    removeSiteMember: change => siteMembers.removeSiteMember(change),
    revokeSiteMemberInvite: change => siteMembers.revokeSiteMemberInvite(change),
    readSiteDns: ref => siteDns.readSiteDns(ref),
    listSiteDnsRecords: ref => siteDns.listSiteDnsRecords(ref),
    readSiteDnsAudit: ref => siteDns.readSiteDnsAudit(ref),
    listSiteDnsAccess: ref => siteDns.listSiteDnsAccess(ref),
    listOrganizationSiteDns: orgId => siteDns.listOrganizationSiteDns(orgId),
    changeSiteDnsRecord: change => siteDns.changeSiteDnsRecord(change),
    listSiteTransfers: query => siteTransfers.listSiteTransfers(query),
    getSiteTransfer: ref => siteTransfers.getSiteTransfer(ref),
    readSiteTransferInventory: ref => siteTransfers.readSiteTransferInventory(ref),
    proposeSiteTransfer: change => siteTransfers.proposeSiteTransfer(change),
    executeSiteTransfer: change => siteTransfers.executeSiteTransfer(change),
    continueSiteTransfer: ref => siteTransfers.continueSiteTransfer(ref),
    cancelSiteTransfer: change => siteTransfers.cancelSiteTransfer(change),
    confirmSiteTransferDomainMoved: change => siteTransfers.confirmSiteTransferDomainMoved(change),
    getSiteTransferHookEvent: ref => siteTransfers.getSiteTransferHookEvent(ref),
    reviewPlatformStorageLeftovers: request => platformLeftovers.reviewPlatformStorageLeftovers(request),
    listFormDeliveryFailures: request => formDeliveryFailures.listFormDeliveryFailures(request),
    runMigrationStep: async request => {
      if (!deps.migration) throw new OperatorApiError('not_enabled', 'The migration bucket is not bound on this deployment');
      return deps.migration(request);
    },
  };
}
