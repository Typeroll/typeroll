// A file named .jpg whose bytes are not a picture is refused when its upload
// is finalized (and before it is sent from the portal), and HEIC pictures are
// accepted with a warning: most browsers cannot show them.
vi.mock('../../lib/media/remote-transfer', () => ({ remoteTransfersEnabled: vi.fn(async () => false), verifyWithTransferService: vi.fn() }));
vi.mock('../../lib/publishing/media-migration-queue', () => ({ enqueueMediaMigration: vi.fn(async () => {}) }));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { S3Client, GetObjectCommand, CopyObjectCommand } from '../../lib/net/s3';
import { paths, type Media } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { jpeg, png, PNG_SIGNATURE, pngChunk } from '../helpers/pictures';
import { getStore } from '../../lib/datastore';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';
import { createMediaUpload, finalizeStoredMedia } from '../../lib/publishing/media-storage';
import { remoteTransfersEnabled, verifyWithTransferService } from '../../lib/media/remote-transfer';
import {
  fileImageContentProblem, heicWarning, imageContentProblem, isHeicMedia, publicationHeicWarnings, sniffImageFormat, HEIC_WARNING,
} from '../../lib/media/image-content';
import { sendToLibrary } from '../../lib/media/library-upload';

const bytes = (...values: number[]) => new Uint8Array(values);
const join = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap(part => Array.from(part)));
const text = (value: string) => new TextEncoder().encode(value);
const sha = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
/** The 13-byte "broken.jpg" of the UX audit: a text file with a picture's name. */
const BROKEN_JPG = text('not an image\n');
/** The first 40 bytes of an iPhone HEIC photo (IMG_2043.HEIC). */
const IPHONE_HEIC = Uint8Array.from(Buffer.from('00000024667479706865696300000000' + '6d6966314d6950726d6961664d694842' + '686569630000' + '0c236d657461', 'hex'));
const PNG = png(), JPEG = jpeg() as Uint8Array<ArrayBuffer>;
const AVIF = Uint8Array.from(Buffer.from('0000001c6674797061766966000000006176696' + '66d6966316d696166', 'hex'));
const MP4 = Uint8Array.from(Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex'));

describe('sniffImageFormat', () => {
  it('names the picture formats from their first bytes', () => {
    expect(sniffImageFormat(JPEG)).toBe('jpeg');
    expect(sniffImageFormat(PNG)).toBe('png');
    expect(sniffImageFormat(text('GIF89a\x01\x00'))).toBe('gif');
    expect(sniffImageFormat(text('RIFF\0\0\0\0WEBPVP8 '))).toBe('webp');
    expect(sniffImageFormat(AVIF)).toBe('avif');
    expect(sniffImageFormat(IPHONE_HEIC)).toBe('heic');
    expect(sniffImageFormat(text('II*\0\x08\0\0\0'))).toBe('tiff');
    expect(sniffImageFormat(text('MM\0*\0\0\0\x08'))).toBe('tiff');
    expect(sniffImageFormat(bytes(0, 0, 1, 0, 1, 0, 16, 16))).toBe('ico');
    expect(sniffImageFormat(text('BM\x36\0\0\0\0\0\0\0\x36\0\0\0'))).toBe('bmp');
    expect(sniffImageFormat(bytes(0xff, 0x0a, 0xfa))).toBe('jxl');
  });

  it('knows no picture in text, a PDF, a video or nothing at all', () => {
    expect(sniffImageFormat(BROKEN_JPG)).toBeNull();
    expect(sniffImageFormat(text('%PDF-1.7'))).toBeNull();
    expect(sniffImageFormat(text('<!doctype html><html>'))).toBeNull();
    expect(sniffImageFormat(MP4)).toBeNull();
    expect(sniffImageFormat(new Uint8Array())).toBeNull();
  });
});

describe('imageContentProblem', () => {
  it('refuses a picture whose bytes are not image data, and says what to do', () => {
    const problem = imageContentProblem('image/jpeg', 'broken.jpg', BROKEN_JPG);
    expect(problem?.code).toBe('media_not_an_image');
    expect(problem?.message).toContain('broken.jpg is not a picture');
    expect(problem?.message).toContain('export it as JPEG or PNG');
    expect(imageContentProblem('image/png; charset=binary', 'x.png', MP4)?.code).toBe('media_not_an_image');
  });

  it('accepts a picture in another format than its name, and files that are not checked', () => {
    expect(imageContentProblem('image/jpeg', 'photo.jpg', PNG)).toBeNull();
    expect(imageContentProblem('image/png', 'logo.png', PNG)).toBeNull();
    expect(imageContentProblem('image/heic', 'IMG_2043.HEIC', IPHONE_HEIC)).toBeNull();
    // SVG is sanitized instead; other files are not pictures.
    expect(imageContentProblem('image/svg+xml', 'logo.svg', text('<svg/>'))).toBeNull();
    expect(imageContentProblem('application/pdf', 'menu.pdf', text('%PDF'))).toBeNull();
    expect(imageContentProblem('video/mp4', 'film.mp4', MP4)).toBeNull();
  });

  it('refuses a HEIC photo renamed to .jpg, which would skip the HEIC warning', () => {
    const problem = imageContentProblem('image/jpeg', 'IMG_2043.jpg', IPHONE_HEIC);
    expect(problem).toMatchObject({ code: 'media_heic_renamed' });
    expect(problem?.message).toContain(HEIC_WARNING);
  });

  it('checks a chosen file before it is sent', async () => {
    expect((await fileImageContentProblem(new File([BROKEN_JPG], 'broken.jpg', { type: 'image/jpeg' }), 'image/jpeg'))?.code).toBe('media_not_an_image');
    expect(await fileImageContentProblem(new File([JPEG], 'photo.jpg', { type: 'image/jpeg' }), 'image/jpeg')).toBeNull();
    expect(await fileImageContentProblem(new File([text('%PDF')], 'menu.pdf', { type: 'application/pdf' }), 'application/pdf')).toBeNull();
  });
});

describe('HEIC warnings', () => {
  it('recognises HEIC and HEIF by type or name', () => {
    expect(isHeicMedia({ mime_type: 'image/heic' })).toBe(true);
    expect(isHeicMedia({ mime_type: 'image/heif' })).toBe(true);
    expect(isHeicMedia({ name: 'IMG_2043.HEIC', type: '' })).toBe(true);
    expect(isHeicMedia({ mime_type: 'image/jpeg', filename: 'photo.jpg' })).toBe(false);
    expect(heicWarning({ mime_type: 'image/heic', filename: 'IMG_2043.heic' })).toMatch(/^HEIC pictures don’t show in most browsers.*Export the picture as JPEG/);
    expect(heicWarning({ mime_type: 'image/png', filename: 'logo.png' })).toBeNull();
  });

  it('lists published HEIC pictures in one publication warning', () => {
    expect(publicationHeicWarnings([{ id: 'a', mime_type: 'image/jpeg', filename: 'a.jpg' }])).toEqual([]);
    const [warning] = publicationHeicWarnings([{ id: 'a', mime_type: 'image/heic', filename: 'IMG_2043.heic' }, { id: 'b', mime_type: 'image/jpeg', filename: 'b.jpg' }]);
    expect(warning).toContain('1 HEIC picture is published (IMG_2043.heic)');
    expect(warning).toContain('Chrome, Firefox or an Android phone');
  });
});

describe('finalizing an upload', () => {
  const account = 'a'.repeat(32);
  const objects = new Map<string, { body: Uint8Array; etag: string }>();
  const reads: GetObjectCommand[] = [];
  beforeEach(async () => {
    makeTmpFixtures(); await resetDatastore(); objects.clear(); reads.length = 0;
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
    vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.com');
    await getStore().setDoc(paths.site('org', 'site'), { media_id: 'abcdefghij', publishing_mode: 'customer_git' });
    await getStore().setDoc(connectionPath('org', 'cloudflare'), {
      revision: 'connected-revision', status: 'connected', media_ready: true,
      cloudflare: { account_id: account, bucket: 'customer-private', public_bucket: 'customer-public' },
      encrypted_credentials: sealCredentials('org', 'cloudflare', { access_key_id: 'synthetic-customer-key', secret_access_key: 'synthetic-customer-secret' }),
    });
    vi.spyOn(S3Client.prototype, 'send').mockImplementation(async (command: any) => {
      const object = objects.get(command.input.Key);
      if (command instanceof GetObjectCommand) {
        reads.push(command);
        if (!object) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
        const range = /^bytes=(\d+)-(\d+)$/.exec(command.input.Range ?? '');
        const body = range ? object.body.subarray(Number(range[1]), Number(range[2]) + 1) : object.body;
        return { Body: { transformToByteArray: async () => body }, ContentLength: body.length, ETag: object.etag } as never;
      }
      if (command instanceof CopyObjectCommand) objects.set(command.input.Key, objects.get(command.input.CopySource.split('/').slice(1).join('/'))!);
      return {} as never;
    });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.mocked(remoteTransfersEnabled).mockResolvedValue(false); });

  async function uploaded(filename: string, contentType: string, body: Uint8Array) {
    const upload = await createMediaUpload('org', 'site', { filename, contentType, size: body.length, actor: 'test' });
    objects.set(upload.key, { body, etag: '"put"' });
    return upload;
  }

  it('refuses a text file named broken.jpg with 422 and keeps it out of the library', async () => {
    const upload = await uploaded('broken.jpg', 'image/jpeg', BROKEN_JPG);
    await expect(finalizeStoredMedia('org', 'site', upload.mediaId)).rejects.toMatchObject({ status: 422, code: 'media_not_an_image' });
    const record = await getStore().getDoc<Media>(`${paths.media('org', 'site')}/${upload.mediaId}`);
    expect(record?.storage?.state).toBe('uploading');
    expect(vi.mocked(S3Client.prototype.send).mock.calls.some(([command]) => command instanceof CopyObjectCommand)).toBe(false);
  });

  it('refuses a damaged picture with 422, what is wrong and what to do', async () => {
    const wrong = PNG.slice(); wrong[43]! ^= 1;
    for (const [name, body, reason] of [['wrong.png', wrong, 'does not match the file’s own checksum'], ['cut.png', PNG.subarray(0, 48), 'part of it is missing'], ['cut.jpg', JPEG.subarray(0, -2), 'part of it is missing']] as const) {
      const upload = await uploaded(name, name.endsWith('.jpg') ? 'image/jpeg' : 'image/png', body);
      const error = await finalizeStoredMedia('org', 'site', upload.mediaId).catch(problem => problem);
      expect(error).toMatchObject({ status: 422, code: 'media_damaged' });
      expect(error.message).toContain(`${name} is damaged`);
      expect(error.message).toContain(reason);
      expect(error.message).toContain('export it as PNG or JPEG and upload that file');
      expect((await getStore().getDoc<Media>(`${paths.media('org', 'site')}/${upload.mediaId}`))?.storage?.state).toBe('uploading');
    }
  });

  it('freezes real pictures, HEIC included', async () => {
    const png = await uploaded('logo.png', 'image/png', PNG);
    await expect(finalizeStoredMedia('org', 'site', png.mediaId)).resolves.toMatchObject({ sha256: sha(PNG), picture_check: { checked: 'whole_file' } });
    const heic = await uploaded('IMG_2043.heic', 'image/heic', IPHONE_HEIC);
    await expect(finalizeStoredMedia('org', 'site', heic.mediaId)).resolves.toMatchObject({ sha256: sha(IPHONE_HEIC), picture_check: { checked: 'format', not_checked: expect.stringContaining('HEIC') } });
  });

  it('reads only what it needs, pinned to the verified version, when the transfer service hashed the file', async () => {
    vi.mocked(remoteTransfersEnabled).mockResolvedValue(true);
    const upload = await uploaded('broken.jpg', 'image/jpeg', BROKEN_JPG);
    vi.mocked(verifyWithTransferService).mockResolvedValue({ protocol: 1, id: 'synthetic', sha256: sha(BROKEN_JPG), size: BROKEN_JPG.length, etag: '"put"' } as never);
    await expect(finalizeStoredMedia('org', 'site', upload.mediaId)).rejects.toMatchObject({ status: 422, code: 'media_not_an_image' });
    expect(reads.map(read => [read.input.Range, read.input.IfMatch])).toEqual([['bytes=0-12', '"put"']]);
    // A large picture: its first and last bytes, and what was not looked at is said.
    const noise = new Uint8Array(400_000).map((_, index) => (index * 7919) % 251), whole = join(PNG_SIGNATURE, PNG.subarray(8, 33), pngChunk('IDAT', noise), pngChunk('IEND'));
    const finish = async (name: string, body: Uint8Array) => {
      reads.length = 0;
      const upload = await uploaded(name, 'image/png', body);
      vi.mocked(verifyWithTransferService).mockResolvedValue({ protocol: 1, id: 'synthetic', sha256: sha(body), size: body.length, etag: '"put"' } as never);
      return finalizeStoredMedia('org', 'site', upload.mediaId) as Promise<{ picture_check?: unknown }>;
    };
    expect((await finish('large.png', whole)).picture_check).toMatchObject({ checked: 'first_and_last_bytes', not_checked: expect.stringContaining('between the first and last bytes') });
    expect(reads.map(read => read.input.Range)).toEqual(['bytes=0-63', `bytes=${whole.length - 65536}-${whole.length - 1}`]);
    // Without an end in sight, only the whole file can tell a cut file from data added after the picture.
    await expect(finish('cut.png', whole.subarray(0, 390_000))).rejects.toMatchObject({ status: 422, code: 'media_damaged' });
    expect(reads.map(read => read.input.Range)).toEqual(['bytes=0-63', 'bytes=324464-389999', 'bytes=0-389999']);
    expect((await finish('extra.png', join(whole, new Uint8Array(100_000)))).picture_check).toEqual({ checked: 'whole_file' });
    // A PDF is not read again at all.
    reads.length = 0;
    const pdf = await uploaded('menu.pdf', 'application/pdf', text('%PDF-1.7'));
    vi.mocked(verifyWithTransferService).mockResolvedValue({ protocol: 1, id: 'synthetic', sha256: sha(text('%PDF-1.7')), size: 8, etag: '"put"' } as never);
    await expect(finalizeStoredMedia('org', 'site', pdf.mediaId)).resolves.toMatchObject({ size_bytes: 8 });
    expect(reads).toEqual([]);
  });
});

describe('sending from the portal', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it('refuses a picture that is not image data before asking for an upload address', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    await expect(sendToLibrary('site', new File([BROKEN_JPG], 'broken.jpg', { type: 'image/jpeg' }))).rejects.toThrow('broken.jpg is not a picture');
    expect(fetcher).not.toHaveBeenCalled();
  });
});
