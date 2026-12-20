// Saved OAuth grants rotate remotely before the new credentials can be saved
// locally. Retry the save, never the successful exchange. An uncertain exchange
// remains fenced so another instance cannot replay the old refresh token.
import { logSkipped } from '../runtime/error-log';
import { getStore } from '../datastore';
import { ConnectionError, connectionPath, type Connection } from './connections';

export const CLOUDFLARE_REFRESH_LEASE_MS = 120_000;
const SAVE_ATTEMPTS = 4;
export type RefreshDisposition = 'not_sent' | 'uncertain' | 'rejected' | 'succeeded';
export type RefreshStage = 'lease_acquired' | 'exchange_started' | 'exchange_succeeded' | 'exchange_rejected'
  | 'exchange_uncertain' | 'save_started' | 'save_retry' | 'save_succeeded' | 'save_failed' | 'save_conflict'
  | 'lease_released' | 'lease_release_failed' | 'previous_attempt_uncertain';
const OAUTH_ERRORS = ['invalid_grant', 'invalid_client', 'unauthorized_client', 'unsupported_grant_type', 'invalid_request', 'invalid_scope'] as const;
export const safeCloudflareOAuthError = (value: string) => OAUTH_ERRORS.find(error => error === value) ?? 'unrecognized_oauth_error';
interface RefreshDetails {
  http_status?: number; provider_error?: 'invalid_grant' | 'invalid_client' | 'unauthorized_client' | 'unsupported_grant_type' | 'invalid_request' | 'invalid_scope' | 'unrecognized_oauth_error';
  save_attempt?: number; new_revision?: string; recovered_ack?: boolean;
}
export interface CloudflareRefreshAttempt {
  orgId: string; groupId: string; revision: string; id: string;
  disposition: RefreshDisposition;
  log(stage: RefreshStage, details?: RefreshDetails): void;
}
export function cloudflareRefreshAttempt(orgId: string, groupId: string, revision: string, id: string): CloudflareRefreshAttempt {
  const started = Date.now();
  return { orgId, groupId, revision, id, disposition: 'not_sent', log(stage, details = {}) {
    // Only identifiers and fixed, typed metadata. Never serialize an error,
    // credentials, headers, provider descriptions or a token response.
    console.info(JSON.stringify({ event: 'cloudflare_oauth_refresh', org_id: orgId, hosting_group_id: groupId,
      connection_revision: revision, attempt_id: id, stage, elapsed_ms: Math.max(0, Date.now() - started), ...details }));
  } };
}

export class CloudflareRefreshSaveError extends ConnectionError {
  constructor() { super('Typeroll could not confirm that the renewed Cloudflare connection was saved. Wait a moment and check the connection again.', 503, 'authorization_refresh_save_failed'); }
}

/** Same ciphertext/revision on every retry also recognizes a committed write whose acknowledgement was lost. */
export async function persistCloudflareRefresh(attempt: CloudflareRefreshAttempt, before: Connection, encrypted: string, revision: string): Promise<void> {
  const store = getStore(), path = connectionPath(attempt.orgId, 'cloudflare', attempt.groupId);
  attempt.log('save_started', { new_revision: revision });
  for (let n = 1; n <= SAVE_ATTEMPTS; n++) {
    try {
      const changed = await store.compareAndUpdateDoc<Connection>(path, value => value.status === 'connected'
        && value.revision === before.revision && value.encrypted_credentials === before.encrypted_credentials
        && value.refresh_lease?.id === attempt.id,
      { encrypted_credentials: encrypted, revision, refresh_lease: null });
      if (changed) { attempt.log('save_succeeded', { save_attempt: n, new_revision: revision, recovered_ack: false }); return; }
    } catch (error) { logSkipped('cloudflare-refresh/persistCloudflareRefresh/compareAndUpdateDoc', error); /* A failed RPC may already have committed. Read back before deciding to retry. */ }
    let current: Connection | null | undefined;
    try { current = await store.getDoc<Connection>(path); } catch (error) { logSkipped('cloudflare-refresh/persistCloudflareRefresh/getDoc', error); /* The next fenced save/read may recover storage. */ }
    if (current?.status === 'connected' && current.revision === revision && current.encrypted_credentials === encrypted && !current.refresh_lease) {
      attempt.log('save_succeeded', { save_attempt: n, new_revision: revision, recovered_ack: true }); return;
    }
    if (current !== undefined && (!current || current.status !== 'connected' || current.revision !== before.revision
      || current.encrypted_credentials !== before.encrypted_credentials || current.refresh_lease?.id !== attempt.id)) {
      attempt.log('save_conflict', { save_attempt: n });
      throw new ConnectionError('Cloudflare connection changed while renewing authorization.', 409, 'revision_conflict');
    }
    if (n < SAVE_ATTEMPTS) {
      attempt.log('save_retry', { save_attempt: n });
      await new Promise(resolve => setTimeout(resolve, n * 100));
    }
  }
  attempt.log('save_failed', { save_attempt: SAVE_ATTEMPTS });
  // The durable exchanging marker is intentionally kept. Even if the process
  // ends now, another instance must not reuse the consumed refresh token.
  throw new CloudflareRefreshSaveError();
}

/** Cleanup only when no request was sent or Cloudflare definitively rejected it. */
export async function releaseCloudflareRefresh(attempt: CloudflareRefreshAttempt): Promise<void> {
  const store = getStore(), path = connectionPath(attempt.orgId, 'cloudflare', attempt.groupId);
  for (let n = 1; n <= SAVE_ATTEMPTS; n++) {
    try {
      await store.compareAndUpdateDoc<Connection>(path, value => value.revision === attempt.revision && value.refresh_lease?.id === attempt.id, { refresh_lease: null });
      attempt.log('lease_released'); return;
    } catch (error) { logSkipped('cloudflare-refresh/releaseCloudflareRefresh/compareAndUpdateDoc', error); if (n < SAVE_ATTEMPTS) await new Promise(resolve => setTimeout(resolve, n * 100)); }
  }
  attempt.log('lease_release_failed');
}
