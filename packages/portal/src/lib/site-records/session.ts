// The portal's session routes for site records (/api/sites/{siteId}/records/**):
// the same store, permissions and history as the v1 routes, for a signed-in
// person instead of an API key. The Notebook area, the Page notes in the
// editors and (later) the generic lists of app record types call them.

import type { APIContext } from 'astro';
import type { SharePermission, SiteRecordTypeDefinition } from '@typeroll/shared';
import { json, requirePermission, requireSiteAccess, type SiteContext } from '../access';
import { pathParam } from '../path-param';
import { siteRecordType, type SiteRecordScope } from './registry';
import { SiteRecordWriteError, type ListRecordsOptions, type SiteRecordCaller } from './store';

export interface SessionRecordRoute {
  ctx: SiteContext;
  scope: SiteRecordScope;
  caller: SiteRecordCaller;
  /** The record type the path names; null for routes without one. */
  definition: SiteRecordTypeDefinition | null;
}

/**
 * The signed-in caller of a records route and the type its path names.
 * `needed` above read also refuses an archived or frozen Site.
 */
export async function sessionRecordRoute(context: Pick<APIContext, 'cookies' | 'params' | 'locals'>, needed: SharePermission = 'read'): Promise<SessionRecordRoute | Response> {
  const guard = await requireSiteAccess(context.cookies, context.params.siteId, context.locals);
  if (!guard.ok) return guard.response;
  const checked = requirePermission(guard.value, needed);
  if (!checked.ok) return checked.response;
  const ctx = guard.value;
  const scope: SiteRecordScope = { orgId: ctx.owner_org_id, siteId: ctx.site.id };
  const caller: SiteRecordCaller = { permission: ctx.permission, actor: ctx.session.email || ctx.session.userId };
  if (context.params.namespace === undefined) return { ctx, scope, caller, definition: null };
  const namespace = pathParam(context.params.namespace);
  const type = pathParam(context.params.type);
  if (!namespace || !type) return json({ error: 'Missing namespace or type' }, 400);
  const definition = await siteRecordType(scope, namespace, type);
  if (!definition) return json({ error: `No record type ${namespace}/${type} on this Site.`, code: 'record_type_not_found' }, 404);
  return { ctx, scope, caller, definition };
}

/** A refused read or write as its status, with every problem and its path. */
export function sessionRecordFailure(error: unknown): Response {
  if (error instanceof SiteRecordWriteError) {
    return json({ error: error.message, code: error.code, ...(error.errors ? { errors: error.errors } : {}) }, error.status);
  }
  throw error;
}

/** A JSON object body, or null. */
export async function sessionJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const body = await request.json().catch(() => null) as unknown;
  return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
}

function filterValue(definition: SiteRecordTypeDefinition, field: string, raw: string): string | number | boolean {
  const type = definition.schema.properties[field]?.type;
  if (type === 'boolean') return raw === 'true';
  if ((type === 'number' || type === 'integer') && raw.trim() !== '' && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}

/** List options from a query string, as the v1 list reads them: `filter.<field>=`, `page_id`, `include_superseded`, `cursor`, `limit`, `order`. */
export function listOptionsFromQuery(definition: SiteRecordTypeDefinition, query: URLSearchParams): ListRecordsOptions {
  const filters: Record<string, string | number | boolean> = {};
  for (const [key, value] of query) if (key.startsWith('filter.')) filters[key.slice(7)] = filterValue(definition, key.slice(7), value);
  return {
    filters,
    ...(query.get('page_id') ? { page_id: query.get('page_id')! } : {}),
    include_superseded: query.get('include_superseded') === 'true',
    ...(query.get('cursor') ? { cursor: query.get('cursor')! } : {}),
    ...(query.get('limit') ? { limit: Number(query.get('limit')) || 50 } : {}),
    ...(query.get('order') ? { order: query.get('order') as 'oldest' | 'newest' } : {}),
  };
}
