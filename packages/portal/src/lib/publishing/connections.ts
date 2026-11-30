import { randomUUID } from 'node:crypto';
import { getStore } from '../datastore';
import { decryptSecret, encryptSecret } from '../secret-crypto';

export class ConnectionError extends Error {
  /** `details` is returned beside the message to the person who made the request; never secrets. */
  constructor(message: string, public status = 400, public code?: string, public details?: Record<string, unknown>) { super(message); }
}

export type Provider = 'github' | 'cloudflare';
export interface Connection {
  revision: string;
  status: 'connected' | 'disconnected';
  connected_at?: string;
  connected_by?: string;
  github?: { app_id: string; installation_id: string; account_id: string; owner: string; account_type?: 'Organization' | 'User' };
  cloudflare?: { account_id: string; account_name: string; bucket: string; endpoint: string; public_base_url?: string; public_bucket?: string };
  encrypted_credentials?: string | null;
  github_authorization_required?: boolean;
  auth_method?: 'api_token' | 'oauth';
  media_ready?: boolean;
  /** An exchanging marker cannot be stolen after expiry: the remote token may have rotated. */
  refresh_lease?: { id: string; expires_at: number; phase?: 'exchanging'; wait_until?: number } | null;
}

function segment(value: string): string {
  if (!value || /[/\\\x00-\x1f]/.test(value) || value === '.' || value === '..') throw new ConnectionError('Invalid connection identity');
  return value;
}

export function connectionPath(orgId: string, provider: Provider, groupId = 'default'): string {
  if (groupId !== 'default') {
    if (provider !== 'cloudflare') throw new ConnectionError('Only hosting connections belong to groups');
    return `organizations/${segment(orgId)}/hosting_groups/${segment(groupId)}/publishing_connections/cloudflare`;
  }
  return `organizations/${segment(orgId)}/publishing_connections/${provider}`;
}

export async function getConnection(orgId: string, provider: Provider, groupId = 'default'): Promise<Connection> {
  const path = connectionPath(orgId, provider, groupId);
  // Read first: the record nearly always exists, and a media import looks it
  // up several times, so the creating transaction runs only for a new organization.
  const existing = await getStore().getDoc<Connection>(path);
  if (existing) return existing;
  await getStore().createDocIfMissing(path, { status: 'disconnected', revision: randomUUID() });
  return (await getStore().getDoc<Connection>(path))!;
}

/** Only this projection may leave the server. Never serialize a stored record. */
export function connectionSummary(connection: Connection) {
  return {
    status: connection.status, revision: connection.revision,
    connected_at: connection.connected_at ?? null,
    github: connection.github ? {
      app_id: connection.github.app_id, installation_id: connection.github.installation_id,
      account_id: connection.github.account_id, owner: connection.github.owner,
      account_type: connection.github.account_type ?? 'Organization',
      repository_creation_state: connection.github.account_type === 'User' && (!connection.encrypted_credentials || connection.github_authorization_required) ? 'reconnect_required' : 'ready',
    } : null,
    cloudflare: connection.cloudflare ? {
      account_id: connection.cloudflare.account_id, account_name: connection.cloudflare.account_name,
      bucket: connection.cloudflare.bucket, endpoint: connection.cloudflare.endpoint,
      public_base_url: connection.cloudflare.public_base_url ?? null,
      public_bucket: connection.cloudflare.public_bucket ?? null,
    } : null,
    credentials_saved: connection.status === 'connected' && Boolean(connection.encrypted_credentials),
    auth_method: connection.auth_method ?? 'api_token',
    media_ready: connection.status === 'connected' && Boolean(connection.encrypted_credentials && connection.cloudflare?.bucket && connection.cloudflare.public_bucket) && connection.media_ready === true,
  };
}

export function sealCredentials(orgId: string, provider: Provider, credentials: unknown, groupId = 'default'): string {
  return encryptSecret(JSON.stringify({ org_id: orgId, provider, credentials, hosting_group_id: groupId }));
}

export function openCredentials<T>(orgId: string, provider: Provider, encrypted: string, groupId = 'default'): T {
  try {
    const payload = JSON.parse(decryptSecret(encrypted));
    if (payload.org_id !== orgId || payload.provider !== provider || (payload.hosting_group_id ?? 'default') !== groupId) throw new Error();
    return payload.credentials as T;
  } catch { throw new ConnectionError('Stored publishing credentials could not be opened', 503); }
}

/**
 * GitHub claims survive disconnects: moving an account between tenants is an explicit transfer. Cloudflare
 * accounts may be shared between Organizations; see cloudflare-account-claims.ts.
 */
export async function claimAccount(orgId: string, provider: Provider, accountId: string): Promise<void> {
  const path = `publishing_account_claims/${provider}-${segment(accountId)}`;
  await getStore().createDocIfMissing(path, { org_id: orgId });
  const claim = await getStore().getDoc<{ org_id: string }>(path);
  if (claim?.org_id !== orgId) throw new ConnectionError('This account is already connected to another Typeroll organization', 409, 'claimed_by_other_organization');
}

export async function saveConnection(orgId: string, provider: Provider, revision: string, data: Partial<Connection>, groupId = 'default'): Promise<void> {
  const changed = await getStore().compareAndUpdateDoc<Connection>(connectionPath(orgId, provider, groupId),
    // Metadata/media updates must not invalidate an in-flight rotating grant.
    // Disconnect and a fresh authorization explicitly replace that grant.
    (current) => current.revision === revision && (!current.refresh_lease || data.refresh_lease === null),
    { ...data, revision: randomUUID() });
  if (!changed) throw new ConnectionError('The connection changed. Reload the page and try again.', 409);
}

export async function disconnect(orgId: string, provider: Provider, revision: string, groupId = 'default'): Promise<void> {
  const before = provider === 'cloudflare' ? await getConnection(orgId, provider, groupId) : null;
  await saveConnection(orgId, provider, revision, { status: 'disconnected', encrypted_credentials: null, refresh_lease: null }, groupId);
  // Only this Hosting Group stops using the account. Other Organizations and Hosting Groups keep their membership.
  const accountId = before?.status === 'connected' ? before.cloudflare?.account_id : undefined;
  if (accountId) await (await import('./cloudflare-account-claims')).leaveCloudflareAccount(orgId, accountId, groupId);
}
