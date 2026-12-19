// How an external access provider's capabilities become Core's own access
// decisions. One table, used by every guard through ./external.ts, and
// documented in the self-hosting guide (External access provider).
//
// Core decision                                   Capability
// ----------------------------------------------  ---------------------
// open a Site, read content and settings          typeroll.site.read
// change content (permission `write`)             typeroll.site.write
// change only chosen content types                typeroll.site.content  (lib/content-limit.ts)
// design work (SiteContext.design)                typeroll.site.design   (with write)
// publish and rebuild (site capability publish)   typeroll.site.publish
// change DNS records (site capability dns)        typeroll.site.dns
// read form submissions (site capability forms)   typeroll.site.forms
// administer the Site (permission `admin`)        typeroll.site.admin
// create a Site in the Organization               typeroll.site.create  (internal members)
//
// `admin`, `write` and `content` include `read`. `content` says that the person
// is limited, the Site says to which content types (lib/site-content-access.ts);
// with `write` or `admin` it says nothing. An internal member's site capabilities
// (publish, dns, forms) are exactly the ones granted, also with `admin`: the
// built-in "admin holds every capability" rule does not apply. An external
// member is treated like a site member: a site role (viewer, editor or
// builder) from read, write and design, the site capabilities granted, and
// never `admin` or `create`.

import { SITE_CAPABILITIES, SITE_ROLE_PERMISSION, type SharePermission, type SiteCapability, type SiteRole } from '@typeroll/shared';
import { ACCESS_CAPABILITIES, type AccessCapability } from './contract';

/** Core's site capability ↔ the provider capability that grants it. */
export const SITE_CAPABILITY_GRANTS: Record<SiteCapability, AccessCapability> = {
  publish: 'typeroll.site.publish',
  dns: 'typeroll.site.dns',
  forms: 'typeroll.site.forms',
};

/** Core's permission levels ↔ the provider capability that grants each. */
export const PERMISSION_GRANTS: Record<SharePermission, AccessCapability> = {
  read: 'typeroll.site.read',
  write: 'typeroll.site.write',
  admin: 'typeroll.site.admin',
};

export const CONTENT_GRANT: AccessCapability = 'typeroll.site.content';
export const DESIGN_GRANT: AccessCapability = 'typeroll.site.design';
export const CREATE_GRANT: AccessCapability = 'typeroll.site.create';

/** Only known capabilities, in canonical order; anything else a provider sends is ignored. */
export function knownCapabilities(value: unknown): AccessCapability[] {
  if (!Array.isArray(value)) return [];
  return ACCESS_CAPABILITIES.filter(capability => value.includes(capability));
}

/** The permission level the capabilities grant, or null when they grant no access to the Site. */
export function permissionFromCapabilities(capabilities: readonly AccessCapability[]): SharePermission | null {
  if (capabilities.includes(PERMISSION_GRANTS.admin)) return 'admin';
  if (capabilities.includes(PERMISSION_GRANTS.write)) return 'write';
  if (capabilities.includes(PERMISSION_GRANTS.read) || capabilities.includes(CONTENT_GRANT)) return 'read';
  return null;
}

/** Whether they grant changing only the content types chosen on each Site. */
function contentLimited(permission: SharePermission, capabilities: readonly AccessCapability[]): boolean {
  return permission === 'read' && capabilities.includes(CONTENT_GRANT);
}

export function siteCapabilitiesFrom(capabilities: readonly AccessCapability[]): SiteCapability[] {
  return SITE_CAPABILITIES.filter(capability => capabilities.includes(SITE_CAPABILITY_GRANTS[capability]));
}

export interface InternalSiteGrant {
  permission: SharePermission;
  design: boolean;
  capabilities: SiteCapability[];
  /** Reads, and changes only the content types chosen on the Site. */
  content_limited?: true;
}

/** An internal member's grant on a Site of the group, or null. */
export function internalSiteGrant(capabilities: readonly AccessCapability[]): InternalSiteGrant | null {
  const permission = permissionFromCapabilities(capabilities);
  if (!permission) return null;
  return {
    permission,
    design: permission === 'admin' || (permission === 'write' && capabilities.includes(DESIGN_GRANT)),
    capabilities: siteCapabilitiesFrom(capabilities),
    ...(contentLimited(permission, capabilities) ? { content_limited: true as const } : {}),
  };
}

export interface ExternalSiteGrant {
  role: SiteRole;
  permission: SharePermission;
  design: boolean;
  capabilities: SiteCapability[];
  /** As InternalSiteGrant.content_limited; the role is then `editor` with permission `read`. */
  content_limited?: true;
}

/** An external member's grant: a site member's role and capabilities, never admin. */
export function externalSiteGrant(capabilities: readonly AccessCapability[]): ExternalSiteGrant | null {
  const permission = permissionFromCapabilities(capabilities);
  if (!permission) return null;
  if (contentLimited(permission, capabilities)) {
    return { role: 'editor', permission: 'read', design: false, capabilities: siteCapabilitiesFrom(capabilities), content_limited: true };
  }
  const writes = permission !== 'read';
  const role: SiteRole = writes && capabilities.includes(DESIGN_GRANT) ? 'builder' : writes ? 'editor' : 'viewer';
  return { role, permission: SITE_ROLE_PERMISSION[role], design: role === 'builder', capabilities: siteCapabilitiesFrom(capabilities) };
}
