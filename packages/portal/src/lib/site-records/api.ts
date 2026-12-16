// Shared pieces of the v1 site record and notebook routes.
//
// People and keys read and write with their permission on the Site. An
// app's installation credential reads and writes by its grants instead,
// namespace by namespace (extensionRecordAccess); the route map in
// api-auth.ts only lets a credential with one of the record scopes in.

import { NOTEBOOK_NAMESPACE, siteRecordPermits, type ExtensionScope, type SharePermission, type SiteRecordTypeDefinition } from '@typeroll/shared';
import { apiError, type ApiContext } from '../api-auth';
import { apiUpdatedBy } from '../snippet-write';
import { pathParam } from '../path-param';
import { siteRecordType } from './registry';
import { redactSensitive, SiteRecordWriteError, type SiteRecordAccess, type SiteRecordCaller } from './store';

type ExtensionIdentity = NonNullable<ApiContext['extensionIdentity']>;

/**
 * How an app's installation credential may use one record type, from every
 * scope it holds; null when it may not:
 *
 * - the notebook: `site:notebook:read` reads, `site:notebook:write` writes, as a viewer and an editor do;
 * - the app's own namespace (its id): `site:records:read` reads, `site:records:write` writes. Sensitive
 *   fields follow the type's `sensitive_read` for that permission; `site:records:sensitive:read`
 *   (granted only by a site administrator) reads them as an administrator does;
 * - another app's namespace: only types that app declares `shareable`, read with
 *   `site:records:shared:read`, never their sensitive fields, never written.
 */
export function extensionRecordAccess(identity: Pick<ExtensionIdentity, 'extensionId' | 'scopes'>, definition: SiteRecordTypeDefinition, mode: 'read' | 'write'): { permission: SharePermission; sensitive: boolean } | null {
  const held = (scope: ExtensionScope) => identity.scopes.includes(scope);
  if (definition.namespace === NOTEBOOK_NAMESPACE) {
    if (mode === 'write') return held('site:notebook:write') ? { permission: 'write', sensitive: false } : null;
    return held('site:notebook:read') || held('site:notebook:write') ? { permission: 'read', sensitive: false } : null;
  }
  if (identity.extensionId && definition.namespace === identity.extensionId) {
    const sensitiveScope = held('site:records:sensitive:read');
    if (mode === 'write') {
      return held('site:records:write') ? { permission: 'write', sensitive: sensitiveScope || siteRecordPermits('write', definition.permissions.sensitive_read ?? 'admin') } : null;
    }
    if (!held('site:records:read') && !held('site:records:write')) return null;
    const permission: SharePermission = sensitiveScope ? 'admin' : held('site:records:write') ? 'write' : 'read';
    return { permission, sensitive: sensitiveScope || siteRecordPermits(permission, definition.permissions.sensitive_read ?? 'admin') };
  }
  if (mode === 'read' && definition.shareable === true && held('site:records:shared:read')) return { permission: 'read', sensitive: false };
  return null;
}

const isWrite = (ctx: ApiContext) => ctx.request.method !== 'GET' && ctx.request.method !== 'HEAD';

/** How the caller reads a type: its Site permission, or an app's grants. */
export function recordReader(ctx: ApiContext, definition: SiteRecordTypeDefinition): SiteRecordAccess {
  if (!ctx.extensionIdentity) return ctx.permission;
  return extensionRecordAccess(ctx.extensionIdentity, definition, 'read') ?? { permission: 'read', sensitive: false };
}

/** The caller of a v1 route: its permission, and the person (or key) a write names. */
export function apiRecordCaller(ctx: ApiContext, definition?: SiteRecordTypeDefinition): SiteRecordCaller {
  const actor = ctx.personalUserId ?? apiUpdatedBy(ctx.keyPrefix);
  if (ctx.extensionIdentity && definition) {
    const access = extensionRecordAccess(ctx.extensionIdentity, definition, 'write');
    return access ? { permission: access.permission, actor, sensitive: access.sensitive } : { permission: 'read', actor, sensitive: false };
  }
  return { permission: ctx.permission, actor };
}

/** A refused read or write as its status, with every problem and its path. */
export function recordFailure(error: unknown, ctx: ApiContext): Response {
  if (error instanceof SiteRecordWriteError) {
    return apiError(error.message, error.status, ctx, { code: error.code, ...(error.errors ? { details: { errors: error.errors } } : {}) });
  }
  throw error;
}

/** The record type a route names, or a 404 response; a 403 when an app's grants do not reach it. */
export async function routeRecordType(ctx: ApiContext, params: Record<string, string | undefined>): Promise<SiteRecordTypeDefinition | Response> {
  const namespace = pathParam(params.namespace);
  const type = pathParam(params.type);
  if (!namespace || !type) return apiError('Missing namespace or type', 400, ctx);
  const definition = await siteRecordType(ctx, namespace, type);
  if (!definition) return apiError(`No record type ${namespace}/${type} on this Site. List the types with GET /api/v1/sites/{siteId}/records.`, 404, ctx, { code: 'record_type_not_found' });
  if (ctx.extensionIdentity && !extensionRecordAccess(ctx.extensionIdentity, definition, isWrite(ctx) ? 'write' : 'read')) {
    return apiError(extensionRefusal(ctx.extensionIdentity, definition, isWrite(ctx)), 403, ctx, { code: 'record_scope_denied' });
  }
  return definition;
}

function extensionRefusal(identity: ExtensionIdentity, definition: SiteRecordTypeDefinition, write: boolean): string {
  if (definition.namespace === NOTEBOOK_NAMESPACE) return `This app needs the ${write ? 'site:notebook:write' : 'site:notebook:read'} permission for the notebook; a site administrator grants it.`;
  if (definition.namespace === identity.extensionId) return `This app needs the ${write ? 'site:records:write' : 'site:records:read'} permission for its records; a site administrator grants it.`;
  if (write) return `An app writes only its own records, not those of ${definition.namespace}.`;
  return definition.shareable
    ? `Reading ${definition.namespace}/${definition.type} needs the site:records:shared:read permission; a site administrator grants it.`
    : `${definition.namespace} does not share ${definition.namespace}/${definition.type} with other apps.`;
}

/** A request body for the audit log, with sensitive fields left out. */
export function auditBody(definition: SiteRecordTypeDefinition, body: Record<string, unknown>): Record<string, unknown> {
  return body.data === undefined ? body : { ...body, data: redactSensitive(definition, body.data) };
}

/** A JSON object body, or null. */
export async function jsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const body = await request.json().catch(() => null) as unknown;
  return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
}
