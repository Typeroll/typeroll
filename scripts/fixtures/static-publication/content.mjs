/**
 * Sorted keys and indentation keep the published history reviewable: a diff shows the
 * fields that changed instead of one rewritten line. Readers parse JSON, so the format
 * is free to change; sorting also makes the bytes independent of CMS key order.
 */
const ordered = (_, entry) => entry && typeof entry === 'object' && !Array.isArray(entry)
  ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]])) : entry;

export function stableJson(value) {
  return `${JSON.stringify(value, ordered, 2)}\n`;
}

/**
 * stableJson with one line per top-level field and per entry below it. A media
 * list of a few thousand entries is mostly indentation in stableJson and pushed
 * a large Site past the build source limit; here a diff still shows which entry
 * changed. Readers parse the same value with the same key order.
 */
export function compactStableJson(value) {
  const text = (entry, depth) => {
    if (depth >= 2 || !entry || typeof entry !== 'object' || typeof entry.toJSON === 'function') return JSON.stringify(entry, ordered);
    const inner = '  '.repeat(depth + 1), outer = '  '.repeat(depth);
    if (Array.isArray(entry)) return entry.length ? `[\n${entry.map(item => inner + (text(item, depth + 1) ?? 'null')).join(',\n')}\n${outer}]` : '[]';
    const fields = Object.keys(entry).sort().flatMap(key => {
      const field = text(entry[key], depth + 1);
      return field === undefined ? [] : [`${inner}${JSON.stringify(key)}: ${field}`];
    });
    return fields.length ? `{\n${fields.join(',\n')}\n${outer}}` : '{}';
  };
  return `${text(value, 0)}\n`;
}

/**
 * compactStableJson(value) in pieces, at most one entry below the second level
 * each: their concatenation is the same text. Measuring or hashing a large
 * publication.json this way never holds the whole text. Pieces never split a
 * string value, so each can be escaped or encoded on its own.
 */
export function* compactStableJsonParts(value) {
  const leaf = (entry, depth) => depth >= 2 || !entry || typeof entry !== 'object' || typeof entry.toJSON === 'function';
  function* text(entry, depth) {
    const inner = '  '.repeat(depth + 1), outer = '  '.repeat(depth);
    if (Array.isArray(entry)) {
      if (!entry.length) { yield '[]'; return; }
      for (const [index, item] of entry.entries()) {
        yield `${index ? ',\n' : '[\n'}${inner}`;
        if (leaf(item, depth + 1)) yield JSON.stringify(item, ordered) ?? 'null'; else yield* text(item, depth + 1);
      }
      yield `\n${outer}]`;
      return;
    }
    let fields = 0;
    for (const key of Object.keys(entry).sort()) {
      const field = leaf(entry[key], depth + 1) ? JSON.stringify(entry[key], ordered) : null;
      if (field === undefined) continue;
      yield `${fields++ ? ',\n' : '{\n'}${inner}${JSON.stringify(key)}: `;
      if (field === null) yield* text(entry[key], depth + 1); else yield field;
    }
    yield fields ? `\n${outer}}` : '{}';
  }
  if (leaf(value, 0)) yield `${JSON.stringify(value, ordered)}`; else yield* text(value, 0);
  yield '\n';
}

// Large derived data and the impact snapshot live in their own files, so
// publication.json stays small and unchanged parts keep their Git blobs. Fields
// that a build engine's own scripts read from publication.json (media,
// extensions, fonts, settings, reference mapping) stay in it: engines in
// customer accounts do not update with Core.
const SPLIT_FIELDS = ['source_impact_snapshot'];
const DERIVED_FILE_BYTES = 512 * 1024;
const fileSafe = value => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value) && !value.includes('..');

function* derivedEntries(derived, index) {
  // A list, not an object: stableJson sorts keys, and source order is part of the hashed data.
  for (const [source, records] of Object.entries(derived)) {
    if (!fileSafe(source)) throw Error('Invalid derived source identity');
    const names = [];
    // Key order is kept: the build hashes derived data into its public URL.
    const write = value => { const name = `content/derived/${source}/${String(names.length).padStart(4, '0')}.json`; names.push(name); return [name, `${JSON.stringify(value, null, 2)}\n`]; };
    if (!Array.isArray(records)) yield write(records);
    else {
      // Size-bounded parts: an edit to one record changes one part, the others keep their blobs.
      let part = [], size = 0;
      for (const record of records) {
        const bytes = Buffer.byteLength(JSON.stringify(record));
        if (part.length && size + bytes > DERIVED_FILE_BYTES) { yield write(part); part = []; size = 0; }
        part.push(record); size += bytes;
      }
      if (part.length || !names.length) yield write(part);
    }
    index.push({ source, array: Array.isArray(records), files: names });
  }
}

/**
 * Media split out of publication.json (`splitMedia`): `media` and the current
 * manifest's `entries` in pages of at most MEDIA_PAGE_ENTRIES, one entry per
 * line with sorted keys, as publication.json holds them. When the manifest
 * lists the same entries as `media` (as every frozen publication does), they
 * are stored once. Only a frozen renderer whose content.mjs has
 * restorePublicationMedia reads this form, and only build engines that claim
 * `source_parts` restore it before preparing media; others get the single file.
 */
export const MEDIA_PAGE_ENTRIES = 500;
const MEDIA_DIRECTORIES = { media: 'content/media', manifest_entries: 'content/media-manifest' };
/** One value as compact JSON with sorted keys, as publication.json holds a media entry; `null` for undefined, as in an array. */
export const sortedJson = entry => JSON.stringify(entry, ordered) ?? 'null';
const sameEntries = (left, right) => left === right || (left.length === right.length && left.every((entry, index) => sortedJson(entry) === sortedJson(right[index])));

function* mediaPages(list, directory) {
  const files = [];
  for (let start = 0; start < list.length; start += MEDIA_PAGE_ENTRIES) {
    const name = `${directory}/${String(files.length).padStart(4, '0')}.json`;
    files.push(name);
    yield [name, `[\n${list.slice(start, start + MEDIA_PAGE_ENTRIES).map(entry => `  ${sortedJson(entry)}`).join(',\n')}\n]\n`];
  }
  return { count: list.length, files };
}

function* splitMediaEntries(metadata, contentFiles) {
  const media = Array.isArray(metadata.media) && metadata.media.length ? metadata.media : null;
  const manifest = metadata.media_manifest && typeof metadata.media_manifest === 'object' && !Array.isArray(metadata.media_manifest) ? metadata.media_manifest : null;
  const entries = Array.isArray(manifest?.entries) && manifest.entries.length ? manifest.entries : null;
  if (!media && !entries) return;
  const index = {};
  if (media) { index.media = yield* mediaPages(media, MEDIA_DIRECTORIES.media); delete metadata.media; }
  if (entries) {
    index.manifest_entries = media && sameEntries(media, entries) ? 'media' : yield* mediaPages(entries, MEDIA_DIRECTORIES.manifest_entries);
    const { entries: _entries, ...rest } = manifest;
    metadata.media_manifest = rest;
  }
  contentFiles.media = index;
}

/**
 * The files of publicationContentFiles one at a time, publication.json last,
 * so a large Site's source can be written without holding every file. With
 * `deferMetadata`, publication.json is not yielded: the generator returns the
 * value it would hold, for compactStableJsonParts.
 */
export function* publicationContentEntries(publication, { splitMedia = false, deferMetadata = false } = {}) {
  const metadata = { ...publication }, contentFiles = {};
  if (metadata.derived && typeof metadata.derived === 'object' && !Array.isArray(metadata.derived) && Object.keys(metadata.derived).length) {
    const index = [];
    yield* derivedEntries(metadata.derived, index);
    contentFiles.derived = index;
    delete metadata.derived;
  }
  for (const field of SPLIT_FIELDS) {
    if (metadata[field] === undefined) continue;
    const name = `content/metadata/${field}.json`;
    yield [name, compactStableJson(metadata[field])];
    (contentFiles.metadata ??= {})[field] = name;
    delete metadata[field];
  }
  for (const kind of ['pages', 'partials', 'menus', 'pageTemplates', 'blockTypes', 'contentTypes']) {
    const records = metadata[kind];
    if (!Array.isArray(records)) continue;
    const names = [], seen = new Set();
    for (const record of records) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(record.id) || seen.has(record.id)) throw Error('Invalid publication record identity');
      seen.add(record.id);
      const name = `content/${kind}/${record.id}.json`;
      yield [name, stableJson(record)];
      names.push(name);
    }
    delete metadata[kind];
    contentFiles[kind] = names;
  }
  if (splitMedia) yield* splitMediaEntries(metadata, contentFiles);
  if (deferMetadata) return { ...metadata, content_files: contentFiles };
  yield ['publication.json', compactStableJson({ ...metadata, content_files: contentFiles })];
}

/** Stable per-record files keep a one-page edit from resending every page to Git. */
export function publicationContentFiles(publication, options = {}) {
  return Object.fromEntries(publicationContentEntries(publication, options));
}

const sortedKeys = value => Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));

/**
 * The publication.json of a source written with `splitMedia`, with `media` and
 * `media_manifest.entries` read back from their pages: the same value, key order
 * included, as the single publication.json holds. Media entries shared by both
 * lists are parsed twice, so the two lists never share objects. Anything else
 * is returned unchanged. Every page must be listed in the verified manifest.
 */
export async function restorePublicationMedia(metadata, readFile, manifest) {
  const index = metadata?.content_files?.media;
  if (index === undefined) return metadata;
  const { media: _media, ...contentFiles } = metadata.content_files;
  const invalid = () => Error('Invalid publication media index');
  if (!index || typeof index !== 'object' || Array.isArray(index) || Object.keys(index).some(key => !Object.hasOwn(MEDIA_DIRECTORIES, key)) ||
      Object.hasOwn(metadata, 'media') && index.media !== undefined || index.manifest_entries !== undefined && Object.hasOwn(metadata.media_manifest ?? {}, 'entries') ||
      index.manifest_entries !== undefined && (!metadata.media_manifest || typeof metadata.media_manifest !== 'object' || Array.isArray(metadata.media_manifest)) ||
      index.manifest_entries === 'media' && index.media === undefined) throw invalid();
  const read = async (list, directory) => {
    const pattern = new RegExp(`^${directory}/[0-9]{4,}\\.json$`);
    if (!list || typeof list !== 'object' || !Number.isSafeInteger(list.count) || list.count < 1 || !Array.isArray(list.files) || !list.files.length ||
        list.files.length !== Math.ceil(list.count / MEDIA_PAGE_ENTRIES) || new Set(list.files).size !== list.files.length) throw invalid();
    const entries = [];
    for (const [position, name] of list.files.entries()) {
      if (typeof name !== 'string' || !pattern.test(name) || !Object.hasOwn(manifest.files, name)) throw Error('Unverified publication media page');
      const page = JSON.parse(await readFile(name));
      if (!Array.isArray(page) || page.length !== Math.min(MEDIA_PAGE_ENTRIES, list.count - position * MEDIA_PAGE_ENTRIES)) throw invalid();
      for (const entry of page) entries.push(entry);
    }
    return entries;
  };
  const publication = { ...metadata, content_files: contentFiles };
  if (index.media !== undefined) publication.media = await read(index.media, MEDIA_DIRECTORIES.media);
  if (index.manifest_entries !== undefined) {
    const entries = index.manifest_entries === 'media' ? await read(index.media, MEDIA_DIRECTORIES.media) : await read(index.manifest_entries, MEDIA_DIRECTORIES.manifest_entries);
    publication.media_manifest = sortedKeys({ ...metadata.media_manifest, entries });
  }
  // publication.json lists its fields sorted (compactStableJson); restored fields take their places.
  return sortedKeys(publication);
}

export async function readPublicationContent(metadata, readFile, manifest) {
  metadata = await restorePublicationMedia(metadata, readFile, manifest);
  if (!metadata.content_files) return metadata;
  const { content_files: { derived, metadata: fields, ...index }, ...publication } = metadata;
  const verified = name => { if (typeof name !== 'string' || !Object.hasOwn(manifest.files, name)) throw Error('Unverified publication record'); return name; };
  if (derived !== undefined) {
    if (!Array.isArray(derived) || new Set(derived.map(entry => entry?.source)).size !== derived.length) throw Error('Invalid publication content index');
    publication.derived = {};
    for (const entry of derived) {
      const source = entry?.source;
      if (typeof source !== 'string' || !fileSafe(source) || !Array.isArray(entry?.files) || !entry.files.length || entry.files.some(name => typeof name !== 'string' || !name.startsWith(`content/derived/${source}/`) || !/^content\/derived\/[a-zA-Z0-9._-]+\/[0-9]{4}\.json$/.test(name))) throw Error('Invalid publication content index');
      const parts = [];
      for (const name of entry.files) parts.push(JSON.parse(await readFile(verified(name))));
      publication.derived[source] = entry.array ? parts.flat() : parts[0];
    }
  }
  for (const [field, name] of Object.entries(fields ?? {})) {
    if (!SPLIT_FIELDS.includes(field) || name !== `content/metadata/${field}.json`) throw Error('Invalid publication content index');
    publication[field] = JSON.parse(await readFile(verified(name)));
  }
  for (const [kind, names] of Object.entries(index)) {
    if (!['pages', 'partials', 'menus', 'pageTemplates', 'blockTypes', 'contentTypes'].includes(kind) || !Array.isArray(names) || new Set(names).size !== names.length) throw Error('Invalid publication content index');
    publication[kind] = [];
    // Keep large exports below the host's open-file limit.
    for (let offset = 0; offset < names.length; offset += 32) publication[kind].push(...await Promise.all(names.slice(offset, offset + 32).map(async name => {
      if (typeof name !== 'string' || !new RegExp(`^content/${kind}/[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}\\.json$`).test(name) || !Object.hasOwn(manifest.files, name)) throw Error('Unverified publication record');
      const record = JSON.parse(await readFile(name));
      if (name !== `content/${kind}/${record.id}.json`) throw Error('Publication record identity mismatch');
      return record;
    })));
  }
  return publication;
}
