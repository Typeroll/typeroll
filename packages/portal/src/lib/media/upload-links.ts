// Upload links: a short-lived, single-use address on the portal that takes
// one file into a site's media library.
//
// An agent makes one when it is about to need it: when the person is ready to
// pick a file (they open the link and drop the file there), or when the agent
// has the file on disk but cannot reach the storage host (it sends the file
// to the same address with an HTTP PUT). Bytes go through Typeroll to the
// site's storage (direct-upload.ts) and are checked against their sha256.
//
// The address carries the link id and a secret; only the secret's hash is
// stored. The link records the media item once the file is in, so the agent
// reads the media id from it.

import crypto from 'node:crypto';
import { SITE_TRANSFER_FROZEN_MESSAGE, paths, siteTransferFrozen, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { readOrganizationAccess } from '../organization-access';
import { ConnectionError } from '../publishing/connections';
import { storeMediaBytes, type StoredUpload } from './direct-upload';

export const UPLOAD_LINK_DEFAULT_MINUTES = 60;
export const UPLOAD_LINK_MAX_MINUTES = 24 * 60;

const COLLECTION = 'media_upload_links';

export interface UploadLink {
  org_id: string;
  site_id: string;
  secret_sha256: string;
  created_by: string;
  created_at: string;
  expires_at: string;
  /** Name to store the file under; the sender's own name when absent. */
  filename?: string;
  alt_text?: string;
  status: 'waiting' | 'uploaded';
  uploaded_at?: string;
  media?: StoredUpload;
}

export interface UploadLinkView {
  link_id: string;
  status: 'waiting' | 'uploaded' | 'expired';
  expires_at: string;
  filename?: string;
  media_id?: string;
  cdn_url?: string;
  stored_filename?: string;
  content_type?: string;
  size_bytes?: number;
  sha256?: string;
}

const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

/** A site moving to another Organization takes no files: the transfer copies and verifies its media. */
function refuseFrozenSite(site: Site | null) {
  if (siteTransferFrozen(site)) throw new ConnectionError(SITE_TRANSFER_FROZEN_MESSAGE, 409, 'site_transfer_in_progress');
}

function portalBase(): string {
  const base = process.env.PORTAL_PUBLIC_URL?.replace(/\/$/, '');
  if (!base) throw new ConnectionError('The administrator must configure the public portal address.', 503);
  return base;
}

export function uploadLinkView(id: string, link: UploadLink, now = Date.now()): UploadLinkView {
  const expired = link.status === 'waiting' && Date.parse(link.expires_at) <= now;
  return {
    link_id: id,
    status: expired ? 'expired' : link.status,
    expires_at: link.expires_at,
    ...(link.filename ? { filename: link.filename } : {}),
    ...(link.media ? { media_id: link.media.media_id, cdn_url: link.media.cdn_url, stored_filename: link.media.filename,
      content_type: link.media.content_type, size_bytes: link.media.size_bytes, sha256: link.media.sha256 } : {}),
  };
}

export async function createUploadLink(input: { orgId: string; siteId: string; actor: string; filename?: string; altText?: string; minutes?: number }) {
  const minutes = input.minutes ?? UPLOAD_LINK_DEFAULT_MINUTES;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > UPLOAD_LINK_MAX_MINUTES) {
    throw new ConnectionError(`minutes must be a whole number from 1 to ${UPLOAD_LINK_MAX_MINUTES}.`, 400, 'upload_link_minutes');
  }
  const filename = input.filename?.trim() || undefined;
  if (filename && filename.length > 255) throw new ConnectionError('filename is longer than 255 characters.', 400);
  refuseFrozenSite(await getStore().getDoc<Site>(paths.site(input.orgId, input.siteId)));
  const id = crypto.randomBytes(12).toString('base64url');
  const secret = crypto.randomBytes(24).toString('base64url');
  const now = Date.now();
  const link: UploadLink = {
    org_id: input.orgId, site_id: input.siteId, secret_sha256: hash(secret), created_by: input.actor,
    created_at: new Date(now).toISOString(), expires_at: new Date(now + minutes * 60_000).toISOString(),
    ...(filename ? { filename } : {}), ...(input.altText ? { alt_text: input.altText } : {}), status: 'waiting',
  };
  await getStore().setDoc(`${COLLECTION}/${id}`, link as unknown as Record<string, unknown>);
  return { ...uploadLinkView(id, link, now), upload_url: `${portalBase()}/upload/${id}.${secret}` };
}

/** A site's link by id, for the agent that made it. */
export async function readUploadLink(orgId: string, siteId: string, id: string): Promise<UploadLinkView | null> {
  if (!/^[A-Za-z0-9_-]{16}$/.test(id)) return null;
  const link = await getStore().getDoc<UploadLink>(`${COLLECTION}/${id}`);
  return link && link.org_id === orgId && link.site_id === siteId ? uploadLinkView(id, link) : null;
}

/** The link an address names, when its secret matches; null otherwise. */
export async function openUploadLink(token: string | undefined): Promise<{ id: string; link: UploadLink } | null> {
  const match = /^([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{32})$/.exec(token ?? '');
  if (!match) return null;
  const [, id, secret] = match;
  const link = await getStore().getDoc<UploadLink>(`${COLLECTION}/${id}`);
  if (!link) return null;
  const expected = Buffer.from(link.secret_sha256, 'hex'), given = Buffer.from(hash(secret!), 'hex');
  return expected.length === given.length && crypto.timingSafeEqual(expected, given) ? { id: id!, link } : null;
}

/** Refuse a link that has taken its file or has expired. Checked before a request's body is read, and again before the file is stored. */
export function refuseClosedUploadLink(opened: { id: string; link: UploadLink }): void {
  const view = uploadLinkView(opened.id, opened.link);
  if (view.status === 'uploaded') throw new ConnectionError('This link has already taken a file. Ask for a new link to upload another.', 409, 'upload_link_used');
  if (view.status === 'expired') throw new ConnectionError('This link has expired. Ask for a new one.', 410, 'upload_link_expired');
}

/**
 * Store the one file a link takes. Refuses an expired or used link, a site
 * whose organization can no longer write, and a site being transferred to
 * another Organization. A failed attempt frees the link for another try.
 */
export async function receiveUploadLinkFile(opened: { id: string; link: UploadLink }, file: { bytes: Uint8Array; contentType: string; filename?: string; sha256?: string }): Promise<UploadLinkView> {
  const { id, link } = opened;
  refuseClosedUploadLink(opened);
  if (!(await readOrganizationAccess(link.org_id)).can_write) throw new ConnectionError('This organization cannot add files right now.', 403, 'organization_read_only');
  const site = await getStore().getDoc<Site>(paths.site(link.org_id, link.site_id));
  if (!site) throw new ConnectionError('The site of this link no longer exists.', 404, 'site_not_found');
  refuseFrozenSite(site);
  const claim = `${COLLECTION}/${id}/claims/file`;
  if (!await getStore().createDocIfMissing(claim, { at: new Date().toISOString() })) {
    throw new ConnectionError('A file is already being uploaded through this link.', 409, 'upload_link_busy');
  }
  try {
    const stored = await storeMediaBytes({
      orgId: link.org_id, siteId: link.site_id, site, bytes: file.bytes, contentType: file.contentType, expectedSha256: file.sha256,
      filename: link.filename || file.filename || 'upload', altText: link.alt_text, actor: `upload-link:${link.created_by}`,
    });
    const done: UploadLink = { ...link, status: 'uploaded', uploaded_at: new Date().toISOString(), media: stored };
    await getStore().setDoc(`${COLLECTION}/${id}`, done as unknown as Record<string, unknown>);
    return uploadLinkView(id, done);
  } catch (error) {
    await getStore().deleteDoc(claim);
    throw error;
  }
}
