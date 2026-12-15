// GET /api/v1/sites/{siteId}/records[?namespace=notebook]
//
// The Site's record types the caller may read: Core's notebook and the types
// the apps on the Site declare (with the app and its guidance), each with its
// JSON Schema, filterable and sensitive fields, permissions, limits, and its
// count, size and last change. Site records are working data about the Site;
// they are never published. Everyone with access to the Site reads the
// notebook. An app's credential sees the namespaces its grants reach.

import type { APIRoute } from 'astro';
import { apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { listSiteRecordTypes } from '../../../../../../lib/site-records/store';
import { extensionRecordAccess } from '../../../../../../lib/site-records/api';

export const GET: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  const namespace = new URL(request.url).searchParams.get('namespace') ?? undefined;
  const identity = ctx.extensionIdentity;
  const types = await listSiteRecordTypes(ctx, ctx.permission, {
    namespace,
    ...(identity ? { access: (definition, mode) => extensionRecordAccess(identity, definition, mode) } : {}),
  });
  // Each app once, with its guidance for agents; its types name it.
  const apps = new Map<string, NonNullable<(typeof types)[number]['app']>>();
  for (const type of types) if (type.app && !apps.has(type.app.id)) apps.set(type.app.id, type.app);
  return apiResponse(ctx, {
    types: types.map(type => type.app ? { ...type, app: { id: type.app.id, name: type.app.name, status: type.app.status } } : type),
    apps: [...apps.values()],
  });
};
