// Who may act on site transfers through /api/v1/organization: a personal
// connection (MCP or a personal API token) of an owner or administrator in
// the Organization named by Typeroll-Organization. An Organization API key
// cannot: accepting a site or giving one away is the decision of a person
// who runs the Organization, and the transfer audit names that person.

import { apiError, type ApiContext } from '../api-auth';
import type { GuardResult } from '../access';
import { requireApiMemberActor } from '../member-api';
import type { TransferPerson } from './routes';

export async function requireTransferManager(request: Request): Promise<GuardResult<{ ctx: ApiContext; person: TransferPerson }>> {
  const guard = await requireApiMemberActor(request);
  if (!guard.ok) return guard;
  const { ctx, actor } = guard.value;
  if (!actor.userId) {
    return { ok: false, response: apiError('Site transfers need a personal connection (MCP or a personal API token) of an owner or administrator. Organization API keys cannot propose, accept or cancel them.', 403, ctx, { code: 'personal_connection_required' }) };
  }
  if (actor.role !== 'owner' && actor.role !== 'admin') {
    return { ok: false, response: apiError('Only owners and administrators of the Organization can see and act on its site transfers.', 403, ctx, { code: 'site_transfer_permission' }) };
  }
  return { ok: true, value: { ctx, person: { userId: actor.userId, role: actor.role } } };
}
