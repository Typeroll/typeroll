import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { jsonDigest, priorPublicationView, republicationCopy, PRIOR_PUBLICATION_FIELDS } from '../../lib/publishing/publication-identity';

/** The publication identity as freezing computed it before jsonDigest. */
const stringifiedDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value) as string).digest('hex');

/** Deterministic pseudo-random numbers, so a failure reproduces. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STRINGS = ['', 'plain', 'Åäö Sundsvall', '日本語', 'emoji 🎉 pair', 'lone \ud800 high', 'lone \udc00 low', 'quote " and \\ backslash', 'line\nbreak\ttab\u0000nul',
  '\u2028\u2029 separators', '</script>', 'a'.repeat(70_000)];

function randomValue(next: () => number, depth: number): unknown {
  const pick = <T>(items: T[]) => items[Math.floor(next() * items.length)];
  const kind = depth > 5 ? Math.floor(next() * 7) : Math.floor(next() * 11);
  switch (kind) {
    case 0: return null;
    case 1: return next() < 0.5;
    case 2: return pick([0, -0, 1.5, -42, 1e21, 5e-324, Number.MAX_SAFE_INTEGER, NaN, Infinity, -Infinity]);
    case 3: case 4: return pick(STRINGS);
    case 5: return pick([undefined, () => 1, Symbol('s')]);
    case 6: return pick([new Date(Date.UTC(2026, 11, 17)), new Number(3), new String('boxed'), new Boolean(false)]);
    case 7: case 8: {
      const length = Math.floor(next() * 6), array: unknown[] = [];
      for (let i = 0; i < length; i++) array.push(randomValue(next, depth + 1));
      if (next() < 0.1) array.length += 2; // holes
      return array;
    }
    default: {
      const object: Record<string, unknown> = next() < 0.1 ? Object.create(null) : {};
      const keys = ['id', 'title', '10', '2', 'Ä', '🎉', '__proto__', 'toString', 'undefined', 'a b'];
      const count = Math.floor(next() * 6);
      for (let i = 0; i < count; i++) Object.defineProperty(object, pick(keys), { value: randomValue(next, depth + 1), enumerable: true, writable: true, configurable: true });
      return object;
    }
  }
}

/** A frozen publication shaped like a real one: pages with blocks, media with variants shared with the manifest, history. */
function representativePublication(pages: number, media: number) {
  const entries = Array.from({ length: media }, (_, i) => ({
    id: `media_${i}`, filename: `bild-${i}-åäö.gif`, mime_type: 'image/gif', alt_text: i % 3 ? `Bild ${i} – Sundsvall` : undefined, title: null,
    cdn_url: `https://media.example.se/site/${i}.gif`, variants: Array.from({ length: 6 }, (_, v) => ({ width: 320 * (v + 1), cdn_url: `https://media.example.se/site/${i}.v3.w${320 * (v + 1)}.webp` })),
    aliases: [{ url: `https://www.example.se/media/${i}.gif`, key: `site/${i}.gif` }], sha256: createHash('sha256').update(String(i)).digest('hex'), size_bytes: 1000 + i,
  }));
  return {
    version_id: 'main', site: { id: 'site', name: 'Northfield FC', domain: 'www.example.se' }, settings: { trailing_slash: 'always', colors: { background: '#fff' } },
    pages: Array.from({ length: pages }, (_, i) => ({ id: `page_${i}`, slug: `sida-${i}`, title: `Sida ${i} 🎉`, status: 'published', fields: { ingress: `Text ${i}`, empty: undefined },
      blocks: [{ type: 'hero', props: { image: entries[i % media]?.cdn_url, heading: 'Välkommen' } }, { type: 'text', props: { html: `<p>Stycke ${i}\u2028</p>` } }] })),
    media: entries, media_manifest: { delivery: 'r2', media_host: 'media.example.se', entries: entries.slice() },
    redirects: [{ id: 'r1', from_path: '/gammal', to_path: '/ny', status_code: 301 }],
    source_impact_snapshot: { protocol: 2, entries: Array.from({ length: pages }, (_, i) => ({ kind: 'page', id: `page_${i}`, hash: String(i) })) },
    media_preparation_scope: { recipe: 'v3', scope: 'abc', total: media, reused: true, cursor: media },
    published_at: '2026-12-17T10:00:00.000Z', publication_id: 'old', core_commit: 'sha',
  } as Record<string, any>;
}

/** The value the runners hash, built the same way. */
const stableOf = (frozen: Record<string, any>, extra: Record<string, unknown> = {}) => ({ ...frozen,
  media_preparation_scope: { ...frozen.media_preparation_scope, reused: undefined, cursor: undefined }, published_at: undefined, publication_id: undefined, ...extra });

describe('jsonDigest', () => {
  it('equals the digest of JSON.stringify for edge-case values', () => {
    const withToJSON = { toJSON: (key: string) => `key:${key}` };
    const nestedToJSON = { toJSON: () => ({ toJSON: () => 'inner', plain: 1 }) };
    const array = Object.assign([1, 2], { toJSON: () => 'array toJSON' });
    const values: unknown[] = [
      {}, [], { a: undefined }, { a: undefined, b: 1, c: undefined }, [undefined, () => 1, Symbol('s')], { s: Symbol('s'), f() { return 1; } },
      { '10': 1, '2': 2, b: 3, a: 4, '-1': 5, '01': 6 }, { nested: [[1, [2, [3, [4, [5]]]]], { deep: { deeper: { deepest: [{ x: 'ü' }] } } }] },
      { unicode: '🎉 Åäö 日本 \ud800 \udfff', 'nyckel 🎉': 'värde', '\u2028': '\u2029' },
      { date: new Date(Date.UTC(2026, 0, 1)), boxed: [new Number(1), new String('s'), new Boolean(true)], numbers: [NaN, -0, Infinity, 1e-7] },
      { a: withToJSON, list: [withToJSON, withToJSON], nested: { b: withToJSON, deeper: { c: withToJSON } } },
      { nestedToJSON, array, inner: { array } }, [withToJSON, { toJSON: () => undefined }], { gone: { toJSON: () => undefined }, kept: 1 },
      Object.assign(Object.create(null), { a: 1, b: { c: undefined } }), { map: new Map([[1, 2]]), set: new Set([1]), instance: new (class { x = 1; })() },
      Object.defineProperty({}, '__proto__', { value: { polluted: true }, enumerable: true }), { holes: [, 1, , 2] }, // eslint-disable-line no-sparse-arrays
      { long: 'x'.repeat(200_000), many: Array.from({ length: 5000 }, (_, i) => ({ i, s: `ä${i}` })) },
      'top-level string', 42, null, true, [1, 'two', { three: 3 }], withToJSON, new Date(0),
    ];
    for (const value of values) expect(jsonDigest(value)).toBe(stringifiedDigest(value));
  });

  it('equals the digest of JSON.stringify for random values', () => {
    const next = random(20261217);
    for (let i = 0; i < 2000; i++) {
      const value = { root: randomValue(next, 0), list: [randomValue(next, 1), randomValue(next, 1)], member: randomValue(next, 0) };
      expect(jsonDigest(value)).toBe(stringifiedDigest(value));
    }
  });

  it('gives the publication id freezing gave before for a representative publication', () => {
    const frozen = representativePublication(300, 120);
    expect(jsonDigest(stableOf(frozen))).toBe(stringifiedDigest(stableOf(frozen)));
    expect(jsonDigest(stableOf(frozen, { domain_transition_id: 'job_1' }))).toBe(stringifiedDigest(stableOf(frozen, { domain_transition_id: 'job_1' })));
    // Pinned: the identity of this exact publication must never change.
    const pinned = '0c107e6b76b207b217d46bb60f2f3de3fccd3b4b40ca14c23fa67c6d6fad6525';
    expect(stringifiedDigest(stableOf(representativePublication(3, 2)))).toBe(pinned);
    expect(jsonDigest(stableOf(representativePublication(3, 2)))).toBe(pinned);
  });

  it('fails where JSON.stringify fails', () => {
    const cycle: Record<string, unknown> = { a: { b: {} } };
    (cycle.a as any).b.c = cycle;
    expect(() => JSON.stringify(cycle)).toThrow(TypeError);
    expect(() => jsonDigest(cycle)).toThrow(TypeError);
    expect(() => jsonDigest({ big: 1n })).toThrow(TypeError);
    expect(() => jsonDigest(undefined)).toThrow(TypeError);
  });
});

describe('priorPublicationView', () => {
  it('keeps exactly the fields freezing reads, by reference', () => {
    const snapshot = representativePublication(5, 3);
    snapshot.retained_media_manifests = [{ entries: [] }];
    snapshot.reference_mapping = { format: 1, media: [], website_origins: [] };
    const view = priorPublicationView(snapshot)! as Record<string, unknown>;
    expect(Object.keys(view).sort()).toEqual(PRIOR_PUBLICATION_FIELDS.filter(key => Object.hasOwn(snapshot, key)).sort());
    for (const key of Object.keys(view)) expect(view[key]).toBe(snapshot[key]);
    expect(view.pages).toBeUndefined();
    expect(view.media).toBeUndefined();
    expect(priorPublicationView(null)).toBeNull();
    expect(priorPublicationView(undefined)).toBeNull();
  });
});

describe('republicationCopy', () => {
  it('equals structuredClone of the snapshot, key order and shared media entries included', () => {
    const snapshot = representativePublication(20, 8);
    Object.defineProperty(snapshot, '__proto__', { value: { kept: true }, enumerable: true, writable: true, configurable: true });
    const expected = structuredClone(snapshot);
    const copy = republicationCopy(snapshot);
    expect(JSON.stringify(copy)).toBe(JSON.stringify(expected));
    expect(Object.keys(copy)).toEqual(Object.keys(snapshot));
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    // Entries the snapshot shares between media and the manifest stay shared, as with structuredClone.
    expect(copy.media[0]).toBe(copy.media_manifest.entries[0]);
    expect(copy.media).not.toBe(copy.media_manifest.entries);
  });

  it('never lets a change to the copy reach the fields freezing still reads from the previous publication', () => {
    const snapshot = representativePublication(4, 3);
    const view = priorPublicationView(snapshot)! as Record<string, any>;
    const before = JSON.stringify(view);
    const copy = republicationCopy(snapshot);
    for (const key of PRIOR_PUBLICATION_FIELDS) if (copy[key] && typeof copy[key] === 'object') expect(copy[key]).not.toBe(view[key]);
    copy.media[0].alt_text = 'changed';
    copy.media_manifest.entries.push({ id: 'new' });
    copy.source_impact_snapshot.entries.length = 0;
    copy.media_preparation_scope.total = -1;
    copy.settings.sitewide_noindex = true;
    copy.pages[0].title = 'changed';
    expect(JSON.stringify(view)).toBe(before);
  });
});
