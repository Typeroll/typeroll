// Pictures attached to a chat message, as the model sees them.
//
// The browser uploads an attachment to the Media library and sends its
// address. An address is all the model needs to place the picture on a page,
// but not to describe it, write its alt text or choose between several. So
// each attachment that is a file of THIS site's library, in a format the
// model reads, is also sent as the picture itself.
//
// The address in the request body is never fetched: it only finds the
// library record, and the bytes are read from the storage that record names.
// A picture too large for the model is shown reduced in size: the prepared
// smaller version of the library when there is one, otherwise the small copy
// the browser made of the file it uploaded. A picture of another format or
// unreadable is left as its address, and the model is told that it has not
// seen it.

import type Anthropic from '@anthropic-ai/sdk';
import { paths, type ChatAttachment, type Media } from '@typeroll/shared';
import { getStore } from '../datastore';
import { logSkipped } from '../runtime/error-log';
import { sniffImageFormat } from '../media/image-content';
import { preparedImageSource } from '../media/prepared-image-source';
import { privateMediaReferences } from '../media/readiness';

type ImageMediaType = Anthropic.ImageBlockParam.Source['media_type'];
type StoredMedia = Media & { id: string };

const VIEWABLE: Readonly<Record<string, ImageMediaType>> = { jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
/** The model takes pictures up to 5 MB; base64 adds a third. */
export const MAX_VIEWED_IMAGE_BYTES = 3_500_000;
/** All pictures of one message, so a request stays well inside the Worker's memory. */
export const MAX_VIEWED_TOTAL_BYTES = 10_000_000;

export interface ViewedAttachments {
  /** A label and the picture, for each attachment the model sees. */
  blocks: Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam>;
  /** Addresses of the attachments it does not see. */
  unseen: string[];
}

export type AttachmentReader = (orgId: string, siteId: string, media: StoredMedia) => Promise<Uint8Array>;
/** Reads a prepared smaller version (`w1280.webp`) of a library picture. */
export type VariantReader = (orgId: string, siteId: string, media: StoredMedia, variant: string) => Promise<Uint8Array>;

/** The width asked of a reduced picture: enough to read signs and faces, a fraction of a full photo. */
const REDUCED_WIDTH = 1200;
/** A small copy made by the browser, as base64 of a JPEG. */
export const MAX_PREVIEW_CHARS = 400_000;

const defaultVariantReader: VariantReader = async (orgId, siteId, media, variant) => {
  const { privateMediaReadUrl } = await import('../publishing/media-storage');
  const response = await fetch(await privateMediaReadUrl(orgId, siteId, media.id, 60, { variant }), { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`The prepared picture could not be read (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
};

export interface ViewedPicture { data: string; mediaType: ImageMediaType; bytes: number; reduced: boolean }

/**
 * A library picture as the model can be shown it: the file itself when it is
 * small enough, else its prepared smaller version. Null when neither can be shown.
 */
export async function viewablePicture(
  orgId: string, siteId: string, media: StoredMedia, room: number,
  read: AttachmentReader = defaultReader, readVariant: VariantReader = defaultVariantReader,
): Promise<ViewedPicture | null> {
  if (!/^image\//.test(media.mime_type ?? '')) return null;
  const limit = Math.min(MAX_VIEWED_IMAGE_BYTES, room);
  if ((media.size_bytes ?? 0) <= limit) {
    const bytes = await read(orgId, siteId, media);
    // The stored bytes decide the format, not the declared type.
    const mediaType = VIEWABLE[sniffImageFormat(bytes) ?? ''];
    if (mediaType && bytes.byteLength <= limit) return { data: base64(bytes), mediaType, bytes: bytes.byteLength, reduced: false };
  }
  const prepared = preparedImageSource(media, REDUCED_WIDTH);
  const variant = prepared && prepared !== media.cdn_url ? new URL(prepared, 'https://typeroll.invalid').searchParams.get('variant') : null;
  if (!variant) return null;
  const bytes = await readVariant(orgId, siteId, media, variant);
  const mediaType = VIEWABLE[sniffImageFormat(bytes) ?? ''];
  return mediaType && bytes.byteLength <= limit ? { data: base64(bytes), mediaType, bytes: bytes.byteLength, reduced: true } : null;
}

const defaultReader: AttachmentReader = async (orgId, siteId, media) => {
  const { defaultPackageMediaIO } = await import('../packages/package-media');
  return defaultPackageMediaIO.read(orgId, siteId, media);
};

/** The library file at an address of this site: its private one, or a public one of platform storage. */
async function libraryFile(orgId: string, siteId: string, address: string): Promise<StoredMedia | null> {
  const [reference] = privateMediaReferences(address);
  if (reference) return reference.siteId === siteId ? getStore().getDoc<StoredMedia>(`${paths.media(orgId, siteId)}/${reference.mediaId}`) : null;
  return (await getStore().listDocs<StoredMedia>(paths.media(orgId, siteId), { filters: [{ field: 'cdn_url', op: '==', value: address }] }))[0] ?? null;
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** The browser's small copy, when it is what it must be: a JPEG of bounded size. */
function previewPicture(encoded: string | undefined): ViewedPicture | null {
  if (!encoded || encoded.length > MAX_PREVIEW_CHARS || !/^[A-Za-z0-9+/]+=*$/.test(encoded)) return null;
  try {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    return sniffImageFormat(bytes) === 'jpeg' ? { data: encoded, mediaType: 'image/jpeg', bytes: bytes.byteLength, reduced: true } : null;
  } catch { return null; }
}

/** Pictures of the library the assistant asked to look at, by media id. */
export async function viewedMedia(orgId: string, siteId: string, ids: readonly string[], room: number, read: AttachmentReader = defaultReader, readVariant: VariantReader = defaultVariantReader): Promise<Array<{ id: string; filename?: string; alt_text?: string; picture: ViewedPicture | null; missing?: boolean }>> {
  const seen = [];
  let left = room;
  for (const id of ids) {
    const media = /^[A-Za-z0-9_-]{1,200}$/.test(id) ? await getStore().getDoc<StoredMedia>(`${paths.media(orgId, siteId)}/${id}`) : null;
    if (!media) { seen.push({ id, picture: null, missing: true }); continue; }
    const picture = await viewablePicture(orgId, siteId, { ...media, id }, left, read, readVariant).catch(error => { logSkipped('chat-attachments/viewedMedia', error); return null; });
    left -= picture?.bytes ?? 0;
    seen.push({ id, ...(media.filename ? { filename: media.filename } : {}), ...(media.alt_text ? { alt_text: media.alt_text } : {}), picture });
  }
  return seen;
}

export async function viewedAttachments(
  orgId: string,
  siteId: string,
  attachments: readonly ChatAttachment[],
  read: AttachmentReader = defaultReader,
  /** Small copies the browser made of pictures it uploaded, by address: base64 of a JPEG. */
  previews: Readonly<Record<string, string>> = {},
  readVariant: VariantReader = defaultVariantReader,
): Promise<ViewedAttachments> {
  const blocks: ViewedAttachments['blocks'] = [], unseen: string[] = [];
  let total = 0;
  for (const attachment of attachments) {
    const address = typeof attachment?.cdn_url === 'string' ? attachment.cdn_url : '';
    if (!address) continue;
    try {
      const media = await libraryFile(orgId, siteId, address);
      if (!media || !/^image\//.test(media.mime_type ?? '')) { unseen.push(address); continue; }
      let picture = await viewablePicture(orgId, siteId, media, MAX_VIEWED_TOTAL_BYTES - total, read, readVariant).catch(error => { logSkipped('chat-attachments/viewablePicture', error); return null; });
      // Not prepared yet, as for a file uploaded a moment ago: the browser's own small copy of it.
      const preview = picture ? undefined : previewPicture(previews[address]);
      if (preview && total + preview.bytes <= MAX_VIEWED_TOTAL_BYTES) picture = preview;
      if (!picture) { unseen.push(address); continue; }
      total += picture.bytes;
      blocks.push({ type: 'text', text: picture.reduced ? `Attached image ${address}, shown to you reduced in size (the file in the library is the full one):` : `Attached image ${address}:` },
        { type: 'image', source: { type: 'base64', media_type: picture.mediaType, data: picture.data } });
    } catch (error) {
      logSkipped('chat-attachments/viewedAttachments', error);
      unseen.push(address);
    }
  }
  return { blocks, unseen };
}
