// Choosing a new Site's access group and moving a Site to another one
// (`Site.access_group`, see ./contract.ts).
//
// With an external access provider a Site belongs to one access group of its
// Organization, and the group decides who reaches the Site and with which
// capabilities. Putting a Site in a group of its own (a client's workspace,
// for example) is how one Site is opened to people who should not see the
// others.
//
// Built in (no provider bound) Core has no access groups: every Site is in
// the Organization's default group and `access_group` decides nothing. Only
// the default group is offered, and the only move is back into it, for a Site
// that still names a group from a provider that is no longer bound.
//
// With a provider bound, in the mode `enforce` or `link`, the groups and the
// capabilities in them are the provider's `access` answer. In `link` Core
// still decides access with its own members; the provider is asked only for
// these two decisions, so a deployment can put Sites in their groups before
// the provider takes over.
//
// - Creating: in a group where the person holds `typeroll.site.create` as an
//   internal member with a role in the Organization (as ./external.ts
//   siteCreation). Without a choice nothing changes.
// - Moving: `typeroll.site.admin`, or the Organization role `owner` or
//   `admin`, in both the current and the new group, asked again from the
//   provider at the time of the move (never a cached answer). A failure to
//   ask refuses the move (AccessProviderFailure). The move is written with an
//   entry in the Site's access history in the same commit.
//
// An Organization or Site API key carries no person to ask, so it can neither
// choose a group nor move a Site while a provider is bound.
//
// A move changes only `access_group`: stored site members, invitations,
// shares and API keys stay as they are. Core caches each person's groups and
// capabilities (ACCESS_CACHE_MS), never which group a Site is in, so the next
// request of everyone, in the portal, the REST API and MCP, reads the Site in
// its new group. Published sites never ask the provider and do not change.

import { paths, type Site, type SiteMemberAuditEntry } from '@typeroll/shared';
import { getStore } from '../datastore';
import { siteAccessAuditEffect, listSiteMemberAudit } from '../site-members';
import type { AccessGroup } from './contract';
import { CREATE_GRANT, PERMISSION_GRANTS } from './capabilities';
import { providerOrganization, type KnownOrganization } from './external';
import { accessDecisions, accessProviderDescription, accessProviderMode, linkedAccessProvider } from './index';
import { fallBack } from '../runtime/error-log';
import { DEFAULT_GROUP_WORDS, type AccessGroupWords } from './group-words';

export const ACCESS_GROUP_INVALID = 'invalid_access_group';
export const ACCESS_GROUP_UNKNOWN = 'access_group_unknown';
export const ACCESS_GROUP_MOVE_NOT_ALLOWED = 'access_group_move_not_allowed';
export const ACCESS_GROUP_REQUIRES_PERSON = 'access_group_requires_person';
export const ACCESS_GROUP_CHANGED = 'access_group_changed';
export const SITE_CREATE_NOT_ALLOWED = 'site_create_not_allowed';

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const DEFAULT_NAME = 'Default';
const REASON_MAX = 500;
const WRITE_ATTEMPTS = 3;

export class AccessGroupError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'AccessGroupError';
  }

  body(): { error: string; code: string; details?: Record<string, unknown> } {
    return { error: this.message, code: this.code, ...(this.details ? { details: this.details } : {}) };
  }
}

/** A refused request as `{ status, body }`, or null for an unexpected error. */
export function accessGroupFailure(error: unknown): { status: number; body: ReturnType<AccessGroupError['body']> } | null {
  return error instanceof AccessGroupError ? { status: error.status, body: error.body() } : null;
}

export interface AccessGroupOption {
  /** The provider's group id, as stored in `Site.access_group`; null for the default group when no id is known (built in, or an API key). */
  id: string | null;
  name: string;
  /** The group a Site belongs to when it names none. */
  default: boolean;
  /** Whether the person works for the Organization in this group (false: a client or supplier). */
  internal: boolean;
  /** Whether the person may create Sites in this group. */
  can_create_sites: boolean;
  /** Whether the person may move Sites into and out of this group (admin there, or the Organization's owner or admin). */
  can_move_sites: boolean;
}

export interface OrganizationAccessGroups {
  /** `core`: no provider is bound, only the default group exists. `provider`: the bound provider's groups. */
  managed_by: 'core' | 'provider';
  /** What people call an access group here, in lower case: the provider's word (e.g. "workspace"), else "access group". */
  label: AccessGroupWords;
  /** The person's groups in the Organization, the default first. Empty when the provider gives them none there. */
  groups: AccessGroupOption[];
}

/** The deciding provider's word for an access group (`describe().group_label`); Core's own without one. */
export async function accessGroupWords(): Promise<AccessGroupWords> {
  const description = await accessProviderDescription().catch(fallBack('site-groups/accessGroupWords', null));
  return description?.group_label ?? DEFAULT_GROUP_WORDS;
}

export interface AccessGroupMoveEntry {
  id: string;
  from_group: string | null;
  to_group: string | null;
  actor: SiteMemberAuditEntry['actor'];
  via: SiteMemberAuditEntry['via'];
  reason: string | null;
  at: string;
}

export interface SiteAccessGroupView {
  managed_by: 'core' | 'provider';
  /** As OrganizationAccessGroups.label. */
  label: AccessGroupWords;
  /** The Site's group: `id` is what the Site stores (null: none, so the default group). */
  access_group: { id: string | null; name: string; default: boolean };
  /** Whether the person may move this Site, and where to. */
  can_move: boolean;
  targets: AccessGroupOption[];
  /** The Site's latest moves, newest first (its access history keeps every one for two years). */
  moves: AccessGroupMoveEntry[];
}

export interface AccessGroupMoveResult {
  moved: boolean;
  from_group: string | null;
  to_group: string | null;
  access_group: { id: string | null; name: string; default: boolean };
  /** The access history entry, when the Site moved. */
  audit_id?: string;
}

/** Who moves a Site, for the access history. */
export type AccessGroupActor = { kind: 'person'; userId: string; email?: string | null } | { kind: 'org_key'; id: string };

/**
 * Read `access_group` from a request body. Undefined: not given. Null: the Organization's default group. A form
 * field sends '' for "not chosen" (`form: true`), which reads as not given.
 */
export function parseAccessGroupInput(value: unknown, options: { form?: boolean } = {}): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (options.form && value === '') return undefined;
  if (typeof value === 'string' && ID.test(value)) return value;
  throw new AccessGroupError('access_group must be the id of an access group (letters, digits, "_" and "-", at most 128) or null for the Organization\'s default group.', 400, ACCESS_GROUP_INVALID);
}

const builtInDefault = (canMove: boolean): AccessGroupOption =>
  ({ id: null, name: DEFAULT_NAME, default: true, internal: true, can_create_sites: true, can_move_sites: canMove });

function canCreateIn(organization: KnownOrganization, group: AccessGroup): boolean {
  return organization.role !== null && group.internal && group.capabilities.includes(CREATE_GRANT);
}

function canAdministerIn(organization: KnownOrganization, group: AccessGroup): boolean {
  if (organization.role === 'owner' || organization.role === 'admin') return true;
  return group.internal && group.capabilities.includes(PERMISSION_GRANTS.admin);
}

function option(organization: KnownOrganization, group: AccessGroup): AccessGroupOption {
  return {
    id: group.id, name: group.name, default: group.default, internal: group.internal,
    can_create_sites: canCreateIn(organization, group), can_move_sites: canAdministerIn(organization, group),
  };
}

function sortGroups(groups: AccessGroupOption[]): AccessGroupOption[] {
  return [...groups].sort((a, b) => Number(b.default) - Number(a.default) || a.name.localeCompare(b.name) || String(a.id).localeCompare(String(b.id)));
}

/** The group a Site is in for this person: the one it names, or the default. Null when the person's answer has neither. */
function siteGroup(organization: KnownOrganization, stored: string | null): AccessGroup | null {
  return organization.groups.find(group => stored ? group.id === stored : group.default) ?? null;
}

const storedGroup = (site: Pick<Site, 'access_group'>): string | null =>
  typeof site.access_group === 'string' && site.access_group ? site.access_group : null;

/**
 * The access groups of an Organization for a person (null: an Organization API key), with what they may do in
 * each. Built in: the default group only.
 */
export async function organizationAccessGroups(userId: string | null, orgId: string): Promise<OrganizationAccessGroups> {
  const service = linkedAccessProvider();
  if (!service) {
    const admin = userId === null || (await accessDecisions().organizationAccess(orgId, userId)).permission === 'admin';
    return { managed_by: 'core', label: DEFAULT_GROUP_WORDS, groups: [builtInDefault(admin)] };
  }
  // A key carries no person to ask: it creates in the default group and moves nothing.
  const label = await accessGroupWords();
  if (userId === null) return { managed_by: 'provider', label, groups: [{ ...builtInDefault(false) }] };
  const organization = await providerOrganization(service, userId, orgId);
  if (!organization) return { managed_by: 'provider', label, groups: [] };
  return { managed_by: 'provider', label, groups: sortGroups(organization.groups.map(group => option(organization, group))) };
}

/**
 * The group a new Site goes to. `requested` is the creator's choice (parseAccessGroupInput); without one, the
 * group authorizeSiteCreation decided (`decided`). Throws AccessGroupError when the choice is refused.
 */
export async function siteCreationGroup(userId: string | null, orgId: string, requested: string | null | undefined, decided: string | null): Promise<string | null> {
  if (requested === undefined) return decided;
  const service = linkedAccessProvider();
  if (!service) {
    if (requested === null) return decided;
    throw new AccessGroupError('This deployment has no access groups: every Site is in the Organization\'s default group. Omit access_group.', 404, ACCESS_GROUP_UNKNOWN, { access_group: requested });
  }
  if (userId === null) {
    if (requested === null) return decided;
    throw new AccessGroupError('An Organization API key creates Sites in the default group only. Choose another access group through your own MCP connection, personal API token or the portal.', 403, ACCESS_GROUP_REQUIRES_PERSON);
  }
  // In the mode `link` a Site without a group follows the default, as before: nothing to ask.
  if (requested === null && accessProviderMode() === 'link') return decided;
  const organization = await providerOrganization(service, userId, orgId);
  const group = organization ? siteGroup(organization, requested) : null;
  if (!organization || !group) {
    throw new AccessGroupError(requested === null
      ? 'You have no default access group in this Organization. Choose a group you may create Sites in.'
      : `You are not a member of the access group "${requested}" in this Organization.`, 404, ACCESS_GROUP_UNKNOWN, { access_group: requested });
  }
  if (!canCreateIn(organization, group)) {
    throw new AccessGroupError(`You may not create Sites in the access group "${group.name}". Choose a group you may create Sites in, or ask an owner to give you that permission there.`, 403, SITE_CREATE_NOT_ALLOWED, { access_group: group.id });
  }
  return group.id;
}

async function recentMoves(orgId: string, siteId: string): Promise<AccessGroupMoveEntry[]> {
  const entries = await listSiteMemberAudit({ orgId, siteId }, { limit: 500 });
  return entries.filter(entry => entry.action === 'access_group_moved').slice(0, 10).map(entry => ({
    id: entry.id, from_group: entry.from_group ?? null, to_group: entry.to_group ?? null,
    actor: entry.actor, via: entry.via, reason: entry.reason ?? null, at: entry.at,
  }));
}

/** The group a Site is in for the person, and the other groups they may move it to. */
function moveOptions(organization: KnownOrganization | null, stored: string | null, siteAdmin: boolean): { current: AccessGroup | null; targets: AccessGroupOption[] } {
  const current = organization ? siteGroup(organization, stored) : null;
  if (!siteAdmin || !organization || !current || !canAdministerIn(organization, current)) return { current, targets: [] };
  return { current, targets: sortGroups(organization.groups.filter(group => group.id !== current.id && canAdministerIn(organization, group)).map(group => option(organization, group))) };
}

/** `can_move` of siteAccessGroupView on its own, for a link to the setting. Only with a provider bound. */
export async function canMoveSite(args: { orgId: string; site: Pick<Site, 'access_group'>; userId: string; siteAdmin: boolean }): Promise<boolean> {
  const service = linkedAccessProvider();
  if (!service || !args.siteAdmin) return false;
  return moveOptions(await providerOrganization(service, args.userId, args.orgId), storedGroup(args.site), true).targets.length > 0;
}

/**
 * The Site's access group and where the person may move it. `siteAdmin` is the caller's authority on the Site
 * as its route established (admin permission of the owning Organization); moving needs it on top of the groups.
 */
export async function siteAccessGroupView(args: { orgId: string; site: Site & { id: string }; userId: string | null; siteAdmin: boolean }): Promise<SiteAccessGroupView> {
  const stored = storedGroup(args.site);
  const moves = await recentMoves(args.orgId, args.site.id);
  const service = linkedAccessProvider();
  if (!service) {
    // Only back into the default group, for a Site that still names a group of an earlier provider.
    const canMove = args.siteAdmin && stored !== null;
    return {
      managed_by: 'core', label: DEFAULT_GROUP_WORDS,
      access_group: { id: stored, name: stored ?? DEFAULT_NAME, default: stored === null },
      can_move: canMove, targets: canMove ? [builtInDefault(true)] : [], moves,
    };
  }
  const organization = args.userId ? await providerOrganization(service, args.userId, args.orgId) : null;
  const { current, targets } = moveOptions(organization, stored, args.siteAdmin);
  return {
    managed_by: 'provider', label: await accessGroupWords(),
    access_group: current ? { id: stored, name: current.name, default: current.default } : { id: stored, name: stored ?? DEFAULT_NAME, default: stored === null },
    can_move: targets.length > 0, targets, moves,
  };
}

/**
 * Move a Site to another access group of its Organization (`target` null: the default group). The caller has
 * established admin authority on the Site through the owning Organization; this checks the groups, asking the
 * provider again, and writes the move with an entry in the Site's access history. Moving to the group the Site
 * is already in changes nothing (`moved: false`).
 */
export async function moveSiteAccessGroup(args: {
  orgId: string; siteId: string; target: string | null; actor: AccessGroupActor; via: SiteMemberAuditEntry['via']; reason?: unknown;
}): Promise<AccessGroupMoveResult> {
  const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim().slice(0, REASON_MAX) : null;
  if (args.reason !== undefined && args.reason !== null && typeof args.reason !== 'string') {
    throw new AccessGroupError('reason must be text.', 400, 'invalid_reason');
  }
  const store = getStore();
  const sitePath = paths.site(args.orgId, args.siteId);
  const site = await store.getDoc<Site>(sitePath);
  if (!site) throw new AccessGroupError('Site not found.', 404, 'not_found');
  const from = storedGroup(site);

  let to: string | null;
  let target: { id: string | null; name: string; default: boolean };
  const service = linkedAccessProvider();
  if (!service) {
    if (args.target !== null) {
      throw new AccessGroupError('This deployment has no access groups: every Site is in the Organization\'s default group. Send access_group null to clear a group the Site still names.', 404, ACCESS_GROUP_UNKNOWN, { access_group: args.target });
    }
    to = null;
    target = { id: null, name: DEFAULT_NAME, default: true };
  } else {
    if (args.actor.kind !== 'person') {
      throw new AccessGroupError('Moving a Site to another access group needs a person the access provider can check: use your own MCP connection, personal API token or the portal. Organization and Site API keys cannot.', 403, ACCESS_GROUP_REQUIRES_PERSON);
    }
    // Asked again now: a cached answer may be up to ACCESS_CACHE_MS old.
    const organization = await providerOrganization(service, args.actor.userId, args.orgId, { fresh: true });
    const current = organization ? siteGroup(organization, from) : null;
    if (!organization || !current) {
      throw new AccessGroupError('You are not a member of the access group this Site is in, so you cannot move it out of it.', 403, ACCESS_GROUP_MOVE_NOT_ALLOWED, { group: 'current', access_group: from });
    }
    if (!canAdministerIn(organization, current)) {
      throw new AccessGroupError(`Moving this Site needs administrator rights in its current access group "${current.name}".`, 403, ACCESS_GROUP_MOVE_NOT_ALLOWED, { group: 'current', access_group: current.id });
    }
    const next = siteGroup(organization, args.target);
    if (!next) {
      throw new AccessGroupError(args.target === null
        ? 'You have no default access group in this Organization.'
        : `You are not a member of the access group "${args.target}" in this Organization.`, 404, ACCESS_GROUP_UNKNOWN, { access_group: args.target });
    }
    if (!canAdministerIn(organization, next)) {
      throw new AccessGroupError(`Moving this Site needs administrator rights in the access group "${next.name}" too.`, 403, ACCESS_GROUP_MOVE_NOT_ALLOWED, { group: 'target', access_group: next.id });
    }
    if (next.id === current.id) {
      return { moved: false, from_group: from, to_group: from, access_group: { id: from, name: current.name, default: current.default } };
    }
    to = args.target === null ? null : next.id;
    target = { id: to, name: next.name, default: next.default };
  }
  if (to === from) return { moved: false, from_group: from, to_group: to, access_group: target };

  const actor = args.actor.kind === 'person'
    ? { kind: 'org_member' as const, id: args.actor.userId, email: args.actor.email ?? null }
    : { kind: 'org_key' as const, id: args.actor.id };
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const latest = attempt === 0 ? site : await store.getDoc<Site>(sitePath);
    if (!latest) throw new AccessGroupError('Site not found.', 404, 'not_found');
    // The groups were checked for `from`: a Site moved meanwhile is checked again by the caller.
    if (storedGroup(latest) !== from) {
      throw new AccessGroupError('The Site was moved to another access group meanwhile. Read it again and retry.', 409, ACCESS_GROUP_CHANGED, { access_group: storedGroup(latest) });
    }
    const { id: _id, ...data } = latest as Site & { id?: string };
    void _id;
    if (to === null) delete data.access_group; else data.access_group = to;
    const audit = siteAccessAuditEffect({ orgId: args.orgId, siteId: args.siteId }, {
      action: 'access_group_moved', actor, via: args.via, target_user_id: null, target_email: null,
      from_group: from, to_group: to, reason,
    }, Date.now());
    if (await store.compareAndReplaceDoc(sitePath, latest, data, [audit])) {
      console.info(JSON.stringify({ event: 'site_access_group_moved', org_id: args.orgId, site_id: args.siteId, from_group: from, to_group: to, via: args.via }));
      return { moved: true, from_group: from, to_group: to, access_group: target, audit_id: audit.path.slice(audit.path.lastIndexOf('/') + 1) };
    }
  }
  throw new AccessGroupError('The Site changed while it was being moved. Try again.', 409, ACCESS_GROUP_CHANGED);
}
