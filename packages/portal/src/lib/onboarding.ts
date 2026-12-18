// Where a signed-in person belongs when they reach /onboarding, or ask for an
// account of their own at /signup/provider. /onboarding never redirects to
// /signup/provider, only links to it, so the two cannot loop.

import type { SessionIdentity } from './auth';
import { hasSiteMemberships } from './site-member-access';
import { isSiteMemberAppPath } from './site-member-surface';

/**
 * The portal page this person already has, or null when they have none and
 * stay: without an active Organization, a site member goes to pages a site
 * member may open, unless they ask for an Organization (`add`). Another page
 * needs an Organization, so they stay; with an external access provider
 * (`managed`) they cannot create one here and go to their Sites instead.
 */
export function portalDestination(orgId: string | undefined, siteMember: boolean, next: string | null, add: boolean, managed = false): string | null {
  if (add) return null;
  if (orgId) return next ?? '/app';
  if (!siteMember) return null;
  return !next || isSiteMemberAppPath(new URL(next, 'https://portal.invalid').pathname) ? next ?? '/app' : managed ? '/app' : null;
}

/** /onboarding with `next` and further parameters, for example an error to show. */
export function onboardingPath(next: string | null, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams(extra);
  if (next) params.set('next', next);
  const query = params.toString();
  return `/onboarding${query ? `?${query}` : ''}`;
}

/**
 * With an external access provider: the portal page a signed-in person who opens /signup/provider goes to, or
 * null when account creation should start, because they have no Organization and no Site here (or, as a site
 * member, ask for an Organization with `add`). An unconfirmed account counts as signed out, as everywhere.
 */
export async function managedSignUpDestination(session: SessionIdentity, next: string | null, add: boolean): Promise<string | null> {
  if (!session.emailVerified) return null;
  return session.orgId || (!add && await hasSiteMemberships(session.userId)) ? next ?? '/app' : null;
}
