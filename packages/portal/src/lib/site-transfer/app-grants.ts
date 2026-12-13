// Grants of trusted developers' private apps follow a transferred site.
//
// A private app runs only on the sites and Organizations its developer
// allowed: `allowed_site_ids` (a bare site id in the developer's own
// Organization, otherwise `org/site`) and `allowed_org_ids`. A transferred
// site has a new address, so an entry naming the source no longer matches.
// For an app of a trusted developer Organization (TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS,
// Typeroll Cloud's own apps) the grant follows the site: the source's entry
// is replaced by the target's. Only that site: an Organization-wide grant of
// the source gives the target one site entry, never an Organization grant.
// Apps of other developers are left as they are; their developer allows the
// site again (the inventory says so).
//
// Runs in the `hooks` step, before the deployment hooks. Idempotent: once the
// target's entry is there and the source's is gone, nothing is written. Each
// write is conditional on the lists it read, so a concurrent change by the
// developer refuses it and the step is retried with the lists read again.

import { paths, type Extension, type ExtensionInstallation } from '@typeroll/shared';
import { getStore } from '../datastore';
import { MAX_ALLOWED_SITE_IDS } from '../extensions/allowed-site-ids';
import { privateExtensionSiteAllowed } from '../extensions/registry';
import { isTrustedAppDeveloper } from '../extensions/trusted-developers';
import { SiteTransferError } from './core';
import type { TransferIds } from './transform';

export interface AppGrantRun { ids: TransferIds; ops: number }

export interface AppGrantChange {
  extension_id: string;
  developer_org_id: string;
  /** moved: the source's entry became the target's; added: the target's entry was added for an Organization-wide grant; list_full: no room for it. */
  result: 'moved' | 'added' | 'list_full';
}

/** The allow-list entry for a site: a bare id within the developer's own Organization, otherwise `org/site`. */
export function allowedSiteEntry(developerOrgId: string, orgId: string, siteId: string): string {
  return orgId === developerOrgId ? siteId : `${orgId}/${siteId}`;
}

const sameList = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
  (a ?? []).length === (b ?? []).length && (a ?? []).every((entry, index) => entry === (b ?? [])[index]);

export async function carryTrustedAppGrants(
  run: AppGrantRun,
  installations: ReadonlyArray<Pick<ExtensionInstallation, 'extension_id' | 'developer_org_id'>>,
  env: Record<string, string | undefined> = process.env,
): Promise<AppGrantChange[]> {
  const { fromOrg, fromSite, toOrg, toSite } = run.ids;
  const store = getStore();
  const changes: AppGrantChange[] = [];
  const seen = new Set<string>();
  for (const { extension_id: extensionId, developer_org_id: developerOrgId } of installations) {
    const key = `${developerOrgId}/${extensionId}`;
    if (seen.has(key) || !isTrustedAppDeveloper(developerOrgId, env)) continue;
    seen.add(key);
    const path = paths.extension(developerOrgId, extensionId);
    const extension = await store.getDoc<Extension>(path);
    run.ops++;
    if (!extension || extension.distribution !== 'private') continue;
    const listed = extension.allowed_site_ids ?? [];
    const sourceEntries = listed.filter(entry => privateExtensionSiteAllowed({ allowed_site_ids: [entry] }, developerOrgId, fromOrg, fromSite));
    const sourceOrgWide = extension.allowed_org_ids?.includes(fromOrg) ?? false;
    if (!sourceEntries.length && !sourceOrgWide) continue;
    const next = listed.filter(entry => !sourceEntries.includes(entry));
    if (!privateExtensionSiteAllowed({ allowed_site_ids: next }, developerOrgId, toOrg, toSite)) next.push(allowedSiteEntry(developerOrgId, toOrg, toSite));
    if (sameList(next, listed)) continue;
    if (next.length > MAX_ALLOWED_SITE_IDS) {
      changes.push({ extension_id: extensionId, developer_org_id: developerOrgId, result: 'list_full' });
      continue;
    }
    const written = await store.compareAndUpdateDoc<Extension>(path, current =>
      current.distribution === 'private'
      && sameList(current.allowed_site_ids, extension.allowed_site_ids)
      && sameList(current.allowed_org_ids, extension.allowed_org_ids),
    { allowed_site_ids: next, updated_at: new Date().toISOString() });
    run.ops++;
    if (!written) {
      throw new SiteTransferError(`The site list of the private app ${extensionId} changed while its permission was moved to the target. Nothing was written; Typeroll retries the step.`, 503, 'site_transfer_app_grant_conflict', { retryable: true });
    }
    changes.push({ extension_id: extensionId, developer_org_id: developerOrgId, result: sourceEntries.length ? 'moved' : 'added' });
  }
  return changes;
}
