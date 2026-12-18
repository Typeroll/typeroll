// Site members: people who work on ONE site of an organization without being
// members of the organization. A site member has a site role and optional
// capabilities; neither grants anything outside that site. Organization
// members, cross-organization shares and site members are three separate
// grants (see packages/portal/src/lib/site-authority.ts).

import type { SharePermission } from './types.js';

/** What a site member does on the site. */
export type SiteRole = 'viewer' | 'editor' | 'builder';
export const SITE_ROLES: readonly SiteRole[] = ['viewer', 'editor', 'builder'];
export const isSiteRole = (value: unknown): value is SiteRole =>
  typeof value === 'string' && (SITE_ROLES as readonly string[]).includes(value);

/**
 * Extra authority on top of the role. Keep the list open: a new capability
 * (for example `ai` for the built-in AI assistant) is added here and to
 * site-authority.ts, and is never implied by a role.
 */
export type SiteCapability = 'publish' | 'dns' | 'forms';
export const SITE_CAPABILITIES: readonly SiteCapability[] = ['publish', 'dns', 'forms'];
export const isSiteCapability = (value: unknown): value is SiteCapability =>
  typeof value === 'string' && (SITE_CAPABILITIES as readonly string[]).includes(value);

export const SITE_ROLE_LABELS: Record<SiteRole, string> = { viewer: 'Viewer', editor: 'Editor', builder: 'Builder' };
export const SITE_ROLE_DESCRIPTIONS: Record<SiteRole, string> = {
  viewer: 'Sees the site’s pages and content; changes nothing.',
  editor: 'Edits pages, blocks, menus and media on this site.',
  builder: 'Everything an editor does, plus the site’s design: colours, fonts, styles, block types and templates.',
};
export const SITE_CAPABILITY_LABELS: Record<SiteCapability, string> = { publish: 'Publish', dns: 'DNS', forms: 'Form submissions' };
export const SITE_CAPABILITY_DESCRIPTIONS: Record<SiteCapability, string> = {
  publish: 'Publish the site to its live address.',
  dns: 'Manage the site’s DNS records.',
  forms: 'See and export form submissions. Deleting one also needs the Editor or Builder role.',
};

/** The site permission a role carries (the same ladder as organization roles and shares). */
export const SITE_ROLE_PERMISSION: Record<SiteRole, SharePermission> = { viewer: 'read', editor: 'write', builder: 'write' };
/** Design work (colours, fonts, styles, block types, templates) on the site. */
export const siteRoleCanDesign = (role: SiteRole): boolean => role === 'builder';

/** Unique, known capabilities in a stable order, or null when the input is not a list of known capabilities. */
export function normalizeSiteCapabilities(value: unknown): SiteCapability[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every(isSiteCapability)) return null;
  return SITE_CAPABILITIES.filter(capability => value.includes(capability));
}

/** How long site-member audit records are kept before they are deleted. */
export const SITE_MEMBER_AUDIT_RETENTION_DAYS = 730;

/** A person's access to one site, stored under the site. The document id is the user id. */
export interface SiteMember {
  user_id: string;
  site_id: string;
  owner_org_id: string;
  email: string;
  display_name?: string | null;
  role: SiteRole;
  capabilities: SiteCapability[];
  added_at: string;
  added_by: string;
  added_by_email?: string | null;
  invite_id?: string | null;
  updated_at?: string | null;
  schema_version: 1;
}

/** An invitation to one site, bound to one email address and used once. */
export interface SiteMemberInvite {
  site_id: string;
  owner_org_id: string;
  email: string;
  role: SiteRole;
  capabilities: SiteCapability[];
  created_by: string;
  created_by_email?: string | null;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  revoked_by?: string | null;
  used_by: string | null;
  used_at: string | null;
  schema_version: 1;
}

export type SiteMemberAuditAction =
  | 'invite_created' | 'invite_resent' | 'invite_revoked' | 'invite_accepted'
  | 'member_updated' | 'member_removed' | 'member_left'
  /** The Site moved to another access group of an external access provider (`Site.access_group`). */
  | 'access_group_moved';

/** Who changed site access: an organization member, an organization API key or a platform administrator. */
export interface SiteMemberAuditActor {
  kind: 'org_member' | 'org_key' | 'platform_admin' | 'site_member';
  id: string;
  email?: string | null;
}

export interface SiteMemberAuditEntry {
  action: SiteMemberAuditAction;
  actor: SiteMemberAuditActor;
  via: 'portal' | 'api' | 'operator';
  target_user_id: string | null;
  target_email: string | null;
  invite_id?: string | null;
  before?: { role: SiteRole; capabilities: SiteCapability[] } | null;
  after?: { role: SiteRole; capabilities: SiteCapability[] } | null;
  reason?: string | null;
  /**
   * With `access_group_moved`: the Site's access group before and after (`Site.access_group`); null is the
   * Organization's default group (the Site named none).
   */
  from_group?: string | null;
  to_group?: string | null;
  at: string;
  /** Deleted after SITE_MEMBER_AUDIT_RETENTION_DAYS (store TTL policy and reads). */
  delete_at: string;
}
