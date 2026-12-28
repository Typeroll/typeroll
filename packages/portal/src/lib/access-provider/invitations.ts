// Inviting people from the portal while an external access provider decides
// access (./contract.ts: `describe().invitations`, `invitations`, `invite`,
// `revokeInvitation`).
//
// The provider keeps the only record of invitations and sends their mail;
// Core is a second surface for it and stores only which content types a
// limited role covers (lib/site-content-access.ts). Only an owner of the
// Organization may list, invite or revoke: Core asks the provider for the
// person's role first (again, not a kept answer, for a change) and the
// provider decides every request once more for the acting person. Only the
// portal's own session routes lead here (pages/api/orgs/[orgId]/access-invitations):
// API keys, the REST API and MCP keep answering `access_managed_externally`.
//
// Addresses go to the acting owner's browser and nowhere else. Nothing here
// logs an address, a provider's message (it may quote one) or an input.

import { MAIN_VERSION_ID, isArchivedSite, normalizeContentLimit, paths, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { invitedContentTypes, setInvitedContentTypes } from '../site-content-access';
import { vstore } from '../version-store';
import { isEmailAddress } from '../email-address';
import type { AccessInvitation, AccessInvitationRole, AccessProviderMethods, AccessResult } from './contract';
import { ACCESS_SIGN_IN_REQUIRED } from './errors';
import { providerOrganization } from './external';
import { accessDecisions, accessProviderDescription, boundAccessProvider } from './index';

export type InvitationErrorCode =
  | 'forbidden' | 'invalid_request' | 'conflict' | 'limit_reached' | 'not_found'
  | typeof ACCESS_SIGN_IN_REQUIRED | 'access_provider_unavailable' | 'invitations_not_supported';

const STATUS: Record<InvitationErrorCode, number> = {
  forbidden: 403, invalid_request: 400, conflict: 409, limit_reached: 429, not_found: 404,
  [ACCESS_SIGN_IN_REQUIRED]: 401, access_provider_unavailable: 503, invitations_not_supported: 409,
};

type Action = 'list' | 'invite' | 'revoke';

/** A refused invitation request, with a text for the person. Never the provider's own message. */
export class InvitationError extends Error {
  readonly status: number;
  constructor(readonly code: InvitationErrorCode, message: string) {
    super(message);
    this.name = 'InvitationError';
    this.status = STATUS[code];
  }
}

/** What the person reads for each refusal of the provider. */
export function invitationErrorText(code: InvitationErrorCode, action: Action): string {
  switch (code) {
    case 'forbidden': return 'Only an owner of the Organization can invite people.';
    case 'invalid_request': return action === 'invite' ? 'The invitation was not accepted. Check the email address and the role.' : 'The request was not accepted. Reload the page and try again.';
    case 'conflict': return action === 'invite'
      ? 'This person already has access here or a pending invitation.'
      : 'The invitation changed in the meantime.';
    case 'limit_reached': return 'No more invitations can be sent right now. Revoke invitations that are no longer needed, or try again tomorrow.';
    case 'not_found': return action === 'revoke' ? 'The invitation no longer exists.' : 'The Organization or group was not found.';
    case ACCESS_SIGN_IN_REQUIRED: return 'Your sign-in needs to be renewed first. Sign out, sign in again and try once more.';
    case 'invitations_not_supported': return 'People cannot be invited from Typeroll on this deployment.';
    default: return action === 'invite'
      ? 'It is not certain that the invitation was sent. Try again: the same invitation is never sent twice.'
      : action === 'revoke' ? 'It is not certain that the invitation was revoked. Try again in a moment.'
        : 'The invitations cannot be shown right now.';
  }
}

const refuse = (code: InvitationErrorCode, action: Action): InvitationError => new InvitationError(code, invitationErrorText(code, action));

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const INVITATION_ID = /^[\x21-\x7e]{1,200}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATES: readonly AccessInvitation['state'][] = ['pending', 'accepted', 'revoked', 'expired'];
const EMAIL_STATES: readonly AccessInvitation['email_status'][] = ['sent', 'failed', 'unknown', 'pending'];

/** The roles people can be invited with, or null when the provider does not take invitations from Core. */
export async function invitationRoles(language?: string): Promise<AccessInvitationRole[] | null> {
  const roles = (await accessProviderDescription())?.invitations?.roles ?? null;
  return roles && language ? roles.map(role => roleInLanguage(role, language)) : roles;
}

/** A role with its name and description in `language`, where the provider gave them; else as it is. */
export function roleInLanguage(role: AccessInvitationRole, language: string): AccessInvitationRole {
  const words = role.translations?.[language];
  const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : null;
  if (!words || typeof words !== 'object') return role;
  return { ...role, name: text(words.name) ?? role.name, ...(text(words.description) ?? role.description ? { description: text(words.description) ?? role.description } : {}) };
}

/**
 * Whether the person is an owner of the Organization, the only one who invites. `fresh` asks the provider
 * again. Throws AccessProviderFailure when it cannot answer.
 */
export async function canInvite(userId: string, orgId: string, options: { fresh?: boolean } = {}): Promise<boolean> {
  const service = boundAccessProvider();
  return !!service && (await providerOrganization(service, userId, orgId, options))?.role === 'owner';
}

/** An invitation with the content types chosen for it on the Site it is listed for. */
export type SiteInvitation = AccessInvitation & { content_types?: string[] };

/** Where an invitation leads: a Site's access group, or the Organization's default group (`group` null). */
export interface InvitationTarget {
  orgId: string;
  /** As stored on the Site; null for the default group. */
  group: string | null;
}

/** The Sites an invited person reaches: everything in the group. */
export interface InvitationReach {
  /** Sites of the group the viewer can open, by name. */
  sites: Array<{ id: string; name: string }>;
  /** Further Sites of the group the viewer cannot open. */
  others: number;
}

const storedGroup = (site: Pick<Site, 'access_group'>): string | null =>
  typeof site.access_group === 'string' && site.access_group ? site.access_group : null;

/**
 * The group a Site is in, as an invitation names it. A Site that names the default group by its id is in the
 * same group as one that names none.
 */
async function targetGroup(userId: string, orgId: string, site: Pick<Site, 'access_group'> | null): Promise<{ group: string | null; defaultId: string | null }> {
  const defaultId = await accessDecisions().defaultGroup?.(userId, orgId) ?? null;
  const stored = site ? storedGroup(site) : null;
  return { group: stored === defaultId ? null : stored, defaultId };
}

/** The group an invitation from the Members page (`site` null) or a Site's People page is for, with its Sites. */
export async function invitationReach(userId: string, orgId: string, site: Pick<Site, 'access_group'> | null): Promise<{ target: InvitationTarget; reach: InvitationReach }> {
  const { group, defaultId } = await targetGroup(userId, orgId, site);
  const inGroup = (await getStore().listDocs<Site>(paths.sites(orgId))).filter(candidate => {
    const stored = storedGroup(candidate);
    return (stored === defaultId ? null : stored) === group;
  });
  const visible = await accessDecisions().visibleOrganizationSites(userId, orgId, inGroup);
  return {
    target: { orgId, group },
    reach: {
      sites: visible.map(entry => ({ id: entry.id, name: entry.name || entry.id })).sort((a, b) => a.name.localeCompare(b.name)),
      others: inGroup.length - visible.length,
    },
  };
}

/** Throws unless invitations are supported and the person is an owner; returns the provider. */
async function authorize(userId: string, orgId: string, action: Action): Promise<AccessProviderMethods> {
  const service = boundAccessProvider();
  if (!service || !await invitationRoles()) throw refuse('invitations_not_supported', action);
  if (!ID.test(orgId) || !await canInvite(userId, orgId, { fresh: action !== 'list' })) throw refuse('forbidden', action);
  return service;
}

/** Read the request's target: the Organization's default group, or the group of one of its Sites. */
async function resolveTarget(userId: string, orgId: string, siteId: string | null, action: Action): Promise<InvitationTarget> {
  if (siteId === null) return { orgId, group: null };
  const site = ID.test(siteId) ? await getStore().getDoc<Site>(paths.site(orgId, siteId)) : null;
  if (!site) throw new InvitationError('not_found', 'Site not found.');
  if (action === 'invite' && isArchivedSite(site)) throw new InvitationError('conflict', 'This Site is archived. Restore it before inviting people.');
  return { orgId, group: (await targetGroup(userId, orgId, site)).group };
}

/** The invitations of the Organization's default group, or of a Site's group. */
export async function listInvitations(args: { userId: string; orgId: string; siteId: string | null }): Promise<{ invitations: SiteInvitation[]; truncated: boolean }> {
  const service = await authorize(args.userId, args.orgId, 'list');
  const target = await resolveTarget(args.userId, args.orgId, args.siteId, 'list');
  const value = await ask('list', service.invitations && (() => service.invitations!({
    organization_id: args.orgId, ...(target.group ? { group_id: target.group } : {}), acting_user_id: args.userId,
  })));
  if (!Array.isArray(value?.invitations)) throw malformed('list');
  const invitations = value.invitations.flatMap(entry => {
    const invitation = readInvitation(entry);
    return invitation && (!target.group || invitation.group_id === target.group) ? [invitation] : [];
  });
  const limited = new Set((await invitationRoles())?.filter(role => role.content_limited).map(role => role.id));
  const siteId = args.siteId;
  return {
    invitations: siteId === null ? invitations : await Promise.all(invitations.map(async invitation => invitation.state === 'pending' && limited.has(invitation.role_id)
      ? { ...invitation, content_types: await invitedContentTypes(args.orgId, siteId, invitation.email) ?? [] } : invitation)),
    truncated: value.truncated === true,
  };
}

/**
 * Invite one person. `expectedGroup` is the group the form named its Sites for: when the Site has moved to
 * another group since, nothing is sent, because the person would reach other Sites than the owner read.
 * `requestId` is the form's, the same on every retry, so a retry never sends a second mail.
 */
export async function invitePerson(args: {
  userId: string; orgId: string; siteId: string | null; expectedGroup: unknown; email: unknown; roleId: unknown; requestId: unknown;
  /** The content types a limited role (`content_limited`) may change on the Site. */
  contentTypes?: unknown;
}): Promise<SiteInvitation> {
  const service = await authorize(args.userId, args.orgId, 'invite');
  const email = typeof args.email === 'string' ? args.email.trim().toLowerCase() : '';
  if (email.length > 254 || !isEmailAddress(email)) throw new InvitationError('invalid_request', 'Enter an email address.');
  const role = (await invitationRoles())?.find(entry => entry.id === args.roleId);
  if (!role) throw new InvitationError('invalid_request', 'Choose a role.');
  const contentTypes = await chosenTypes(args, role);
  if (typeof args.requestId !== 'string' || !UUID.test(args.requestId)) throw refuse('invalid_request', 'invite');
  const target = await resolveTarget(args.userId, args.orgId, args.siteId, 'invite');
  if ((args.expectedGroup ?? null) !== target.group) {
    throw new InvitationError('conflict', 'This Site has moved to another access group. Reload the page to see which Sites the person will reach.');
  }
  const invitation = readInvitation(await ask('invite', service.invite && (() => service.invite!({
    organization_id: args.orgId, ...(target.group ? { group_id: target.group } : {}), acting_user_id: args.userId,
    email, role_id: args.roleId as string, request_id: args.requestId as string,
  }))));
  if (!invitation || (target.group && invitation.group_id !== target.group)) throw malformed('invite');
  if (!contentTypes || !args.siteId) return invitation;
  // After the invitation: if this fails the person changes nothing yet, and a retry sends no second mail.
  await setInvitedContentTypes({ orgId: args.orgId, siteId: args.siteId, email, contentTypes, by: args.userId });
  return { ...invitation, content_types: contentTypes };
}

/** The content types a limited role is invited with, or null for a role that covers all content. */
async function chosenTypes(args: { orgId: string; siteId: string | null; contentTypes?: unknown }, role: AccessInvitationRole): Promise<string[] | null> {
  if (!role.content_limited) return null;
  if (!args.siteId) throw new InvitationError('invalid_request', `Invite someone as ${role.name} from the Site's People page, where its content types are chosen.`);
  const types = normalizeContentLimit(args.contentTypes);
  if (!types?.length) throw new InvitationError('invalid_request', 'Choose at least one content type.');
  const known = new Set(['page', ...(await vstore.contentTypes(args.orgId, args.siteId, MAIN_VERSION_ID)).map(type => type.id)]);
  if (types.some(type => !known.has(type))) throw new InvitationError('conflict', 'The content types have changed. Reload the page and choose again.');
  return types;
}

/** Revoke a pending invitation, at the revision the owner saw. */
export async function revokeInvitation(args: { userId: string; orgId: string; invitationId: unknown; revision: unknown; siteId?: string | null }): Promise<AccessInvitation> {
  const service = await authorize(args.userId, args.orgId, 'revoke');
  if (typeof args.invitationId !== 'string' || !INVITATION_ID.test(args.invitationId) || !Number.isSafeInteger(args.revision)) throw refuse('invalid_request', 'revoke');
  const invitation = readInvitation(await ask('revoke', service.revokeInvitation && (() => service.revokeInvitation!({
    organization_id: args.orgId, invitation_id: args.invitationId as string, revision: args.revision as number, acting_user_id: args.userId,
  }))));
  if (!invitation || invitation.id !== args.invitationId) throw malformed('revoke');
  if (args.siteId && ID.test(args.siteId)) await setInvitedContentTypes({ orgId: args.orgId, siteId: args.siteId, email: invitation.email, contentTypes: null, by: args.userId });
  return invitation;
}

const PROVIDER_CODES: Record<string, InvitationErrorCode> = {
  forbidden: 'forbidden', invalid_request: 'invalid_request', conflict: 'conflict', limit_reached: 'limit_reached', not_found: 'not_found',
  sign_in_required: ACCESS_SIGN_IN_REQUIRED, provider_unavailable: 'access_provider_unavailable',
};

async function ask<T>(action: Action, call: (() => Promise<AccessResult<T>>) | undefined | false): Promise<T> {
  if (!call) throw refuse('invitations_not_supported', action);
  let result: AccessResult<T>;
  try {
    result = await call();
  } catch {
    // Not even the error's message: it may quote the input.
    console.error(JSON.stringify({ event: 'access_provider_unreachable', method: action === 'list' ? 'invitations' : action }));
    throw refuse('access_provider_unavailable', action);
  }
  if (result?.ok === true) return result.value;
  const given: unknown = result?.ok === false ? result.error?.code : null;
  const code = (typeof given === 'string' && Object.hasOwn(PROVIDER_CODES, given) ? PROVIDER_CODES[given] : null) ?? 'access_provider_unavailable';
  console.warn(JSON.stringify({ event: 'access_provider_refused', method: action === 'list' ? 'invitations' : action, code }));
  throw refuse(code, action);
}

function malformed(action: Action): InvitationError {
  console.error(JSON.stringify({ event: 'access_provider_refused', method: action === 'list' ? 'invitations' : action, code: 'invalid_response' }));
  return refuse('access_provider_unavailable', action);
}

/** An invitation as the provider answered it, with only the known fields; null when it cannot be read. */
function readInvitation(value: unknown): AccessInvitation | null {
  const entry = value as Partial<AccessInvitation> | null | undefined;
  if (!entry || typeof entry.id !== 'string' || !INVITATION_ID.test(entry.id) || typeof entry.email !== 'string' || !entry.email.includes('@')
    || typeof entry.role_id !== 'string' || typeof entry.group_id !== 'string' || !STATES.includes(entry.state!) || !Number.isSafeInteger(entry.revision)) return null;
  const date = (time: unknown): string => typeof time === 'string' && !Number.isNaN(Date.parse(time)) ? time : '';
  return {
    id: entry.id, email: entry.email, role_id: entry.role_id, group_id: entry.group_id, state: entry.state!,
    created_at: date(entry.created_at), expires_at: date(entry.expires_at), revision: entry.revision!,
    email_status: EMAIL_STATES.includes(entry.email_status!) ? entry.email_status! : 'unknown',
  };
}
