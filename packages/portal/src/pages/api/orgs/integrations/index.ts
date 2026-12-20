// Cookie-auth: install a tool description for the organization (owners and admins).

import type { APIRoute } from 'astro';
import { json, requireOrganizationOwnerOrAdmin } from '../../../../lib/access';
import { ConnectorError, installConnector } from '../../../../lib/connectors/registry';
import { logError } from '../../../../lib/runtime/error-log';

export const POST: APIRoute = async ({ request, cookies }) => {
  const guard = await requireOrganizationOwnerOrAdmin(cookies, 'Only Organization owners and admins can add tools.');
  if (!guard.ok) return guard.response;
  const body = await request.json().catch(() => null) as { description?: unknown } | null;
  if (!body) return json({ error: 'Invalid JSON body' }, 400);
  try { return json(await installConnector(guard.value.orgId, body.description, guard.value.userId)); }
  catch (error) {
    if (error instanceof ConnectorError) return json({ error: error.message }, error.status);
    logError('request_error', error);
    return json({ error: 'The tool could not be added' }, 500);
  }
};
