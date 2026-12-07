// A HEIC picture chosen for upload becomes a JPEG where the browser can decode
// it (Safari); elsewhere the chosen file is uploaded unchanged, with the HEIC
// warning. The browser parts are stubbed: decoding real HEIC needs Safari.
import { describe, expect, it, vi } from 'vitest';
import {
  canvasSize, HEIC_CONVERTED_NOTE, HEIC_JPEG_QUALITY, jpegFilename, MAX_CANVAS_PIXELS, prepareImageUpload, type DecodedPicture, type HeicConversionDeps,
} from '../../lib/media/heic-conversion';

/** The first 40 bytes of an iPhone HEIC photo (IMG_2043.HEIC). */
const IPHONE_HEIC = Uint8Array.from(Buffer.from('00000024667479706865696300000000' + '6d6966314d6950726d6961664d694842' + '686569630000' + '0c236d657461', 'hex'));
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);

const picture = (width = 4032, height = 3024) => ({ width, height, draw: vi.fn(), close: vi.fn() }) satisfies DecodedPicture;
function deps(header: Uint8Array, decoded: DecodedPicture | null | Error, encoded: Blob | null | Error = new Blob([JPEG], { type: 'image/jpeg' })) {
  return {
    readHeader: vi.fn(async () => header),
    decode: vi.fn(async () => { if (decoded instanceof Error) throw decoded; return decoded; }),
    encode: vi.fn(async (_picture: DecodedPicture, _width: number, _height: number, _quality: number) => { if (encoded instanceof Error) throw encoded; return encoded; }),
  } satisfies HeicConversionDeps;
}
const heicFile = (name = 'IMG_2043.HEIC', type = 'image/heic') => new File([IPHONE_HEIC], name, { type, lastModified: 1_700_000_000_000 });

describe('prepareImageUpload', () => {
  it('converts a HEIC picture the browser can decode to a JPEG under the same base name', async () => {
    const decoded = picture();
    const stub = deps(IPHONE_HEIC, decoded);
    const result = await prepareImageUpload(heicFile(), stub);
    expect(result).toMatchObject({ converted: true, note: HEIC_CONVERTED_NOTE });
    expect(result.file.name).toBe('IMG_2043.jpg');
    expect(result.file.type).toBe('image/jpeg');
    expect(result.file.lastModified).toBe(1_700_000_000_000);
    expect(new Uint8Array(await result.file.arrayBuffer())).toEqual(JPEG);
    // Full size for a 12 MP photo, at quality 0.9; the decoded picture is released.
    expect(stub.encode).toHaveBeenCalledWith(decoded, 4032, 3024, HEIC_JPEG_QUALITY);
    expect(HEIC_JPEG_QUALITY).toBe(0.9);
    expect(decoded.close).toHaveBeenCalledOnce();
  });

  it('decides by the bytes: a HEIC renamed .jpg is converted, a JPEG named .heic is not', async () => {
    expect((await prepareImageUpload(heicFile('beach.jpg', 'image/jpeg'), deps(IPHONE_HEIC, picture()))).file.name).toBe('beach.jpg');
    const jpegNamedHeic = new File([JPEG], 'photo.heic', { type: 'image/heic' });
    const stub = deps(JPEG, picture());
    expect(await prepareImageUpload(jpegNamedHeic, stub)).toEqual({ file: jpegNamedHeic, converted: false });
    expect(stub.decode).not.toHaveBeenCalled();
  });

  it('leaves any other file alone without decoding it', async () => {
    const png = new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'logo.png', { type: 'image/png' });
    const stub = deps(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), picture());
    expect(await prepareImageUpload(png, stub)).toEqual({ file: png, converted: false });
    expect(stub.decode).not.toHaveBeenCalled();
  });

  it('keeps the HEIC file when this browser cannot decode it (Chrome, Firefox) or the canvas refuses', async () => {
    const file = heicFile();
    for (const stub of [deps(IPHONE_HEIC, null), deps(IPHONE_HEIC, new Error('InvalidStateError')), deps(IPHONE_HEIC, picture(0, 0)),
      deps(IPHONE_HEIC, picture(), null), deps(IPHONE_HEIC, picture(), new Blob([])), deps(IPHONE_HEIC, picture(), new Error('SecurityError'))]) {
      expect(await prepareImageUpload(file, stub)).toEqual({ file, converted: false });
    }
    const unreadable = { ...deps(IPHONE_HEIC, picture()), readHeader: vi.fn(async () => { throw new Error('NotReadableError'); }) };
    expect(await prepareImageUpload(file, unreadable)).toEqual({ file, converted: false });
  });

  it('scales a picture larger than Safari\'s canvas limit down to fit, keeping its shape', async () => {
    const stub = deps(IPHONE_HEIC, picture(8064, 6048));
    await prepareImageUpload(heicFile(), stub);
    const [, width, height] = stub.encode.mock.calls[0]!;
    expect(width * height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(Math.abs(width / height - 8064 / 6048)).toBeLessThan(0.001);
    expect(canvasSize(3024, 4032)).toEqual({ width: 3024, height: 4032 });
  });
});

it('names the JPEG after the chosen file', () => {
  expect(jpegFilename('IMG_2043.HEIC')).toBe('IMG_2043.jpg');
  expect(jpegFilename('Summer party.heif')).toBe('Summer party.jpg');
  expect(jpegFilename('.heic')).toBe('image.jpg');
});

describe('prepareImageUpload concurrency', () => {
  it('converts HEIC photos one at a time', async () => {
    const { prepareImageUpload } = await import('../../lib/media/heic-conversion');
    let running = 0;
    let most = 0;
    const deps = {
      readHeader: async () => IPHONE_HEIC,
      decode: async () => {
        running += 1; most = Math.max(most, running);
        await new Promise(resolve => setTimeout(resolve, 5));
        return { width: 10, height: 10, close: () => { running -= 1; } };
      },
      encode: async () => new Blob(['jpeg'], { type: 'image/jpeg' }),
    };
    const files = [1, 2, 3, 4].map(n => new File(['x'], `IMG_${n}.HEIC`, { type: 'image/heic' }));
    const results = await Promise.all(files.map(file => prepareImageUpload(file, deps as never)));
    expect(results.every(result => result.converted)).toBe(true);
    expect(most).toBe(1);
  });
});
