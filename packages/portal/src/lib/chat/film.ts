// Film attached to a conversation.
//
// Core's Media library takes small MP4 and WebM films as they are (up to
// 25 MB). Preparing a larger film for the web (formats, sizes, a poster, a
// version for phones) is the work of the Advanced Design app, which has its
// own upload for files of up to 4 GB.
// A conversation therefore takes a film only on a site where that app is
// enabled, and hands it to the app: the portal opens an upload with the app
// on the person's behalf, the browser or the mobile app sends the file's
// parts straight to the app, and the assistant is given the upload's id and
// starts the app's processing job. The Media library sends a large film the
// same way and starts the job itself (lib/media/library-films.ts).
//
// The app's own admin API requires a site administrator, so film is offered
// to administrators only.

import { effectiveExtensionScopes, type ExtensionInstallation, type SharePermission } from '@typeroll/shared';
import { enabledInstallations } from '../app-records/load';
import { contractClaim } from '../extensions/contract-claim';
import { adminProofBinding, extensionIssuer, signDelegatedExtensionToken } from '../extensions/auth';
import { adminDestination, adminRequestBody, requestApprovedAdmin, type AdminRequest } from '../extensions/admin-request';
import { approvedNativeAdmin } from '../extensions/native-admin';
import { resolveExtensionVersion } from '../extensions/resolution';

/** Apps that take a conversation's film, with the operation of their admin API that opens an upload. */
const FILM_APPS: Readonly<Record<string, { open: string }>> = {
  'com.typeroll.advanced-design': { open: '/admin/advanced-design/upload' },
};

export const FILM_TYPES: readonly string[] = ['video/mp4', 'video/quicktime', 'video/webm'];
export const FILM_MAX_BYTES = 4 * 1024 ** 3;

export interface FilmApp {
  installation: ExtensionInstallation;
  /** The app's native admin page, whose approved API the upload is opened through. */
  pageId: string;
  apiBase: string;
  version: string;
  open: string;
}

/** The enabled app that takes film on this site, for a person who may use it; null otherwise. */
export async function filmApp(orgId: string, siteId: string, permission: SharePermission): Promise<FilmApp | null> {
  if (permission !== 'admin') return null;
  for (const installation of await enabledInstallations(orgId, siteId)) {
    const app = FILM_APPS[installation.extension_id];
    if (!app) continue;
    const version = (await resolveExtensionVersion(installation)).version;
    const page = version?.manifest.admin?.pages.find(candidate => candidate.native && candidate.minimum_permission === 'admin');
    if (!version || !page?.native || !await approvedNativeAdmin(installation, version)) continue;
    return { installation, pageId: page.id, apiBase: page.native.api_base_url, version: version.version, open: app.open };
  }
  return null;
}

export interface FilmUploadInput { filename: string; content_type: string; size: number }

export class FilmUploadError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message); this.name = 'FilmUploadError'; }
}

export function parseFilmUpload(input: unknown): FilmUploadInput {
  const body = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const filename = typeof body.filename === 'string' ? body.filename.trim().slice(0, 200) : '';
  const contentType = typeof body.content_type === 'string' ? body.content_type.trim().toLowerCase() : '';
  const size = typeof body.size === 'number' ? body.size : NaN;
  if (!filename) throw new FilmUploadError('Name the file.', 400, 'filename_required');
  if (!FILM_TYPES.includes(contentType)) throw new FilmUploadError('A film is an MP4, MOV or WebM file.', 415, 'unsupported_film_type');
  if (!Number.isInteger(size) || size < 1 || size > FILM_MAX_BYTES) throw new FilmUploadError('A film can be up to 4 GB.', 413, 'film_too_large');
  return { filename, content_type: contentType, size };
}

export interface FilmPerson { userId: string; orgId: string; siteId: string; permission: SharePermission }

/**
 * One request to the app's approved admin API, as the person: a delegation
 * signed for exactly this method, address and body, used once.
 */
export async function requestFilmApp(
  app: FilmApp,
  person: FilmPerson,
  operation: Pick<AdminRequest, 'method' | 'path' | 'query' | 'body'>,
): Promise<{ status: number; data: unknown }> {
  const request: AdminRequest = { page_id: app.pageId, ...operation };
  const url = adminDestination(app.apiBase, request);
  // Serialize once: the proof covers exactly the bytes that are forwarded.
  const signedRequest: AdminRequest = { ...request, bodyJson: adminRequestBody(request) };
  const { installation } = app;
  const signed = signDelegatedExtensionToken({
    token_use: 'portal_admin', page_id: app.pageId, version: app.version,
    aud: installation.extension_id, sub: person.userId, org_id: person.orgId, site_id: person.siteId,
    developer_org_id: installation.developer_org_id, ...contractClaim(installation), installation_id: installation.id,
    permission: person.permission, scopes: effectiveExtensionScopes(installation.granted_scopes, person.permission),
    ...adminProofBinding(signedRequest.method, url, signedRequest.bodyJson),
  });
  return requestApprovedAdmin(url, signedRequest, signed.token, extensionIssuer());
}

/**
 * Open an upload with the app, as the person. The answer is the app's own:
 * `upload_id`, `part_size`, `parts`, `part_url` and `complete_url`. The file's
 * parts then go straight to the app, which needs nothing but those addresses.
 */
export async function openFilmUpload(
  app: FilmApp,
  person: FilmPerson,
  input: FilmUploadInput,
): Promise<{ installation_id: string; page_id: string; upload: Record<string, unknown> }> {
  const result = await requestFilmApp(app, person, { method: 'POST', path: app.open, body: input });
  const upload = result.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : null;
  if (result.status >= 400 || typeof upload?.upload_id !== 'string') {
    const message = typeof upload?.error === 'string' ? upload.error : 'The app could not take the film now.';
    throw new FilmUploadError(message, result.status >= 400 && result.status < 500 ? result.status : 502, 'film_upload_refused');
  }
  return { installation_id: app.installation.id, page_id: app.pageId, upload };
}
