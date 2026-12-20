import { logSkipped } from '../runtime/error-log';
import workerSource from './transfer-worker.mjs?raw';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { getStore } from '../datastore';
import { ConnectionError, getConnection, openCredentials, sealCredentials } from '../publishing/connections';
import { cloudflareClient, type CloudflareStoredCredentials } from '../publishing/cloudflare-oauth';
import { claimCloudflareResource, mediaTransferWorkerName } from '../publishing/cloudflare-account-claims';
import { ProviderError } from '../publishing/providers.mjs';
import { approvesInCloudflare, clearWorkersScriptsDenied, isCloudflareDenial, recordWorkersScriptsDenied, workersScriptsStep } from '../publishing/cloudflare-permission-issue';
import { withoutRedirects } from '../net/no-redirect.mjs';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const sourceHash = hash(workerSource);
const path = (org: string) => `organizations/${org}/publishing_private/media_transfer`;
interface Configuration { connection_revision?: string; state: 'preparing' | 'ready' | 'error'; account_id: string; origin: string; name: string; url: string; source_hash: string; encrypted_credentials: string; lease: string | null; lease_until: number; error?: string | null; error_code?: string | null }
export interface TransferService { url: string; secret: string }

/**
 * What to run when the transfer Worker cannot be recreated automatically.
 * The same action as Publishing → Media storage → recheck.
 */
export const TRANSFER_RECHECK_ACTION = {
  method: 'POST', path: '/api/v1/publishing/media-migration', body: { action: 'prepare_transfer', recheck: true },
  mcp_tool: 'retry_organization_media_migration', mcp_arguments: { prepare_transfer: true }, requires: 'organization API key',
} as const;
const RECHECK_INSTRUCTION = 'Run prepare_transfer with recheck: true (POST /api/v1/publishing/media-migration {"action":"prepare_transfer","recheck":true} with an organization API key, MCP retry_organization_media_migration with prepare_transfer: true, or Publishing → Media storage), then retry.';

/**
 * One signed health request to a deployed transfer Worker. `missing` means
 * nothing answered at its address: workers.dev returns 404 when the script was
 * deleted or its workers.dev route was turned off, whereas the Worker itself
 * answers every signed POST /health. Anything else that is not a valid,
 * current answer is `unhealthy`.
 */
export async function probeTransferService(service: TransferService): Promise<'healthy' | 'missing' | 'unhealthy'> {
  const health = JSON.stringify({ protocol: 1, id: randomUUID(), expires_at: Date.now() + 90000 });
  try {
    const response = await withoutRedirects()(service.url.replace(/\/transfer$/, '/health'), { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json', 'x-typeroll-signature': createHmac('sha256', service.secret).update(health).digest('hex') }, body: health });
    const text = await response.text(), supplied = response.headers.get('x-typeroll-signature');
    if (response.status === 404) return 'missing';
    const healthy = response.ok && text.length < 1024 && /^[a-f0-9]{64}$/.test(supplied ?? '') && timingSafeEqual(Buffer.from(supplied!, 'hex'), createHmac('sha256', service.secret).update(text).digest()) && JSON.parse(text).worker_sha === sourceHash && JSON.parse(text).id === JSON.parse(health).id;
    return healthy ? 'healthy' : 'unhealthy';
  } catch (error) { logSkipped('transfer-service/probeTransferService/withoutRedirects', error); return 'unhealthy'; }
}

/** Repairs running in this process, by organization: concurrent copies that find the Worker missing share one. */
const repairs = new Map<string, Promise<TransferService>>();
/**
 * Recreate a transfer Worker that is missing in the organization's Cloudflare
 * account (deleted out of band), exactly as prepare_transfer with recheck
 * does. Callers repair at most once per request. When it cannot be recreated
 * (Cloudflare permission, a name conflict, storage changed), the refusal is
 * media_transfer_worker_missing and names the action to run.
 */
export function repairTransferService(org: string): Promise<TransferService> {
  const running = repairs.get(org);
  if (running) return running;
  const repair = customerTransferService(org, true).catch(error => {
    const cause = error instanceof ConnectionError ? error : null;
    throw new ConnectionError(`The organization’s media transfer Worker is missing in Cloudflare and Typeroll could not recreate it${cause ? `: ${cause.message}` : '.'} ${RECHECK_INSTRUCTION}`,
      // Missing permission or a name conflict needs someone to act (409); a setup Cloudflare did not finish may pass (503).
      ['media_transfer_setup_pending', 'media_transfer_setup_failed'].includes(cause?.code ?? 'media_transfer_setup_failed') ? 503 : 409, 'media_transfer_worker_missing',
      { upstream_status: 404, worker_code: null, repair_code: cause?.code ?? 'media_transfer_setup_failed', action: TRANSFER_RECHECK_ACTION });
  }).finally(() => repairs.delete(org));
  repairs.set(org, repair);
  return repair;
}
/** The refusal when the Worker still does not answer after it was recreated in this request. */
export function transferWorkerStillMissing(): ConnectionError {
  return new ConnectionError(`The organization’s media transfer Worker was recreated in Cloudflare but its address still answers HTTP 404. ${RECHECK_INSTRUCTION}`, 503, 'media_transfer_worker_missing',
    { upstream_status: 404, worker_code: null, repair_code: null, action: TRANSFER_RECHECK_ACTION });
}

/**
 * prepare_transfer: set up the Worker, or with `recheck` redeploy it. Without
 * `recheck` a Worker recorded as ready is asked once whether it still answers;
 * one that was deleted in Cloudflare is recreated.
 */
export async function prepareTransferService(org: string, recheck: boolean): Promise<TransferService> {
  if (recheck) return customerTransferService(org, true);
  const service = await customerTransferService(org);
  return await probeTransferService(service) === 'missing' ? repairTransferService(org) : service;
}
export async function transferServiceStatus(org: string) {
  const [config, connection] = await Promise.all([getStore().getDoc<Configuration>(path(org)), getConnection(org, 'cloudflare')]);
  if (!connection.media_ready || connection.status !== 'connected') return { state: 'storage_required', message: 'Connect R2 to copy and verify files in your Cloudflare account.' };
  if (!config || config.account_id !== connection.cloudflare?.account_id) return { state: 'automatic', message: 'Media transfers are set up automatically in your Cloudflare account when needed.' };
  if (config.state === 'error' && config.connection_revision !== connection.revision) return { state: 'automatic', message: 'Cloudflare access was updated. Setting up media transfers automatically.' };
  if (config.state === 'error') return { state: 'error', code: config.error_code, message: config.error };
  return { state: config.state === 'ready' && config.source_hash === sourceHash ? 'ready' : 'automatic', message: 'Files are copied and verified in your Cloudflare account. No GitHub connection is needed.' };
}
export async function remoteTransfersEnabled(org: string) {
  const connection = await getConnection(org, 'cloudflare');
  return Boolean(connection.media_ready);
}
const OAUTH_APPROVAL = 'Select Approve in Cloudflare in Publishing. Cloudflare needs permission to create the transfer worker; your R2 keys do not need to be replaced.';
/**
 * The refusal for a failed setup step. A denial at Workers Scripts is the connection lacking Workers Scripts: Edit,
 * recorded on the connection. One Cloudflare sign-in approves it and replaces an API token too; only an installation
 * without that sign-in asks for a new token (Rotate API and R2 keys).
 */
async function transferSetupFailure(org: string, connection: Awaited<ReturnType<typeof getConnection>>, phase: 'R2 lifecycle rules' | 'Workers Scripts', error: unknown): Promise<ConnectionError> {
  if (!isCloudflareDenial(error)) return new ConnectionError('Cloudflare could not prepare media transfers. Retry from Publishing → Media storage.', 503, 'media_transfer_setup_failed');
  const oauth = approvesInCloudflare(connection.auth_method);
  if (phase === 'Workers Scripts') {
    await recordWorkersScriptsDenied(org, 'media_transfer', error.status, connection);
    return oauth ? new ConnectionError(`Cloudflare denied media transfer setup at Workers Scripts (HTTP ${error.status}). ${OAUTH_APPROVAL}`, 409, 'media_transfer_approval_required')
      : new ConnectionError(`Cloudflare denied media transfer setup at Workers Scripts (HTTP ${error.status}). ${workersScriptsStep('api_token')}`, 409, 'media_transfer_permission_required');
  }
  return oauth ? new ConnectionError(`Cloudflare denied media transfer setup at ${phase} (HTTP ${error.status}). ${OAUTH_APPROVAL}`, 409, 'media_transfer_approval_required')
    : new ConnectionError(`Cloudflare denied media transfer setup at ${phase} (HTTP ${error.status}). The Cloudflare API token of this connection needs Workers R2 Storage: Edit; replace it in Publishing → Cloudflare account → Rotate API and R2 keys.`, 409, 'media_transfer_permission_required');
}
/** One environment-scoped utility in the customer's account, independently of the build provider. */
export async function customerTransferService(org: string, force = false): Promise<TransferService> {
  const connection = await getConnection(org, 'cloudflare');
  if (!connection.media_ready || connection.status !== 'connected' || !connection.cloudflare || !connection.encrypted_credentials) throw new ConnectionError('Check the organization’s Media storage connection in Publishing.', 409, 'media_storage_unavailable');
  const origin = new URL(process.env.PORTAL_PUBLIC_URL ?? '').origin;
  if (!origin.startsWith('https://')) throw new ConnectionError('Media transfers require the public HTTPS address of this Typeroll server.', 503);
  const name = mediaTransferWorkerName(org, origin), tag = name;
  const store = getStore(), deadline = Date.now() + 120000;
  const unlock = (config: Configuration) => {
    const saved = openCredentials<{ origin: string; account_id: string; secret: string }>(org, 'cloudflare', config.encrypted_credentials);
    if (saved.origin !== origin || saved.account_id !== connection.cloudflare!.account_id || !saved.secret) throw new ConnectionError('Media transfer identity changed.', 409);
    return { url: config.url, secret: saved.secret };
  };
  for (;;) {
    const current = await store.getDoc<Configuration>(path(org));
    if (!force && current?.state === 'ready' && current.source_hash === sourceHash && current.account_id === connection.cloudflare.account_id && current.origin === origin) return unlock(current);
    if ((current?.lease_until ?? 0) > Date.now()) {
      if (Date.now() > deadline) throw new ConnectionError('Media transfer setup is still running. Retry shortly.', 503, 'media_transfer_setup_pending');
      await new Promise(resolve => setTimeout(resolve, 500)); continue;
    }
    const lease = randomUUID();
    const secret = current?.account_id === connection.cloudflare.account_id && current.origin === origin ? unlock(current).secret : randomBytes(32).toString('base64url');
    const config: Configuration = { connection_revision: connection.revision, state: 'preparing', account_id: connection.cloudflare.account_id, origin, name, url: '', source_hash: sourceHash,
      encrypted_credentials: sealCredentials(org, 'cloudflare', { origin, account_id: connection.cloudflare.account_id, secret }), lease, lease_until: Date.now() + 120000, error: null, error_code: null };
    const claimed = current ? await store.compareAndUpdateDoc<Configuration>(path(org), value => value.lease_until <= Date.now(), config) : await store.createDocIfMissing(path(org), config);
    if (!claimed) continue;
    let phase: 'R2 lifecycle rules' | 'Workers Scripts' = 'R2 lifecycle rules';
    try {
      const credentials = openCredentials<CloudflareStoredCredentials>(org, 'cloudflare', connection.encrypted_credentials);
      if (credentials.oauth && !['workers-scripts.read', 'workers-scripts.write'].every(scope => credentials.oauth!.scope.split(/\s+/).includes(scope))) {
        await recordWorkersScriptsDenied(org, 'media_transfer', null, connection);
        throw new ConnectionError(OAUTH_APPROVAL, 409, 'media_transfer_approval_required');
      }
      const client = await cloudflareClient(org), base = `/accounts/${connection.cloudflare.account_id}`;
      await claimCloudflareResource(org, connection.cloudflare.account_id, 'worker', name);
      // Expire abandoned copy staging objects without changing existing retention rules.
      const lifecyclePath = `${base}/r2/buckets/${connection.cloudflare.bucket}/lifecycle`;
      const lifecycle = await client(lifecyclePath, { missing: true });
      const expiry = { id: 'typeroll-expired-media-transfers', enabled: true, conditions: { prefix: 'transfer-staging/' }, deleteObjectsTransition: { condition: { type: 'Age', maxAge: 86400 } } };
      await client(lifecyclePath, { method: 'PUT', body: { rules: [...(lifecycle?.rules ?? []).filter((rule: { id: string }) => rule.id !== expiry.id), expiry] } });
      phase = 'Workers Scripts';
      const existing = await client(`${base}/workers/scripts/${name}/settings`, { missing: true });
      if (existing && !existing.tags?.includes(tag)) throw new ConnectionError('Another Worker uses the media transfer name. Typeroll has not changed it.', 409, 'media_transfer_name_conflict');
      const body = new FormData();
      body.append('metadata', JSON.stringify({ main_module: 'transfer.mjs', compatibility_date: '2026-09-14', tags: [tag],
        bindings: [{ type: 'secret_text', name: 'TRANSFER_SECRET', text: secret }, { type: 'plain_text', name: 'WORKER_SHA', text: sourceHash }], observability: { enabled: false } }));
      body.append('transfer.mjs', new Blob([workerSource], { type: 'application/javascript+module' }), 'transfer.mjs');
      await client(`${base}/workers/scripts/${name}`, { method: 'PUT', body });
      let subdomain = await client(`${base}/workers/subdomain`, { missing: true });
      if (!subdomain?.subdomain) subdomain = await client(`${base}/workers/subdomain`, { method: 'PUT', body: { subdomain: `typeroll-${hash(connection.cloudflare.account_id).slice(0, 16)}` } });
      if (!/^[a-z0-9-]+$/.test(subdomain?.subdomain ?? '')) throw new ConnectionError('Cloudflare did not provide a transfer address.', 503, 'media_transfer_setup_pending');
      await client(`${base}/workers/scripts/${name}/subdomain`, { method: 'POST', body: { enabled: true, previews_enabled: false } });
      // Workers Scripts writes succeeded: the connection has Workers Scripts: Edit.
      await clearWorkersScriptsDenied(org);
      const url = `https://${name}.${subdomain.subdomain}.workers.dev/transfer`;
      let healthy = false;
      for (let attempt = 0; attempt < 6; attempt++) {
        // A newly deployed workers.dev hostname may still be propagating.
        healthy = await probeTransferService({ url, secret }) === 'healthy';
        if (healthy) break;
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
      if (!healthy) throw new ConnectionError('Cloudflare is activating the media transfer service. Retry shortly; your original files are unchanged.', 503, 'media_transfer_setup_pending');
      const latest = await getConnection(org, 'cloudflare');
      if (latest.status !== 'connected' || !latest.media_ready || latest.cloudflare?.account_id !== config.account_id || latest.cloudflare?.bucket !== connection.cloudflare.bucket) throw new ConnectionError('Media storage changed during setup. Reload Publishing.', 409, 'media_revision_conflict');
      if (!await store.compareAndUpdateDoc<Configuration>(path(org), value => value.lease === lease, { state: 'ready', url, lease: null, lease_until: 0 })) throw new ConnectionError('Media transfer setup changed. Retry shortly.', 409);
      return { url, secret };
    } catch (error) {
      const issue = error instanceof ConnectionError ? error : await transferSetupFailure(org, connection, phase, error);
      await store.compareAndUpdateDoc<Configuration>(path(org), value => value.lease === lease, { state: 'error', lease: null, lease_until: 0, error: issue.message, error_code: issue.code ?? 'media_transfer_setup_failed' });
      throw issue;
    }
  }
}
