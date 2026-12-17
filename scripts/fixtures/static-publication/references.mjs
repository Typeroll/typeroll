const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mediaBoundary = '(?=[?#\\s"\'<>),\\]\\\\]|$)';
const originBoundary = '(?=[/?#\\s"\'<>),\\]\\\\]|$)';

/** Match the source once instead of rescanning it for each library URL. */
export function findReferences(text, references) {
  const keys = [...new Set(references)].filter(Boolean).sort((a, b) => b.length - a.length || a.localeCompare(b));
  if (!keys.length) return new Set();
  const pattern = new RegExp(`(?:${keys.map(escape).join('|')})${mediaBoundary}`, 'g');
  return new Set([...text.matchAll(pattern)].map(match => match[0]));
}

/** Compile once per publication, never once per field/alias pair. Do not cascade replacements. */
export function replaceReferences(value, replacements, { origins = false, skipCanonical = !origins } = {}) {
  const entries = [...replacements].filter(([from, to]) => from && from !== to).sort(([a], [b]) => b.length - a.length || a.localeCompare(b));
  if (!entries.length) return value;
  const targets = new Map(entries);
  const pattern = new RegExp(`(?:${entries.map(([from]) => escape(from)).join('|')})${origins ? originBoundary : mediaBoundary}`, 'g');
  const visit = (input, field = '') => {
    if (typeof input === 'string') return skipCanonical && field === 'canonical_url' ? input : input.replace(pattern, from => targets.get(from));
    if (Array.isArray(input)) return input.map(item => visit(item));
    if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).map(([key, item]) => [key, visit(item, key)]));
    return input;
  };
  return visit(value);
}

/**
 * A replacer that gives exactly what replaceReferences' alternation gives:
 * scanning left to right, at each position the longest key that starts there
 * and is followed by the boundary wins, and scanning goes on after it. One
 * regular expression of thousands of alternatives tried at every position of
 * a large Site's text took minutes; this finds candidate positions by the
 * keys' first characters and looks the keys up by length.
 */
const PREFIX_LENGTH = 8;
function boundaryReplacer(replacements, boundary) {
  const entries = [...replacements].filter(([from, to]) => from && from !== to).sort(([a], [b]) => b.length - a.length || a.localeCompare(b));
  if (!entries.length) return null;
  const targets = new Map(entries), groups = new Map();
  for (const [from] of entries) {
    const prefix = from.slice(0, PREFIX_LENGTH), lengths = groups.get(prefix) ?? [];
    if (!lengths.includes(from.length)) lengths.push(from.length);
    groups.set(prefix, lengths);
  }
  for (const lengths of groups.values()) lengths.sort((a, b) => b - a);
  const prefixLengths = [...new Set([...groups.keys()].map(prefix => prefix.length))].sort((a, b) => b - a);
  const candidates = new RegExp([...groups.keys()].sort((a, b) => b.length - a.length || a.localeCompare(b)).map(escape).join('|'), 'g');
  // The boundary's character class, `(?=[...]|$)`: one following code unit, or the end of the text.
  const follows = new RegExp(boundary.slice(3, boundary.lastIndexOf('|$)')));
  const ends = (text, end) => end === text.length || follows.test(text[end]);
  return text => {
    let output = '', copied = 0;
    candidates.lastIndex = 0;
    for (let match; (match = candidates.exec(text));) {
      const at = match.index;
      let found = null;
      const lengths = prefixLengths.length === 1 ? groups.get(match[0])
        : [...new Set(prefixLengths.flatMap(length => groups.get(text.slice(at, at + length)) ?? []))].sort((a, b) => b - a);
      for (const length of lengths ?? []) {
        if (at + length > text.length) continue;
        const key = text.slice(at, at + length);
        if (targets.has(key) && ends(text, at + length)) { found = key; break; }
      }
      if (found === null) { candidates.lastIndex = at + 1; continue; }
      output += text.slice(copied, at) + targets.get(found);
      copied = at + found.length; candidates.lastIndex = copied;
    }
    return copied ? output + text.slice(copied) : text;
  };
}

const PRIVATE_MEDIA = /\/api\/sites\/[a-zA-Z0-9_%.-]+\/media\/[a-zA-Z0-9_%.-]+\/content(?=[?#\s"'<>),\]\\]|$)/;
// The same test as on the whole serialized publication: no match can span two JSON strings.
const privateMedia = text => text.includes('/api/sites/') && PRIVATE_MEDIA.test(JSON.stringify(text));

/**
 * The value resolvePublicationReferences returns, for the frozen build. Values
 * that no reference changes are shared with the input instead of copied, so the
 * caller must not use or change the input afterwards. Both replacements run in
 * one pass over each string, in the same order and with the same rules.
 */
export function resolveFrozenPublicationReferences(publication) {
  const mapping = publication.reference_mapping;
  if (!mapping) return publication;
  if (mapping.format !== 1 || !Array.isArray(mapping.media) || !Array.isArray(mapping.website_origins)) throw Error('Invalid publication reference mapping');
  const { reference_mapping: ignored, ...source } = publication;
  void ignored;
  for (const pair of mapping.media) if (!Array.isArray(pair) || pair.length !== 2 || pair.some(value => typeof value !== 'string')) throw Error('Invalid publication media mapping');
  const { media, media_manifest, retained_media_manifests, source_impact_snapshot, ...body } = source;
  const target = new URL(publication.site_url).origin;
  const mediaReplace = boundaryReplacer(mapping.media, mediaBoundary);
  const originReplace = boundaryReplacer(mapping.website_origins.map(value => [new URL(value).origin, target]), originBoundary);
  let unresolved = false;
  const visit = (input, field = '') => {
    if (typeof input === 'string') {
      let output = input;
      if (mediaReplace && field !== 'canonical_url') output = mediaReplace(output);
      if (originReplace) output = originReplace(output);
      if (!unresolved && privateMedia(output)) unresolved = true;
      return output;
    }
    if (Array.isArray(input)) {
      let copy = null;
      for (let index = 0; index < input.length; index++) {
        const item = visit(input[index]);
        if (item !== input[index]) (copy ??= input.slice())[index] = item;
      }
      return copy ?? input;
    }
    if (input && typeof input === 'object') {
      let changed = false;
      const entries = Object.entries(input).map(([key, item]) => {
        if (!unresolved && privateMedia(key)) unresolved = true;
        const next = visit(item, key);
        if (next !== item) changed = true;
        return [key, next];
      });
      return changed ? Object.fromEntries(entries) : input;
    }
    return input;
  };
  const resolved = visit(body);
  if (unresolved) throw Error('Publication contains unresolved private media');
  return { ...resolved, media, media_manifest, retained_media_manifests, source_impact_snapshot };
}

/** The generated repository carries every input; resolving references never calls the CMS. */
export function resolvePublicationReferences(publication) {
  const mapping = publication.reference_mapping;
  if (!mapping) return publication;
  if (mapping.format !== 1 || !Array.isArray(mapping.media) || !Array.isArray(mapping.website_origins)) throw Error('Invalid publication reference mapping');
  const { reference_mapping: ignored, ...source } = publication;
  void ignored;
  for (const pair of mapping.media) if (!Array.isArray(pair) || pair.length !== 2 || pair.some(value => typeof value !== 'string')) throw Error('Invalid publication media mapping');
  const { media, media_manifest, retained_media_manifests, source_impact_snapshot, ...body } = source;
  const content = replaceReferences(body, mapping.media);
  const target = new URL(publication.site_url).origin;
  const origins = mapping.website_origins.map(value => [new URL(value).origin, target]);
  // Storage manifests describe exact frozen object paths and aliases, not authored links.
  const authored = content;
  const resolved = replaceReferences(authored, origins, { origins: true });
  if (/\/api\/sites\/[a-zA-Z0-9_%.-]+\/media\/[a-zA-Z0-9_%.-]+\/content(?=[?#\s"'<>),\]\\]|$)/.test(JSON.stringify(resolved))) throw Error('Publication contains unresolved private media');
  return { ...resolved, media, media_manifest, retained_media_manifests, source_impact_snapshot };
}
