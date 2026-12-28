// GET /app/switch?organization_id=<id>[&group_id=<id>][&to=members][&next=/app/sites/…]
//
// Open the portal in one of the person's Organizations: select it and go to
// its dashboard, with `to=members` to its Members page (the account deletion
// page links there), or with `next` to a page of a Site (a Site address opened
// while the person works in another of their Organizations, lib/access.ts). A link for navigation drawn outside the portal (an external
// access provider's shared navigation, lib/access-provider/navigation.ts),
// which can only link, not post. Selecting is the same as the organization
// switcher's POST /api/orgs/switch: a browser-local preference, never an
// authorization claim; every page checks membership again. `group_id` selects
// the access group the person stands in there (lib/access-provider/
// current-group.ts), when it is one of theirs; another value is ignored. An
// Organization the person does not work in leaves the selection unchanged.
//
// A link on another site (`Sec-Fetch-Site: cross-site`) does not switch by
// itself: another site could otherwise change the selection unnoticed. The
// person confirms on a page here, whose link is then same-origin. The
// provider's navigation inside Typeroll is same-origin and switches at once;
// a link from the provider's other products, when they are on another site,
// takes the one confirmation, so it still works. Browsers that send no
// Sec-Fetch-Site (and typed or bookmarked addresses, `none`) switch at once.

import type { APIRoute } from 'astro';
import { getSession } from '../../lib/auth';
import { organizationMembership, rememberOrganization, selectOrganization } from '../../lib/organization-session';
import { fallBack } from '../../lib/runtime/error-log';
import { externalAccessActive } from '../../lib/access-provider';
import { rememberAccessGroup } from '../../lib/access-provider/current-group';
import { organizationAccessGroups } from '../../lib/access-provider/site-groups';
import { safeReturnPath } from '../../lib/return-path';
import type { InterfaceLanguage } from '@typeroll/shared';
import { LANGUAGE_COOKIE, requestedInterfaceLanguage } from '../../lib/interface-language';
import { translator } from '../../i18n';

export const MEMBERS_PAGE = '/app/settings/members';

const go = (location: string) => new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store' } });

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Ask before switching for a link from another site; the link here is same-origin. */
function confirmation(name: string, url: URL, language: InterfaceLanguage): Response {
  const here = `${url.pathname}${url.search}`;
  const t = translator(language);
  const say = (key: Parameters<typeof t>[0]) => escapeHtml(t(key, { name }));
  const body = `<!doctype html><html lang="${language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${say('core.switch.title')}</title>`
    + '<main style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">'
    + `<h1>${say('core.switch.heading')}</h1><p>${say('core.switch.body')}</p>`
    + `<p><a href="${escapeHtml(here)}">${say('core.switch.open')}</a></p><p><a href="/app">${say('core.switch.stay')}</a></p></main></html>`;
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}

export const GET: APIRoute = async ({ cookies, url, request, locals }) => {
  const session = await getSession(cookies);
  if (!session) return go(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  const orgId = url.searchParams.get('organization_id');
  const membership = orgId ? await organizationMembership(session.userId, orgId) : null;
  if (orgId && membership) {
    if (request.headers.get('sec-fetch-site') === 'cross-site') return confirmation(membership.name, url, locals?.interfaceLanguage ?? requestedInterfaceLanguage(cookies.get(LANGUAGE_COOKIE)?.value, request.headers.get('accept-language')));
    if (session.orgId) await rememberOrganization(session.userId, session.orgId);
    await rememberOrganization(session.userId, orgId);
    if (orgId !== session.orgId) selectOrganization(cookies, session.userId, orgId);
    const groupId = url.searchParams.get('group_id');
    if (groupId && externalAccessActive()) {
      const groups = (await organizationAccessGroups(session.userId, orgId).catch(fallBack('app/switch/organizationAccessGroups', null)))?.groups ?? [];
      if (groups.some(group => group.id === groupId)) rememberAccessGroup(cookies, session.userId, orgId, groupId);
    }
  }
  if (!orgId || !membership) return go('/app');
  if (url.searchParams.get('to') === 'members') return go(MEMBERS_PAGE);
  // Only a Site page of this portal; the page checks access itself, as every page does.
  const next = safeReturnPath(url.searchParams.get('next'));
  return go(next?.startsWith('/app/sites/') ? next : '/app');
};
