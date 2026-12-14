// A site with apps of a trusted developer moves only where a site transfer
// hook is in effect.
//
// Trusted developers' apps (Typeroll Cloud's private apps) keep their own
// records per Organization and site outside Core. Only the deployment's hook
// (lib/site-transfer/hooks.ts) re-keys them; without one they would stay under
// the sender, orphaned. Such a transfer is refused before it is proposed,
// accepted or executed, and a run before the point of no return waits. A
// self-hosted portal without trusted-developer apps is not affected, and a
// transfer past the point of no return goes on as before.

import type { ExtensionInstallation } from '@typeroll/shared';
import { isTrustedAppDeveloper } from '../extensions/trusted-developers';
import { activeSiteTransferHooks } from './hooks';
import type { SiteTransferBlocker } from '@typeroll/shared';

export const SITE_TRANSFER_HOOK_REQUIRED = 'site_transfer_hook_required';

type App = Pick<ExtensionInstallation, 'id' | 'extension_id' | 'developer_org_id'>;

/** The blocker when the site has trusted-developer apps and no hook is in effect; null otherwise. */
export function siteTransferHookRequirement(installations: readonly App[], env: Record<string, string | undefined> = process.env): SiteTransferBlocker | null {
  const apps = installations.filter(app => isTrustedAppDeveloper(app.developer_org_id, env));
  if (!apps.length || activeSiteTransferHooks().length) return null;
  const names = [...new Set(apps.map(app => app.extension_id))].sort();
  return {
    code: SITE_TRANSFER_HOOK_REQUIRED,
    message: `This site uses apps whose records are kept outside the site (${names.join(', ')}), and this deployment has no site transfer hook to move them, so they would stay behind in this Organization. The site cannot be transferred until the platform's operators enable the site transfer hook (SITE_TRANSFER_HOOK); contact support. Nothing was changed.`,
    details: { apps: apps.map(app => ({ installation_id: app.id, extension_id: app.extension_id, developer_org_id: app.developer_org_id })).sort((a, b) => a.extension_id.localeCompare(b.extension_id) || a.installation_id.localeCompare(b.installation_id)) },
  };
}
