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
import { mintMediaUpload, UploadRequestError } from '../../../../../../lib/media/direct-upload';
import { connectionFailure } from '../../../../../../lib/publishing/http';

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

  let minted;
  try {
    minted = await mintMediaUpload({ orgId: ctx.orgId, siteId: ctx.siteId, site: ctx.site, filename: String(requested), contentType, size, altText: alt_text, actor: `api-key:${ctx.keyPrefix}` });
  } catch (error) {
    // Refusals of the request itself keep the API's error shape; storage failures are connection failures.
    if (error instanceof UploadRequestError) {
      return apiError(error.message, error.status, error.status === 400 ? ctx : undefined, error.code ? { code: error.code } : undefined);
    }
    return connectionFailure(error);
  }
  const finalizePath = `/api/v1/sites/${ctx.siteId}/media/${minted.mediaId}/finalize`;
  if (minted.storage) {
    return apiResponse(ctx, { upload_url: minted.uploadUrl, cdn_url: minted.cdnUrl, key: minted.key, media_id: minted.mediaId, filename: minted.filename,
      storage: minted.storage, expires_in: minted.expiresIn, finalize_url: finalizePath,
      next_step: 'Upload the binary file directly to upload_url, then POST to finalize_url to verify it. Responsive variants are generated during the customer build.' });
  }

  // Finalize URL the caller MUST POST to after the PUT succeeds. R2 doesn't
  // apply Cache-Control on direct presigned uploads, so without finalize
  // the original sits with the CDN's default ~4h TTL and ships variants
  // skip entirely. finalize is idempotent — agents can call it on
  // retries without worry.
  return apiResponse(
    ctx,
    {
      upload_url: minted.uploadUrl,
      cdn_url: minted.cdnUrl,
      key: minted.key,
      media_id: minted.mediaId,
      /** The stored name: the type's extension is appended when it was missing. */
      filename: minted.filename,
      expires_in: minted.expiresIn,
      /** REQUIRED follow-up: POST here after the PUT completes. Sets
       *  immutable Cache-Control on the original AND generates AVIF/WebP
       *  responsive variants. Skipping this leaves the image uncached
       *  and unoptimised — Lighthouse will flag both. */
      finalize_url: finalizePath,
      next_step:
        'After uploading to upload_url, POST to finalize_url to apply cache headers + generate variants.',
    },
    200,
    { filename: minted.filename, contentType, size, alt_text },
  );
};
