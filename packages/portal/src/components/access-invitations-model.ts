// Pure helpers behind AccessInvitations.tsx: the roles in the order a page
// offers them, the request a form sends and what the person reads about it.

import { DEFAULT_GROUP_WORDS, withArticle, type AccessGroupWords } from '../lib/access-provider/group-words';
import type { AccessInvitation, AccessInvitationRole } from '../lib/access-provider/contract';
import { shortDate } from './members-model';

export const accessInvitationsApi = (orgId: string) => `/api/orgs/${encodeURIComponent(orgId)}/access-invitations`;

/** The provider's order, with external roles first on a Site's page and internal ones first for the Organization. */
export function orderRoles(roles: readonly AccessInvitationRole[], externalFirst: boolean): AccessInvitationRole[] {
  // `externalFirst` is a Site's page, the only place where a limited role's content types can be chosen.
  const offered = externalFirst ? roles : roles.filter(role => !role.content_limited);
  return [...offered.filter(role => role.internal !== externalFirst), ...offered.filter(role => role.internal === externalFirst)];
}

/** Whether the role makes the person an administrator of the whole Organization, not only of the group's Sites. */
export const administersOrganization = (role: AccessInvitationRole, group: string | null): boolean => group === null && role.internal && role.id === 'admin';

/**
 * How to give access to one Site of a shared group: the setting's address for a person who may move the Site,
 * else null. The link's text is the middle part.
 */
export interface OwnGroup { href: string | null }
export const ownGroupText = (words: AccessGroupWords = DEFAULT_GROUP_WORDS) =>
  ['To give access to only this Site, first ', `move it to ${withArticle(words.singular)} of its own`, '.'] as const;

export interface InvitationForm { email: string; roleId: string; contentTypes: string[] }

/** An invitation as the portal lists it: with the content types chosen for a limited role on this Site. */
export type ListedInvitation = AccessInvitation & { content_types?: string[] };

/**
 * The request for a submitted form. A retry of the same input keeps its `request_id`, so the provider never mails
 * twice; another address or role is another invitation.
 */
export function nextRequest(previous: { form: InvitationForm; requestId: string } | null, form: InvitationForm, newId: () => string): { form: InvitationForm; requestId: string } {
  return previous && previous.form.email === form.email && previous.form.roleId === form.roleId && previous.form.contentTypes.join() === form.contentTypes.join() ? previous : { form, requestId: newId() };
}

const EMAIL_STATUS: Record<AccessInvitation['email_status'], (sent: string) => string> = {
  sent: sent => `Sent ${sent}`,
  pending: () => 'The email is being sent',
  failed: () => 'The email could not be sent. Revoke the invitation and invite the person again.',
  unknown: () => 'It is not known whether the email was sent',
};

/** The line under a pending invitation: how the mail went and how long the invitation is valid. */
export function invitationDetail(invitation: AccessInvitation, locale?: string): string {
  const status = EMAIL_STATUS[invitation.email_status](shortDate(invitation.created_at, locale)).trim();
  return invitation.expires_at ? `${status}${status.endsWith('.') ? ' Valid' : ' · valid'} until ${shortDate(invitation.expires_at, locale)}` : status;
}

/** Newest first. */
export const pendingInvitations = <T extends AccessInvitation>(invitations: readonly T[]): T[] =>
  invitations.filter(invitation => invitation.state === 'pending').sort((a, b) => b.created_at.localeCompare(a.created_at));

/** What became of an invitation the person tried to revoke when that was refused or its answer was lost; null: still pending. */
export function revokedOutcome(invitation: AccessInvitation | undefined): string | null {
  if (!invitation) return 'The invitation no longer exists.';
  if (invitation.state === 'pending') return null;
  return { revoked: `The invitation to ${invitation.email} is revoked.`, accepted: `${invitation.email} has already accepted the invitation.`, expired: `The invitation to ${invitation.email} has expired.` }[invitation.state];
}

export function invitationApiError(body: unknown, fallback: string): string {
  const error = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
  return typeof error === 'string' && error ? error : fallback;
}
