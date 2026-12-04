// Cookie-auth: remove one of the organization's own tool descriptions.

import type { APIRoute } from 'astro';
import { json, requireOrganizationOwnerOrAdmin } from '../../../../lib/access';
import { removeConnector } from '../../../../lib/connectors/registry';

export const DELETE: APIRoute = async ({ cookies, params }) => {
  const guard = await requireOrganizationOwnerOrAdmin(cookies, 'Only Organization owners and admins can remove tools.');
  if (!guard.ok) return guard.response;
  return await removeConnector(guard.value.orgId, String(params.toolId ?? '')) ? json({ ok: true }) : json({ error: 'Not found' }, 404);
};
