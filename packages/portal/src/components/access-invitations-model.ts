// Pure helpers behind AccessInvitations.tsx: the roles in the order a page
// offers them, the request a form sends and what the person reads about it.

import { DEFAULT_GROUP_WORDS, titled, withArticle, type AccessGroupWords } from '../lib/access-provider/group-words';
import type { AccessInvitation, AccessInvitationRole } from '../lib/access-provider/contract';
import { shortDate } from './members-model';
import { clientTranslator, type ClientTranslator } from '../i18n/client';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };

/** The words of the shared parts; a page's own translator (i18n/index.ts) fits too. */
export type CoreTranslator = ClientTranslator<keyof typeof english>;
const ENGLISH: CoreTranslator = clientTranslator(english);

/** Which sentence names the group: Core's own word, the word "workspace", or whatever else a provider calls it. */
export function groupKind(words: AccessGroupWords): 'workspace' | 'access_group' | 'custom' {
  const word = words.singular.toLowerCase();
  return word === 'workspace' ? 'workspace' : word === DEFAULT_GROUP_WORDS.singular ? 'access_group' : 'custom';
}

/** Where the groups are managed: "Workspaces are managed in Example Accounts." */
export const groupsManagedText = (words: AccessGroupWords, provider: string, t: CoreTranslator = ENGLISH): string =>
  t(`core.invitations.groups_managed.${groupKind(words)}`, { groups: titled(words.plural), provider });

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
export function ownGroupText(words: AccessGroupWords = DEFAULT_GROUP_WORDS, t: CoreTranslator = ENGLISH): readonly [string, string, string] {
  // The catalog marks the link with <a>…</a>, so each language puts it where it reads well.
  const text = t(`core.invitations.own_group.${groupKind(words)}`, { group: withArticle(words.singular) });
  const parts = /^(.*)<a>(.*)<\/a>(.*)$/s.exec(text);
  return parts ? [parts[1]!, parts[2]!, parts[3]!] : ['', text, ''];
}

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

/** The line under a pending invitation: how the mail went and how long the invitation is valid. */
export function invitationDetail(invitation: AccessInvitation, locale?: string, t: CoreTranslator = ENGLISH): string {
  const status = t(`core.invitations.status.${invitation.email_status}`, { date: shortDate(invitation.created_at, locale) }).trim();
  return invitation.expires_at ? t(status.endsWith('.') ? 'core.invitations.valid_sentence' : 'core.invitations.valid_inline', { status, date: shortDate(invitation.expires_at, locale) }) : status;
}

/** Newest first. */
export const pendingInvitations = <T extends AccessInvitation>(invitations: readonly T[]): T[] =>
  invitations.filter(invitation => invitation.state === 'pending').sort((a, b) => b.created_at.localeCompare(a.created_at));

/** What became of an invitation the person tried to revoke when that was refused or its answer was lost; null: still pending. */
export function revokedOutcome(invitation: AccessInvitation | undefined, t: CoreTranslator = ENGLISH): string | null {
  if (!invitation) return t('core.invitations.gone');
  if (invitation.state === 'pending') return null;
  return t(`core.invitations.${invitation.state}`, { address: invitation.email });
}

export function invitationApiError(body: unknown, fallback: string): string {
  const error = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
  return typeof error === 'string' && error ? error : fallback;
}
