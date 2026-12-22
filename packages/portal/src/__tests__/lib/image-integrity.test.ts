// Which picture files are refused as damaged: those that miss a part or fail
// their own checksum, and never one that a browser shows. The whole pictures
// come from real encoders, because hand-made ones only prove what was assumed.

import { beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { sniffImageFormat } from '../../lib/media/image-content';
import { crc32, imageDamage, imageEnds } from '../../lib/media/image-integrity';
import { jpeg, png, PNG_SIGNATURE, pngChunk } from '../helpers/pictures';
import { rasterFrameCount } from '../../../../../scripts/fixtures/static-publication/media-recipe.mjs';

const damage = (bytes: Uint8Array) => imageDamage(sniffImageFormat(bytes), bytes);
const join = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap(part => Array.from(part)));
const flip = (bytes: Uint8Array, at: number) => { const copy = bytes.slice(); copy[at]! ^= 0x5a; return copy; };
const real = new Map<string, Uint8Array>();

beforeAll(async () => {
  const noise = Buffer.from(Array.from({ length: 200 * 150 * 3 }, (_, index) => (index * 7919) % 251));
  const picture = () => sharp(noise, { raw: { width: 200, height: 150, channels: 3 } });
  const film = () => sharp(Buffer.concat([noise, noise]), { raw: { width: 200, height: 300, channels: 3, pageHeight: 150 } });
  for (const [name, encoded] of Object.entries({
    png: picture().png(), 'png with a palette': picture().png({ palette: true }), 'interlaced png': picture().png({ progressive: true }), 'tiny png': sharp({ create: { width: 1, height: 1, channels: 4, background: '#fff' } }).png(),
    jpeg: picture().jpeg(), 'progressive jpeg': picture().jpeg({ progressive: true, mozjpeg: true }), 'jpeg with metadata': picture().withExif({ IFD0: { Copyright: 'x' } }).withMetadata({ orientation: 6 }).jpeg(), 'grey jpeg': picture().greyscale().jpeg({ quality: 100 }),
    gif: picture().gif(), 'animated gif': film().gif({ delay: [100, 100] }), webp: picture().webp(), 'lossless webp': picture().webp({ lossless: true }), 'webp with alpha': picture().ensureAlpha(0.5).webp(), 'animated webp': film().webp({ delay: [100, 100] }),
  })) real.set(name, new Uint8Array(await encoded.toBuffer()));
});

describe('pictures from real encoders', () => {
  it('pass whole, and with data after the end as cameras and editors add', () => {
    expect(real.size).toBe(14);
    for (const [name, bytes] of real) for (const after of [[], [0], [10], Array(5000).fill(0), Array.from(new TextEncoder().encode('MotionPhoto_Data'))]) expect([name, after.length, damage(join(bytes, after))]).toEqual([name, after.length, null]);
  });

  it('are refused when half of the file is missing', () => {
    for (const [name, bytes] of real) expect([name, damage(bytes.subarray(0, bytes.length >> 1))]).toEqual([name, 'cut_off']);
  });

  it('are only refused where the build engine cannot read them either', async () => {
    for (const [name, bytes] of real) for (const [how, copy] of Object.entries({ 'last byte': bytes.subarray(0, -1), 'changed byte': flip(bytes, bytes.length >> 1), half: bytes.subarray(0, bytes.length >> 1) })) {
      if (!damage(copy)) continue;
      const type = `image/${sniffImageFormat(copy)}`;
      const built = await sharp(copy, { animated: true }).raw().toBuffer().then(async () => { rasterFrameCount(await sharp(copy).metadata(), type, copy); return 'read'; }, () => 'refused').catch(() => 'refused');
      expect([name, how, built]).toEqual([name, how, 'refused']);
    }
  });
});

describe('damaged files', () => {
  it('names a wrong checksum, a cut file and a missing end of a PNG', () => {
    const whole = png('note');
    expect(damage(whole)).toBeNull();
    const data = whole.length - 12 - 22;
    expect(damage(flip(whole, data + 10))).toBe('checksum'); // the picture data
    expect(damage(flip(whole, data + 19))).toBe('checksum'); // its stored checksum
    expect(damage(whole.subarray(0, -12))).toBe('cut_off'); // no IEND
    expect(damage(whole.subarray(0, data + 14))).toBe('cut_off'); // inside IDAT
    expect(damage(Uint8Array.from(PNG_SIGNATURE))).toBe('cut_off');
    expect(damage(join(PNG_SIGNATURE, pngChunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]), pngChunk('IEND')))).toBe('structure'); // no picture data
    // What the incident file held: a valid header, IDAT with a wrong checksum, then a broken chunk.
    expect(damage(join(whole.subarray(0, data), flip(pngChunk('IDAT', [1, 2, 3, 4]), 9), [0xff, 0xff, 0x12, 0x34, 1, 2, 3, 4, 5]))).toBe('checksum');
  });

  it('lets a damaged comment pass, which every program skips', () => {
    expect(damage(flip(png('note'), 45))).toBeNull();
  });

  it('knows a JPEG, GIF and WebP that end too early, and one that has no picture', () => {
    expect([damage(jpeg()), damage(jpeg().subarray(0, -2)), damage(jpeg().subarray(0, 30))]).toEqual([null, 'cut_off', 'cut_off']);
    expect(damage(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))).toBe('structure');
    const gif = real.get('gif')!, webp = real.get('webp')!;
    // Many programs leave out a GIF's last byte; the picture is complete without it.
    expect([damage(gif.subarray(0, -1)), damage(gif.subarray(0, -2)), damage(gif.subarray(0, 20))]).toEqual([null, 'cut_off', 'cut_off']);
    expect([damage(webp.subarray(0, -2)), damage(webp.subarray(0, 14))]).toEqual(['cut_off', 'cut_off']);
  });

  it('does not judge formats it cannot check', () => {
    for (const format of ['avif', 'heic', 'tiff', 'bmp', 'ico', 'jxl', null] as const) expect(imageDamage(format, new Uint8Array(20))).toBeNull();
  });

  it('checks 25 MB in a moment', () => {
    const large = join(PNG_SIGNATURE, png().subarray(8, 33)), data = new Uint8Array(25 * 1024 * 1024 - 100), body = new Uint8Array(data.length + 4);
    body.set([0x49, 0x44, 0x41, 0x54]);
    const file = new Uint8Array(large.length + 12 + data.length + 12), view = new DataView(file.buffer);
    file.set(large); view.setUint32(large.length, data.length); file.set(body, large.length + 4); view.setUint32(large.length + 8 + data.length, crc32(body, 0, body.length)); file.set(pngChunk('IEND'), file.length - 12);
    const started = performance.now();
    expect(damage(file)).toBeNull();
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

it('tells from the first and last bytes whether a large file is whole, and says when it cannot', () => {
  const ends = (bytes: Uint8Array) => imageEnds(sniffImageFormat(bytes), bytes.subarray(0, 64), bytes.subarray(-64), bytes.length);
  for (const [name, bytes] of real) {
    expect([name, ends(bytes)]).toEqual([name, 'whole']);
    expect([name, ends(bytes.subarray(0, bytes.length >> 1))]).not.toEqual([name, 'whole']);
  }
  expect(ends(real.get('webp')!.subarray(0, -100))).toBe('damaged');
  // Not refused on this alone: the end may stand before the added data.
  expect(ends(join(real.get('png')!, Array(200).fill(7)))).toBe('unclear');
});
