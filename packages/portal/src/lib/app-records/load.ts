// What the two calls that hand an app records of the site have in common
// (manifest `live_files` and `content_sync`): which installation may be
// called, its settings (its own Site records) and the content types those
// name. The app holds no credential; everything it needs is in the request.

import { DEFAULT_CONTENT_TYPE, extensionRecordTypeDefinitions, MAIN_VERSION_ID, PAGE_BODY_FIELDS, paths, type ContentType, type Extension, type ExtensionContentSync, type ExtensionInstallation, type ExtensionLiveFiles, type ExtensionScope, type ExtensionVersion, type FieldDefinition, type Page } from '@typeroll/shared';
import { getStore } from '../datastore';
import { privateExtensionAllowed } from '../extensions/registry';
import { resolveExtensionVersion } from '../extensions/resolution';
import { derivationRecords } from '../site-records/store';
import { vstore } from '../version-store';

export type RecordCall = ExtensionLiveFiles | ExtensionContentSync;
export type AppRecords = Record<string, Array<{ id: string; page_id: string | null; data: Record<string, unknown>; updated_at: string }>>;

/** Why an app is not called. `for_admin`: only an administrator of the site can do something about it. */
export class AppNotRunnable extends Error {
  constructor(message: string, readonly code: string) { super(message); this.name = 'AppNotRunnable'; }
}

const NEEDS: Record<'live_files' | 'content_sync', ExtensionScope[]> = { live_files: ['content:read'], content_sync: ['content:read', 'content:write'] };

export const enabledInstallations = async (orgId: string, siteId: string): Promise<ExtensionInstallation[]> =>
  (await getStore().listDocs<ExtensionInstallation>(paths.extensionInstallations(orgId, siteId))).filter(installation => installation.status === 'enabled');

/**
 * Null when the installation's release does not make this call; throws
 * AppNotRunnable when it does but may not now. A release never widens what an
 * administrator granted: without the scope there is no call.
 */
export async function runnableRelease<N extends 'live_files' | 'content_sync'>(installation: ExtensionInstallation, name: N): Promise<ExtensionVersion | null> {
  const release = (await resolveExtensionVersion(installation)).version;
  if (!release) throw new AppNotRunnable('No release of the app can run on this site now.', 'app_release_unavailable');
  if (!release.manifest[name]) return null;
  const extension = await getStore().getDoc<Extension>(paths.extension(installation.developer_org_id, installation.extension_id));
  if (!extension || extension.status !== 'active') throw new AppNotRunnable('The app is suspended.', 'app_suspended');
  if (!privateExtensionAllowed(extension, installation.owner_org_id, installation.site_id)) throw new AppNotRunnable('The developer of the app no longer allows it on this site.', 'app_not_allowed');
  const missing = NEEDS[name].filter(scope => !installation.granted_scopes.includes(scope));
  if (missing.length) throw new AppNotRunnable(`The app needs the permission ${missing.join(' and ')}, which an administrator can approve in Extensions.`, 'app_permission_missing');
  return release;
}

/** The app's settings: its own Site records of the types the call names, without the sensitive fields it does not publish. */
export function callRecords(orgId: string, siteId: string, release: ExtensionVersion, call: Pick<RecordCall, 'record_types'>): Promise<AppRecords> {
  const wanted = new Set(call.record_types);
  return derivationRecords({ orgId, siteId }, extensionRecordTypeDefinitions(release.manifest).filter(definition => wanted.has(definition.type)))
    .then(records => Object.fromEntries(Object.entries(records).map(([type, list]) => [type, list.map(record => ({ ...record, updated_at: record.updated_at || EPOCH }))])));
}
export const EPOCH = '1970-01-01T00:00:00.000Z';

/** The content types the settings name and the site has. */
export function namedContentTypes(call: RecordCall, records: AppRecords, contentTypes: readonly ContentType[]): ContentType[] {
  const named = new Set(call.content_types_from.flatMap(({ record_type, field }) => (records[record_type] ?? []).map(record => record.data[field])).filter((id): id is string => typeof id === 'string'));
  return contentTypes.filter(type => named.has(type.id));
}

export async function siteContentTypes(orgId: string, siteId: string): Promise<ContentType[]> {
  const types = await vstore.contentTypes(orgId, siteId, MAIN_VERSION_ID);
  return types.some(type => type.id === DEFAULT_CONTENT_TYPE.id) ? types : [DEFAULT_CONTENT_TYPE, ...types];
}

/** The saved records of some content types on main, without their bodies. */
export async function recordsOfTypes(orgId: string, siteId: string, types: readonly Pick<ContentType, 'id'>[], options: { published?: boolean } = {}): Promise<Page[]> {
  const ids = new Set(types.map(type => type.id));
  // A page saved before content types may not name its own.
  const pages = ids.has(DEFAULT_CONTENT_TYPE.id)
    ? (await vstore.pageSummaries(orgId, siteId, MAIN_VERSION_ID) as Page[]).filter(page => ids.has(page.content_type ?? DEFAULT_CONTENT_TYPE.id))
    : (await Promise.all([...ids].map(id => getStore().listDocs<Page>(paths.pages(orgId, siteId), { filters: [{ field: 'content_type', op: '==', value: id }, ...(options.published ? [{ field: 'status', op: '==' as const, value: 'published' }] : [])], omit: PAGE_BODY_FIELDS })))).flat();
  return options.published ? pages.filter(page => page.status === 'published') : pages;
}

/** A content type as an app reads it: names and choices, never editorial help or who may write what. */
export function appContentType(type: ContentType, options: { publicOnly: boolean }) {
  const fields = (list: readonly FieldDefinition[]): unknown[] => list.filter(field => !options.publicOnly || field.rendered !== false).map(field => ({
    name: field.name, label: field.label, type: field.type,
    ...(field.rendered === false ? { rendered: false } : {}), ...(field.required ? { required: true } : {}),
    ...(field.options ? { options: field.options } : {}), ...(field.option_labels ? { option_labels: field.option_labels } : {}),
    ...(field.ref_content_type ? { ref_content_type: field.ref_content_type } : {}), ...(field.fields ? { fields: fields(field.fields) } : {}),
  }));
  return { id: type.id, label_singular: type.label_singular, label_plural: type.label_plural, fields: fields(type.fields) };
}

/** App-supplied text for people: one plain line or paragraph, never markup, and bounded. */
export const plainText = (value: unknown, limit: number): string => typeof value === 'string'
  ? value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, limit) : '';
export interface AppWarning { code: string; message: string; record_id?: string }
export function appWarnings(value: unknown): AppWarning[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('warnings must be a list');
  return value.slice(0, 100).flatMap(raw => {
    const message = plainText(raw?.message, 500);
    return message ? [{ code: plainText(raw?.code, 64) || 'warning', message, ...(typeof raw.record_id === 'string' ? { record_id: raw.record_id.slice(0, 128) } : {}) }] : [];
  });
}
