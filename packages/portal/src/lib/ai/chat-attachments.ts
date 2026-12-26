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
// A picture that is too large, of another format or unreadable is left as
// its address, and the model is told that it has not seen it.

import type Anthropic from '@anthropic-ai/sdk';
import { paths, type ChatAttachment, type Media } from '@typeroll/shared';
import { getStore } from '../datastore';
import { logSkipped } from '../runtime/error-log';
import { sniffImageFormat } from '../media/image-content';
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

export async function viewedAttachments(
  orgId: string,
  siteId: string,
  attachments: readonly ChatAttachment[],
  read: AttachmentReader = defaultReader,
): Promise<ViewedAttachments> {
  const blocks: ViewedAttachments['blocks'] = [], unseen: string[] = [];
  let total = 0;
  for (const attachment of attachments) {
    const address = typeof attachment?.cdn_url === 'string' ? attachment.cdn_url : '';
    if (!address) continue;
    try {
      const media = await libraryFile(orgId, siteId, address);
      const size = media?.size_bytes ?? 0;
      if (!media || !/^image\//.test(media.mime_type ?? '') || size > MAX_VIEWED_IMAGE_BYTES || total + size > MAX_VIEWED_TOTAL_BYTES) { unseen.push(address); continue; }
      const bytes = await read(orgId, siteId, media);
      // The stored bytes decide the format, not the declared type.
      const mediaType = VIEWABLE[sniffImageFormat(bytes) ?? ''];
      if (!mediaType || bytes.byteLength > MAX_VIEWED_IMAGE_BYTES || total + bytes.byteLength > MAX_VIEWED_TOTAL_BYTES) { unseen.push(address); continue; }
      total += bytes.byteLength;
      blocks.push({ type: 'text', text: `Attached image ${address}:` }, { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64(bytes) } });
    } catch (error) {
      logSkipped('chat-attachments/viewedAttachments', error);
      unseen.push(address);
    }
  }
  return { blocks, unseen };
}
