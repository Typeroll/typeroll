// What a personal connection (an MCP connection or personal API token) may do
// on its selected Site beyond the permission ladder, for choosing MCP tools:
// design work and the site capabilities. The REST routes decide again on each
// call (api-auth.ts); this only keeps the tool list honest.

import type { MemberRole, SharePermission, SiteCapability } from '@typeroll/shared';
import { siteDesignAccess } from './member-role';
import { siteCapabilities, type SiteAccessKind, type SiteMemberGrant } from './site-authority';

export interface PersonalSelection {
  access?: SiteAccessKind;
  permission: SharePermission;
  role?: MemberRole;
  siteMember?: SiteMemberGrant | null;
  /** An external access provider's grant (lib/access-provider). */
  design?: boolean;
  capabilities?: SiteCapability[];
}

export function personalToolAccess(selected: PersonalSelection): { design: boolean; capabilities: SiteCapability[] } {
  const design = selected.siteMember
    ? selected.permission !== 'read' && selected.siteMember.role === 'builder'
    // An external access provider's grant decides design work, as on the REST API.
    : typeof selected.design === 'boolean' ? selected.permission !== 'read' && selected.design
    : siteDesignAccess(selected.permission, selected.role);
  const capabilities = [...siteCapabilities({
    access: selected.access ?? 'organization', permission: selected.permission, site_member: selected.siteMember ?? null,
    granted_capabilities: selected.capabilities ?? null,
  })];
  return { design, capabilities };
}
