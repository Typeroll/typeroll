// What a site administrator reviews about one installation: every permission
// its resolved release requests, with whether it is granted, and whether the
// provider holds a working credential. Shared by the portal's Extensions page
// and the public API, so both describe the same state.

import {
  EXTENSION_SCOPE_REGISTRY,
  paths,
  type ExtensionInstallation,
  type ExtensionManifest,
  type ExtensionProvisioningFailureCode,
  type ExtensionScope,
  type InstallationCredential,
} from '@typeroll/shared';
import { getStore } from '../datastore';

export interface ReviewedPermission {
  scope: string;
  /** What the scope allows, from Typeroll's own scope registry. */
  description: string;
  /** Why the app asks for it, from its manifest. Empty for a scope the release no longer requests. */
  reason: string;
  optional: boolean;
  sensitive: boolean;
  granted: boolean;
  /** False for a granted scope the resolved release does not request any more. */
  requested: boolean;
}

export type InstallationConnectionStatus =
  /** The provider holds a credential that carries every granted scope. */
  | 'connected'
  /** The provider holds a credential issued before a scope was granted; it cannot use that scope yet. */
  | 'reconnect_needed'
  /** No working credential, and the last delivery failed. */
  | 'failed'
  /** No working credential. */
  | 'not_connected'
  /** The release declares no `auth.provisioning_url`: Typeroll cannot tell, and credentials are rotated by hand. */
  | 'manual';

export interface InstallationConnection {
  status: InstallationConnectionStatus;
  /** One sentence in general terms; never what the provider wrote. */
  detail?: string;
  /** Granted scopes the provider's credential does not carry. */
  missing_scopes?: string[];
  /** The last delivery attempt, when it failed. */
  last_failure?: { at: string; code: ExtensionProvisioningFailureCode; http_status?: number };
}

/** Every permission of the release with its grant, required ones first, then what is granted beyond the release. */
export function reviewInstallationPermissions(
  manifest: Pick<ExtensionManifest, 'permissions'> | undefined,
  grantedScopes: readonly string[],
): ReviewedPermission[] {
  const granted = new Set(grantedScopes);
  const describe = (scope: string) => {
    const known = Object.hasOwn(EXTENSION_SCOPE_REGISTRY, scope) ? EXTENSION_SCOPE_REGISTRY[scope as ExtensionScope] : undefined;
    return { description: known?.description ?? '', sensitive: known?.sensitive ?? true };
  };
  const requested = (manifest?.permissions ?? []).map((permission) => ({
    scope: permission.scope as string,
    ...describe(permission.scope),
    reason: permission.reason ?? '',
    optional: permission.optional === true,
    granted: granted.has(permission.scope),
    requested: true,
  }));
  const named = new Set(requested.map((permission) => permission.scope));
  const beyond = [...granted].filter((scope) => !named.has(scope)).map((scope) => ({
    scope, ...describe(scope), reason: '', optional: false, granted: true, requested: false,
  }));
  return [...requested.filter((permission) => !permission.optional), ...requested.filter((permission) => permission.optional), ...beyond];
}

/** The failure in words for an administrator. The provider's own text is never repeated. */
export function provisioningFailureDetail(code: ExtensionProvisioningFailureCode, httpStatus?: number): string {
  const status = httpStatus ? ` (HTTP ${httpStatus})` : '';
  switch (code) {
    case 'provider_refused': return `The provider refused the connection${status}.`;
    case 'provider_error': return `The provider answered with an error${status}.`;
    case 'provider_unconfirmed': return 'The provider answered, but did not confirm the connection.';
    case 'provider_unreachable': return 'The provider could not be reached.';
    case 'provider_redirected': return 'The provider answered with a redirect, which is not followed.';
    case 'address_not_public': return 'The address the app declares for connecting is not a reachable public HTTPS address.';
    case 'signing_failed': return 'Typeroll could not sign the connection request. Check this instance\'s Extension signing key.';
    default: return 'Connecting failed for an unexpected reason.';
  }
}

function usable(credential: InstallationCredential, now: number): boolean {
  if (credential.revoked_at) return false;
  if (credential.expires_at && Date.parse(credential.expires_at) <= now) return false;
  // A credential in its grace period is the one being replaced, not the connection.
  return !credential.grace_until;
}

export function installationConnection(
  installation: Pick<ExtensionInstallation, 'granted_scopes' | 'last_provisioning'>,
  manifest: Pick<ExtensionManifest, 'auth'> | undefined,
  credentials: readonly InstallationCredential[],
  now = new Date(),
): InstallationConnection {
  if (!manifest?.auth?.provisioning_url) return { status: 'manual' };
  const last = installation.last_provisioning;
  const lastFailure = last?.status === 'failed'
    ? { at: last.at, code: last.code ?? 'unexpected' as const, ...(last.http_status ? { http_status: last.http_status } : {}) }
    : undefined;
  const failureDetail = lastFailure ? provisioningFailureDetail(lastFailure.code, lastFailure.http_status) : undefined;
  const current = credentials.filter((credential) => usable(credential, now.getTime()))
    .sort((left, right) => right.created_at.localeCompare(left.created_at))[0];
  if (!current) {
    return lastFailure
      ? { status: 'failed', detail: failureDetail, last_failure: lastFailure }
      : { status: 'not_connected', detail: 'The provider holds no working credential for this installation.' };
  }
  const carried = new Set<string>(current.scopes ?? []);
  const missing = (installation.granted_scopes ?? []).filter((scope) => !carried.has(scope));
  if (missing.length) {
    return {
      status: 'reconnect_needed',
      // Only a failed attempt has something to say; the missing scopes tell the rest.
      ...(failureDetail ? { detail: failureDetail } : {}),
      missing_scopes: missing,
      ...(lastFailure ? { last_failure: lastFailure } : {}),
    };
  }
  // An earlier credential still works although a later delivery failed.
  return { status: 'connected', ...(lastFailure ? { last_failure: lastFailure } : {}) };
}

/** The review of one stored installation against its resolved release. */
export async function readInstallationReview(
  installation: ExtensionInstallation,
  manifest: ExtensionManifest | undefined,
): Promise<{ requested_permissions: ReviewedPermission[]; connection: InstallationConnection }> {
  const credentials = manifest?.auth?.provisioning_url
    ? await getStore().listDocs<InstallationCredential>(paths.extensionCredentials(installation.owner_org_id, installation.site_id, installation.id))
    : [];
  return {
    requested_permissions: reviewInstallationPermissions(manifest, installation.granted_scopes ?? []),
    connection: installationConnection(installation, manifest, credentials),
  };
}
