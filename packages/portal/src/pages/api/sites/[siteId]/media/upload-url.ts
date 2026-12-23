import { organizationUploadTtl } from '../../../../../lib/organization-access';
// Signed R2 upload URL.
//
// Returns a presigned PUT URL the client can use to upload an image directly
// to Cloudflare R2 — no bytes pass through this server. The eventual public
// URL on the CDN is also returned.
//
// The route is per-site so the siteId is verified against the caller's org
// (no more "user uploads to a sibling org's bucket prefix"). The R2 object
// key is derived from site.id, not from any user input.

import type { APIRoute } from 'astro';
import { requireSiteAccess, json, requirePermission } from '../../../../../lib/access';
import { getStore } from '../../../../../lib/datastore';
import { siteMediaPrefix } from '../../../../../lib/media-keys';
import { canonicalMediaType, paths, unsupportedUploadReason, uploadTooLargeReason } from '@typeroll/shared';
import { usesPrivateMedia } from '../../../../../lib/publishing/media-policy';
import { createMediaUpload, directUploadSignedHeaders } from '../../../../../lib/publishing/media-storage';
import { connectionFailure } from '../../../../../lib/publishing/http';
import { withMediaExtension } from '../../../../../lib/media/file-types';
import { platformSvgStaging, requiresSvgSanitization, SVG_MEDIA_TYPE } from '../../../../../lib/media/svg-media';

const MAX_SIZE = 25 * 1024 * 1024;

function sanitize(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
}

export const POST: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const { session, site, owner_org_id } = guard.value;

  const { filename: requested, contentType: sentType, size } = (await request.json()) as {
    filename: string;
    contentType: string;
    size?: number;
  };

  const contentType = canonicalMediaType(sentType);
  if (!requested || !contentType) {
    return json({ error: 'filename and contentType are required' }, 400);
  }
  if (size && size > MAX_SIZE) {
    return json({ error: uploadTooLargeReason(size), code: 'media_too_large' }, 413);
  }
  // Say which formats work and how to get one (a phone's MOV video, say), not just the status.
  // An Office file with macros (.docm) is refused by its name.
  const refused = unsupportedUploadReason(contentType, String(requested));
  if (refused) return json({ error: refused, code: 'media_type_unsupported' }, 415);
  // Static website hosts serve media by file extension: a name without the
  // type's extension gets it appended (415 for a type that cannot be published).
  let filename: string;
  try { filename = withMediaExtension(String(requested), contentType); } catch (error) { return connectionFailure(error); }

  // Every grant binds the declared type and exact byte length, so the PUT
  // cannot store other content (every key in the platform bucket is public)
  // or a file of another size (organization and draft storage).
  if (!Number.isSafeInteger(size) || size! < 1 || size! > MAX_SIZE) {
    return json({ error: `size is required: the file's exact byte length (1 to ${MAX_SIZE}). The upload must send exactly this Content-Length.`, code: 'media_size_required' }, 400);
  }

  const accountId = process.env.R2_ACCOUNT_ID;
  if (await usesPrivateMedia(owner_org_id, site)) {
    try {
      const uploaded = await createMediaUpload(owner_org_id, site.id, { filename, contentType, size: size!, actor: session.userId });
      return json({ ...uploaded, finalizeUrl: `/api/sites/${site.id}/media/${uploaded.mediaId}/finalize` });
    } catch (error) { return connectionFailure(error); }
  }
  const bucket = process.env.R2_BUCKET;
  const publicBase = process.env.R2_PUBLIC_BASE_URL;
  if (!accountId || !bucket || !publicBase) {
    return json(
      { error: 'R2 is not configured on this server (set R2_ACCOUNT_ID, R2_BUCKET, R2_PUBLIC_BASE_URL).' },
      503
    );
  }
  // Namespace by the site's anonymous random media_id (see lib/media-keys.ts):
  // unique per site, keeps org/site names out of the public URL, and survives
  // a site moving between orgs. orgId only locates the site doc, not the key.
  const prefix = await siteMediaPrefix(owner_org_id, site.id);
  const key = `${prefix}/${Date.now()}-${sanitize(filename)}`;
  // Every key in the platform bucket is public: an SVG is PUT to private
  // staging and only its sanitized bytes are published at `key` by finalize.
  let staging: { bucket: string; key: string } | null = null;
  if (requiresSvgSanitization({ mime_type: contentType, filename })) {
    try { staging = platformSvgStaging(prefix, sanitize(filename)); } catch (error) { return connectionFailure(error); }
  }

  const { S3Client, PutObjectCommand, getSignedUrl } = await import('../../../../../lib/net/s3');

  const r2 = new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
  });

  const uploadUrl = await getSignedUrl(
    r2,
    new PutObjectCommand({ Bucket: staging?.bucket ?? bucket, Key: staging?.key ?? key, ContentType: contentType, ContentLength: size }),
    { expiresIn: await organizationUploadTtl(owner_org_id), signableHeaders: directUploadSignedHeaders() }
  );

  const cdnUrl = `${publicBase.replace(/\/$/, '')}/${key}`;

  // Pre-register the media doc so the library knows about it. The client can
  // patch dimensions later once the upload completes. r2_key is stored so a
  // later delete can also remove the underlying R2 object.
  const store = getStore();
  await store.addDoc(paths.media(owner_org_id, site.id), {
    filename,
    cdn_url: cdnUrl,
    r2_key: key,
    mime_type: staging ? SVG_MEDIA_TYPE : contentType,
    ...(staging ? { svg_staging_key: staging.key } : {}),
    size_bytes: size,
    uploaded_by: session.userId,
    created_at: new Date().toISOString(),
  });

  // Look up the freshly-created media id so the client knows where to call
  // finalize. The store auto-assigns the id, so we re-fetch the most
  // recent media doc by cdn_url. Cheap (one extra list call) and avoids
  // changing the store contract.
  const mediaList = await store.listDocs<{ id: string; cdn_url?: string }>(
    paths.media(owner_org_id, site.id),
  );
  const justAdded = mediaList.find((m) => m.cdn_url === cdnUrl);
  // Cookie-auth path — points at the cookie-auth finalize endpoint, not
  // the v1 one (which requires API key bearer auth and would 401 from a
  // browser session).
  const finalizeUrl = justAdded
    ? `/api/sites/${site.id}/media/${justAdded.id}/finalize`
    : null;

  return json({
    uploadUrl,
    cdnUrl,
    key,
    /** Call this after a successful PUT — applies immutable Cache-Control
     *  to the original and generates AVIF/WebP responsive variants. Without
     *  it the image ships uncached and unoptimised. */
    finalizeUrl,
    mediaId: justAdded?.id ?? null,
    filename,
  });
};
