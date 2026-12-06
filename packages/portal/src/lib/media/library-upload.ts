import type { Media } from '@typeroll/shared';
import { finalizedMediaRecord, finalizeUpload, type UploadInfo } from './client-upload';

/** The media library's per-file limit (the upload route refuses larger files). */
export const LIBRARY_MAX_BYTES = 25 * 1024 * 1024;
/** What the upload route takes: pictures, PDFs and MP4 or WebM videos. */
const UPLOADABLE = /^(image\/[a-z0-9.+-]+|application\/pdf|video\/mp4|video\/webm)$/i;

/** Why a file cannot go into the library, in words for the person choosing it; null when it can. */
export function uploadProblem(file: Pick<File, 'name' | 'type' | 'size'>): string | null {
  const type = (file.type || '').toLowerCase();
  const name = file.name.toLowerCase();
  if (type === 'video/quicktime' || name.endsWith('.mov'))
    return 'This video is a MOV file, the format iPhones record, and not every browser can play it. Save or export it as MP4, then upload that.';
  if (type.startsWith('video/') && !/^video\/(mp4|webm)$/.test(type)) return 'Upload videos as MP4 or WebM.';
  if (type && !UPLOADABLE.test(type)) return 'The library takes pictures, PDFs and MP4 or WebM videos.';
  if (file.size > LIBRARY_MAX_BYTES)
    return `This file is ${(file.size / 1024 / 1024).toFixed(0)} MB; the library takes files up to 25 MB.${type.startsWith('video/') ? ' Shorten the video or export it at a lower resolution, then upload it.' : ''}`;
  return null;
}

/** The name a file is stored under: the chosen name with the file's own extension. */
export function libraryFilename(chosen: string, file: Pick<File, 'name'>): string {
  const extension = /\.[a-z0-9]{1,5}$/i.exec(file.name)?.[0] ?? '';
  const base = chosen.trim().replace(/[\\/]+/g, '-').replace(/\.[a-z0-9]{1,5}$/i, '') || file.name.replace(/\.[a-z0-9]{1,5}$/i, '') || 'file';
  return `${base}${extension.toLowerCase()}`;
}

/**
 * Sends a file to the library's storage, with upload progress (0–100), and
 * returns what verification needs. The file is not in the library until it
 * is verified (`verifyLibraryUpload`).
 */
export async function sendToLibrary(siteId: string, file: File, options: { filename?: string; onProgress?: (percent: number) => void; signal?: AbortSignal } = {}): Promise<UploadInfo> {
  const presign = await fetch(`/api/sites/${siteId}/media/upload-url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: options.filename ?? file.name, contentType: file.type || 'application/octet-stream', size: file.size }),
  });
  const presignData = await presign.json();
  if (!presign.ok) throw new Error(presignData.error ?? 'Could not get upload URL');
  // XHR, not fetch, for upload progress: a phone on a slow connection needs to see it move.
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', presignData.uploadUrl);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) options.onProgress?.((event.loaded / event.total) * 100); };
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed: ${xhr.status} ${xhr.statusText}`));
    xhr.onerror = () => reject(new Error('The upload was interrupted. Check the connection and try again.'));
    xhr.onabort = () => reject(new DOMException('The upload was stopped.', 'AbortError'));
    if (options.signal?.aborted) return reject(new DOMException('The upload was stopped.', 'AbortError'));
    options.signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(file);
  });
  return { finalizeUrl: presignData.finalizeUrl, mediaId: presignData.mediaId };
}

/**
 * Verifies an upload (organization storage keeps it private until then,
 * sanitizes SVG, applies cache headers or queues variants) and returns the
 * real, finalized record. A refused file is deleted again and its reason
 * thrown; a temporary failure throws a retryable `MediaFinalizeError`.
 */
export async function verifyLibraryUpload(siteId: string, upload: UploadInfo): Promise<Media> {
  await finalizeUpload(siteId, upload);
  return finalizedMediaRecord(siteId, upload);
}

/** Saves descriptive fields of a library file. */
export async function describeLibraryFile(siteId: string, mediaId: string, fields: Partial<Pick<Media, 'alt_text' | 'title' | 'caption'>>): Promise<void> {
  const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(mediaId)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields),
  });
  if (!response.ok) throw new Error('The file was uploaded, but its alt text could not be saved. Add it in the media library.');
}
