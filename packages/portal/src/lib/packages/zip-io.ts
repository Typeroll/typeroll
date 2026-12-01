// Reading and writing zip files one entry at a time.
//
// Packages can be larger than the memory of one request, so neither side
// holds a whole zip. Reading takes a `ByteSource` (random access: an
// in-memory array, or a file staged in private storage, package-storage.ts):
// the end-of-central-directory record and the central directory are read
// first, then each entry's local header and data on demand. Writing emits the
// zip as a sequence of chunks to a sink, entry by entry; only the central
// directory (a few dozen bytes per entry) is kept until the end.
//
// Only what Typeroll packages need is supported: stored and deflated entries,
// no encryption, one disk, and no ZIP64. ZIP64 is refused rather than
// misread: the package limits are far below the 4 GB a plain zip can address.
// Deflate uses the platform's DecompressionStream/CompressionStream
// ("deflate-raw"), available in Workers and Node.js 22.

/** Random access to a zip's bytes. */
export interface ByteSource {
  readonly size: number;
  /** Exactly `length` bytes from `offset`; throws when they do not exist. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** A source over bytes in memory. */
export function memorySource(bytes: Uint8Array): ByteSource {
  return {
    size: bytes.byteLength,
    async read(offset, length) {
      if (offset < 0 || length < 0 || offset + length > bytes.byteLength) throw new Error(`read past the end (${offset}+${length} of ${bytes.byteLength})`);
      return bytes.subarray(offset, offset + length);
    },
  };
}

// ── CRC-32 ────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** Continue a CRC-32 (start with 0). */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let index = 0; index < bytes.length; index++) c = CRC_TABLE[(c ^ bytes[index]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ── Reading ───────────────────────────────────────────────────────────────

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_COMMENT = 0xffff;
/** Central directory bytes read at most: room for every allowed entry with a long name and some extra fields. */
const MAX_DIRECTORY_BYTES = 8 * 1024 * 1024;

export interface ZipEntry {
  /** The name as stored (UTF-8 when the zip says so, else each byte as one character). */
  name: string;
  /** A directory entry (the name ends with `/`). */
  directory: boolean;
  method: number;
  flags: number;
  compressedSize: number;
  /** The size the central directory declares; reading refuses any other. */
  size: number;
  localOffset: number;
}

export interface ZipDirectory {
  entries: ZipEntry[];
  /** Where the central directory starts: entry data must end before it. */
  directoryOffset: number;
}

/** Why a zip could not be read; `kind` lets callers map it to their own error. */
export class ZipFormatError extends Error {
  constructor(message: string, readonly kind: 'invalid' | 'too_many_entries' | 'unsupported', readonly count?: number) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

const u16 = (bytes: Uint8Array, offset: number) => bytes[offset]! | (bytes[offset + 1]! << 8);
const u32 = (bytes: Uint8Array, offset: number) => (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0;

/** Where the end-of-central-directory record starts in `tail`, or -1. */
function findEndRecord(tail: Uint8Array): number {
  for (let offset = tail.byteLength - 22; offset >= 0; offset--) {
    if (u32(tail, offset) === EOCD && offset + 22 + u16(tail, offset + 20) <= tail.byteLength) return offset;
  }
  return -1;
}

/**
 * The entry count the end-of-central-directory record declares, read before
 * anything else; undefined when there is no such record. A ZIP64
 * placeholder (0xffff) is returned as is.
 */
export async function zipDeclaredEntryCount(source: ByteSource): Promise<number | undefined> {
  if (source.size < 22) return undefined;
  const start = Math.max(0, source.size - 22 - MAX_COMMENT);
  const tail = await source.read(start, source.size - start);
  const at = findEndRecord(tail);
  return at < 0 ? undefined : Math.max(u16(tail, at + 8), u16(tail, at + 10));
}

/**
 * Read a zip's central directory. Refuses more than `maxEntries` entries
 * before parsing them, ZIP64, multi-disk archives and a directory that does
 * not match its end record.
 */
export async function readZipDirectory(source: ByteSource, maxEntries: number): Promise<ZipDirectory> {
  if (source.size < 22) throw new ZipFormatError('not a zip file', 'invalid');
  const start = Math.max(0, source.size - 22 - MAX_COMMENT);
  const tail = await source.read(start, source.size - start);
  const at = findEndRecord(tail);
  if (at < 0) throw new ZipFormatError('not a zip file (no end of central directory)', 'invalid');
  const declared = Math.max(u16(tail, at + 8), u16(tail, at + 10));
  if (declared === 0xffff || declared > maxEntries) throw new ZipFormatError(`${declared === 0xffff ? 'too many' : declared} entries`, 'too_many_entries', declared);
  if (at >= 20 && u32(tail, at - 20) === ZIP64_LOCATOR) throw new ZipFormatError('ZIP64 archives are not supported', 'unsupported');
  if (u16(tail, at + 4) !== 0 || u16(tail, at + 6) !== 0 || u16(tail, at + 8) !== u16(tail, at + 10)) throw new ZipFormatError('multi-disk archives are not supported', 'unsupported');
  const directorySize = u32(tail, at + 12);
  const directoryOffset = u32(tail, at + 16);
  if (directorySize === 0xffffffff || directoryOffset === 0xffffffff) throw new ZipFormatError('ZIP64 archives are not supported', 'unsupported');
  const endOffset = start + at;
  if (directoryOffset + directorySize > endOffset) throw new ZipFormatError('the central directory lies outside the file', 'invalid');
  if (directorySize > MAX_DIRECTORY_BYTES) throw new ZipFormatError('the central directory is too large', 'too_many_entries', declared);
  const directory = await source.read(directoryOffset, directorySize);
  const entries: ZipEntry[] = [];
  let offset = 0;
  while (offset < directory.byteLength) {
    if (offset + 46 > directory.byteLength || u32(directory, offset) !== CENTRAL) throw new ZipFormatError('the central directory is damaged', 'invalid');
    if (entries.length >= declared) throw new ZipFormatError('the central directory has more entries than its end record declares', 'invalid');
    const flags = u16(directory, offset + 8);
    const method = u16(directory, offset + 10);
    const compressedSize = u32(directory, offset + 20);
    const size = u32(directory, offset + 24);
    const nameLength = u16(directory, offset + 28);
    const extraLength = u16(directory, offset + 30);
    const commentLength = u16(directory, offset + 32);
    const disk = u16(directory, offset + 34);
    const localOffset = u32(directory, offset + 42);
    const end = offset + 46 + nameLength + extraLength + commentLength;
    if (end > directory.byteLength) throw new ZipFormatError('the central directory is damaged', 'invalid');
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff || disk === 0xffff) throw new ZipFormatError('ZIP64 entries are not supported', 'unsupported');
    if (disk !== 0) throw new ZipFormatError('multi-disk archives are not supported', 'unsupported');
    const raw = directory.subarray(offset + 46, offset + 46 + nameLength);
    let name: string;
    if (flags & 0x0800) {
      try { name = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { throw new ZipFormatError('an entry name is not valid UTF-8', 'invalid'); }
    } else {
      name = '';
      for (const byte of raw) name += String.fromCharCode(byte);
    }
    entries.push({ name, directory: name.endsWith('/'), method, flags, compressedSize, size, localOffset });
    offset = end;
  }
  if (entries.length !== declared) throw new ZipFormatError('the central directory has fewer entries than its end record declares', 'invalid');
  return { entries, directoryOffset };
}

/** Where an entry's data starts, from its local header, checked against the central directory. */
async function entryDataOffset(source: ByteSource, directory: ZipDirectory, entry: ZipEntry): Promise<number> {
  if (entry.localOffset + 30 > directory.directoryOffset) throw new ZipFormatError(`${entry.name}: the local header lies outside the file`, 'invalid');
  const header = await source.read(entry.localOffset, 30);
  if (u32(header, 0) !== LOCAL) throw new ZipFormatError(`${entry.name}: the local header is missing`, 'invalid');
  const nameLength = u16(header, 26);
  const extraLength = u16(header, 28);
  const name = await source.read(entry.localOffset + 30, nameLength);
  const expected = entry.flags & 0x0800 ? new TextEncoder().encode(entry.name) : Uint8Array.from(entry.name, char => char.charCodeAt(0));
  if (name.byteLength !== expected.byteLength || name.some((byte, index) => byte !== expected[index])) throw new ZipFormatError(`${entry.name}: the local header names another file`, 'invalid');
  const data = entry.localOffset + 30 + nameLength + extraLength;
  if (data + entry.compressedSize > directory.directoryOffset) throw new ZipFormatError(`${entry.name}: the data lies outside the file`, 'invalid');
  return data;
}

/** Input slice fed to the inflater at a time: deflate expands at most ~1032×, so one slice never yields more than ~8 MB. */
const INFLATE_SLICE = 8 * 1024;
/** Compressed bytes read from the source at a time. */
const READ_BLOCK = 1024 * 1024;

/**
 * Read one entry, decompressing it as a stream. `take` sees the size of each
 * decompressed chunk before it is kept and returns an error to stop at once
 * (a per-file cap, a package total), so a zip bomb is refused without being
 * expanded. The output is allocated once at the size the central directory
 * declares (the caller has checked it against its cap); data of any other
 * size is refused. The CRC-32 is not checked: callers verify a sha256.
 */
export async function readZipEntry(source: ByteSource, directory: ZipDirectory, entry: ZipEntry, take: (chunkBytes: number) => Error | undefined = () => undefined): Promise<Uint8Array> {
  if (entry.flags & 0x0001) throw new ZipFormatError(`${entry.name}: encrypted entries are not supported`, 'unsupported');
  if (entry.method !== 0 && entry.method !== 8) throw new ZipFormatError(`${entry.name}: compression method ${entry.method} is not supported`, 'unsupported');
  const start = await entryDataOffset(source, directory, entry);
  const out = new Uint8Array(entry.size);
  let written = 0;
  const keep = (chunk: Uint8Array) => {
    const refused = take(chunk.byteLength);
    if (refused) throw refused;
    if (written + chunk.byteLength > out.byteLength) throw new Error(`more data than the ${out.byteLength} bytes its directory declares`);
    out.set(chunk, written);
    written += chunk.byteLength;
  };
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.size) throw new Error(`${entry.compressedSize} stored bytes, not the ${entry.size} bytes its directory declares`);
    for (let offset = 0; offset < entry.compressedSize; offset += READ_BLOCK) {
      keep(await source.read(start + offset, Math.min(READ_BLOCK, entry.compressedSize - offset)));
    }
  } else {
    const inflater = new DecompressionStream('deflate-raw');
    const writer = inflater.writable.getWriter();
    const reader = inflater.readable.getReader();
    let failed: unknown = null;
    // Feed compressed input in small slices while the output is read below,
    // so backpressure (and a refusal) stops the inflater early.
    const feeding = (async () => {
      for (let offset = 0; offset < entry.compressedSize && !failed; offset += READ_BLOCK) {
        const block = await source.read(start + offset, Math.min(READ_BLOCK, entry.compressedSize - offset));
        for (let at = 0; at < block.byteLength && !failed; at += INFLATE_SLICE) await writer.write(block.slice(at, at + INFLATE_SLICE));
      }
      if (!failed) await writer.close();
    })().catch(async (error: unknown) => {
      // A failed read must also end the inflater, or the reader below would wait forever.
      failed ??= error;
      await writer.abort(error).catch(() => undefined);
      throw error;
    });
    feeding.catch(() => undefined);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        keep(value);
      }
      await feeding;
    } catch (error) {
      const cause = failed ?? error;
      failed = cause;
      await reader.cancel().catch(() => undefined);
      await writer.abort(cause).catch(() => undefined);
      throw cause;
    }
  }
  if (written !== out.byteLength) throw new Error(`${written} bytes, not the ${out.byteLength} bytes its directory declares`);
  return out;
}

// ── Writing ───────────────────────────────────────────────────────────────

/** Where a zip is written, chunk by chunk. */
export interface ByteSink { write(chunk: Uint8Array): Promise<void> }

interface WrittenEntry { name: Uint8Array; crc: number; method: number; compressedSize: number; size: number; offset: number }

/** 2020-01-01 00:00 as an MS-DOS date and time: a fixed date keeps a package byte-identical when written again. */
const DOS_TIME = 0;
const DOS_DATE = ((2020 - 1980) << 9) | (1 << 5) | 1;

/** Deflate bytes in one go (the caller holds one entry at a time). */
async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const deflater = new CompressionStream('deflate-raw');
  const writer = deflater.writable.getWriter();
  const written = writer.write(bytes as Uint8Array<ArrayBuffer>).then(() => writer.close());
  written.catch(() => undefined);
  const out = new Uint8Array(await new Response(deflater.readable).arrayBuffer());
  await written;
  return out;
}

/**
 * A zip written entry by entry. `add` writes one entry's local header and
 * data at once and keeps only its central directory record; `finish` writes
 * the central directory and the end record.
 */
export class ZipWriter {
  private readonly entries: WrittenEntry[] = [];
  private offset = 0;
  private finished = false;

  constructor(private readonly sink: ByteSink) {}

  /** Bytes written so far. */
  get bytes(): number { return this.offset; }

  private async emit(chunk: Uint8Array): Promise<void> {
    if (this.offset + chunk.byteLength > 0xfffffffe) throw new ZipFormatError('the zip would need ZIP64', 'unsupported');
    await this.sink.write(chunk);
    this.offset += chunk.byteLength;
  }

  async add(name: string, data: Uint8Array, options: { compress: boolean }): Promise<void> {
    if (this.finished) throw new Error('the zip is finished');
    if (this.entries.length >= 0xfffe) throw new ZipFormatError('the zip would need ZIP64', 'unsupported');
    const encodedName = new TextEncoder().encode(name);
    const crc = crc32(data);
    let body = data, method = 0;
    if (options.compress) {
      const compressed = await deflate(data);
      if (compressed.byteLength < data.byteLength) { body = compressed; method = 8; }
    }
    const entry: WrittenEntry = { name: encodedName, crc, method, compressedSize: body.byteLength, size: data.byteLength, offset: this.offset };
    const header = new Uint8Array(30 + encodedName.byteLength);
    const view = new DataView(header.buffer);
    view.setUint32(0, LOCAL, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x0800, true);
    view.setUint16(8, method, true);
    view.setUint16(10, DOS_TIME, true);
    view.setUint16(12, DOS_DATE, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, body.byteLength, true);
    view.setUint32(22, data.byteLength, true);
    view.setUint16(26, encodedName.byteLength, true);
    view.setUint16(28, 0, true);
    header.set(encodedName, 30);
    await this.emit(header);
    await this.emit(body);
    this.entries.push(entry);
  }

  async finish(): Promise<number> {
    if (this.finished) throw new Error('the zip is finished');
    this.finished = true;
    const directoryOffset = this.offset;
    for (const entry of this.entries) {
      const record = new Uint8Array(46 + entry.name.byteLength);
      const view = new DataView(record.buffer);
      view.setUint32(0, CENTRAL, true);
      view.setUint16(4, 20, true);
      view.setUint16(6, 20, true);
      view.setUint16(8, 0x0800, true);
      view.setUint16(10, entry.method, true);
      view.setUint16(12, DOS_TIME, true);
      view.setUint16(14, DOS_DATE, true);
      view.setUint32(16, entry.crc, true);
      view.setUint32(20, entry.compressedSize, true);
      view.setUint32(24, entry.size, true);
      view.setUint16(28, entry.name.byteLength, true);
      view.setUint32(42, entry.offset, true);
      record.set(entry.name, 46);
      await this.emit(record);
    }
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, EOCD, true);
    view.setUint16(8, this.entries.length, true);
    view.setUint16(10, this.entries.length, true);
    view.setUint32(12, this.offset - directoryOffset, true);
    view.setUint32(16, directoryOffset, true);
    await this.emit(end);
    return this.offset;
  }
}
