// What a personal connection (an MCP connection or personal API token) may do
// on its selected Site beyond the permission ladder, for choosing MCP tools:
// design work and the site capabilities. The REST routes decide again on each
// call (api-auth.ts); this only keeps the tool list honest.

import type { MemberRole, SharePermission, SiteCapability } from '@typeroll/shared';
import { siteDesignAccess } from './member-role';
import { canPublishWithinLimit, siteCapabilities, type SiteAccessKind, type SiteMemberGrant } from './site-authority';

export interface PersonalSelection {
  access?: SiteAccessKind;
  permission: SharePermission;
  role?: MemberRole;
  siteMember?: SiteMemberGrant | null;
  /** An external access provider's grant (lib/access-provider). */
  design?: boolean;
  capabilities?: SiteCapability[];
  /** The person changes only these content types (lib/content-limit.ts); `permission` is then `read`. */
  contentTypes?: string[];
  /** A read-only token. */
  readOnly?: boolean;
}

export function personalToolAccess(selected: PersonalSelection): { permission?: SharePermission; design: boolean; capabilities: SiteCapability[] } {
  const design = selected.siteMember
    ? selected.permission !== 'read' && selected.siteMember.role === 'builder'
    // An external access provider's grant decides design work, as on the REST API.
    : typeof selected.design === 'boolean' ? selected.permission !== 'read' && selected.design
    : siteDesignAccess(selected.permission, selected.role);
  const authority = {
    access: selected.access ?? 'organization', permission: selected.permission, site_member: selected.siteMember ?? null,
    granted_capabilities: selected.capabilities ?? null, content_types: selected.contentTypes ?? null,
  };
  const capabilities = [...siteCapabilities(authority)];
  if (selected.readOnly || !selected.contentTypes?.length) return { design, capabilities };
  // Their own pages are written with the ordinary tools; which page a call may change is the route's question.
  if (canPublishWithinLimit(authority)) capabilities.push('publish');
  return { permission: 'write', design, capabilities };
}
