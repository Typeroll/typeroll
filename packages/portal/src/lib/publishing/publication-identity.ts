import { createHash } from 'node:crypto';

/**
 * Memory-lean helpers for freezing a publication.
 *
 * A large site's frozen publication is tens of MB of JSON. Freezing used to
 * hold several whole copies at once: the previous snapshot, a deep clone of it
 * for a domain republication, and the `JSON.stringify` text (plus its UTF-8
 * copy) hashed for the publication id. These helpers produce exactly the same
 * values without those copies; each function states its guarantee.
 */

/** Containers this deep (the root is 0) are written member by member; deeper values are serialized whole. */
const STREAMED_DEPTH = 2;
/** Text gathered before it is handed to the hash: large enough to keep calls few, small next to any site. */
const HASH_BUFFER_CHARACTERS = 1 << 16;

/**
 * `sha256(JSON.stringify(value))` as lowercase hex, without building the whole
 * text. The same text is produced piece by piece (members in `Object.keys`
 * order, omitted members and `null` array slots as `JSON.stringify` writes
 * them, `toJSON` called with the same key) and hashed incrementally. A piece is
 * at most one value at depth 3 (one field of a page, one media manifest entry),
 * so peak memory beyond the value is that piece plus a small buffer.
 *
 * Pieces are complete JSON tokens and `JSON.stringify` escapes lone surrogates,
 * so hashing their UTF-8 bytes in sequence equals hashing the UTF-8 bytes of the
 * whole text. Throws where `JSON.stringify` throws (cycles, BigInt); a value
 * `JSON.stringify` writes as `undefined` throws like `digest(undefined)` did.
 */
export function jsonDigest(value: unknown): string {
  const hash = createHash('sha256');
  if (!streamable(value)) {
    const text = JSON.stringify(value);
    if (text === undefined) throw new TypeError('A publication identity must be JSON');
    return hash.update(text, 'utf8').digest('hex');
  }
  let parts: string[] = [], length = 0;
  const write = (text: string) => {
    parts.push(text);
    length += text.length;
    if (length >= HASH_BUFFER_CHARACTERS) flush();
  };
  const flush = () => {
    if (!parts.length) return;
    hash.update(parts.length === 1 ? parts[0] : parts.join(''), 'utf8');
    parts = [];
    length = 0;
  };
  writeContainer(value, 0, write);
  flush();
  return hash.digest('hex');
}

type Container = Record<string, unknown> | unknown[];

const hasToJSON = (value: object) => typeof (value as { toJSON?: unknown }).toJSON === 'function';

/** An array or an ordinary object that `JSON.stringify` serializes by its own members (no `toJSON`, no boxed primitive). */
function streamable(value: unknown): value is Container {
  if (value === null || typeof value !== 'object' || hasToJSON(value)) return false;
  if (Array.isArray(value)) return true;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * A member's JSON text exactly as `JSON.stringify` writes it inside its holder,
 * or `undefined` when it is omitted. `toJSON` receives the member's key there,
 * so a value with `toJSON` is serialized under the same key in a one-member
 * object and cut out of it.
 */
function memberText(key: string, value: unknown): string | undefined {
  if ((typeof value === 'object' && value !== null) || typeof value === 'function' || typeof value === 'bigint') {
    if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
      const holder: Record<string, unknown> = {};
      Object.defineProperty(holder, key, { value, writable: true, enumerable: true, configurable: true });
      const text = JSON.stringify(holder);
      const prefix = `{${JSON.stringify(key)}:`;
      return text.length > prefix.length + 1 ? text.slice(prefix.length, -1) : undefined;
    }
  }
  return JSON.stringify(value);
}

function writeContainer(container: Container, depth: number, write: (text: string) => void) {
  const member = (key: string, value: unknown): boolean => {
    if (depth < STREAMED_DEPTH && streamable(value)) { writeContainer(value, depth + 1, write); return true; }
    const text = memberText(key, value);
    if (text === undefined) return false;
    write(text);
    return true;
  };
  if (Array.isArray(container)) {
    write('[');
    for (let i = 0; i < container.length; i++) {
      if (i) write(',');
      if (!member(String(i), container[i])) write('null');
    }
    write(']');
    return;
  }
  write('{');
  let first = true;
  for (const key of Object.keys(container)) {
    const value = container[key];
    // Omitted members (undefined, functions, symbols) never start with a separator.
    if (!(depth < STREAMED_DEPTH && streamable(value))) {
      const text = memberText(key, value);
      if (text === undefined) continue;
      write(`${first ? '' : ','}${JSON.stringify(key)}:`);
      write(text);
    } else {
      write(`${first ? '' : ','}${JSON.stringify(key)}:`);
      writeContainer(value, depth + 1, write);
    }
    first = false;
  }
  write('}');
}

/**
 * The fields of the previous publication that freezing reads after the new
 * content is projected. Everything else (pages, records, menus, templates, the
 * top-level media list, ...) is released as soon as the snapshot is read, so a
 * large site's previous pages are not held next to its new ones.
 *
 * Typed so that reading any other field of the view is a compile error: add the
 * field here when freezing starts to need it.
 */
export const PRIOR_PUBLICATION_FIELDS = [
  'core_commit', 'extension_markup', 'extensions', 'site_url', 'reference_mapping', 'media_manifest', 'retained_media_manifests',
  'media_replacement_redirects', 'removed_page_redirects', 'media_preparation_scope', 'source_impact_snapshot', 'transport_compression', 'theme_fonts',
] as const;
export type PriorPublication = { readonly [K in typeof PRIOR_PUBLICATION_FIELDS[number]]?: any };

/** The view of a previous snapshot that freezing keeps (see PRIOR_PUBLICATION_FIELDS); null stays null. */
export function priorPublicationView(snapshot: Record<string, any> | null | undefined): PriorPublication | null {
  if (!snapshot) return null;
  const view: Record<string, unknown> = {};
  for (const key of PRIOR_PUBLICATION_FIELDS) if (Object.hasOwn(snapshot, key)) view[key] = snapshot[key];
  return view as PriorPublication;
}

/** Deep-copied by republicationCopy: what the prior view keeps, and `media`, whose entries a snapshot may share with the media manifest. */
const COPIED_FIELDS = new Set<string>([...PRIOR_PUBLICATION_FIELDS, 'media']);

/**
 * The starting value of a domain republication: equal to `structuredClone(snapshot)`
 * (same keys in the same order, same JSON), but only the fields freezing still
 * reads from the previous publication (PRIOR_PUBLICATION_FIELDS, plus `media`)
 * are copied; they are cloned together, so entries shared between `media` and
 * `media_manifest.entries` stay shared as before. Every other field is taken
 * over from the snapshot. Nothing reads those fields of the snapshot afterwards
 * (the caller keeps only priorPublicationView), so changing them through the new
 * publication is safe, and the snapshot itself must not be used again.
 */
export function republicationCopy(snapshot: Record<string, any>): Record<string, any> {
  const copied: Record<string, unknown> = {};
  for (const key of Object.keys(snapshot)) if (COPIED_FIELDS.has(key)) copied[key] = snapshot[key];
  const clone = structuredClone(copied);
  const result: Record<string, any> = {};
  for (const key of Object.keys(snapshot)) define(result, key, COPIED_FIELDS.has(key) ? clone[key] : snapshot[key]);
  return result;
}

/** Sets an own property like JSON.parse does, also for a key such as `__proto__`. */
const define = (target: Record<string, unknown>, key: string, value: unknown) =>
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
