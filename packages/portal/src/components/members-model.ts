// Pure helpers behind the organization's Members page: sorting members, the
// roles a row may offer, invite request bodies and readable API errors.
// OrganizationMembers.tsx stays thin around these.

import { ASSIGNABLE_ROLES, ORGANIZATION_ROLES, type MemberRole } from '@typeroll/shared';
import { organizationRoleDescription, organizationRoleName, type RolesT } from '../i18n/roles';
import { clientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };

// The texts below read in the language of the `labels` a page gives its component
// (coreLabels(language, 'members') in i18n/core.ts); English without them.
const words = (labels?: Labels | null) => clientTranslator<keyof typeof english>(english, labels);

export interface OrganizationMember {
  id: string;
  email: string;
  display_name?: string | null;
  role: MemberRole;
  joined_at: string | null;
}

export interface InviteSummary {
  id: string;
  state: 'active' | 'expired' | 'used' | 'revoked';
  role: MemberRole;
  email: string | null;
  created_by?: string;
  created_at: string;
  expires_at: string;
  max_uses: number;
  used_count: number;
}

export interface CreatedInvite { inviteId: string; inviteUrl: string; expiresAt: string; maxUses: number; email: string | null; role?: MemberRole }

export const membersApi = (orgId: string) => `/api/orgs/${encodeURIComponent(orgId)}/members`;
export const INVITES_API = '/api/orgs/invite';

const rank = (role: MemberRole) => ORGANIZATION_ROLES.indexOf(role);

/** Owners first, then administrators, builders and editors; by name or email within a role. */
export function sortMembers<T extends Pick<OrganizationMember, 'role' | 'email' | 'display_name'>>(members: readonly T[]): T[] {
  return [...members].sort((a, b) => rank(a.role) - rank(b.role) || memberName(a).localeCompare(memberName(b)));
}

export const memberName = (member: Pick<OrganizationMember, 'email' | 'display_name'>) => member.display_name?.trim() || member.email;

/**
 * The roles a member's select offers: the assignable roles, plus Owner on an
 * owner's row or for an owner, who alone can make someone an owner.
 */
export function roleOptions(current: MemberRole, actor?: MemberRole): MemberRole[] {
  return current === 'owner' || actor === 'owner' ? ['owner', ...ASSIGNABLE_ROLES] : [...ASSIGNABLE_ROLES];
}

/** A role's name and what it may do, in the person's language when given the role words (i18n/roles). */
export const roleLabel = (role: MemberRole, t?: RolesT) => organizationRoleName(role, t);
export const roleDescription = (role: MemberRole, t?: RolesT) => organizationRoleDescription(role, t);

export const DEFAULT_INVITE_ROLE: MemberRole = 'editor';

export interface InviteDraft { role: MemberRole; email: string; ttlDays: number; maxUses: number }

export const initialInviteDraft = (): InviteDraft => ({ role: DEFAULT_INVITE_ROLE, email: '', ttlDays: 7, maxUses: 1 });

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function inviteProblems(draft: InviteDraft, labels?: Labels | null): Partial<Record<keyof InviteDraft, string>> {
  const t = words(labels);
  const problems: Partial<Record<keyof InviteDraft, string>> = {};
  if (!ASSIGNABLE_ROLES.includes(draft.role)) problems.role = t('core.members.problem.role');
  if (draft.email.trim() && !EMAIL.test(draft.email.trim())) problems.email = t('core.members.problem.email');
  if (!Number.isInteger(draft.ttlDays) || draft.ttlDays < 1 || draft.ttlDays > 30) problems.ttlDays = t('core.members.problem.days');
  if (!Number.isInteger(draft.maxUses) || draft.maxUses < 1 || draft.maxUses > 50) problems.maxUses = t('core.members.problem.uses');
  return problems;
}

/** The POST /api/orgs/invite/generate body. */
export function inviteBody(draft: InviteDraft): Record<string, unknown> {
  return {
    role: draft.role, ttlDays: draft.ttlDays, max_uses: draft.maxUses,
    ...(draft.email.trim() ? { email: draft.email.trim().toLowerCase() } : {}),
  };
}

const STATES: readonly InviteSummary['state'][] = ['active', 'expired', 'used', 'revoked'];
export const inviteStateLabel = (state: InviteSummary['state'], labels?: Labels | null) => STATES.includes(state) ? words(labels)(`core.members.state.${state}`) : state;

/** A readable error from a members or invite response. */
export function memberApiError(body: unknown, status: number, action: string, labels?: Labels | null): string {
  const t = words(labels);
  const record = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  const code = typeof record.code === 'string' ? record.code : '';
  if (code === 'last_owner') return t('core.members.error.last_owner');
  if (typeof record.error === 'string' && record.error) return record.error;
  if (status === 403 || status === 404) return t('core.members.error.not_allowed');
  return t('core.members.error.failed', { action, status });
}

/** "7 Nov 2026" in the reader's locale; the raw value when it isn't a date. */
export function shortDate(value: string | null | undefined, locale?: string): string {
  if (!value) return '';
  const time = Date.parse(value);
  if (Number.isNaN(time)) return value;
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(time));
}
