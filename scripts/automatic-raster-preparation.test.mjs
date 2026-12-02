import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { prepareMediaBatch } from './fixtures/static-publication/media.mjs';
import { mediaRecipe, animatedRaster, rasterFrameCount, preparedImageReceiptKey, validPreparedImageReceipt } from './fixtures/static-publication/media-recipe.mjs';
import { mediaReceiptKey } from './fixtures/static-publication/media-receipt.mjs';
import { withMediaFixture } from './lib/test-media-storage.mjs';

const summaryKey = (publication, entry) => preparedImageReceiptKey(publication.media_manifest.site_prefix, entry.sha256, 'v3', entry.mime_type);

test('v3 physically orients all eight EXIF orientations and advertises actual output dimensions without mutating originals', async () => {
  for (let orientation = 1; orientation <= 8; orientation++) {
    const colors = [[230, 20, 20], [20, 230, 20], [20, 20, 230], [230, 230, 20]], raw = Buffer.alloc(40 * 20 * 3);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 40; x++) {
      const color = colors[y < 10 ? x < 20 ? 0 : 1 : x < 20 ? 3 : 2]; raw.set(color, (y * 40 + x) * 3);
    }
    const bytes = await sharp(raw, { raw: { width: 40, height: 20, channels: 3 } }).withMetadata({ orientation }).jpeg().toBuffer();
    await withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
      await prepareMediaBatch(publication, root);
      const expected = orientation >= 5 ? [20, 40] : [40, 20];
      const receipt = JSON.parse(stored.get(summaryKey(publication, entry)));
      assert.equal(validPreparedImageReceipt(receipt, entry.sha256, 'v3', 'image/jpeg'), true);
      assert.deepEqual([receipt.width, receipt.height], expected);
      assert.equal(receipt.animated, false);
      for (const variant of receipt.variants) {
        const key = `${entry.public_key}.v3.${variant.slot}.${entry.sha256.slice(0, 16)}.${variant.format}`;
        const actual = await sharp(stored.get(key)).metadata();
        assert.deepEqual([actual.width, actual.height], expected);
        assert.equal(actual.orientation, undefined);
        assert.equal(variant.width, actual.width);
        const corner = await sharp(stored.get(key)).extract({ left: 0, top: 0, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
        const expectedColor = colors[[0, 0, 1, 2, 3, 0, 3, 2, 1][orientation]];
        assert.ok(expectedColor.every((channel, index) => Math.abs(channel - corner[index]) < 45), `orientation${orientation} must rotate and mirror actual pixels`);
      }
      assert.deepEqual(stored.get(entry.source_key), bytes);
      assert.deepEqual(stored.get(entry.public_key), bytes);
    }, 1, true, 40, [], { bytes, mimeType: 'image/jpeg', recipe: 'v3' });
  }
});

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]); let crc = 0xffffffff;
  for (const value of body) { crc ^= value; for (let bit = 0; bit < 8; bit++) crc = crc >>> 1 ^ (crc & 1 ? 0xedb88320 : 0); }
  const head = Buffer.alloc(4), tail = Buffer.alloc(4); head.writeUInt32BE(data.length); tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([head, body, tail]);
}
function chunks(png) {
  const result = [];
  for (let offset = 8; offset < png.length;) { const length = png.readUInt32BE(offset); result.push({ type: png.toString('ascii', offset + 4, offset + 8), data: png.subarray(offset + 8, offset + 8 + length) }); offset += length + 12; }
  return result;
}
async function apng() {
  const frames = await Promise.all(['#ee3300', '#0033ee'].map(background => sharp({ create: { width: 10, height: 10, channels: 3, background } }).png().toBuffer()));
  const parts = frames.map(chunks), control = Buffer.alloc(8); control.writeUInt32BE(2);
  const frame = sequence => { const data = Buffer.alloc(26); data.writeUInt32BE(sequence); data.writeUInt32BE(10, 4); data.writeUInt32BE(10, 8); data.writeUInt16BE(1, 20); data.writeUInt16BE(10, 22); return pngChunk('fcTL', data); };
  const sequence = Buffer.alloc(4); sequence.writeUInt32BE(2);
  return Buffer.concat([frames[0].subarray(0, 8), pngChunk('IHDR', parts[0][0].data), pngChunk('acTL', control), frame(0),
    ...parts[0].filter(c => c.type === 'IDAT').map(c => pngChunk('IDAT', c.data)), frame(1),
    pngChunk('fdAT', Buffer.concat([sequence, ...parts[1].filter(c => c.type === 'IDAT').map(c => c.data)])), pngChunk('IEND', Buffer.alloc(0))]);
}

test('GIF, WebP and APNG keep their verified animated originals and never generate static picture alternatives', async t => {
  const raw = Buffer.concat([Buffer.alloc(10 * 10 * 3, 40), Buffer.alloc(10 * 10 * 3, 200)]);
  const options = { raw: { width: 10, height: 20, channels: 3, pageHeight: 10 } };
  const fixtures = [['image/gif', await sharp(raw, options).gif({ delay: [120, 120], loop: 0 }).toBuffer()],
    ['image/webp', await sharp(raw, options).webp({ delay: [120, 120], loop: 0 }).toBuffer()], ['image/png', await apng()]];
  fixtures.push(['image/jpeg', fixtures[0][1]], ['image/jpeg', fixtures[1][1]], ['image/jpeg', await apng()], ['image/apng', await apng()], ['image/png', Buffer.concat([await apng(), Buffer.from('\n')])]);
  for (const [mimeType, bytes] of fixtures) await withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
    if (mimeType === 'image/png') assert.equal((await sharp(bytes).metadata()).pages ?? 1, 1, 'fixture falsifies a metadata-only APNG check');
    const originalToBuffer = sharp.prototype.toBuffer;
    t.mock.method(sharp.prototype, 'toBuffer', () => { throw Error('animated image must not be encoded'); });
    try { await prepareMediaBatch(publication, root); }
    finally { sharp.prototype.toBuffer = originalToBuffer; }
    const receipt = JSON.parse(stored.get(summaryKey(publication, entry)));
    assert.equal(receipt.animated, true); assert.equal(receipt.pages, 2); assert.deepEqual(receipt.variants, []);
    const completion = JSON.parse(stored.get(mediaReceiptKey(publication.media_manifest, entry)));
    assert.equal(completion.animated, true);
    const output = await prepareMediaBatch(publication, root, 0, { materialize: true, captureMetadata: true });
    assert.equal(output.media[0].animated, true); assert.deepEqual(output.media[0].variants, []); assert.equal(output.files.length, 1);
    assert.deepEqual(stored.get(entry.public_key), bytes);
    assert.equal([...stored.keys()].some(key => /\.v3\.(w\d+|original)\./.test(key)), false);
  }, 1, true, 10, [], { bytes, mimeType, recipe: 'v3' });
});

test('APNG detection requires a complete bounded PNG chunk walk with a real CRC-valid animation control', async () => {
  const bytes = await apng();
  assert.equal(rasterFrameCount({ pages: 1 }, 'image/png', bytes), 2);
  const corrupt = Buffer.from(bytes); corrupt[corrupt.indexOf('acTL') + 4] ^= 1;
  assert.throws(() => rasterFrameCount({ pages: 1 }, 'image/png', corrupt), /verified/);
  assert.equal(rasterFrameCount({ pages: 1 }, 'image/png', bytes.subarray(0, bytes.length - 1)), 2, 'confirmed animation is never flattened after a later truncation');
  assert.equal(rasterFrameCount({ pages: 1 }, 'image/png', Buffer.concat([bytes, Buffer.from('\n')])), 2, 'harmless trailing bytes retain animation');
  const data = Buffer.from(bytes); data.writeUInt32BE(0xffffffff, 8);
  assert.throws(() => rasterFrameCount({ pages: 1 }, 'image/png', data), /verified/);
  assert.equal(animatedRaster({ pages: 2 }, 'image/tiff'), false);
  assert.equal(animatedRaster({ pages: 2 }, 'image/avif'), false);
  assert.equal(animatedRaster({ pages: 2, delay: [100, 100] }, 'image/avif'), true);
});

test('multi-page TIFF gets compatible static first-page variants rather than an animation-only original', async () => {
  const bytes = await sharp(Buffer.alloc(10 * 20 * 3, 80), { raw: { width: 10, height: 20, channels: 3, pageHeight: 10 } }).tiff().toBuffer();
  assert.equal((await sharp(bytes).metadata()).pages, 2);
  for (const mimeType of ['image/tiff', 'image/png']) await withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
    await prepareMediaBatch(publication, root);
    const receipt = JSON.parse(stored.get(summaryKey(publication, entry)));
    assert.equal(receipt.pages, 2); assert.equal(receipt.animated, false); assert.equal(receipt.variants.length, 2);
    for (const variant of receipt.variants) {
      const actual = await sharp(stored.get(`${entry.public_key}.v3.original.${entry.sha256.slice(0, 16)}.${variant.format}`)).metadata();
      assert.deepEqual([actual.width, actual.height], [10, 10]);
    }
    assert.deepEqual(stored.get(entry.public_key), bytes);
  }, 1, true, 10, [], { bytes, mimeType, recipe: 'v3' });
});

test('v3 metadata is private, source-bound, complete, immutable and bounded; legacy v2 objects remain exact', async () => withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
  const legacy = Buffer.from('immutable earlier v2'); stored.set(entry.public_key + `.v2.original.${entry.sha256.slice(0, 16)}.webp`, legacy);
  await prepareMediaBatch(publication, root);
  const key = summaryKey(publication, entry), receipt = JSON.parse(stored.get(key));
  assert.equal(validPreparedImageReceipt(receipt, entry.sha256), true);
  for (const patch of [{ source_sha256: 'b'.repeat(64) }, { recipe: 'v2' }, { variants: [] }, { width: 0 }, { source_width: 4, source_height: 8 }, { source_width: 100_001 }, { mime_type: 'text/html' },
    { variants: receipt.variants.map((v, i) => i ? v : { ...v, size_bytes: 0 }) }, { variants: receipt.variants.map((v, i) => i ? v : { ...v, sha256: 'bad' }) }]) {
    assert.equal(validPreparedImageReceipt({ ...receipt, ...patch }, entry.sha256), false);
  }
  const output = await prepareMediaBatch(publication, root, 0, { materialize: true });
  assert.equal(output.files.some(file => file.path.includes('/metadata.')), false);
  assert.deepEqual(stored.get(entry.public_key + `.v2.original.${entry.sha256.slice(0, 16)}.webp`), legacy);
  const completionKey = mediaReceiptKey(publication.media_manifest, entry), completion = JSON.parse(stored.get(completionKey));
  stored.set(completionKey, Buffer.from(JSON.stringify({ ...completion, source_width: 4, source_height: 8 })));
  await assert.rejects(() => prepareMediaBatch(publication, root), /completion receipt/);
  assert.equal(mediaRecipe({}), 'v2'); assert.throws(() => mediaRecipe({ media_recipe: 'v9' }), /recipe/);
}, 1, true, 40, [], { recipe: 'v3' }));

test('proven native-orientation static v2 encodings are promoted byte-for-byte without encoding or changing encoder receipts', async t => {
  const bytes = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#1374aa' } }).png().toBuffer();
  let prior;
  await withMediaFixture(async ({ publication, root, stored }) => { await prepareMediaBatch(publication, root, 0, { cacheOnly: true }); prior = new Map(stored); }, 1, false, 40, [], { bytes });
  await withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
    for (const [key, value] of prior) stored.set(key, value);
    t.mock.method(sharp.prototype, 'toBuffer', () => { throw Error('compatible verified v2 bytes must not be encoded again'); });
    await prepareMediaBatch(publication, root);
    for (const format of ['webp', 'avif']) {
      const privateKey = `private/${publication.media_manifest.site_prefix}/prepared/v2/${entry.sha256}/original.${format}`;
      const current = `${entry.public_key}.v3.original.${entry.sha256.slice(0, 16)}.${format}`;
      assert.deepEqual(stored.get(current), prior.get(privateKey));
      assert.equal(JSON.parse(stored.get(current + '.receipt.json')).recipe_sha256, JSON.parse(prior.get(privateKey + '.receipt.json')).recipe_sha256);
    }
    const receipt = JSON.parse(stored.get(summaryKey(publication, entry)));
    assert.equal(validPreparedImageReceipt(receipt, entry.sha256), true);
  }, 1, true, 40, [], { bytes, recipe: 'v3', legacy: true });
});

test('identical source bytes with different supported MIME labels share verified variants but keep separate immutable summaries', async t => {
  const bytes = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#1374aa' } }).png().toBuffer();
  let prior, pngKey;
  await withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
    await prepareMediaBatch(publication, root, 0, { cacheOnly: true }); prior = new Map(stored); pngKey = summaryKey(publication, entry);
  }, 1, false, 40, [], { bytes, mimeType: 'image/png', recipe: 'v3' });
  await withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
    for (const [key, value] of prior) stored.set(key, value);
    t.mock.method(sharp.prototype, 'toBuffer', () => { throw Error('same source bytes must reuse their current verified encodings'); });
    await prepareMediaBatch(publication, root, 0, { cacheOnly: true });
    const jpegKey = summaryKey(publication, entry);
    assert.notEqual(jpegKey, pngKey); assert.deepEqual(stored.get(pngKey), prior.get(pngKey));
    const receipt = JSON.parse(stored.get(jpegKey));
    assert.equal(receipt.mime_type, 'image/jpeg'); assert.equal(receipt.source_format, 'png');
    assert.equal(validPreparedImageReceipt(receipt, entry.sha256, 'v3', 'image/jpeg'), true);
  }, 1, false, 40, [], { bytes, mimeType: 'image/jpeg', recipe: 'v3' });
});

test('legacy reuse never probes new uploads, never reuses rotated pixels and rejects corrupt legacy bytes', async () => {
  const plain = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#1374aa' } }).png().toBuffer();
  const rotated = await sharp(plain).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  for (const [bytes, legacy, corrupt] of [[plain, false, false], [rotated, true, false], [plain, true, true]]) {
    let prior;
    await withMediaFixture(async ({ publication, root, stored }) => { await prepareMediaBatch(publication, root, 0, { cacheOnly: true }); prior = new Map(stored); }, 1, false, 40, [], { bytes, mimeType: 'image/jpeg' });
    await withMediaFixture(async ({ publication, root, stored, entries: [entry] }) => {
      for (const [key, value] of prior) stored.set(key, value);
      if (corrupt) stored.set(`private/${publication.media_manifest.site_prefix}/prepared/v2/${entry.sha256}/original.webp`, Buffer.from('corrupt'));
      const reads = [], fetchBefore = globalThis.fetch;
      globalThis.fetch = (url, options) => { if (!options?.method) reads.push(String(url)); return fetchBefore(url, options); };
      try {
        if (corrupt) await assert.rejects(() => prepareMediaBatch(publication, root), /byte verification/);
        else {
          await prepareMediaBatch(publication, root);
          assert.equal(reads.some(url => url.includes('/prepared/v2/')), false);
          if (bytes === rotated) assert.equal(JSON.parse(stored.get(summaryKey(publication, entry))).width, 20);
        }
      } finally { globalThis.fetch = fetchBefore; }
    }, 1, true, 40, [], { bytes, mimeType: 'image/jpeg', recipe: 'v3', legacy });
  }
});

test('warm metadata reuse recomputes generated source proof from current alias registration without storage reads', async () => withMediaFixture(async ({ publication, root, entries: [entry] }) => {
  await prepareMediaBatch(publication, root);
  const first = await prepareMediaBatch(publication, root, 0, { materialize: true, captureMetadata: true });
  const reusableFiles = Object.fromEntries(Object.values(first.prepared_entries).flatMap(value => value.files).map(file => [file.path.slice(1), { sha256: file.sha256, size: file.size }]));
  const base = 'https://old.media.test/image.png';
  entry.registered_variant_aliases = [base, ...[320, 640].flatMap(width => ['webp', 'avif'].map(format => `${base}.v2.${width === 640 ? 'original' : `w${width}`}.${entry.sha256.slice(0, 16)}.${format}`))];
  const fetchBefore = globalThis.fetch; globalThis.fetch = () => { throw Error('warm alias-only metadata changes need no media storage access'); };
  try {
    const added = await prepareMediaBatch(publication, root, 0, { materialize: true, reusableFiles, preparedEntries: first.prepared_entries });
    assert.equal(added.metadata_reused, 1); assert.equal(added.media[0].generated_variant_sources.length, 2);
    entry.registered_variant_aliases = [];
    const removed = await prepareMediaBatch(publication, root, 0, { materialize: true, reusableFiles, preparedEntries: added.prepared_entries });
    assert.equal(removed.metadata_reused, 1); assert.deepEqual(removed.media[0].generated_variant_sources, []);
  } finally { globalThis.fetch = fetchBefore; }
}, 1, true, 640, [], { recipe: 'v3' }));

test('ordinary preparation completes a frozen registered legacy matrix using verified pixels even without cached source dimensions', async () => withMediaFixture(async ({ publication, root, entries: [entry] }) => {
  const base = 'https://old.media.test/photo.png';
  entry.width = 123; // Legacy CMS width is not used as source-dimension proof.
  entry.registered_variant_aliases = [base, ...[320, 640].flatMap(width => ['webp', 'avif'].map(format => `${base}.v2.${width === 640 ? 'original' : `w${width}`}.${entry.sha256.slice(0, 16)}.${format}`))];
  assert.equal(entry.prepared_width, undefined);
  await prepareMediaBatch(publication, root);
  const actual = await prepareMediaBatch(publication, root, 0, { materialize: true, captureMetadata: true });
  assert.equal(actual.media[0].source_width, 640); assert.equal(actual.media[0].generated_variant_sources.length, 2);
  assert.ok(actual.media[0].generated_variant_sources.every(proof => proof.width === 640 && proof.source_sha256 === entry.sha256));
}, 1, true, 640, [], { recipe: 'v3' }));
