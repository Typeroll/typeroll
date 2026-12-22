// What an app that writes live files is told beside a component call: its own
// records and where its files are, so its block can link to them. The bodies
// of every other app's calls are unchanged.

import type { ExtensionInstallation, ExtensionVersion } from '@typeroll/shared';
import { callRecords, type AppRecords } from '../app-records/load';
import { liveBaseUrl } from '../publishing/live-files';
import type { AppSiteContext } from './contract';
import { appSiteContext } from './input';

/** The frozen publication a component is built into: its addresses may still be ahead of the live site's. */
export interface FrozenAddresses { site_url?: unknown; site?: { live_base_url?: unknown } | null }

export async function componentContext(installation: ExtensionInstallation, release: ExtensionVersion, frozen?: FrozenAddresses): Promise<{ records: AppRecords; site: AppSiteContext } | null> {
  const call = release.manifest.live_files;
  if (!call || !installation.granted_scopes.includes('content:read')) return null;
  const { owner_org_id: orgId, site_id: siteId } = installation;
  const base = frozen ? typeof frozen.site?.live_base_url === 'string' ? frozen.site.live_base_url : null : await liveBaseUrl(orgId, siteId);
  const [records, site] = await Promise.all([callRecords(orgId, siteId, release, call), appSiteContext(orgId, siteId, base)]);
  return { records, site: { ...site, ...(typeof frozen?.site_url === 'string' && frozen.site_url ? { url: new URL(frozen.site_url).origin } : {}) } };
}
