import { logFailure, logSkipped } from '../runtime/error-log';
import { paths, type Extension, type ExtensionInstallation } from '@typeroll/shared';
import { getStore } from '../datastore';
import { apiError, apiResponse, requireApiKey } from '../api-auth';
import { publishingJsonBody } from '../publishing/http';
import { ConnectionError } from '../publishing/connections';
import { resolveExtensionVersion } from './resolution';
import { callContractApp } from './contract-calls';

const id = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
async function installed(org: string, site: string, installationId: string) {
  const store = getStore();
  const installation = await store.getDoc<ExtensionInstallation>(paths.extensionInstallation(org, site, installationId));
  if (!installation || installation.owner_org_id !== org || installation.site_id !== site || installation.status !== 'enabled')
    throw new ConnectionError('App installation is unavailable on this Site', 404);
  const [resolved, extension] = await Promise.all([
    resolveExtensionVersion(installation), store.getDoc<Extension>(paths.extension(installation.developer_org_id, installation.extension_id)),
  ]);
  if (!resolved.version || extension?.status !== 'active') throw new ConnectionError('App release is unavailable', 409);
  return { installation, release: resolved.version, extension };
}

/** Authenticated service invocation only. Core owns the caller identity and
 * fixed destination; the receiver still owns its operation/purpose policy. */
export async function invocationApi(request: Request, siteId: string | undefined, peers = false) {
  const guard = await requireApiKey(request, siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (!ctx.extensionIdentity?.scopes.includes('extensions:invoke')) return apiError('An invocation-authorized installation credential is required', 403);
  try {
    const source = await installed(ctx.orgId, ctx.siteId, ctx.extensionIdentity.installationId);
    if (!source.installation.granted_scopes.includes('extensions:invoke')) return apiError('Invocation permission was revoked', 403);
    if (peers) {
      if (request.method !== 'GET') return apiError('Method not allowed', 405);
      const installations = await getStore().listDocs<ExtensionInstallation>(paths.extensionInstallations(ctx.orgId, ctx.siteId), { limit: 200 });
      const available = [];
      for (const entry of installations) {
        if (entry.id === source.installation.id || entry.status !== 'enabled') continue;
        try {
          const peer = await installed(ctx.orgId, ctx.siteId, entry.id);
          const base = peer.release.manifest.api?.base_url;
          if (peer.release.manifest.invocations && base && peer.extension.trusted_origins.includes(new URL(base).origin)) available.push({ installation_id: peer.installation.id, extension_id: peer.installation.extension_id,
            name: peer.release.manifest.name, operations: peer.release.manifest.invocations.operations });
        } catch (error) { logSkipped('invocations/invocationApi/installed', error); /* An unavailable peer grants no callable operation. */ }
      }
      return apiResponse(ctx, { peers: available });
    }
    if (request.method !== 'POST') return apiError('Method not allowed', 405);
    const input = await publishingJsonBody(request, 64 * 1024);
    if (Object.keys(input).some(key => !['installation_id', 'operation', 'event_id', 'payload'].includes(key)) || !id(input.installation_id) ||
        !id(input.event_id) || typeof input.operation !== 'string' || !input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload))
      return apiError('Supply a target installation, declared operation, stable event ID and object payload', 400);
    const target = await installed(ctx.orgId, ctx.siteId, input.installation_id);
    const declared = target.release.manifest.invocations;
    if (!declared?.operations.some(operation => operation.id === input.operation)) return apiError('This app does not declare that operation', 403);
    const base = target.release.manifest.api?.base_url;
    if (!base || !target.extension.trusted_origins.includes(new URL(base).origin)) return apiError('App API origin is not approved', 403);
    const result = await callContractApp(target.installation, target.release, 'app_invocation', declared.path, {
      protocol: 1, operation: input.operation, event_id: input.event_id, payload: input.payload,
      caller: { installation_id: source.installation.id, extension_id: source.installation.extension_id,
        version: source.release.version, contract: source.installation.contract ?? null },
    }, { requestBytes: 70 * 1024, responseBytes: 64 * 1024 });
    return apiResponse(ctx, result);
  } catch (error) {
    // Provider text and payloads must never enter logs or the error envelope.
    if (error instanceof ConnectionError) return apiError(error.message, error.status);
    logFailure('app_invocation_failed', error instanceof Error ? error.name : 'unknown error', { org_id: ctx.orgId, site_id: ctx.siteId });
    return apiError('App invocation could not be confirmed; reuse the same event ID when retrying', 502);
  }
}
