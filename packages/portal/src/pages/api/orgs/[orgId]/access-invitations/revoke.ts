// POST /api/orgs/{orgId}/access-invitations/revoke — JSON { invitation_id,
// revision, site_id? }: revoke a pending invitation; { invitation }. The id is in the
// body because it is the provider's, not a path segment. Same rules as
// ./index.ts.

import type { APIRoute } from 'astro';
import { accessInvitationRoute, jsonBody, siteIdOf } from '../../../../../lib/access-invitation-routes';
import { revokeInvitation } from '../../../../../lib/access-provider/invitations';

export const POST: APIRoute = ({ cookies, params, request }) =>
  accessInvitationRoute(cookies, params.orgId, async person => {
    const body = await jsonBody(request);
    return { invitation: await revokeInvitation({ ...person, invitationId: body.invitation_id, revision: body.revision, siteId: siteIdOf(body.site_id) }) };
  });
