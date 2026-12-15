// Shared pieces of the v1 site record and notebook routes.

import type { SiteRecordTypeDefinition } from '@typeroll/shared';
import { apiError, type ApiContext } from '../api-auth';
import { apiUpdatedBy } from '../snippet-write';
import { pathParam } from '../path-param';
import { siteRecordType } from './registry';
import { redactSensitive, SiteRecordWriteError, type SiteRecordCaller } from './store';

/** The caller of a v1 route: its permission, and the person (or key) a write names. */
export function apiRecordCaller(ctx: ApiContext): SiteRecordCaller {
  return { permission: ctx.permission, actor: ctx.personalUserId ?? apiUpdatedBy(ctx.keyPrefix) };
}

/** A refused read or write as its status, with every problem and its path. */
export function recordFailure(error: unknown, ctx: ApiContext): Response {
  if (error instanceof SiteRecordWriteError) {
    return apiError(error.message, error.status, ctx, { code: error.code, ...(error.errors ? { details: { errors: error.errors } } : {}) });
  }
  throw error;
}

/** The record type a route names, or a 404 response. */
export async function routeRecordType(ctx: ApiContext, params: Record<string, string | undefined>): Promise<SiteRecordTypeDefinition | Response> {
  const namespace = pathParam(params.namespace);
  const type = pathParam(params.type);
  if (!namespace || !type) return apiError('Missing namespace or type', 400, ctx);
  const definition = await siteRecordType(ctx, namespace, type);
  if (!definition) return apiError(`No record type ${namespace}/${type} on this Site. List the types with GET /api/v1/sites/{siteId}/records.`, 404, ctx, { code: 'record_type_not_found' });
  return definition;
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
