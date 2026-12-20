// A permission the organization's Cloudflare connection was observed to lack.
//
// Connecting Cloudflare checks account access, Pages and R2, but not Workers
// Scripts writes. The build engine setup (or update) and media transfer setup
// are the operations that write Workers Scripts. When one of them is denied
// with HTTP 401/403 at Workers Scripts, or an OAuth grant lacks its scopes, it
// is recorded here, so the Cloudflare account card says what is missing
// instead of a plain "Connected". The record is cleared when a later Workers
// Scripts write succeeds, and ignored once the credentials are rotated or
// re-approved (a new connected_at). Nothing checks this on a schedule: only
// operations a person or a publication started record or clear it.

import { getStore } from '../datastore';
import { getConnection, type Connection } from './connections';
import { cloudflareSetup } from './cloudflare-config';
import { ProviderError } from './providers.mjs';

export type CloudflareMissingPermission = 'workers_scripts_write';
export type CloudflarePermissionSource = 'build_engine' | 'media_transfer';
export const CLOUDFLARE_PERMISSION_LABELS: Record<CloudflareMissingPermission, string> = { workers_scripts_write: 'Workers Scripts: Edit' };

type StoredPermissionIssue = {
  missing_permissions: CloudflareMissingPermission[];
  checked_at: string;
  source: CloudflarePermissionSource;
  http_status: number | null;
  /** The connection the denial was observed on; rotating or re-approving it gives a new connected_at. */
  account_id: string;
  connected_at: string | null;
  auth_method: 'api_token' | 'oauth';
};

/** What the API, MCP and the Cloudflare account card show. */
export interface CloudflarePermissionIssue {
  missing_permissions: CloudflareMissingPermission[];
  /** Cloudflare token permission names, e.g. "Workers Scripts: Edit". */
  missing_permission_labels: string[];
  checked_at: string;
  source: CloudflarePermissionSource;
  http_status: number | null;
  auth_method: 'api_token' | 'oauth';
  /**
   * approve_permissions: one Cloudflare sign-in approves them; it replaces an API token too. rotate_api_token: only where
   * this installation has no Cloudflare sign-in, Rotate API and R2 keys on the card.
   */
  action: { kind: 'rotate_api_token'; label: 'Rotate API and R2 keys' } | { kind: 'approve_permissions'; label: 'Approve in Cloudflare' };
  message: string;
}

const issuePath = (org: string) => `organizations/${org}/publishing/cloudflare_permission_issue`;

const authMethod = (connection: Pick<Connection, 'auth_method'>) => connection.auth_method ?? 'api_token';

/**
 * Whether one Cloudflare sign-in gives this connection the permission: always for an OAuth grant, and for an API token
 * wherever this installation offers the sign-in. Signing in keeps the account, hosting, buckets and R2 keys
 * (cloudflare-oauth.ts saveAccount) and replaces only the token.
 */
export const approvesInCloudflare = (method: 'api_token' | 'oauth' | undefined) => method === 'oauth' || cloudflareSetup().available;

/** Whether a provider refusal is a Cloudflare permission denial (HTTP 401 or 403). */
export function isCloudflareDenial(error: unknown): error is ProviderError {
  return error instanceof ProviderError && error.provider === 'Cloudflare' && [401, 403].includes(error.status);
}

/**
 * Cloudflare's Workers Builds API refuses account-owned API tokens with HTTP 401 and code 12006
 * ("Invalid token") even when they include Workers CI: Edit; Workers Scripts, Pages and R2 accept them.
 */
export function isAccountOwnedTokenRefusal(authMethodValue: string | undefined, status: number, codes: readonly number[]): boolean {
  return (authMethodValue ?? 'api_token') === 'api_token' && status === 401 && codes.includes(12006);
}

export const ACCOUNT_OWNED_TOKEN_STEP = 'Cloudflare Workers Builds does not accept account-owned API tokens. Create a user API token under My Profile → API Tokens with the same permissions, then replace the token in Publishing → Cloudflare account → Rotate API and R2 keys. Your hosting and media stay connected.';

/** The one step that adds Workers Scripts: Edit to a connection: the Cloudflare sign-in, or a new token where there is none. */
export function workersScriptsStep(method: 'api_token' | 'oauth'): string {
  return approvesInCloudflare(method)
    ? 'Select Approve in Cloudflare on the Cloudflare account card in Publishing and sign in to Cloudflare once. Your hosting, media and R2 keys stay connected.'
    : 'The Cloudflare API token of this connection lacks Workers Scripts: Edit. Create a token that includes Workers Scripts: Edit, then replace it in Publishing → Cloudflare account → Rotate API and R2 keys. Your hosting and media stay connected.';
}

/** Record that a Workers Scripts write was denied on the organization's current Cloudflare connection. */
export async function recordWorkersScriptsDenied(org: string, source: CloudflarePermissionSource, httpStatus: number | null, connection?: Connection): Promise<void> {
  const current = connection ?? await getConnection(org, 'cloudflare');
  if (current.status !== 'connected' || !current.cloudflare) return;
  const issue: StoredPermissionIssue = { missing_permissions: ['workers_scripts_write'], checked_at: new Date().toISOString(), source, http_status: httpStatus,
    account_id: current.cloudflare.account_id, connected_at: current.connected_at ?? null, auth_method: authMethod(current) };
  await getStore().setDoc(issuePath(org), issue);
  console.info(JSON.stringify({ event: 'cloudflare_permission_missing', org_id: org, permission: 'workers_scripts_write', source, http_status: httpStatus }));
}

/** A Workers Scripts write succeeded: the connection has the permission. */
export async function clearWorkersScriptsDenied(org: string): Promise<void> {
  const store = getStore();
  if (await store.getDoc(issuePath(org))) await store.deleteDoc(issuePath(org));
}

/** The recorded issue, when it was observed on the connection that is connected now; otherwise null. */
export async function readCloudflarePermissionIssue(org: string, connection?: Connection): Promise<CloudflarePermissionIssue | null> {
  const [stored, current] = await Promise.all([getStore().getDoc<StoredPermissionIssue>(issuePath(org)), connection ?? getConnection(org, 'cloudflare')]);
  if (!stored || current.status !== 'connected' || !current.cloudflare) return null;
  // Rotated keys or a new approval replace the credentials the denial was observed with.
  if (stored.account_id !== current.cloudflare.account_id || stored.connected_at !== (current.connected_at ?? null) || stored.auth_method !== authMethod(current)) return null;
  const method = authMethod(current);
  return {
    missing_permissions: stored.missing_permissions,
    missing_permission_labels: stored.missing_permissions.map(permission => CLOUDFLARE_PERMISSION_LABELS[permission]),
    checked_at: stored.checked_at, source: stored.source, http_status: stored.http_status, auth_method: method,
    action: approvesInCloudflare(method) ? { kind: 'approve_permissions', label: 'Approve in Cloudflare' } : { kind: 'rotate_api_token', label: 'Rotate API and R2 keys' },
    message: `Cloudflare denied ${stored.source === 'media_transfer' ? 'media transfer setup' : 'build engine setup'} at Workers Scripts${stored.http_status ? ` (HTTP ${stored.http_status})` : ''}. ${workersScriptsStep(method)}`,
  };
}
