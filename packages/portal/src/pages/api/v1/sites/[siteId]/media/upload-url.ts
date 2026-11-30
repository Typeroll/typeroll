import { organizationUploadTtl } from '../../../../../../lib/organization-access';
// POST /api/v1/sites/{siteId}/media/upload-url
//
// Mints a signed PUT URL for direct-to-R2 upload (no bytes touch this
// server). The CDN URL of the eventual object is returned alongside, plus
// the new media doc id so the client can patch alt_text etc. afterwards.
//
// This route mirrors /api/sites/{siteId}/media/upload-url (the in-app one)
// — same R2 bucket, same key shape, same docs collection. The only
// difference is bearer-token auth instead of session cookies. The two
// handlers will be folded into a shared lib helper when we see a third
// caller; for now duplication is cheaper than the abstraction.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../../lib/api-auth';
import { getStore } from '../../../../../../lib/datastore';
import { siteMediaPrefix } from '../../../../../../lib/media-keys';
import { paths } from '@typeroll/shared';
import { usesPrivateMedia } from '../../../../../../lib/publishing/media-policy';
import { createMediaUpload, directUploadSignedHeaders, UPLOADABLE_MEDIA_TYPE } from '../../../../../../lib/publishing/media-storage';
import { connectionFailure } from '../../../../../../lib/publishing/http';
import { withMediaExtension } from '../../../../../../lib/media/file-types';
import { platformSvgStaging, requiresSvgSanitization, SVG_MEDIA_TYPE } from '../../../../../../lib/media/svg-media';

const MAX_SIZE = 25 * 1024 * 1024;

function sanitize(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
}

export const POST: APIRoute = async ({ request, params }) => {
  const guard = await requireApiKey(request, params.siteId);
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (ctx.permission === 'read') return apiError('Uploading media requires write permission.', 403);

  const body = (await request.json().catch(() => null)) as {
    filename?: string;
    content_type?: string;
    size?: number;
    alt_text?: string;
  } | null;
  if (!body) return apiError('Invalid JSON body');
  const { filename: requested, content_type: contentType, size, alt_text } = body;

  if (!requested || !contentType) return apiError('filename and content_type are required');
  if (size && size > MAX_SIZE) return apiError(`File too large (max ${MAX_SIZE} bytes)`, 413);
  if (!UPLOADABLE_MEDIA_TYPE.test(contentType)) {
    return apiError('Unsupported content type', 415);
  }
  // Static website hosts serve media by file extension: a name without the
  // type's extension gets it appended (415 for a type that cannot be published).
  let filename: string;
  try { filename = withMediaExtension(String(requested), contentType); } catch (error) { return connectionFailure(error); }

  const accountId = process.env.R2_ACCOUNT_ID;
  if (await usesPrivateMedia(ctx.orgId, ctx.site)) {
    try {
      const uploaded = await createMediaUpload(ctx.orgId, ctx.siteId, { filename, contentType, size, altText: alt_text, actor: `api-key:${ctx.keyPrefix}` });
      return apiResponse(ctx, { upload_url: uploaded.uploadUrl, cdn_url: uploaded.cdnUrl, key: uploaded.key, media_id: uploaded.mediaId, filename: uploaded.filename,
        storage: uploaded.storage, expires_in: uploaded.expiresIn, finalize_url: `/api/v1/sites/${ctx.siteId}/media/${uploaded.mediaId}/finalize`,
        next_step: 'Upload the binary file directly to upload_url, then POST to finalize_url to verify it. Responsive variants are generated during the customer build.' });
    } catch (error) { return connectionFailure(error); }
  }
  const bucket = process.env.R2_BUCKET;
  const publicBase = process.env.R2_PUBLIC_BASE_URL;
  if (!accountId || !bucket || !publicBase) {
    return apiError(
      'R2 is not configured on this server (set R2_ACCOUNT_ID, R2_BUCKET, R2_PUBLIC_BASE_URL).',
      503,
    );
  }
  // Every key in the platform bucket is public: the grant binds the declared
  // type and exact byte length, so the PUT cannot store other content.
  if (!Number.isSafeInteger(size) || size! < 1 || size! > MAX_SIZE) {
    return apiError(`size is required: the file's exact byte length (1 to ${MAX_SIZE}). The upload must send exactly this Content-Length.`, 400, ctx, { code: 'media_size_required' });
  }

  const prefix = await siteMediaPrefix(ctx.orgId, ctx.siteId);
  const key = `${prefix}/${Date.now()}-${sanitize(filename)}`;
  // Every key in the platform bucket is public: an SVG is PUT to private
  // staging and only its sanitized bytes are published at `key` by finalize.
  let staging: { bucket: string; key: string } | null = null;
  if (requiresSvgSanitization({ mime_type: contentType, filename })) {
    try { staging = platformSvgStaging(prefix, sanitize(filename)); } catch (error) { return connectionFailure(error); }
  }

  const { S3Client, PutObjectCommand, getSignedUrl } = await import('../../../../../../lib/net/s3');

  const r2 = new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
  });
  const uploadTtl = await organizationUploadTtl(ctx.orgId);
  const uploadUrl = await getSignedUrl(
    r2,
    new PutObjectCommand({ Bucket: staging?.bucket ?? bucket, Key: staging?.key ?? key, ContentType: contentType, ContentLength: size }),
    { expiresIn: uploadTtl, signableHeaders: directUploadSignedHeaders() },
  );
  const cdnUrl = `${publicBase.replace(/\/$/, '')}/${key}`;

  const mediaId = await getStore().addDoc(paths.media(ctx.orgId, ctx.siteId), {
    filename,
    cdn_url: cdnUrl,
    r2_key: key,
    mime_type: staging ? SVG_MEDIA_TYPE : contentType,
    ...(staging ? { svg_staging_key: staging.key } : {}),
    size_bytes: size,
    alt_text: alt_text ?? undefined,
    uploaded_by: `api-key:${ctx.keyPrefix}`,
    created_at: new Date().toISOString(),
  });

  // Finalize URL the caller MUST POST to after the PUT succeeds. R2 doesn't
  // apply Cache-Control on direct presigned uploads, so without finalize
  // the original sits with the CDN's default ~4h TTL and ships variants
  // skip entirely. finalize is idempotent — agents can call it on
  // retries without worry.
  const finalizePath = `/api/v1/sites/${ctx.siteId}/media/${mediaId}/finalize`;

  return apiResponse(
    ctx,
    {
      upload_url: uploadUrl,
      cdn_url: cdnUrl,
      key,
      media_id: mediaId,
      /** The stored name: the type's extension is appended when it was missing. */
      filename,
      expires_in: uploadTtl,
      /** REQUIRED follow-up: POST here after the PUT completes. Sets
       *  immutable Cache-Control on the original AND generates AVIF/WebP
       *  responsive variants. Skipping this leaves the image uncached
       *  and unoptimised — Lighthouse will flag both. */
      finalize_url: finalizePath,
      next_step:
        'After uploading to upload_url, POST to finalize_url to apply cache headers + generate variants.',
    },
    200,
    { filename, contentType, size, alt_text },
  );
};
