// Role, capability and permission names in the person's interface language.
//
// The names in @typeroll/shared (ROLE_LABELS, SITE_ROLE_LABELS, SITE_CAPABILITY_LABELS and their
// descriptions) stay English: the API, MCP and exports use them. The portal translates at display, by id.
// A page's translator fits `t`; a component reads roleWords(labels) (labels with SHARED_LABELS.roles).
import { useMemo } from 'react';
import {
  ROLE_DESCRIPTIONS, ROLE_LABELS, SITE_CAPABILITY_DESCRIPTIONS, SITE_CAPABILITY_LABELS, SITE_ROLE_DESCRIPTIONS, SITE_ROLE_LABELS,
  type MemberRole, type SiteCapability, type SiteRole,
} from '@typeroll/shared';
import type { Labels } from './client';
import { useSharedLabels, words, type Words } from './model-words';
import { ROLES_ENGLISH } from './shared/roles';

export type RolesT = Words<typeof ROLES_ENGLISH>;
const ENGLISH: RolesT = words(ROLES_ENGLISH);

/** The role words for a component's `labels`; English without them. */
export const roleWords = (labels?: Labels | null): RolesT => !labels || labels.language === 'en' ? ENGLISH : words(ROLES_ENGLISH, labels);

/** The role words inside a mounted component: its own labels, or those of the component it is mounted in. */
export function useRoleWords(labels?: Labels | null): RolesT {
  const used = useSharedLabels(labels);
  return useMemo(() => roleWords(used), [used]);
}

// A role this file has no words for (one added to the shared list later) reads by its shared English name.
const known = (key: string, t: RolesT, fallback: string): string => key in ROLES_ENGLISH ? t(key as keyof typeof ROLES_ENGLISH) : fallback;

/** "Administrator": a role in the Organization. */
export const organizationRoleName = (role: MemberRole, t: RolesT = ENGLISH): string => known(`core.roles.org.${role}`, t, ROLE_LABELS[role] ?? role);
export const organizationRoleDescription = (role: MemberRole, t: RolesT = ENGLISH): string => known(`core.roles.org.${role}_description`, t, ROLE_DESCRIPTIONS[role] ?? '');
/** "Builder": a role on one Site. */
export const siteRoleName = (role: SiteRole, t: RolesT = ENGLISH): string => known(`core.roles.site.${role}`, t, SITE_ROLE_LABELS[role] ?? role);
export const siteRoleDescription = (role: SiteRole, t: RolesT = ENGLISH): string => known(`core.roles.site.${role}_description`, t, SITE_ROLE_DESCRIPTIONS[role] ?? '');
/** "Publish": what a Site role may also do. */
export const siteCapabilityName = (capability: SiteCapability, t: RolesT = ENGLISH): string => known(`core.roles.capability.${capability}`, t, SITE_CAPABILITY_LABELS[capability] ?? capability);
export const siteCapabilityDescription = (capability: SiteCapability, t: RolesT = ENGLISH): string => known(`core.roles.capability.${capability}_description`, t, SITE_CAPABILITY_DESCRIPTIONS[capability] ?? '');
/** "read", "write" or "admin" as a badge shows a share's permission; another value as it is. */
export const permissionName = (permission: string, t: RolesT = ENGLISH): string => known(`core.roles.permission.${permission}`, t, permission);
