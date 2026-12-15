import { canonicalMediaType, OFFICE_DOCUMENT_TYPES, UPLOAD_MAX_BYTES, unsupportedUploadReason, type Media } from '@typeroll/shared';
import { finalizedMediaRecord, finalizeUpload, type UploadInfo } from './client-upload';
import { fileImageContentProblem } from './image-content';

/** The media library's per-file limit (the upload route refuses larger files). */
export const LIBRARY_MAX_BYTES = UPLOAD_MAX_BYTES;

/**
 * What a file input offers for each kind the library takes. Audio and
 * documents list the extensions too: some systems give an .m4a, .mp3 or
 * .docx no type, or another one.
 */
export const LIBRARY_ACCEPT = {
  image: 'image/*',
  video: 'video/mp4,video/webm',
  pdf: 'application/pdf',
  document: ['.docx', '.doc', '.xlsx', '.pptx', ...Object.keys(OFFICE_DOCUMENT_TYPES)].join(','),
  audio: 'audio/mpeg,audio/mp4,audio/x-m4a,audio/ogg,.mp3,.m4a,.ogg,.oga',
} as const;
/** Every kind the library takes. */
export const LIBRARY_ACCEPT_ALL = Object.values(LIBRARY_ACCEPT).join(',');

// The type from the extension when the browser gives none (aliases: canonicalMediaType).
const TYPE_BY_EXTENSION: Record<string, string> = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf',
  ...Object.fromEntries(Object.entries(OFFICE_DOCUMENT_TYPES).map(([type, extension]) => [extension, type])),
};
// Generic types some systems give an Office document (a .docx is a ZIP file): its extension says more.
const GENERIC_TYPES = new Set(['application/octet-stream', 'application/zip', 'application/x-zip-compressed']);

/** The type a file is uploaded as: its own, a known alias of it, or (when it has none or a generic one) the one its extension names. */
export function uploadContentType(file: Pick<File, 'name' | 'type'>): string {
  const own = (file.type || '').toLowerCase();
  const extension = /\.([a-z0-9]{1,5})$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
  const officeByName = Object.values(OFFICE_DOCUMENT_TYPES).includes(extension);
  if (own && own !== 'application/octet-stream' && !(officeByName && GENERIC_TYPES.has(own))) return canonicalMediaType(own);
  return TYPE_BY_EXTENSION[extension] ?? (own || 'application/octet-stream');
}

/** Why a file cannot go into the library, in words for the person choosing it; null when it can. */
export function uploadProblem(file: Pick<File, 'name' | 'type' | 'size'>): string | null {
  const type = uploadContentType(file);
  // A MOV is refused by its name too: iPhones record it, and not every browser plays it.
  if (/\.(mov|qt)$/i.test(file.name)) return unsupportedUploadReason('video/quicktime', file.name);
  // Also refuses an Office file with macros (.docm) by its name.
  const refused = unsupportedUploadReason(type, file.name);
  if (refused) return refused;
  if (file.size > LIBRARY_MAX_BYTES)
    return `This file is ${(file.size / 1024 / 1024).toFixed(0)} MB; the library takes files up to 25 MB.${type.startsWith('video/') ? ' Shorten the video or export it at a lower resolution, then upload it.' : type.startsWith('audio/') ? ' Export the sound at a lower bit rate, then upload it.' : ''}`;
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
  // Refuse a file the library cannot take before sending it, with what to do instead.
  const problem = uploadProblem(file);
  if (problem) throw new Error(problem);
  const contentType = uploadContentType(file);
  // A picture whose bytes are not image data (a renamed text file) is refused here too, without sending it.
  const notAnImage = await fileImageContentProblem(file, contentType);
  if (notAnImage) throw new Error(notAnImage.message);
  const presign = await fetch(`/api/sites/${siteId}/media/upload-url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: options.filename ?? file.name, contentType, size: file.size }),
  });
  const presignData = await presign.json();
  if (!presign.ok) throw new Error(presignData.error ?? 'Could not get upload URL');
  // XHR, not fetch, for upload progress: a phone on a slow connection needs to see it move.
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', presignData.uploadUrl);
    // The type the upload was granted for (uploadContentType), or storage refuses the PUT.
    xhr.setRequestHeader('Content-Type', contentType);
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
