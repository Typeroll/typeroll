import type { Media } from '@typeroll/shared';
// Browser helper shared by the media uploaders (MediaLibrary, MediaPicker,
// chat attachments). No server imports: this module is bundled for the client.
//
// Finalize is not optional: organization storage keeps an upload private
// until it is verified, and SVG is published only after it is sanitized. A
// failed finalize must therefore reach the person who uploaded the file.

export class MediaFinalizeError extends Error {
  constructor(message: string, public code: string | null, public status: number, public removed: boolean, public retryable = false) { super(message); }
}

export interface UploadInfo { finalizeUrl?: string | null; mediaId?: string | null }

/** Media id from the upload response, or from its finalize URL. */
export function uploadedMediaId(upload: UploadInfo): string | null {
  if (upload.mediaId) return upload.mediaId;
  const match = upload.finalizeUrl?.match(/\/media\/([^/]+)\/finalize$/);
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * Refusals that cannot succeed for this upload: the file itself is unusable
 * (not a usable SVG, truncated or corrupted bytes, a type that cannot be
 * published, or a name that does not match). Only these remove the record.
 */
function terminalRefusal(status: number, code: string | undefined): boolean {
  if (status === 415 || status === 422) return true;
  return status === 400 && (code === 'media_svg_invalid' || code === 'media_extension_mismatch');
}
/** Finalize is idempotent: retry temporary failures on the same upload only. */
const serverFailure = (status: number) => status >= 500 && status <= 599;
const retryable = (status: number, code: string | undefined) => serverFailure(status) || status === 429 || (status === 409 && code === 'media_revision_conflict');
const RETRY_DELAYS_MS = [500, 2000];
const VERIFICATION_TIMEOUT_MS = 60_000;

/**
 * POST the finalize URL. When the server refuses the file itself (see
 * terminalRefusal) the new record is deleted so no broken item is left in
 * the library, and the error is thrown. A concurrent change (409
 * media_revision_conflict) or a rate limit (429) is retried a few times.
 * Network, response-body and server failures retry the same finalize URL.
 * Authentication and other refusals keep the record, which media lists leave
 * out until it is finalized (lib/media/readiness.ts), and report the next action.
 */
export async function finalizeUpload(siteId: string, upload: UploadInfo, fetchImpl: typeof fetch = fetch,
  sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))): Promise<unknown> {
  if (!upload.finalizeUrl) return null;
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try { response = await fetchImpl(upload.finalizeUrl, { method: 'POST', signal: AbortSignal.timeout(VERIFICATION_TIMEOUT_MS) }); }
    catch {
      if (attempt < RETRY_DELAYS_MS.length) { await sleep(RETRY_DELAYS_MS[attempt]); continue; }
      throw new MediaFinalizeError('The upload is kept, but verification could not be confirmed. Retry verification; you do not need to upload the file again.', null, 0, false, true);
    }
    let body: { error?: string; code?: string; result?: unknown } | null = null, unreadable = false;
    try {
      body = await response.json();
      unreadable = !body || typeof body !== 'object' || Array.isArray(body);
    } catch { unreadable = true; }
    if (response.ok && !unreadable) return body?.result ?? body;
    // A definite refusal wins even when its explanatory body was interrupted.
    const code = typeof body?.code === 'string' ? body.code : undefined;
    const temporary = retryable(response.status, code) || response.ok && unreadable;
    if (temporary && attempt < RETRY_DELAYS_MS.length) { await sleep(RETRY_DELAYS_MS[attempt]); continue; }
    if (response.ok && unreadable) {
      throw new MediaFinalizeError('The upload is kept, but verification could not be confirmed. Retry verification; you do not need to upload the file again.', null, response.status, false, true);
    }
    const reason = typeof body?.error === 'string' ? body.error : `Finalizing the upload failed (HTTP ${response.status}).`;
    const mediaId = uploadedMediaId(upload);
    if (terminalRefusal(response.status, code) && mediaId) {
      const removed = await fetchImpl(`/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(mediaId)}`, { method: 'DELETE' })
        .then(result => result.ok).catch(() => false);
      throw new MediaFinalizeError(removed ? `${reason} The file was not added.` : `${reason} The file was not added to the Media library.`, code ?? null, response.status, removed);
    }
    const advice = response.status === 401 || response.status === 403
      ? 'Sign in again with access to this site, then finish the upload.'
      : temporary ? 'Your upload has been kept. Retry verification; you do not need to upload it again.'
        : 'The file was not added to the Media library. Resolve this problem, then upload it again.';
    throw new MediaFinalizeError(`${reason} ${advice}`, code ?? null, response.status, false, temporary);
  }
}

/** Read the real record after finalize, before offering editor or sharing actions. */
export async function finalizedMediaRecord(siteId: string, upload: UploadInfo, fetchImpl: typeof fetch = fetch,
  sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))): Promise<Media> {
  const id = uploadedMediaId(upload);
  if (!id) throw new Error('The upload did not return a media id. Reload the library before editing this file.');
  const url = `/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(id)}`;
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try { response = await fetchImpl(url, { signal: AbortSignal.timeout(VERIFICATION_TIMEOUT_MS) }); }
    catch {
      if (attempt < RETRY_DELAYS_MS.length) { await sleep(RETRY_DELAYS_MS[attempt]); continue; }
      throw new MediaFinalizeError('The file was uploaded, but its verified details could not be read. Retry verification.', null, 0, false, true);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const temporary = serverFailure(response.status) || response.status === 429;
      if (temporary && attempt < RETRY_DELAYS_MS.length) { await sleep(RETRY_DELAYS_MS[attempt]); continue; }
      throw new MediaFinalizeError('The file was uploaded. Reload the library to open its details.', null, response.status, false, temporary);
    }
    let media: Media | null = null;
    try { media = await response.json() as Media; } catch { /* Retry only the interrupted read below. */ }
    if (!media || typeof media !== 'object' || Array.isArray(media)) {
      if (attempt < RETRY_DELAYS_MS.length) { await sleep(RETRY_DELAYS_MS[attempt]); continue; }
      throw new MediaFinalizeError('The file was uploaded, but its verified details could not be read. Retry verification.', null, response.status, false, true);
    }
    // Never recover by selecting another identity or an unfinished original.
    if (media.id !== id || media.storage && media.storage.state !== 'ready') throw new Error('Upload verification is not complete. Reload the library after it finishes.');
    if (typeof media.cdn_url !== 'string' || !media.cdn_url) {
      if (attempt < RETRY_DELAYS_MS.length) { await sleep(RETRY_DELAYS_MS[attempt]); continue; }
      throw new MediaFinalizeError('The file was uploaded, but its verified details could not be read. Retry verification.', null, response.status, false, true);
    }
    return media;
  }
}
