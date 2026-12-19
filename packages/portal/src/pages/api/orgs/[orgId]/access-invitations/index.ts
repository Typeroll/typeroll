// GET  /api/orgs/{orgId}/access-invitations?site_id= — the invitations of the
//      Organization's default group, or of a Site's access group:
//      { invitations, truncated }
// POST /api/orgs/{orgId}/access-invitations — JSON { email, role_id,
//      request_id, site_id?, group_id, content_types? }: invite a person;
//      { invitation }. `content_types` goes with a role that is limited to
//      some content types, and needs `site_id`.
//      `group_id` is the group the form showed the Sites of (null: the
//      default group) and `request_id` a UUID reused on every retry.
//
// Only while an external access provider decides access and takes
// invitations (lib/access-provider/invitations.ts). Portal sessions of an
// owner only; there is no REST or MCP equivalent.

import type { APIRoute } from 'astro';
import { accessInvitationRoute, jsonBody, siteIdOf } from '../../../../../lib/access-invitation-routes';
import { invitePerson, listInvitations } from '../../../../../lib/access-provider/invitations';

export const GET: APIRoute = ({ cookies, params, url }) =>
  accessInvitationRoute(cookies, params.orgId, person => listInvitations({ ...person, siteId: siteIdOf(url.searchParams.get('site_id')) }));

export const POST: APIRoute = ({ cookies, params, request }) =>
  accessInvitationRoute(cookies, params.orgId, async person => {
    const body = await jsonBody(request);
    return {
      invitation: await invitePerson({
        ...person, siteId: siteIdOf(body.site_id), expectedGroup: body.group_id, email: body.email, roleId: body.role_id, requestId: body.request_id, contentTypes: body.content_types,
      }),
    };
  });
