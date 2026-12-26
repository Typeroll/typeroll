// The portal Worker: Astro's request handler plus the Durable Object classes
// and entry points the platform binds. Runtime configuration (the document
// store) is registered once per isolate before the first request.

import { DurableObject, WorkerEntrypoint, env } from 'cloudflare:workers';
import { handle } from '@astrojs/cloudflare/handler';
import { setRuntimeStore } from './lib/datastore';
import { setPublicationTemplateLoader } from './lib/publishing/source-tree';
import { setStoreTransferRuntime } from './lib/runtime/store-transfer';
import { cloudflareMigrationTarget, cloudflareStore, storeJurisdiction, storeObject, type DurableObjectNamespaceLike, type StoreEnv } from './lib/runtime/cloudflare-store';
import { runMigrationStep, type MigrationBucket } from './lib/migration/worker-run';
import { getPortalAuth } from './lib/identity/portal-auth';
import { scheduledDocumentStore, type ScheduledDelivery, type ScheduledDocumentStore } from './lib/store/object-scheduler';
import { deliverScheduledWork } from './lib/scheduling/worker';
import { drainObjectOutbox, sweepScheduledObjects } from './lib/scheduling/sweep';
import { createOperatorApi, type OperatorApiMethods } from './lib/operator-api';
import { setSiteHostingRuntime, type SiteHostingMethods } from './lib/publishing/site-hosting';
import { setAccessProviderRuntime } from './lib/access-provider';
import type { AccessProviderMethods } from './lib/access-provider/contract';
import { setLoopbackDispatch } from './lib/runtime/loopback';
import { isPreviewHost, previewHostAllows } from './lib/preview-origin';
import { logError, withMethodErrorLog } from './lib/runtime/error-log';
import { withBackgroundTasks } from './lib/runtime/background-tasks';
import { asInvocation } from './lib/runtime/request-owned';
import { advanceGithubClaimsBackfill, GITHUB_BACKFILL_SCHEDULED_STEPS } from './lib/publishing/connections';
import { registerSiteTransferHook, serviceSiteTransferHook, type SiteTransferHookService } from './lib/site-transfer/hooks';
import { extensionIssuer } from './lib/extensions/auth';
import { conversationObjectName, setChatRuntime, type ChatConversationRpc } from './lib/chat/runtime';

export { ChatConversation } from './lib/chat/conversation-object';

setRuntimeStore(() => cloudflareStore(env as unknown as StoreEnv));
// Sites in the `hosted` mode exist only on a deployment that binds a hosting service.
setSiteHostingRuntime(() => (env as unknown as { SITE_HOSTING?: SiteHostingMethods }).SITE_HOSTING ?? null);
setStoreTransferRuntime(() => {
  const target = cloudflareMigrationTarget(env as unknown as StoreEnv);
  const bucket = (env as unknown as { MIGRATION?: MigrationBucket }).MIGRATION;
  return {
    store: target.store,
    object: name => storeObject(env as unknown as StoreEnv, name),
    migration: bucket ? { bucket, target, auth: () => getPortalAuth() } : null,
  };
});
// This release's frozen publication renderer, shipped as a static asset.
setPublicationTemplateLoader(async () => {
  const assets = (env as unknown as { ASSETS: { fetch(request: Request): Promise<Response> } }).ASSETS;
  const response = await assets.fetch(new Request('https://assets.invalid/_typeroll/publication-template.json'));
  if (!response.ok) throw new Error('This release has no bundled publication renderer');
  return response.text();
});

// A deployment's own records per Organization and site follow a site transfer
// through the optional SITE_TRANSFER_HOOK service (lib/site-transfer/hooks.ts),
// signed with SITE_TRANSFER_HOOK_SIGNING_KEY when it is set (hook-signature.ts).
registerSiteTransferHook('deployment', serviceSiteTransferHook(
  () => (env as unknown as { SITE_TRANSFER_HOOK?: SiteTransferHookService }).SITE_TRANSFER_HOOK ?? null,
  extensionIssuer,
));

// Who may do what in which Organization and Site is decided by an external
// access provider when the optional ACCESS_PROVIDER service is bound
// (lib/access-provider); otherwise by Core's own members and roles.
setAccessProviderRuntime(() => (env as unknown as { ACCESS_PROVIDER?: AccessProviderMethods }).ACCESS_PROVIDER ?? null);

// Conversations with the built-in assistant: one object each, in the store's jurisdiction.
setChatRuntime(() => {
  const portal = env as unknown as PortalEnv;
  if (!portal.CHAT) return null;
  const jurisdiction = storeJurisdiction(portal);
  const namespace = jurisdiction === 'global' || jurisdiction === 'none' ? portal.CHAT : portal.CHAT.jurisdiction('eu');
  return { conversation: key => namespace.get(namespace.idFromName(conversationObjectName(key))) as ChatConversationRpc };
});

// A Worker cannot fetch its own hostname (Cloudflare answers 522), so
// requests to the portal's own origin go through the self binding below.
setLoopbackDispatch(request => (env as unknown as PortalEnv).SCHEDULER.fetch(request));

interface PortalEnv extends StoreEnv {
  /** The conversations of the built-in assistant (lib/chat/conversation-object.ts). */
  CHAT?: DurableObjectNamespaceLike;
  /** EU-jurisdiction bucket holding cutover exports and checkpoints. */
  MIGRATION?: MigrationBucket;
  /** `allow` only during the cutover window. */
  TYPEROLL_MIGRATION?: string;
  /** The hosting service for sites in the `hosted` mode (publishing/site-hosting.ts); absent on most deployments. */
  SITE_HOSTING?: SiteHostingMethods;
  /** A deployment's site transfer hook service (lib/site-transfer/hooks.ts); absent on most deployments. */
  SITE_TRANSFER_HOOK?: SiteTransferHookService;
  /** An external access provider (lib/access-provider/contract.ts); absent on most deployments. */
  ACCESS_PROVIDER?: AccessProviderMethods;
  /** Optional private Ed25519 JWK (with `kid`) that signs the hook's events (lib/site-transfer/hook-signature.ts). */
  SITE_TRANSFER_HOOK_SIGNING_KEY?: string;
  /** Self service binding to the `Scheduler` entrypoint below. */
  SCHEDULER: {
    deliver(delivery: ScheduledDelivery): Promise<void>;
    drainOutbox(object: string): Promise<number>;
    fetch(request: Request): Promise<Response>;
  };
}

/**
 * One SQLite document database: a site, an organization or the global object.
 * Its alarm delivers the object's own due work and drains its outbox through
 * the `Scheduler` entrypoint, so the work runs as an ordinary Worker
 * invocation rather than inside the object.
 */
export class DocumentStore extends DurableObject<PortalEnv> {
  private readonly store: ScheduledDocumentStore;
  constructor(ctx: DurableObjectState, workerEnv: PortalEnv) {
    super(ctx, workerEnv);
    this.store = scheduledDocumentStore(ctx.storage as never, {
      name: ctx.id.name!,
      hooks: {
        deliver: (delivery: ScheduledDelivery) => workerEnv.SCHEDULER.deliver(delivery),
        drainOutbox: (object: string) => workerEnv.SCHEDULER.drainOutbox(object),
      },
    });
  }
  get(path: string) { return this.store.get(path); }
  getMany(paths: string[]) { return this.store.getMany(paths); }
  list(collection: string, opts?: Parameters<ScheduledDocumentStore['list']>[1]) { return this.store.list(collection, opts); }
  listVersioned(collection: string, opts?: Parameters<ScheduledDocumentStore['list']>[1], known?: string) { return this.store.listVersioned(collection, opts, known); }
  commit(preconditions: Parameters<ScheduledDocumentStore['commit']>[0], writes: Parameters<ScheduledDocumentStore['commit']>[1]) { return this.store.commit(preconditions, writes); }
  deleteTree(path: string) { return this.store.deleteTree(path); }
  sequence() { return this.store.sequence(); }
  changedSince(seq: number, root: string, except?: string) { return this.store.changedSince(seq, root, except); }
  exportTree(root: string, afterPath?: string, limit?: number) { return this.store.exportTree(root, afterPath, limit); }
  paths(after?: string, limit?: number) { return this.store.paths(after, limit); }
  alarm() { return this.store.alarm(); }
  wake() { return this.store.wake(); }
}

/**
 * Delivery target for store alarms, and the in-process route for requests to
 * the portal's own origin (lib/runtime/loopback.ts). Reachable only through
 * the SCHEDULER self binding; it has no route on the internet.
 */
export class Scheduler extends WorkerEntrypoint<PortalEnv> {
  // Each call is one invocation: work it starts twice is joined within it, never with another call's (lib/runtime/request-owned.ts).
  deliver(delivery: ScheduledDelivery) { return asInvocation(() => deliverScheduledWork(delivery)); }
  async drainOutbox(object: string) {
    try { return await asInvocation(() => drainObjectOutbox(object)); }
    catch (error) { logError('outbox_drain_failed', error, { object }); throw error; }
  }
  fetch(request: Request) { return withBackgroundTasks(task => this.ctx.waitUntil(task), () => handle(request, this.env as never, this.ctx as never)); }
}

/**
 * The narrow internal API for the operator Worker. Reachable only through the
 * `CORE_API` service binding that the operator's configuration declares; it
 * has no route on the internet.
 */
export class OperatorApi extends WorkerEntrypoint<PortalEnv> implements OperatorApiMethods {
  readonly #api = withMethodErrorLog(createOperatorApi({
    migration: this.env.MIGRATION ? request => runMigrationStep({
      bucket: this.env.MIGRATION!, target: cloudflareMigrationTarget(this.env), auth: () => getPortalAuth(),
      enabled: this.env.TYPEROLL_MIGRATION === 'allow',
    }, request) : undefined,
  }), 'operator_api_failed');
  describe() { return this.#api.describe(); }
  getDocument(...args: Parameters<OperatorApiMethods['getDocument']>) { return this.#api.getDocument(...args); }
  getDocuments(...args: Parameters<OperatorApiMethods['getDocuments']>) { return this.#api.getDocuments(...args); }
  listDocuments(...args: Parameters<OperatorApiMethods['listDocuments']>) { return this.#api.listDocuments(...args); }
  commit(...args: Parameters<OperatorApiMethods['commit']>) { return this.#api.commit(...args); }
  listPeople(...args: Parameters<OperatorApiMethods['listPeople']>) { return this.#api.listPeople(...args); }
  getPerson(...args: Parameters<OperatorApiMethods['getPerson']>) { return this.#api.getPerson(...args); }
  updatePerson(...args: Parameters<OperatorApiMethods['updatePerson']>) { return this.#api.updatePerson(...args); }
  revokePersonCredentials(...args: Parameters<OperatorApiMethods['revokePersonCredentials']>) { return this.#api.revokePersonCredentials(...args); }
  seedE2EPersonas(...args: Parameters<OperatorApiMethods['seedE2EPersonas']>) { return this.#api.seedE2EPersonas(...args); }
  inspectE2EPersonas(...args: Parameters<OperatorApiMethods['inspectE2EPersonas']>) { return this.#api.inspectE2EPersonas(...args); }
  runMigrationStep(...args: Parameters<OperatorApiMethods['runMigrationStep']>) { return this.#api.runMigrationStep(...args); }
  listSiteMembers(...args: Parameters<OperatorApiMethods['listSiteMembers']>) { return this.#api.listSiteMembers(...args); }
  listOrganizationSiteMembers(...args: Parameters<OperatorApiMethods['listOrganizationSiteMembers']>) { return this.#api.listOrganizationSiteMembers(...args); }
  listPersonSiteMemberships(...args: Parameters<OperatorApiMethods['listPersonSiteMemberships']>) { return this.#api.listPersonSiteMemberships(...args); }
  readSiteMemberAudit(...args: Parameters<OperatorApiMethods['readSiteMemberAudit']>) { return this.#api.readSiteMemberAudit(...args); }
  updateSiteMember(...args: Parameters<OperatorApiMethods['updateSiteMember']>) { return this.#api.updateSiteMember(...args); }
  removeSiteMember(...args: Parameters<OperatorApiMethods['removeSiteMember']>) { return this.#api.removeSiteMember(...args); }
  revokeSiteMemberInvite(...args: Parameters<OperatorApiMethods['revokeSiteMemberInvite']>) { return this.#api.revokeSiteMemberInvite(...args); }
  readSiteDns(...args: Parameters<OperatorApiMethods['readSiteDns']>) { return this.#api.readSiteDns(...args); }
  listSiteDnsRecords(...args: Parameters<OperatorApiMethods['listSiteDnsRecords']>) { return this.#api.listSiteDnsRecords(...args); }
  readSiteDnsAudit(...args: Parameters<OperatorApiMethods['readSiteDnsAudit']>) { return this.#api.readSiteDnsAudit(...args); }
  listSiteDnsAccess(...args: Parameters<OperatorApiMethods['listSiteDnsAccess']>) { return this.#api.listSiteDnsAccess(...args); }
  listOrganizationSiteDns(...args: Parameters<OperatorApiMethods['listOrganizationSiteDns']>) { return this.#api.listOrganizationSiteDns(...args); }
  changeSiteDnsRecord(...args: Parameters<OperatorApiMethods['changeSiteDnsRecord']>) { return this.#api.changeSiteDnsRecord(...args); }
  listSiteTransfers(...args: Parameters<OperatorApiMethods['listSiteTransfers']>) { return this.#api.listSiteTransfers(...args); }
  getSiteTransfer(...args: Parameters<OperatorApiMethods['getSiteTransfer']>) { return this.#api.getSiteTransfer(...args); }
  readSiteTransferInventory(...args: Parameters<OperatorApiMethods['readSiteTransferInventory']>) { return this.#api.readSiteTransferInventory(...args); }
  proposeSiteTransfer(...args: Parameters<OperatorApiMethods['proposeSiteTransfer']>) { return this.#api.proposeSiteTransfer(...args); }
  executeSiteTransfer(...args: Parameters<OperatorApiMethods['executeSiteTransfer']>) { return this.#api.executeSiteTransfer(...args); }
  continueSiteTransfer(...args: Parameters<OperatorApiMethods['continueSiteTransfer']>) { return this.#api.continueSiteTransfer(...args); }
  confirmSiteTransferDomainMoved(...args: Parameters<OperatorApiMethods['confirmSiteTransferDomainMoved']>) { return this.#api.confirmSiteTransferDomainMoved(...args); }
  getSiteTransferHookEvent(...args: Parameters<OperatorApiMethods['getSiteTransferHookEvent']>) { return this.#api.getSiteTransferHookEvent(...args); }
  cancelSiteTransfer(...args: Parameters<OperatorApiMethods['cancelSiteTransfer']>) { return this.#api.cancelSiteTransfer(...args); }
  reviewPlatformStorageLeftovers(...args: Parameters<OperatorApiMethods['reviewPlatformStorageLeftovers']>) { return this.#api.reviewPlatformStorageLeftovers(...args); }
  listFormDeliveryFailures(...args: Parameters<OperatorApiMethods['listFormDeliveryFailures']>) { return this.#api.listFormDeliveryFailures(...args); }
}

export default {
  fetch: (request, workerEnv, ctx) => {
    // Gate before Astro/static asset handling as well as inside middleware.
    if (isPreviewHost(new URL(request.url)) && !previewHostAllows(request)) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' } });
    return withBackgroundTasks(task => ctx.waitUntil(task), () => handle(request, workerEnv as never, ctx as never));
  },
  /** Safety net every 5 minutes: wake objects whose alarm is overdue, and finish the GitHub claim backfill. */
  async scheduled(_controller, workerEnv, ctx) {
    ctx.waitUntil(sweepScheduledObjects(object => (storeObject(workerEnv as unknown as StoreEnv, object) as unknown as { wake(): Promise<unknown> }).wake())
      .catch(error => logError('scheduling_sweep_failed', error)));
    // One read once it is complete. Bounded steps; requests that need an unclaimed account advance it too.
    ctx.waitUntil(advanceGithubClaimsBackfill(GITHUB_BACKFILL_SCHEDULED_STEPS).catch(error => logError('github_claim_backfill_failed', error)));
  },
} satisfies ExportedHandler<PortalEnv>;
