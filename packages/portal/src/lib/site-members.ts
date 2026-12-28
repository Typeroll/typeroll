// Site members: inviting people to ONE site of an organization, changing
// their role and capabilities, removing them and the audit trail.
//
// One implementation for every caller: the portal's session routes, the
// public API (/api/v1), MCP (which calls the API) and the platform
// operator (Core operator API). The caller only says who acts (`actor`) and
// through which surface (`via`); the rules live here:
//
//   - owners and administrators of the owning organization, and its
//     organization API keys, manage site members, whether or not the
//     organization enforces roles;
//   - a platform administrator changes, removes and revokes with a reason,
//     but never invites: who gets access is the organization's decision;
//   - a share, however privileged, and a site member never manage anyone
//     (a site member may leave);
//   - a member of the owning organization is never also a site member there.
//
// Storage (shared paths, site-members.ts): the member, the invites and the
// audit trail sit under the site, so every guarded write stays in the site's
// store object. Two discovery indexes (the person's and the organization's)
// are written in the same commit as unconditional replacements and removed
// afterwards; they never grant anything by themselves.

import { fallBack, ignoreError } from './runtime/error-log';
import crypto from 'node:crypto';
import {
  SITE_MEMBER_AUDIT_RETENTION_DAYS, SITE_ROLES, SITE_TRANSFER_FROZEN_MESSAGE, isArchivedSite, isSiteRole, normalizeContentLimit, normalizeSiteCapabilities, paths, siteTransferFrozen,
  roleCanManageOrganization, siteMemberIndexKey,
  type Member, type MemberRole, type Organization, type Site, type SiteCapability, type SiteMember,
  type SiteMemberAuditAction, type SiteMemberAuditActor, type SiteMemberAuditEntry, type SiteMemberInvite, type SiteRole,
  MAIN_VERSION_ID,
} from '@typeroll/shared';
import { getStore, type ConditionalEffect } from './datastore';
import { signatureMatches } from './forms-secrets';
import { isIdSegment } from './id-segment';
import { rateLimit } from './rate-limit';
import { contentTypeOptions, type ContentTypeOption } from './content-type-options';
import { vstore } from './version-store';
import { readSiteMember } from './site-member-access';
import { assertCoreManagesMembership } from './access-provider/managed';
import { rotateSitePreviewEpoch } from './preview-signing';

export const SITE_INVITE_DEFAULT_TTL_DAYS = 7;
export const SITE_INVITE_MAX_TTL_DAYS = 30;
/** Pending invites one site may hold at once. */
export const SITE_INVITE_PENDING_LIMIT = 50;
/** Invites (and resends) one organization may send per hour. */
export const SITE_INVITE_HOURLY_LIMIT = 60;
/** Audit records one read deletes when they are past their retention. */
const AUDIT_PURGE_LIMIT = 50;

const TOKEN_VERSION = 's1';
const SEPARATOR = '::';
const KEY_LABEL = 'typeroll/site-invite/v1';
const INVITE_ID = /^[A-Za-z0-9_-]{16,64}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY = 86_400_000;

export class SiteMemberError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message); }
}

/** A refused request as `{ status, body }`, or null for an unexpected error. */
export function siteMemberFailure(error: unknown): { status: number; body: { error: string; code: string } } | null {
  return error instanceof SiteMemberError ? { status: error.status, body: { error: error.message, code: error.code } } : null;
}

/** Who acts. Every surface maps its caller to one of these. */
export type SiteMemberActor =
  | { kind: 'org_member'; userId: string; email?: string | null; role: MemberRole }
  | { kind: 'org_key'; id: string }
  | { kind: 'platform_admin'; id: string; email?: string | null; reason: string }
  | { kind: 'site_member'; userId: string; email?: string | null };
export type SiteMemberVia = 'portal' | 'api' | 'operator';

export interface SiteRef { orgId: string; siteId: string }

function auditActor(actor: SiteMemberActor): SiteMemberAuditActor {
  if (actor.kind === 'org_key') return { kind: 'org_key', id: actor.id };
  if (actor.kind === 'platform_admin') return { kind: 'platform_admin', id: actor.id, email: actor.email ?? null };
  return { kind: actor.kind, id: actor.userId, email: actor.email ?? null };
}

/** The account of an actor who is a person of the Organization or the Site; a key and a platform administrator have none here. */
const personOf = (actor: SiteMemberActor): string | null => (actor.kind === 'org_member' || actor.kind === 'site_member' ? actor.userId : null);

const actorLabel = (actor: SiteMemberActor) => actor.kind === 'org_key' ? actor.id : actor.kind === 'platform_admin' ? `platform:${actor.id}` : actor.userId;

/** Organization owners and administrators, organization keys and (for changes) platform administrators. */
function assertManager(actor: SiteMemberActor, action: 'invite' | 'change'): void {
  if (actor.kind === 'org_member' && roleCanManageOrganization(actor.role)) return;
  if (actor.kind === 'org_key') return;
  if (actor.kind === 'platform_admin') {
    if (action === 'invite') throw new SiteMemberError('Platform administrators do not invite people; the organization does.', 403, 'site_member_permission');
    if (!actor.reason?.trim()) throw new SiteMemberError('A reason is required for this change.', 400, 'reason_required');
    return;
  }
  throw new SiteMemberError('Only owners and administrators of the organization that owns this site can manage its people.', 403, 'site_member_permission');
}

function assertRef({ orgId, siteId }: SiteRef): void {
  if (!isIdSegment(orgId) || !isIdSegment(siteId)) throw new SiteMemberError('Site not found', 404, 'not_found');
}

async function readSite({ orgId, siteId }: SiteRef): Promise<Site & { id: string }> {
  assertRef({ orgId, siteId });
  const site = await getStore().getDoc<Site>(paths.site(orgId, siteId));
  if (!site) throw new SiteMemberError('Site not found', 404, 'not_found');
  return site;
}

function assertWritable(site: Site): void {
  if (isArchivedSite(site)) throw new SiteMemberError('This site is archived. Restore it before changing who has access.', 409, 'site_archived');
  if (siteTransferFrozen(site)) throw new SiteMemberError(SITE_TRANSFER_FROZEN_MESSAGE, 409, 'site_transfer_in_progress');
}

// ── Input ─────────────────────────────────────────────────────────────────

export interface SiteInviteInput { email: string; role: SiteRole; capabilities: SiteCapability[]; contentTypes: string[] | null; ttlDays: number }

const CONTENT_TYPES_MESSAGE = 'content_types must be a list of content type ids, or null for all content';
/** `content_types` of a request: a list of ids, or null for all content. */
function contentTypesInput(value: unknown): string[] | null {
  if (value === undefined || value === null) return null;
  const types = normalizeContentLimit(value);
  if (!types || !types.length) throw new SiteMemberError(types ? 'Choose at least one content type, or send null for all content.' : CONTENT_TYPES_MESSAGE, 400, 'invalid_content_types');
  return types;
}
function assertLimitFitsRole(role: SiteRole, contentTypes: string[] | null): void {
  if (contentTypes && role !== 'editor') throw new SiteMemberError('Only an editor can be limited to content types.', 400, 'invalid_content_types');
}
/** Whether the types exist on the site, so a misspelled id is not stored as a limit nobody can use. */
export async function assertContentTypesExist(ref: SiteRef, contentTypes: string[] | null): Promise<void> {
  if (!contentTypes) return;
  const known = new Set(['page', ...(await vstore.contentTypes(ref.orgId, ref.siteId, MAIN_VERSION_ID)).map(type => type.id)]);
  const missing = contentTypes.filter(id => !known.has(id));
  if (missing.length) throw new SiteMemberError(`This site has no content type ${missing.join(', ')}.`, 400, 'invalid_content_types');
}

/** Validate an invite request: `email` (required), `role` (editor), `capabilities` ([]), `ttl_days` (7, 1–30). */
export function parseSiteInviteInput(body: unknown): SiteInviteInput {
  const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!email || email.length > 320 || !EMAIL.test(email)) throw new SiteMemberError('email must be an email address', 400, 'invalid_email');
  const role = input.role ?? 'editor';
  if (!isSiteRole(role)) throw new SiteMemberError(`role must be one of ${SITE_ROLES.join(', ')}`, 400, 'invalid_role');
  const capabilities = normalizeSiteCapabilities(input.capabilities);
  if (capabilities === null) throw new SiteMemberError('capabilities must be a list of publish, dns and forms', 400, 'invalid_capabilities');
  const rawTtl = input.ttl_days ?? input.ttlDays;
  let ttlDays = SITE_INVITE_DEFAULT_TTL_DAYS;
  if (rawTtl !== undefined && rawTtl !== null) {
    if (typeof rawTtl !== 'number' || !Number.isInteger(rawTtl) || rawTtl < 1 || rawTtl > SITE_INVITE_MAX_TTL_DAYS) {
      throw new SiteMemberError(`ttl_days must be a whole number from 1 to ${SITE_INVITE_MAX_TTL_DAYS}`, 400, 'invalid_ttl');
    }
    ttlDays = rawTtl;
  }
  const contentTypes = contentTypesInput(input.content_types);
  assertLimitFitsRole(role, contentTypes);
  return { email, role, capabilities, contentTypes, ttlDays };
}

/** Validate a change: `role`, `capabilities` and/or `content_types` (null: all content), at least one. */
export function parseSiteMemberChange(body: unknown): { role?: SiteRole; capabilities?: SiteCapability[]; content_types?: string[] | null } {
  const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const change: { role?: SiteRole; capabilities?: SiteCapability[]; content_types?: string[] | null } = {};
  if (input.role !== undefined) {
    if (!isSiteRole(input.role)) throw new SiteMemberError(`role must be one of ${SITE_ROLES.join(', ')}`, 400, 'invalid_role');
    change.role = input.role;
  }
  if (input.capabilities !== undefined) {
    const capabilities = normalizeSiteCapabilities(input.capabilities);
    if (capabilities === null) throw new SiteMemberError('capabilities must be a list of publish, dns and forms', 400, 'invalid_capabilities');
    change.capabilities = capabilities;
  }
  if (input.content_types !== undefined) change.content_types = contentTypesInput(input.content_types);
  if (change.role === undefined && change.capabilities === undefined && change.content_types === undefined) throw new SiteMemberError('Send role, capabilities and/or content_types', 400, 'empty_change');
  return change;
}

// ── Tokens ────────────────────────────────────────────────────────────────

function secret(): string {
  const value = process.env.FORMS_HMAC_SECRET;
  if (!value || value.length < 32) throw new SiteMemberError('Invites are not configured on this installation (FORMS_HMAC_SECRET).', 503, 'invites_not_configured');
  return value;
}
const keyFor = (value: string) => crypto.createHmac('sha256', value).update(KEY_LABEL).digest();
const sign = (payload: string, value = secret()) => crypto.createHmac('sha256', keyFor(value)).update(payload).digest('base64url');

/** The signed token of a site invite. A different key label from organization invites: neither is accepted as the other. */
export function siteInviteToken(orgId: string, siteId: string, inviteId: string): string {
  const payload = [TOKEN_VERSION, orgId, siteId, inviteId].join(SEPARATOR);
  return Buffer.from(`${payload}${SEPARATOR}${sign(payload)}`).toString('base64url');
}

export function verifySiteInviteToken(token: unknown): { orgId: string; siteId: string; inviteId: string } | null {
  if (typeof token !== 'string' || !token || token.length > 1024) return null;
  const parts = Buffer.from(token, 'base64url').toString('utf-8').split(SEPARATOR);
  if (parts.length !== 5) return null;
  const [version, orgId, siteId, inviteId, sig] = parts as [string, string, string, string, string];
  if (version !== TOKEN_VERSION || !isIdSegment(orgId) || !isIdSegment(siteId) || !INVITE_ID.test(inviteId) || !sig) return null;
  const payload = [version, orgId, siteId, inviteId].join(SEPARATOR);
  if (!signatureMatches(sig, value => sign(payload, value))) return null;
  return { orgId, siteId, inviteId };
}

export function siteInviteUrl(token: string): string {
  const base = (process.env.PORTAL_PUBLIC_URL ?? '').replace(/\/$/, '');
  return `${base}/join/site?invite=${encodeURIComponent(token)}`;
}

/** Accept a bare token or a link that carries `?invite=`. */
export function siteInviteTokenFromInput(input: string): string {
  const trimmed = input.trim();
  try { return new URL(trimmed).searchParams.get('invite') ?? trimmed; } catch { return trimmed; }
}

// ── Summaries ─────────────────────────────────────────────────────────────

export type SiteInviteState = 'active' | 'used' | 'expired' | 'revoked';
export function siteInviteState(invite: SiteMemberInvite, now = Date.now()): SiteInviteState {
  if (invite.revoked_at) return 'revoked';
  if (invite.used_by) return 'used';
  if (!(Date.parse(invite.expires_at) > now)) return 'expired';
  return 'active';
}

export interface SiteMemberSummary {
  user_id: string; email: string; display_name: string | null;
  role: SiteRole; capabilities: SiteCapability[];
  /** The only content types they change; null: all content their role covers. */
  content_types: string[] | null;
  added_at: string; added_by: string; updated_at: string | null;
}
export interface SiteInviteSummary {
  id: string; email: string; role: SiteRole; capabilities: SiteCapability[]; content_types: string[] | null; state: SiteInviteState;
  created_by: string; created_at: string; expires_at: string; revoked_at: string | null; used_at: string | null;
}

const storedLimit = (entry: Pick<SiteMember, 'content_types'>): string[] | null => entry.content_types != null ? normalizeContentLimit(entry.content_types) ?? [] : null;

function memberSummary(member: SiteMember & { id: string }): SiteMemberSummary {
  return {
    user_id: member.user_id, email: member.email, display_name: member.display_name ?? null,
    role: member.role, capabilities: normalizeSiteCapabilities(member.capabilities) ?? [], content_types: storedLimit(member),
    added_at: member.added_at, added_by: member.added_by_email ?? member.added_by, updated_at: member.updated_at ?? null,
  };
}
function inviteSummary(invite: SiteMemberInvite & { id: string }, now = Date.now()): SiteInviteSummary {
  return {
    id: invite.id, email: invite.email, role: invite.role, capabilities: normalizeSiteCapabilities(invite.capabilities) ?? [], content_types: storedLimit(invite),
    state: siteInviteState(invite, now), created_by: invite.created_by_email ?? invite.created_by,
    created_at: invite.created_at, expires_at: invite.expires_at, revoked_at: invite.revoked_at, used_at: invite.used_at,
  };
}

const validMember = (ref: SiteRef) => (member: SiteMember & { id: string }) =>
  member.user_id === member.id && member.site_id === ref.siteId && member.owner_org_id === ref.orgId && isSiteRole(member.role);
const validInvite = (ref: SiteRef) => (invite: SiteMemberInvite & { id: string }) =>
  invite.site_id === ref.siteId && invite.owner_org_id === ref.orgId && isSiteRole(invite.role) && typeof invite.email === 'string';

/** The site's members and its invites, newest invites first. The caller authorizes. */
export async function listSiteAccess(ref: SiteRef, options: { now?: number } = {}): Promise<{ members: SiteMemberSummary[]; invites: SiteInviteSummary[] }> {
  const now = options.now ?? Date.now();
  assertRef(ref);
  const store = getStore();
  const [members, invites] = await Promise.all([
    store.listDocs<SiteMember>(paths.siteMembers(ref.orgId, ref.siteId)),
    store.listDocs<SiteMemberInvite>(paths.siteMemberInvites(ref.orgId, ref.siteId)),
  ]);
  return {
    members: members.filter(validMember(ref)).map(memberSummary).sort((a, b) => a.email.localeCompare(b.email)),
    invites: invites.filter(validInvite(ref)).map(invite => inviteSummary(invite, now)).sort((a, b) => b.created_at.localeCompare(a.created_at)),
  };
}

// ── Audit ─────────────────────────────────────────────────────────────────

function auditEffect(ref: SiteRef, entry: Omit<SiteMemberAuditEntry, 'at' | 'delete_at'>, now: number): ConditionalEffect {
  const record: SiteMemberAuditEntry = {
    ...entry, at: new Date(now).toISOString(), delete_at: new Date(now + SITE_MEMBER_AUDIT_RETENTION_DAYS * DAY).toISOString(),
  };
  return { path: `${paths.siteMemberAudit(ref.orgId, ref.siteId)}/${auditId(now)}`, data: record as unknown as Record<string, unknown>, expected: null, replace: true };
}
/** An access history entry written by another part of site access in the same commit (lib/access-provider/site-groups.ts). */
export const siteAccessAuditEffect = auditEffect;
/** Time-ordered, unique audit ids so a page lists newest first by id. */
const auditId = (now: number) => `${String(now).padStart(15, '0')}-${crypto.randomBytes(6).toString('hex')}`;

export interface SiteMemberAuditView extends Omit<SiteMemberAuditEntry, 'delete_at'> { id: string }

/**
 * The site's access history, newest first. Records past their retention
 * (two years) are never returned, and a read deletes the expired records it
 * meets (at most AUDIT_PURGE_LIMIT); the store's TTL policy on `delete_at`
 * deletes the rest.
 */
export async function listSiteMemberAudit(ref: SiteRef, options: { limit?: number; now?: number } = {}): Promise<SiteMemberAuditView[]> {
  assertRef(ref);
  const now = options.now ?? Date.now();
  const store = getStore();
  const entries = await store.listDocs<SiteMemberAuditEntry>(paths.siteMemberAudit(ref.orgId, ref.siteId));
  const expired = entries.filter(entry => !(Date.parse(entry.delete_at) > now));
  await Promise.all(expired.slice(0, AUDIT_PURGE_LIMIT).map(entry => store.deleteDoc(`${paths.siteMemberAudit(ref.orgId, ref.siteId)}/${entry.id}`).catch(ignoreError('site-members/listSiteMemberAudit/deleteDoc'))));
  const limit = Math.max(1, Math.min(options.limit ?? 100, 500));
  return entries.filter(entry => Date.parse(entry.delete_at) > now)
    .sort((a, b) => b.id.localeCompare(a.id)).slice(0, limit)
    .map(({ delete_at: _deleteAt, ...entry }) => { void _deleteAt; return entry; });
}

// ── Indexes ───────────────────────────────────────────────────────────────

const replace = (path: string, data: Record<string, unknown>): ConditionalEffect => ({ path, data, replace: true });
const inviteIndexPath = (ref: SiteRef, inviteId: string) => `${paths.orgSiteMemberIndex(ref.orgId)}/${siteMemberIndexKey('invite', ref.siteId, inviteId)}`;

/** The cross-object index writes of a new or changed membership, in the same commit. */
function membershipIndexEffects(ref: SiteRef, userId: string, member: Pick<SiteMember, 'email' | 'role'>): ConditionalEffect[] {
  return [
    replace(paths.userSiteMembershipsRoot(userId), { schema_version: 1 }),
    replace(paths.userSiteMembership(userId, ref.orgId, ref.siteId), { owner_org_id: ref.orgId, site_id: ref.siteId }),
    replace(paths.orgSiteMemberIndexEntry(ref.orgId, ref.siteId, userId), { kind: 'member', site_id: ref.siteId, user_id: userId, email: member.email, role: member.role }),
  ];
}

/** Index entries are discovery only: removing them late or twice is harmless. */
async function dropIndexes(paths_: string[]): Promise<void> {
  await Promise.all(paths_.map(path => getStore().deleteDoc(path).catch(ignoreError('site-members/dropIndexes/deleteDoc'))));
}

// ── Invites ───────────────────────────────────────────────────────────────

export interface CreatedSiteInvite { invite: SiteInviteSummary; invite_url: string; mail: SiteInviteMailStatus }
export type SiteInviteMailStatus = 'sent' | 'withheld' | 'not_configured' | 'failed' | 'not_sent';

async function memberOfOrganizationByEmail(orgId: string, email: string): Promise<boolean> {
  const members = await getStore().listDocs<Member>(paths.members(orgId));
  return members.some(member => typeof member.email === 'string' && member.email.trim().toLowerCase() === email);
}

/**
 * Invite a person to the site. The invite is bound to the email address and
 * used once; by default it is mailed through the platform's account mail,
 * and the link is always returned to the person who invited.
 */
export async function createSiteInvite(args: {
  ref: SiteRef; actor: SiteMemberActor; via: SiteMemberVia; body: unknown; send?: boolean; now?: number;
}): Promise<CreatedSiteInvite> {
  // Core's own people management is off while an external access provider decides access.
  assertCoreManagesMembership();
  assertManager(args.actor, 'invite');
  const { ref } = args;
  // A key cannot invite to an Organization that has no member (lib/members.ts apiKeyMayInvite).
  if (args.actor.kind === 'org_key' && !(await getStore().listDocs<Member>(paths.members(ref.orgId))).length) {
    throw new SiteMemberError('This Organization has no member, so an API key cannot invite anyone to its Sites. The installation\'s operator adds an owner first.', 409, 'organization_without_members');
  }
  const site = await readSite(ref);
  assertWritable(site);
  const input = parseSiteInviteInput(args.body);
  await assertContentTypesExist(ref, input.contentTypes);
  secret();
  const store = getStore();
  if (await memberOfOrganizationByEmail(ref.orgId, input.email)) {
    throw new SiteMemberError('This person is already a member of the organization and has access to its sites through their organization role.', 409, 'already_org_member');
  }
  const now = args.now ?? Date.now();
  const { members, invites } = await listSiteAccess(ref, { now });
  if (members.some(member => member.email.toLowerCase() === input.email)) throw new SiteMemberError('This person already has access to the site. Change their role instead.', 409, 'already_site_member');
  const active = invites.filter(invite => invite.state === 'active');
  if (active.some(invite => invite.email === input.email)) throw new SiteMemberError('There is already an active invite for this email address. Resend or revoke it.', 409, 'invite_exists');
  if (active.length >= SITE_INVITE_PENDING_LIMIT) throw new SiteMemberError(`A site can hold at most ${SITE_INVITE_PENDING_LIMIT} pending invites. Revoke some first.`, 409, 'invite_limit');
  await limitInvites(ref.orgId);

  const inviteId = crypto.randomBytes(16).toString('base64url');
  const creator = auditActor(args.actor);
  const record: SiteMemberInvite = {
    site_id: ref.siteId, owner_org_id: ref.orgId, email: input.email, role: input.role, capabilities: input.capabilities, content_types: input.contentTypes,
    created_by: actorLabel(args.actor), created_by_email: creator.email ?? null,
    created_at: new Date(now).toISOString(), expires_at: new Date(now + input.ttlDays * DAY).toISOString(),
    revoked_at: null, revoked_by: null, used_by: null, used_at: null, schema_version: 1,
  };
  const created = await store.compareAndReplaceDoc(paths.siteMemberInvite(ref.orgId, ref.siteId, inviteId), null, record as unknown as Record<string, unknown>, [
    auditEffect(ref, { action: 'invite_created', actor: creator, via: args.via, target_user_id: null, target_email: input.email, invite_id: inviteId,
      after: { role: input.role, capabilities: input.capabilities, content_types: input.contentTypes } }, now),
    replace(inviteIndexPath(ref, inviteId), { kind: 'invite', site_id: ref.siteId, invite_id: inviteId, email: input.email }),
  ]);
  if (!created) throw new SiteMemberError('The invite could not be created; try again.', 409, 'invite_conflict');
  const token = siteInviteToken(ref.orgId, ref.siteId, inviteId);
  const url = siteInviteUrl(token);
  const mail = args.send === false ? 'not_sent' : await mailInvite({ ref, site, email: input.email, role: input.role, url, inviter: creator.email ?? null, inviterUserId: personOf(args.actor) });
  return { invite: inviteSummary({ ...record, id: inviteId }, now), invite_url: url, mail };
}

async function limitInvites(orgId: string): Promise<void> {
  const limited = await rateLimit(`site-invite:${orgId}`, SITE_INVITE_HOURLY_LIMIT, 3_600_000);
  if (!limited.allowed) throw new SiteMemberError('Too many invites from this organization in the last hour. Try again later.', 429, 'invite_rate_limited');
}

async function readInvite(ref: SiteRef, inviteId: string): Promise<SiteMemberInvite & { id: string }> {
  if (typeof inviteId !== 'string' || !INVITE_ID.test(inviteId)) throw new SiteMemberError('Invite not found', 404, 'invite_not_found');
  const invite = await getStore().getDoc<SiteMemberInvite>(paths.siteMemberInvite(ref.orgId, ref.siteId, inviteId));
  if (!invite || !validInvite(ref)(invite)) throw new SiteMemberError('Invite not found', 404, 'invite_not_found');
  return invite;
}

/** Send an active invite again: the same link, mailed again. */
export async function resendSiteInvite(args: { ref: SiteRef; actor: SiteMemberActor; via: SiteMemberVia; inviteId: string; now?: number }): Promise<CreatedSiteInvite> {
  // Core's own people management is off while an external access provider decides access.
  assertCoreManagesMembership();
  assertManager(args.actor, 'invite');
  const site = await readSite(args.ref);
  assertWritable(site);
  const invite = await readInvite(args.ref, args.inviteId);
  const now = args.now ?? Date.now();
  if (siteInviteState(invite, now) !== 'active') throw new SiteMemberError('Only an active invite can be sent again. Create a new one.', 409, 'invite_not_active');
  await limitInvites(args.ref.orgId);
  const actor = auditActor(args.actor);
  const audit = auditEffect(args.ref, { action: 'invite_resent', actor, via: args.via, target_user_id: null, target_email: invite.email, invite_id: invite.id }, now);
  await getStore().compareAndReplaceDoc(audit.path, null, audit.data, [{ path: paths.siteMemberInvite(args.ref.orgId, args.ref.siteId, invite.id), data: {}, expected: invite, guardOnly: true }]);
  const url = siteInviteUrl(siteInviteToken(args.ref.orgId, args.ref.siteId, invite.id));
  const mail = await mailInvite({ ref: args.ref, site, email: invite.email, role: invite.role, url, inviter: actor.email ?? null, inviterUserId: personOf(args.actor) });
  return { invite: inviteSummary(invite, now), invite_url: url, mail };
}

/** Stop an invite link at once. Revoking a used, expired or revoked invite is refused. */
export async function revokeSiteInvite(args: { ref: SiteRef; actor: SiteMemberActor; via: SiteMemberVia; inviteId: string; now?: number }): Promise<SiteInviteSummary> {
  // Core's own people management is off while an external access provider decides access.
  assertCoreManagesMembership();
  assertManager(args.actor, 'change');
  await readSite(args.ref);
  const invite = await readInvite(args.ref, args.inviteId);
  const now = args.now ?? Date.now();
  if (siteInviteState(invite, now) !== 'active') throw new SiteMemberError('This invite is no longer active.', 409, 'invite_not_active');
  const actor = auditActor(args.actor);
  const { id: _id, ...record } = invite;
  void _id;
  const next = { ...record, revoked_at: new Date(now).toISOString(), revoked_by: actorLabel(args.actor) };
  const done = await getStore().compareAndReplaceDoc(paths.siteMemberInvite(args.ref.orgId, args.ref.siteId, invite.id), invite, next, [
    auditEffect(args.ref, { action: 'invite_revoked', actor, via: args.via, target_user_id: null, target_email: invite.email, invite_id: invite.id,
      reason: args.actor.kind === 'platform_admin' ? args.actor.reason.trim() : null }, now),
  ]);
  if (!done) throw new SiteMemberError('The invite changed meanwhile; try again.', 409, 'invite_conflict');
  await dropIndexes([inviteIndexPath(args.ref, invite.id)]);
  return inviteSummary({ ...next, id: invite.id }, now);
}

/** What a recipient sees before accepting: never the email of anyone else. */
export async function describeSiteInvite(token: string, now = Date.now()): Promise<{ site_name: string; organization_name: string; role: SiteRole; capabilities: SiteCapability[]; content_types: ContentTypeOption[] | null; email: string; state: SiteInviteState } | null> {
  const verified = verifySiteInviteToken(token);
  if (!verified) return null;
  const ref = { orgId: verified.orgId, siteId: verified.siteId };
  const [site, org, invite] = await Promise.all([
    getStore().getDoc<Site>(paths.site(ref.orgId, ref.siteId)),
    getStore().getDoc<Organization>(paths.org(ref.orgId)),
    getStore().getDoc<SiteMemberInvite>(paths.siteMemberInvite(ref.orgId, ref.siteId, verified.inviteId)),
  ]);
  if (!site || !invite || !validInvite(ref)(invite)) return null;
  const limit = storedLimit(invite);
  const contentTypes = limit && (await contentTypeOptions(ref)).filter(type => limit.includes(type.id));
  return {
    site_name: site.name || ref.siteId, organization_name: org?.name || ref.orgId,
    role: invite.role, capabilities: normalizeSiteCapabilities(invite.capabilities) ?? [], content_types: contentTypes, email: invite.email, state: siteInviteState(invite, now),
  };
}

/**
 * Accept an invite as the signed-in person (confirmed email, which must be
 * the invited address). Creates the membership and uses the invite in one
 * commit. Accepting again as the same person is a no-op.
 */
export async function acceptSiteInvite(token: string, person: { userId: string; email: string; displayName?: string | null }, now = Date.now()): Promise<{ orgId: string; siteId: string }> {
  // Core's own people management is off while an external access provider decides access.
  assertCoreManagesMembership();
  const verified = verifySiteInviteToken(token);
  if (!verified) throw new SiteMemberError('Invalid or expired invite.', 400, 'invite_invalid');
  const ref = { orgId: verified.orgId, siteId: verified.siteId };
  if (!isIdSegment(person.userId)) throw new SiteMemberError('Invalid account', 400, 'invite_invalid');
  const store = getStore();
  for (let attempt = 0; attempt < 4; attempt++) {
    const site = await store.getDoc<Site>(paths.site(ref.orgId, ref.siteId));
    if (!site) throw new SiteMemberError('The site this invite belongs to no longer exists.', 404, 'not_found');
    const invite = await readInvite(ref, verified.inviteId).catch(fallBack('site-members/acceptSiteInvite/readInvite', null));
    if (!invite) throw new SiteMemberError('Invalid or expired invite.', 400, 'invite_invalid');
    if (invite.email !== person.email.trim().toLowerCase()) throw new SiteMemberError('This invite was sent to a different email address.', 403, 'invite_email_mismatch');
    const existing = await readSiteMember(ref.orgId, ref.siteId, person.userId);
    if (existing && invite.used_by === person.userId) return ref;
    const state = siteInviteState(invite, now);
    if (state === 'revoked' || state === 'expired') throw new SiteMemberError('Invalid or expired invite.', 400, 'invite_invalid');
    if (state === 'used') throw new SiteMemberError('This invite has already been used. Ask for a new one.', 400, 'invite_used');
    assertWritable(site);
    const orgMember = await store.getDoc<Member>(`${paths.members(ref.orgId)}/${person.userId}`);
    if (orgMember) throw new SiteMemberError('You are already a member of this organization and have access to its sites.', 409, 'already_org_member');
    if (existing) throw new SiteMemberError('You already have access to this site.', 409, 'already_site_member');
    // Portal addresses carry the site id without the organization: one person
    // cannot be a site member of two organizations' sites with the same id.
    const conflicting = (await store.listDocs<{ owner_org_id?: string; site_id?: string }>(paths.userSiteMemberships(person.userId)))
      .filter(entry => entry.site_id === ref.siteId && entry.owner_org_id !== ref.orgId);
    for (const entry of conflicting) {
      if (typeof entry.owner_org_id === 'string' && await readSiteMember(entry.owner_org_id, ref.siteId, person.userId)) {
        throw new SiteMemberError('You already have access to another site with the same address in Typeroll. Ask the organization to contact support.', 409, 'site_id_conflict');
      }
    }
    const member: SiteMember = {
      user_id: person.userId, site_id: ref.siteId, owner_org_id: ref.orgId, email: invite.email,
      display_name: person.displayName ?? null, role: invite.role, capabilities: normalizeSiteCapabilities(invite.capabilities) ?? [], content_types: storedLimit(invite),
      added_at: new Date(now).toISOString(), added_by: invite.created_by, added_by_email: invite.created_by_email ?? null,
      invite_id: invite.id, updated_at: null, schema_version: 1,
    };
    const { id: _id, ...record } = invite;
    void _id;
    const accepted = await store.compareAndReplaceDoc(paths.siteMemberInvite(ref.orgId, ref.siteId, invite.id), invite,
      { ...record, used_by: person.userId, used_at: new Date(now).toISOString() }, [
        { path: paths.siteMember(ref.orgId, ref.siteId, person.userId), data: member as unknown as Record<string, unknown>, expected: null, replace: true },
        auditEffect(ref, { action: 'invite_accepted', actor: { kind: 'site_member', id: person.userId, email: invite.email }, via: 'portal',
          target_user_id: person.userId, target_email: invite.email, invite_id: invite.id, after: { role: member.role, capabilities: member.capabilities, content_types: member.content_types } }, now),
        ...membershipIndexEffects(ref, person.userId, member),
      ]);
    if (accepted) {
      await dropIndexes([inviteIndexPath(ref, invite.id)]);
      return ref;
    }
  }
  throw new SiteMemberError('The invite could not be accepted. Try again.', 409, 'invite_conflict');
}

// ── Members ───────────────────────────────────────────────────────────────

async function readMember(ref: SiteRef, userId: string): Promise<SiteMember & { id: string }> {
  const member = typeof userId === 'string' ? await readSiteMember(ref.orgId, ref.siteId, userId) : null;
  if (!member) throw new SiteMemberError('Member not found', 404, 'member_not_found');
  return member;
}

/** Change a site member's role and/or capabilities. */
export async function updateSiteMember(args: { ref: SiteRef; actor: SiteMemberActor; via: SiteMemberVia; userId: string; body: unknown; now?: number }): Promise<SiteMemberSummary> {
  // Core's own people management is off while an external access provider decides access.
  assertCoreManagesMembership();
  assertManager(args.actor, 'change');
  const site = await readSite(args.ref);
  assertWritable(site);
  const change = parseSiteMemberChange(args.body);
  const current = await readMember(args.ref, args.userId);
  const before = { role: current.role, capabilities: normalizeSiteCapabilities(current.capabilities) ?? [], content_types: storedLimit(current) };
  const after = { role: change.role ?? before.role, capabilities: change.capabilities ?? before.capabilities, content_types: change.content_types === undefined ? before.content_types : change.content_types };
  // A limit is never lifted by a side effect: giving a limited editor another role says what happens to it.
  assertLimitFitsRole(after.role, after.content_types);
  if (change.content_types) await assertContentTypesExist(args.ref, change.content_types);
  if (after.role === before.role && after.capabilities.join() === before.capabilities.join()
    && JSON.stringify(after.content_types) === JSON.stringify(before.content_types)) return memberSummary(current);
  const now = args.now ?? Date.now();
  const { id: _id, ...record } = current;
  void _id;
  const next: SiteMember = { ...record, ...after, updated_at: new Date(now).toISOString() };
  const done = await getStore().compareAndReplaceDoc(paths.siteMember(args.ref.orgId, args.ref.siteId, current.id), current, next as unknown as Record<string, unknown>, [
    auditEffect(args.ref, { action: 'member_updated', actor: auditActor(args.actor), via: args.via, target_user_id: current.id, target_email: current.email,
      before, after, reason: args.actor.kind === 'platform_admin' ? args.actor.reason.trim() : null }, now),
    replace(paths.orgSiteMemberIndexEntry(args.ref.orgId, args.ref.siteId, current.id), { kind: 'member', site_id: args.ref.siteId, user_id: current.id, email: current.email, role: after.role }),
  ]);
  if (!done) throw new SiteMemberError('The member changed meanwhile; try again.', 409, 'member_conflict');
  return memberSummary({ ...next, id: current.id });
}

/**
 * Remove a site member, or let a site member leave. Access ends on the next
 * request everywhere (portal sessions, personal tokens, MCP), because every
 * request reads the membership again. The site's preview links end too: a
 * link names no person, so those the member made cannot be told apart.
 */
export async function removeSiteMember(args: { ref: SiteRef; actor: SiteMemberActor; via: SiteMemberVia; userId: string; now?: number }): Promise<{ removed: true; user_id: string }> {
  // Core's own people management is off while an external access provider decides access.
  assertCoreManagesMembership();
  const leaving = args.actor.kind === 'site_member' && args.actor.userId === args.userId;
  if (!leaving) assertManager(args.actor, 'change');
  await readSite(args.ref);
  const current = await readMember(args.ref, args.userId);
  const now = args.now ?? Date.now();
  const audit = auditEffect(args.ref, {
    action: leaving ? 'member_left' : 'member_removed', actor: auditActor(args.actor), via: args.via,
    target_user_id: current.id, target_email: current.email,
    before: { role: current.role, capabilities: normalizeSiteCapabilities(current.capabilities) ?? [], content_types: storedLimit(current) },
    reason: args.actor.kind === 'platform_admin' ? args.actor.reason.trim() : null,
  }, now);
  const done = await getStore().compareAndReplaceDoc(audit.path, null, audit.data, [
    { path: paths.siteMember(args.ref.orgId, args.ref.siteId, current.id), data: {}, expected: current, delete: true },
  ]);
  if (!done) throw new SiteMemberError('The member changed meanwhile; try again.', 409, 'member_conflict');
  await dropIndexes([
    paths.userSiteMembership(current.id, args.ref.orgId, args.ref.siteId),
    paths.orgSiteMemberIndexEntry(args.ref.orgId, args.ref.siteId, current.id),
  ]);
  await rotateSitePreviewEpoch(args.ref.orgId, args.ref.siteId).catch(ignoreError('site-members/removeSiteMember/rotatePreviewEpoch'));
  return { removed: true, user_id: current.id };
}

/**
 * End a person's memberships of single sites of one organization: they joined the organization, whose role
 * replaces them, or were removed from it, which must leave no access behind. Recorded in each site's history.
 */
export async function endSiteMembershipsIn(orgId: string, userId: string, by: { actor: SiteMemberActor; via: SiteMemberVia; reason: string }, now = Date.now()): Promise<number> {
  if (!isIdSegment(orgId) || !isIdSegment(userId)) return 0;
  const store = getStore();
  const entries = (await store.listDocs<{ owner_org_id?: string; site_id?: string }>(paths.userSiteMemberships(userId)))
    .filter(entry => entry.owner_org_id === orgId && typeof entry.site_id === 'string' && isIdSegment(entry.site_id));
  let ended = 0;
  for (const entry of entries) {
    const ref = { orgId, siteId: entry.site_id as string };
    for (let attempt = 0; ; attempt++) {
      const current = await readSiteMember(orgId, ref.siteId, userId);
      if (!current) break;
      const audit = auditEffect(ref, {
        action: 'member_removed', actor: auditActor(by.actor), via: by.via, target_user_id: userId, target_email: current.email,
        before: { role: current.role, capabilities: normalizeSiteCapabilities(current.capabilities) ?? [], content_types: storedLimit(current) }, reason: by.reason,
      }, now);
      if (await store.compareAndReplaceDoc(audit.path, null, audit.data, [
        { path: paths.siteMember(orgId, ref.siteId, userId), data: {}, expected: current, delete: true },
      ])) { ended++; break; }
      if (attempt === 3) throw new SiteMemberError('The member changed meanwhile; try again.', 409, 'member_conflict');
    }
    await dropIndexes([paths.userSiteMembership(userId, orgId, ref.siteId), paths.orgSiteMemberIndexEntry(orgId, ref.siteId, userId)]);
  }
  return ended;
}

/**
 * Remove every member, invite and index entry of a site that is being
 * deleted. The site's own documents go with its tree; this removes the
 * entries other objects hold.
 */
export async function forgetSiteMembers(ref: SiteRef): Promise<void> {
  const store = getStore();
  const [members, invites] = await Promise.all([
    store.listDocs<SiteMember>(paths.siteMembers(ref.orgId, ref.siteId)),
    store.listDocs<SiteMemberInvite>(paths.siteMemberInvites(ref.orgId, ref.siteId)),
  ]);
  await dropIndexes([
    ...members.flatMap(member => [paths.userSiteMembership(member.id, ref.orgId, ref.siteId), paths.orgSiteMemberIndexEntry(ref.orgId, ref.siteId, member.id)]),
    ...invites.map(invite => inviteIndexPath(ref, invite.id)),
  ]);
}

// ── Organization overview ─────────────────────────────────────────────────

export interface OrganizationSitePerson {
  user_id: string; email: string; display_name: string | null;
  sites: Array<{ site_id: string; site_name: string; role: SiteRole; capabilities: SiteCapability[]; content_types: string[] | null; added_at: string }>;
}
export interface OrganizationSiteInvite extends SiteInviteSummary { site_id: string; site_name: string }

/**
 * Everyone with access to one of the organization's sites as a site member,
 * grouped by person, and the active invites. Read through the organization's
 * index and verified against each canonical record. The caller authorizes.
 */
export async function listOrganizationSiteAccess(orgId: string, options: { now?: number } = {}): Promise<{ people: OrganizationSitePerson[]; invites: OrganizationSiteInvite[] }> {
  if (!isIdSegment(orgId)) throw new SiteMemberError('Organization not found', 404, 'not_found');
  const now = options.now ?? Date.now();
  const store = getStore();
  const entries = await store.listDocs<{ kind?: string; site_id?: string; user_id?: string; invite_id?: string }>(paths.orgSiteMemberIndex(orgId));
  const siteNames = new Map<string, string>();
  const siteName = async (siteId: string) => {
    if (!siteNames.has(siteId)) siteNames.set(siteId, (await store.getDoc<Site>(paths.site(orgId, siteId)))?.name ?? '');
    return siteNames.get(siteId)!;
  };
  const people = new Map<string, OrganizationSitePerson>();
  const invites: OrganizationSiteInvite[] = [];
  for (const entry of entries) {
    if (typeof entry.site_id !== 'string' || !isIdSegment(entry.site_id)) continue;
    const ref = { orgId, siteId: entry.site_id };
    if (entry.kind === 'member' && typeof entry.user_id === 'string') {
      const member = await readSiteMember(orgId, entry.site_id, entry.user_id);
      if (!member) continue;
      const name = await siteName(entry.site_id);
      if (!name && !(await store.getDoc(paths.site(orgId, entry.site_id)))) continue;
      const person = people.get(member.id) ?? { user_id: member.id, email: member.email, display_name: member.display_name ?? null, sites: [] };
      person.sites.push({ site_id: entry.site_id, site_name: name || entry.site_id, role: member.role, capabilities: normalizeSiteCapabilities(member.capabilities) ?? [], content_types: storedLimit(member), added_at: member.added_at });
      people.set(member.id, person);
    } else if (entry.kind === 'invite' && typeof entry.invite_id === 'string') {
      const invite = await readInvite(ref, entry.invite_id).catch(fallBack('site-members/listOrganizationSiteAccess/readInvite', null));
      if (!invite || siteInviteState(invite, now) !== 'active') continue;
      invites.push({ ...inviteSummary(invite, now), site_id: entry.site_id, site_name: (await siteName(entry.site_id)) || entry.site_id });
    }
  }
  for (const person of people.values()) person.sites.sort((a, b) => a.site_name.localeCompare(b.site_name));
  return {
    people: [...people.values()].sort((a, b) => a.email.localeCompare(b.email)),
    invites: invites.sort((a, b) => b.created_at.localeCompare(a.created_at)),
  };
}

// ── Mail ──────────────────────────────────────────────────────────────────

async function mailInvite(args: { ref: SiteRef; site: Site; email: string; role: SiteRole; url: string; inviter: string | null; inviterUserId?: string | null }): Promise<SiteInviteMailStatus> {
  const { isAccountMailConfigured, sendAccountMail, siteInviteMail } = await import('./identity/account-mail');
  const { restrictRecipients } = await import('./email/recipient-policy');
  if (!restrictRecipients({ to: args.email }).message) {
    console.info(JSON.stringify({ event: 'mail_withheld', kind: 'site_invite' }));
    return 'withheld';
  }
  const org = await getStore().getDoc<Organization>(paths.org(args.ref.orgId));
  const configured = isAccountMailConfigured();
  try {
    // In the invited person's own language when they have an account with one, else the inviter's (lib/mail-language.ts).
    const { mailLanguage } = await import('./mail-language');
    await sendAccountMail(siteInviteMail(args.email, {
      siteName: args.site.name || args.ref.siteId, organizationName: org?.name || args.ref.orgId, role: args.role, url: args.url, inviter: args.inviter,
    }, await mailLanguage({ recipientEmail: args.email, senderUserId: args.inviterUserId })));
    return configured ? 'sent' : 'not_configured';
  } catch (error) {
    console.error('[site-invite] mail failed:', error instanceof Error ? error.message : 'unknown error');
    return 'failed';
  }
}
