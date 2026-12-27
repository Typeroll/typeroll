// Which admin pages of an installed app a caller may open.
//
// One rule for the portal's sidebar (layouts/AppLayout.astro), the API's
// list (GET /api/v1/sites/{siteId}/extensions) and, through
// issueExtensionLaunchGrant, opening a page: the installation is enabled, its
// release resolves, and the caller's permission on the Site reaches the
// page's `minimum_permission`. Site members reach no app pages at all
// (site-authority.ts canUseSiteApps, site-member-surface.ts).

import type { ExtensionAdminPage, ExtensionInstallation, ExtensionManifest, SharePermission } from '@typeroll/shared';

const RANK: Record<SharePermission, number> = { read: 0, write: 1, admin: 2 };

/** Whether `permission` reaches a page that asks for `minimum`. */
export function reachesAdminPage(permission: SharePermission, minimum: SharePermission): boolean {
  return RANK[permission] >= RANK[minimum];
}

/** The admin pages of the installation's resolved release that the caller may open; none while it is not enabled. */
export function openableAdminPages(
  installation: Pick<ExtensionInstallation, 'status'>,
  manifest: Pick<ExtensionManifest, 'admin'> | null | undefined,
  permission: SharePermission,
): ExtensionAdminPage[] {
  if (installation.status !== 'enabled' || !manifest) return [];
  return (manifest.admin?.pages ?? []).filter(page => reachesAdminPage(permission, page.minimum_permission));
}

/** What a list tells about a page: enough to show and open it, not where it lives. */
export interface AdminPageSummary {
  id: string;
  label: string;
  icon?: string;
  minimum_permission: SharePermission;
  /** The page integrates with the portal directly; an app page opened through a launch grant is framed instead. */
  native: boolean;
}

export function adminPageSummary(page: ExtensionAdminPage): AdminPageSummary {
  return { id: page.id, label: page.label, ...(page.icon ? { icon: page.icon } : {}), minimum_permission: page.minimum_permission, native: Boolean(page.native) };
}
