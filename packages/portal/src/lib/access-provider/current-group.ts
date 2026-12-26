// The access group a person stands in while they work in an Organization.
//
// With an external access provider deciding access (mode `enforce`), an
// Organization's Sites lie in access groups, and the portal shows that level
// between the Organization and the Site: one group is current, and the
// dashboard, the site picker and the New site page work in it.
//
// Which group is current:
//   1. the open Site's group, on a page of a Site of this Organization;
//   2. the group the person chose last (a cookie), while it is still theirs;
//   3. the Organization's default group, when their access answer names one;
//   4. their first group by name.
//
// The cookie is a browser-local preference, like the selected Organization,
// and never an authorization claim: it is read against the person's groups
// from the provider on every request, and a group that is no longer theirs is
// ignored. Built in, and in the mode `link`, there is no such level: null.

import type { AstroCookies } from 'astro';
import type { Site } from '@typeroll/shared';
import { fallBack } from '../runtime/error-log';
import { portalCookiesSecure } from '../local-e2e';
import { externalAccessActive } from './index';
import type { AccessGroupWords } from './group-words';
import { accessGroupWords, organizationAccessGroups, type AccessGroupOption } from './site-groups';

export { accessGroupWords };

const COOKIE = 'typeroll_access_group';
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export interface CurrentAccessGroup {
  /** The person's groups in the Organization, the default first. Never empty. */
  groups: AccessGroupOption[];
  current: AccessGroupOption;
  words: AccessGroupWords;
}

/** The group the person chose last in this Organization, as the cookie says: unchecked. */
export function preferredAccessGroup(cookies: AstroCookies, userId: string, orgId: string): string | null {
  const raw = cookies.get(COOKIE)?.value;
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { userId?: unknown; orgId?: unknown; groupId?: unknown };
    return value.userId === userId && value.orgId === orgId && typeof value.groupId === 'string' && ID.test(value.groupId) ? value.groupId : null;
  } catch {
    return null;
  }
}

export function rememberAccessGroup(cookies: AstroCookies, userId: string, orgId: string, groupId: string): void {
  cookies.set(COOKIE, JSON.stringify({ userId, orgId, groupId }), {
    httpOnly: true, secure: portalCookiesSecure(), sameSite: 'lax', path: '/', maxAge: 14 * 24 * 60 * 60,
  });
}

/** The id of the group a Site lies in among `groups`: the one it names, else the default. Null: none of them. */
export function siteGroupId(groups: AccessGroupOption[], site: Pick<Site, 'access_group'>): string | null {
  const stored = typeof site.access_group === 'string' && site.access_group ? site.access_group : null;
  return (stored ? groups.find(group => group.id === stored) : groups.find(group => group.default))?.id ?? null;
}

/** Pure: the current group among a person's groups (see the order above). */
export function chooseCurrentGroup(groups: AccessGroupOption[], options: { site?: Pick<Site, 'access_group'> | null; preferred?: string | null }): AccessGroupOption | null {
  const named = groups.filter(group => group.id !== null);
  if (!named.length) return null;
  const ofSite = options.site ? siteGroupId(named, options.site) : null;
  return named.find(group => group.id === ofSite)
    ?? named.find(group => group.id === options.preferred)
    ?? named.find(group => group.default)
    ?? named[0]!;
}

/**
 * The person's groups in the Organization and the one they stand in, or null: no provider decides access, the
 * provider gives them no group there, or it cannot be asked right now (pages then show every Site they may open).
 * `site` is the open Site, when it belongs to this Organization.
 */
export async function currentAccessGroup(args: { cookies: AstroCookies; userId: string; orgId: string; site?: Pick<Site, 'access_group'> | null }): Promise<CurrentAccessGroup | null> {
  if (!externalAccessActive()) return null;
  const answer = await organizationAccessGroups(args.userId, args.orgId).catch(fallBack('current-group/currentAccessGroup', null));
  if (!answer || answer.managed_by !== 'provider') return null;
  const groups = answer.groups.filter(group => group.id !== null);
  const current = chooseCurrentGroup(groups, { site: args.site, preferred: preferredAccessGroup(args.cookies, args.userId, args.orgId) });
  return current ? { groups, current, words: answer.label } : null;
}

/** The Sites of `sites` that lie in the current group. Without one (null), all of them. */
export function sitesInCurrentGroup<T extends Pick<Site, 'access_group'>>(sites: T[], group: CurrentAccessGroup | null): T[] {
  return group ? sites.filter(site => siteGroupId(group.groups, site) === group.current.id) : sites;
}
