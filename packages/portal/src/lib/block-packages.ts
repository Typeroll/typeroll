// .tcblocks package format — pack and unpack block-type bundles.
//
// A .tcblocks file is a zip with:
//   manifest.json          { name, version, blocks: [<block_dir>, …] }
//   <block_dir>/block.json (the BlockType minus id, template, styles and
//                           script: label, description, category, container,
//                           schema, composition, item_compatible, expand_to,
//                           css_scope …)
//   <block_dir>/template.html
//   <block_dir>/styles.css         (optional)
//   <block_dir>/script.js          (optional)
//
// The format is intentionally human-readable: a user can unzip a package
// and edit the files by hand. This module checks the package structure;
// the import validates each definition with the shared block type validator
// (lib/block-type-write.ts → importBlockTypePackage).
//
// Limits: the zip size and entry count are checked before any content is
// read. Each file is decompressed as a stream that stops as soon as it passes
// the per-file cap or the package total, so an oversized entry is refused
// without being expanded in full.
//
// A .tcblocks package is read in memory, unlike a .typeroll package
// (packages/package-zip.ts): its files are the block type definitions
// themselves, which are all validated together and written as datastore
// documents, so streaming them would not lower what the import holds. The
// limits keep the request body, the zip and its text within the memory of
// one request (a Worker isolate has about 128 MB): a body of at most about
// 11 MB (the zip as base64), an 8 MB zip and 24 MB of text. Real packages
// are a few hundred KB. Entry names are validated to reject
// absolute paths, `..` segments, backslashes and control characters, and
// block directories must be slugs. No filesystem writes happen during
// import — block types are written through the datastore.

import JSZip from 'jszip';
import type { BlockType, FieldDefinition } from '@typeroll/shared';

export const MAX_BLOCK_PACKAGE_ZIP_BYTES = 8 * 1024 * 1024;
const MAX_ZIP_SIZE = MAX_BLOCK_PACKAGE_ZIP_BYTES;
const MAX_TOTAL_UNCOMPRESSED = 24 * 1024 * 1024; // after decompression
const MAX_ENTRIES = 5_000;
const MAX_BLOCKS_PER_PACKAGE = 200;
const MAX_FILE_SIZE = 2 * 1024 * 1024;   // 2 MB per file, manifest.json and block.json included

export interface PackageManifest {
  name: string;
  version: string;
  blocks: string[];
  description?: string;
  author?: string;
}

export interface ImportedBlock {
  /** Stable id we assign at import time. Derived from `package_name/block.name`
   *  so re-importing the same package overwrites rather than duplicates. */
  id: string;
  block_type: BlockType;
}

export interface ImportResult {
  manifest: PackageManifest;
  blocks: ImportedBlock[];
  warnings: string[];
}

export class BlockPackageError extends Error {
  constructor(message: string, public readonly code: 'invalid' | 'too_large' | 'unsafe') {
    super(message);
    this.name = 'BlockPackageError';
  }
}

/** The most a request carrying a .tcblocks package may send: the zip as base64 in JSON, with room for the other fields. */
export const MAX_BLOCK_PACKAGE_BODY_BYTES = Math.ceil(MAX_ZIP_SIZE / 3) * 4 + 64 * 1024;

export const blockPackageBodyTooLarge = () => new BlockPackageError(`The request is larger than a package of at most ${MAX_ZIP_SIZE / 1024 / 1024} MB allows.`, 'too_large');

/**
 * Decompress one zip entry as a stream. `take` sees each chunk's size and
 * returns an error to stop reading at once; stream errors reject as they are.
 */
function inflateZipEntry(entry: JSZip.JSZipObject, take: (chunkBytes: number) => Error | undefined): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let done = false;
    const stream = (entry as unknown as { internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }).internalStream('uint8array');
    const fail = (error: Error) => { if (!done) { done = true; stream.pause(); reject(error); } };
    stream
      .on('data', (chunk: Uint8Array) => {
        if (done) return;
        const refused = take(chunk.byteLength);
        if (refused) { fail(refused); return; }
        chunks.push(chunk);
        total += chunk.byteLength;
      })
      .on('error', (error: Error) => fail(error))
      .on('end', () => {
        if (done) return;
        done = true;
        const out = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
        resolve(out);
      });
    stream.resume();
  });
}

// ─── Pack ────────────────────────────────────────────────────────────────

/**
 * Serialize a set of BlockTypes into a .tcblocks zip Buffer. The caller
 * decides the package name + version. Block ids in the zip are derived
 * from BlockType.name so a re-import doesn't duplicate.
 */
export async function packBlockTypes(args: {
  manifest: Pick<PackageManifest, 'name' | 'version' | 'description' | 'author'>;
  block_types: BlockType[];
}): Promise<Buffer> {
  const zip = new JSZip();
  const slugs = new Set<string>();
  const blockDirs: string[] = [];

  for (const bt of args.block_types) {
    const dir = slugify(bt.name || bt.id);
    if (slugs.has(dir)) {
      throw new BlockPackageError(
        `Duplicate block dir name "${dir}" — every BlockType.name must be unique within a package.`,
        'invalid',
      );
    }
    slugs.add(dir);
    blockDirs.push(dir);

    // Strip platform-managed fields from block.json. `id`, `created_at`,
    // `imported_from` are regenerated at import. Template/styles/script
    // move to their own files so the .tcblocks zip is easy to diff.
    const meta: Partial<BlockType> = {
      name: bt.name,
      label: bt.label,
      description: bt.description,
      icon: bt.icon,
      category: bt.category,
      container: bt.container,
      slot_count: bt.slot_count,
      slot_labels: bt.slot_labels,
      item_compatible: bt.item_compatible,
      expand_to: bt.expand_to,
      schema: bt.schema,
      composition: bt.composition,
      // Unset means a stylesheet written before block scoping, which stays
      // global; the import keeps it that way.
      css_scope: bt.css_scope,
      origin: 'third_party',
    };
    // Strip undefined keys for cleaner diffs.
    for (const k of Object.keys(meta) as (keyof typeof meta)[]) {
      if (meta[k] === undefined) delete meta[k];
    }
    zip.file(`${dir}/block.json`, JSON.stringify(meta, null, 2));
    if (bt.template) zip.file(`${dir}/template.html`, bt.template);
    if (bt.styles) zip.file(`${dir}/styles.css`, bt.styles);
    if (bt.script) zip.file(`${dir}/script.js`, bt.script);
  }

  const manifest: PackageManifest = {
    name: args.manifest.name,
    version: args.manifest.version,
    blocks: blockDirs,
    ...(args.manifest.description ? { description: args.manifest.description } : {}),
    ...(args.manifest.author ? { author: args.manifest.author } : {}),
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ─── Unpack ──────────────────────────────────────────────────────────────

/**
 * Validate and unpack a .tcblocks zip. Returns the parsed manifest +
 * ready-to-write BlockType docs. Caller persists them via the datastore.
 *
 * Throws BlockPackageError on any validation failure. Never throws on
 * harmless format issues (missing optional files) — those go in warnings.
 */
export async function unpackBlockPackage(
  data: Buffer | Uint8Array,
  context: { package_name_hint?: string } = {},
): Promise<ImportResult> {
  if (data.byteLength > MAX_ZIP_SIZE) {
    throw new BlockPackageError(
      `Zip exceeds ${MAX_ZIP_SIZE} bytes (got ${data.byteLength}).`,
      'too_large',
    );
  }

  const zip = await JSZip.loadAsync(data).catch((e: unknown) => {
    throw new BlockPackageError(`Could not read zip: ${(e as Error).message}`, 'invalid');
  });

  // Reject directory traversal + absolute paths + excessive entry count.
  const entries = Object.values(zip.files);
  if (entries.length > MAX_ENTRIES) {
    throw new BlockPackageError(
      `Zip has ${entries.length} entries; the cap is ${MAX_ENTRIES}.`,
      'too_large',
    );
  }
  for (const entry of entries) {
    assertSafePath(entry.name);
  }

  const manifestFile = zip.file('manifest.json');
  if (!manifestFile) {
    throw new BlockPackageError('Missing manifest.json at zip root.', 'invalid');
  }
  const budget: Budget = { left: MAX_TOTAL_UNCOMPRESSED };
  const manifestText = await readEntry(manifestFile, budget);
  const manifest = parseManifest(manifestText);
  if (manifest.blocks.length > MAX_BLOCKS_PER_PACKAGE) {
    throw new BlockPackageError(
      `Package declares ${manifest.blocks.length} blocks; the cap is ${MAX_BLOCKS_PER_PACKAGE}.`,
      'too_large',
    );
  }

  const warnings: string[] = [];
  const importedBlocks: ImportedBlock[] = [];
  const importedAt = new Date().toISOString();

  const packageName = context.package_name_hint ?? manifest.name;

  for (const dir of manifest.blocks) {
    if (!isSafeDirName(dir)) {
      throw new BlockPackageError(`Unsafe block dir name "${dir}".`, 'unsafe');
    }
    const metaFile = zip.file(`${dir}/block.json`);
    if (!metaFile) {
      warnings.push(`Block "${dir}" listed in manifest but has no block.json — skipped.`);
      continue;
    }

    const metaText = await readEntry(metaFile, budget);
    const meta = parseBlockMeta(metaText, dir);

    const templateFile = zip.file(`${dir}/template.html`);
    const stylesFile = zip.file(`${dir}/styles.css`);
    const scriptFile = zip.file(`${dir}/script.js`);

    const template = templateFile ? await readEntry(templateFile, budget) : '';
    const styles = stylesFile ? await readEntry(stylesFile, budget) : '';
    const script = scriptFile ? await readEntry(scriptFile, budget) : '';

    // Flat id — datastore lists docs directly in a dir; a slash would
    // route the write into a subcollection invisible to listDocs.
    // Re-importing the same package overwrites the same id; package
    // provenance is preserved in `imported_from`.
    const blockId = slugify(meta.name);
    const blockType: BlockType = {
      id: blockId,
      name: meta.name,
      label: meta.label,
      ...(meta.description !== undefined ? { description: meta.description } : {}),
      icon: meta.icon,
      category: meta.category,
      container: meta.container,
      slot_count: meta.slot_count,
      slot_labels: meta.slot_labels,
      ...(meta.item_compatible !== undefined ? { item_compatible: meta.item_compatible } : {}),
      ...(meta.expand_to !== undefined ? { expand_to: meta.expand_to } : {}),
      schema: meta.schema,
      ...(meta.composition !== undefined ? { composition: meta.composition } : {}),
      ...(meta.css_scope === 'block' ? { css_scope: 'block' as const } : {}),
      template: template || undefined,
      styles: styles || undefined,
      script: script || undefined,
      origin: 'third_party',
      imported_from: {
        package_name: packageName,
        version: manifest.version,
        imported_at: importedAt,
      },
      created_at: importedAt,
    };
    importedBlocks.push({ id: blockId, block_type: blockType });
  }

  return { manifest, blocks: importedBlocks, warnings };
}

// ─── Validation primitives ───────────────────────────────────────────────

function assertSafePath(name: string): void {
  // JSZip preserves zip entries' paths verbatim. Reject anything that
  // could escape the implied root.
  if (name.startsWith('/')) throw new BlockPackageError(`Absolute path entry "${name}".`, 'unsafe');
  if (name.includes('..')) throw new BlockPackageError(`Path traversal in entry "${name}".`, 'unsafe');
  if (name.includes('\\')) throw new BlockPackageError(`Backslash in entry "${name}".`, 'unsafe');
  if (/[\x00-\x1f]/.test(name)) throw new BlockPackageError(`Control chars in entry "${name}".`, 'unsafe');
}

function isSafeDirName(dir: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(dir);
}

interface Budget { left: number }

/** Read one file as UTF-8 text, refusing as soon as it passes MAX_FILE_SIZE or the package total. */
async function readEntry(file: JSZip.JSZipObject, budget: Budget): Promise<string> {
  let total = 0;
  const bytes = await inflateZipEntry(file, chunk => {
    total += chunk;
    budget.left -= chunk;
    if (total > MAX_FILE_SIZE) return new BlockPackageError(`"${file.name}" exceeds ${MAX_FILE_SIZE} bytes.`, 'too_large');
    if (budget.left < 0) return new BlockPackageError(`Total uncompressed size exceeds ${MAX_TOTAL_UNCOMPRESSED} bytes.`, 'too_large');
    return undefined;
  }).catch((error: Error) => {
    throw error instanceof BlockPackageError ? error : new BlockPackageError(`Could not read "${file.name}": ${error.message}`, 'invalid');
  });
  return new TextDecoder().decode(bytes);
}

function parseManifest(text: string): PackageManifest {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new BlockPackageError(`manifest.json is not valid JSON: ${(e as Error).message}`, 'invalid');
  }
  if (!json || typeof json !== 'object') {
    throw new BlockPackageError('manifest.json must be an object.', 'invalid');
  }
  const m = json as Partial<PackageManifest>;
  if (typeof m.name !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(m.name)) {
    throw new BlockPackageError(
      'manifest.name must be a lowercase kebab-/underscore-case string (1-64 chars).',
      'invalid',
    );
  }
  if (typeof m.version !== 'string' || !/^[\w.+-]{1,32}$/.test(m.version)) {
    throw new BlockPackageError('manifest.version must be a 1-32 char version string.', 'invalid');
  }
  if (!Array.isArray(m.blocks) || m.blocks.some((b) => typeof b !== 'string')) {
    throw new BlockPackageError('manifest.blocks must be an array of strings.', 'invalid');
  }
  return {
    name: m.name,
    version: m.version,
    blocks: m.blocks,
    description: typeof m.description === 'string' ? m.description : undefined,
    author: typeof m.author === 'string' ? m.author : undefined,
  };
}

function parseBlockMeta(text: string, dir: string): {
  name: string;
  label: string;
  description?: string;
  icon?: string;
  category: BlockType['category'];
  container: BlockType['container'];
  slot_count?: number;
  slot_labels?: string[];
  item_compatible?: boolean;
  expand_to?: BlockType['expand_to'];
  schema: FieldDefinition[];
  composition?: BlockType['composition'];
  css_scope?: 'block';
} {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new BlockPackageError(
      `block.json in "${dir}" is not valid JSON: ${(e as Error).message}`,
      'invalid',
    );
  }
  if (!json || typeof json !== 'object') {
    throw new BlockPackageError(`block.json in "${dir}" must be an object.`, 'invalid');
  }
  const m = json as Record<string, unknown>;
  const name = typeof m.name === 'string' ? m.name : dir;
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) {
    throw new BlockPackageError(
      `block.json "name" in "${dir}" must be lowercase kebab/underscore (1-64 chars).`,
      'invalid',
    );
  }
  const label = typeof m.label === 'string' && m.label.length > 0 ? m.label : name;
  const category = m.category as BlockType['category'];
  if (!['layout', 'content', 'media', 'custom'].includes(category)) {
    throw new BlockPackageError(
      `block.json "category" in "${dir}" must be one of layout|content|media|custom.`,
      'invalid',
    );
  }
  const container = m.container ?? false;
  if (container !== true && container !== false && container !== 'slots' && container !== 'repeater' && container !== 'conditional') {
    throw new BlockPackageError(
      `block.json "container" in "${dir}" must be true | false | "slots" | "repeater" | "conditional".`,
      'invalid',
    );
  }
  if (container === 'slots') {
    if (typeof m.slot_count !== 'number' || m.slot_count < 1 || m.slot_count > 8) {
      throw new BlockPackageError(
        `block.json "slot_count" in "${dir}" must be 1-8 when container="slots".`,
        'invalid',
      );
    }
  }
  if (!Array.isArray(m.schema)) {
    throw new BlockPackageError(`block.json "schema" in "${dir}" must be an array.`, 'invalid');
  }
  return {
    name,
    label,
    icon: typeof m.icon === 'string' ? m.icon : undefined,
    category,
    container: container as BlockType['container'],
    slot_count: typeof m.slot_count === 'number' ? m.slot_count : undefined,
    slot_labels: Array.isArray(m.slot_labels)
      ? (m.slot_labels.filter((l) => typeof l === 'string') as string[])
      : undefined,
    schema: m.schema as FieldDefinition[],
    // Checked by the shared validator on import; passed through as written.
    ...(typeof m.description === 'string' ? { description: m.description } : {}),
    ...(m.item_compatible !== undefined ? { item_compatible: m.item_compatible as boolean } : {}),
    ...(m.expand_to !== undefined ? { expand_to: m.expand_to as BlockType['expand_to'] } : {}),
    ...(m.composition !== undefined ? { composition: m.composition as BlockType['composition'] } : {}),
    ...(m.css_scope === 'block' ? { css_scope: 'block' as const } : {}),
  };
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '');
}
