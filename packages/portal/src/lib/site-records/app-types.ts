// The record types of the apps on a Site: each app's manifest declares
// them (`record_types`) in its own namespace, its extension id. Registered
// with registerSiteRecordTypeSource (registry.ts).
//
//   enabled                 the types, as declared
//   disabled                the types, read-only, until the app is enabled again
//   uninstalled (revoked)   the types, read-only, for 30 days from revoked_at;
//                           the export includes the records until then
//   30 days after that      the records, their revisions and the namespace
//                           index are deleted
//
// The deletion is lazy, never a recurring job (AGENTS.md): the first time
// anything reads the Site's record types after the 30 days (a list, the
// content export, a new installation of the same app), the records go. Until
// then nothing can read them except through these read-only types.

import {
  extensionRecordTypeDefinitions, paths,
  type ExtensionInstallation, type ExtensionVersion, type SiteRecordAppSource, type SiteRecordTypeDefinition,
} from '@typeroll/shared';
import { getStore } from '../datastore';
import type { SiteRecordScope } from './registry';
import { deleteSiteRecordNamespace } from './store';

/** Days an uninstalled app's records stay readable before they are deleted. */
export const UNINSTALLED_RECORD_RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;

const uninstalledAt = (installation: ExtensionInstallation) => installation.revoked_at ?? installation.updated_at;

/** When an uninstalled app's records are deleted. */
export function appRecordsDeleteAfter(installation: ExtensionInstallation): string {
  return new Date(Date.parse(uninstalledAt(installation)) + UNINSTALLED_RECORD_RETENTION_DAYS * DAY_MS).toISOString();
}

/** The release whose manifest declares the installation's types: the one it runs, else the one it was on. */
async function releaseOf(installation: ExtensionInstallation): Promise<ExtensionVersion | null> {
  const { resolveExtensionVersion } = await import('../extensions/resolution');
  const resolved = (await resolveExtensionVersion(installation)).version;
  return resolved ?? await getStore().getDoc<ExtensionVersion>(paths.extensionVersion(installation.developer_org_id, installation.extension_id, installation.version));
}

/** The installations of one app on the Site: the live one, or else the most recently uninstalled. */
function currentInstallations(installations: readonly ExtensionInstallation[]): Map<string, { current: ExtensionInstallation; all: ExtensionInstallation[] }> {
  const byApp = new Map<string, ExtensionInstallation[]>();
  for (const installation of installations) byApp.set(installation.extension_id, [...byApp.get(installation.extension_id) ?? [], installation]);
  const out = new Map<string, { current: ExtensionInstallation; all: ExtensionInstallation[] }>();
  for (const [extensionId, all] of byApp) {
    const live = all.find(installation => installation.status !== 'revoked');
    const current = live ?? [...all].sort((a, b) => uninstalledAt(b).localeCompare(uninstalledAt(a)))[0]!;
    out.set(extensionId, { current, all });
  }
  return out;
}

/**
 * Delete the records of an app uninstalled more than 30 days ago, once.
 * Returns whether the app's records are gone (or were never kept).
 */
async function purgeIfExpired(scope: SiteRecordScope, current: ExtensionInstallation, all: readonly ExtensionInstallation[], now = Date.now()): Promise<boolean> {
  if (current.status !== 'revoked') return false;
  if (Date.parse(appRecordsDeleteAfter(current)) > now) return false;
  const store = getStore();
  // What it remembered of the records it fetched goes with it; the records are the site's own.
  const sources = `${paths.site(scope.orgId, scope.siteId)}/content_sources/${current.extension_id}`;
  if (await store.getDoc(sources)) await store.deleteTree(sources);
  if (await store.getDoc(paths.siteRecordNamespace(scope.orgId, scope.siteId, current.extension_id))) {
    const deleted = await deleteSiteRecordNamespace(scope, current.extension_id);
    const at = new Date(now).toISOString();
    for (const installation of all) {
      if (installation.status === 'revoked' && !installation.records_deleted_at) {
        await store.updateDoc(paths.extensionInstallation(scope.orgId, scope.siteId, installation.id), { records_deleted_at: at });
      }
    }
    const { recordExtensionAudit } = await import('../extensions/registry');
    await recordExtensionAudit({
      ownerOrgId: scope.orgId, siteId: scope.siteId, extensionId: current.extension_id, installationId: current.id,
      action: 'extension.records_deleted', actorId: 'system', metadata: { records: deleted, retention_days: UNINSTALLED_RECORD_RETENTION_DAYS },
    });
  }
  return true;
}

/**
 * Before an app is installed again: delete what is left of an earlier
 * installation's records whose 30 days are over, so they do not return.
 */
export async function purgeExpiredAppRecords(scope: SiteRecordScope, extensionId: string): Promise<void> {
  const installations = (await getStore().listDocs<ExtensionInstallation>(paths.extensionInstallations(scope.orgId, scope.siteId)))
    .filter(installation => installation.extension_id === extensionId);
  const entry = currentInstallations(installations).get(extensionId);
  if (entry) await purgeIfExpired(scope, entry.current, entry.all);
}

/** The record types of the apps installed on the Site, as registerSiteRecordTypeSource expects them. */
export async function appRecordTypeSource(scope: SiteRecordScope): Promise<SiteRecordTypeDefinition[]> {
  const installations = await getStore().listDocs<ExtensionInstallation>(paths.extensionInstallations(scope.orgId, scope.siteId));
  const out: SiteRecordTypeDefinition[] = [];
  for (const [extensionId, { current, all }] of currentInstallations(installations)) {
    if (await purgeIfExpired(scope, current, all)) continue;
    const release = await releaseOf(current);
    const manifest = release?.manifest;
    if (!manifest?.record_types?.length || manifest.id !== extensionId) continue;
    const status: SiteRecordAppSource['status'] = current.status === 'enabled' ? 'enabled' : current.status === 'revoked' ? 'uninstalled' : 'disabled';
    const app: SiteRecordAppSource = {
      id: extensionId, name: manifest.name, installation_id: current.id, status,
      ...(manifest.documentation?.agent_instructions ? { guidance: manifest.documentation.agent_instructions } : {}),
      ...(manifest.documentation?.url ? { documentation_url: manifest.documentation.url } : {}),
    };
    const readOnly: SiteRecordTypeDefinition['read_only'] = status === 'enabled' ? undefined
      : status === 'disabled' ? { reason: 'app_disabled' } : { reason: 'app_uninstalled', delete_after: appRecordsDeleteAfter(current) };
    for (const definition of extensionRecordTypeDefinitions(manifest, app)) out.push(readOnly ? { ...definition, read_only: readOnly } : definition);
  }
  return out;
}
