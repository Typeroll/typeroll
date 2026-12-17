// Build scripts at large-Site scale (tens of thousands of pages and media entries): reference resolution and
// media-role and share-image lookups use maps instead of repeated scans. The rendered output of every Site must
// stay byte-identical, so each lookup is checked against the linear search it replaces, on generated inputs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveFrozenPublicationReferences, resolvePublicationReferences } from './fixtures/static-publication/references.mjs';
import { isSelectedShareImage, isSiteIconEntry, matchesShareEntry, mappedMediaUrl, shareImageSources } from './fixtures/static-publication/media-roles.mjs';
import { shareDerivativeSource, writeShareImages } from './fixtures/static-publication/share-images.mjs';

/** A small deterministic generator, so every run checks the same cases. */
function random(seed) {
  let state = seed >>> 0;
  const next = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
  return { next, int: n => Math.floor(next() * n), pick: list => list[Math.floor(next() * list.length)] };
}

// The functions as they were, before lookups: the oracle each new lookup must agree with.
const linearMapped = (publication, raw) => publication.reference_mapping?.media?.find(([from]) => from === raw)?.[1] ?? raw;
function linearMatches(publication, entry, raw) {
  const url = linearMapped(publication, raw);
  if (entry.cdn_url === url || entry.public_path === url || entry.aliases?.some(alias => alias.url === url)) return true;
  try { return Boolean(publication.site_url) && new URL(entry.public_path, publication.site_url).href === url; } catch { return false; }
}
const linearSelected = (publication, entry) => entry.share_source === true || [...shareImageSources(publication)].some(source => linearMatches(publication, entry, source));
function linearIcon(publication, entry) {
  return [publication.settings?.favicon, publication.settings?.icon_192, publication.settings?.apple_touch_icon].filter(Boolean).some(raw => {
    const url = linearMapped(publication, raw);
    return entry.cdn_url === url || entry.public_path === url || entry.aliases?.some(alias => alias.url === url) || (publication.site_url && new URL(entry.public_path, publication.site_url).href === url);
  });
}

test('one-pass reference resolution gives exactly the two-pass value, keeps the input and refuses the same unresolved media', () => {
  const rng = random(7);
  // Keys share long prefixes, nest in each other, are shorter than the candidate prefix, and repeat with other targets.
  const keys = ['https://app.test/api/sites/s/media/a/content', 'https://app.test/api/sites/s/media/ab/content', 'https://app.test/api/sites/s/media/a',
    'https://old.test/up/1.jpg', 'https://old.test/up/1.jpg.webp', '/up/2.png', 'x.gif', 'q', 'https://old.test/up/1.jpg'];
  const fragments = [...keys, ' ', '"', "'", '<', '>', ')', ',', ']', '\\', '?', '#', '/', '\n', '\u00a0', '\u2028', 'a', 'b', '.', 'https://old.test', 'https://old.test/page', 'https://old.test:8443/x',
    'https://app.test/api/sites/s/media/zz/content', 'text '];
  const text = () => Array.from({ length: rng.int(8) }, () => rng.pick(fragments)).join('');
  const value = depth => {
    const kind = rng.int(depth > 2 ? 2 : 5);
    if (kind === 0) return text();
    if (kind === 1) return rng.pick([1, true, null, 0]);
    if (kind === 2) return Array.from({ length: rng.int(4) }, () => value(depth + 1));
    return Object.fromEntries(Array.from({ length: rng.int(4) }, () => [rng.pick(['canonical_url', 'html', 'title', 'og_image', text()]), value(depth + 1)]));
  };
  let compared = 0, refused = 0;
  for (let run = 0; run < 1500; run++) {
    const media = keys.map(key => [key, rng.pick([`https://media.test/${rng.int(5)}.jpg`, key, ''])]);
    const publication = { site_url: 'https://site.test', title: text(), pages: [value(0), value(0)], settings: value(1), canonical_url: text(), media: [{ id: 'kept', cdn_url: keys[0] }],
      media_manifest: { entries: [{ cdn_url: keys[3] }] }, reference_mapping: { format: 1, media, website_origins: ['https://old.test', 'https://old.test:8443'] } };
    const before = JSON.stringify(publication);
    let expected, actual;
    try { expected = JSON.stringify(resolvePublicationReferences(publication)); } catch (error) { expected = error.message; }
    try { actual = JSON.stringify(resolveFrozenPublicationReferences(publication)); } catch (error) { actual = error.message; }
    assert.equal(actual, expected, `run ${run}`);
    assert.equal(JSON.stringify(publication), before, 'the input is not changed');
    if (expected.startsWith('{')) compared++; else refused++;
  }
  assert.ok(compared > 100 && refused > 100, `both outcomes are covered (${compared} resolved, ${refused} refused)`);
  assert.equal(resolveFrozenPublicationReferences({ site_url: 'https://site.test', x: 1 }).x, 1, 'no mapping: the publication as it is');
});

const outcome = run => { try { return run(); } catch (error) { return `${error.name}: ${error.message}`; } };

test('media-role lookups give the answer of searching every source and mapping pair in turn', () => {
  const rng = random(11);
  for (let run = 0; run < 300; run++) {
    const urls = Array.from({ length: 12 }, (_, i) => rng.pick([`https://media.test/m${i}.svg`, `/m${i}.svg`, `https://site.test/m${i}.svg`, `https://old.test/m${i}.svg`]));
    const entries = Array.from({ length: 10 }, (_, i) => ({ id: `m${i}`, mime_type: 'image/svg+xml', cdn_url: rng.pick(urls), public_path: rng.pick([`/m${i}.svg`, rng.pick(urls), 'https://%zz']),
      aliases: rng.int(2) ? [{ url: rng.pick(urls) }] : [], ...(rng.int(8) ? {} : { share_source: true }) }));
    const pairs = Array.from({ length: rng.int(10) }, () => [rng.pick(urls), rng.pick(urls)]);
    const publication = { site_url: rng.pick(['https://site.test', '', 'not a url']), reference_mapping: rng.int(4) ? { media: pairs } : undefined,
      settings: { logo: rng.pick(urls), default_og_image: rng.int(2) ? rng.pick(urls) : undefined, favicon: rng.pick(urls), apple_touch_icon: rng.int(2) ? rng.pick(urls) : undefined },
      contentTypes: [{ id: 'post', schema_field_map: { cover: 'image' } }], pages: Array.from({ length: rng.int(6) }, () => ({ content_type: 'post', og_image: rng.pick(urls), fields: { cover: rng.pick(urls) } })) };
    for (const url of urls) assert.equal(mappedMediaUrl(publication, url), linearMapped(publication, url));
    for (const entry of entries) {
      assert.equal(isSelectedShareImage(publication, entry), linearSelected(publication, entry), `run ${run} ${entry.id}`);
      for (const url of urls) assert.equal(matchesShareEntry(publication, entry, url), linearMatches(publication, entry, url));
      // An icon address that is not a URL fails the build, as it did.
      assert.equal(outcome(() => isSiteIconEntry(publication, entry)), outcome(() => linearIcon(publication, entry)), `run ${run} icon ${entry.id}`);
    }
    // Pairs added to the same mapping are seen.
    if (publication.reference_mapping) {
      publication.reference_mapping.media.push([urls[0], 'https://added.test/x.svg']);
      assert.equal(mappedMediaUrl(publication, urls[0]), linearMapped(publication, urls[0]));
    }
  }
});

test('share images take the first matching entry and media item, as the searches they replace', () => fixture(async dir => {
  const copy = (id, kind = 'card') => ({ kind, url: `https://media.test/share/${id}.${kind === 'card' ? 'png' : 'jpg'}`, sha256: id.repeat(64).slice(0, 64), size_bytes: 10, width: 1200, height: 630 });
  // `a` is first and has the page's image as an alias; `b` has it as its CDN URL. An item without id matches when no entry does.
  const entries = [{ id: 'a', mime_type: 'image/svg+xml', cdn_url: 'https://media.test/a.svg', public_path: '/a.svg', aliases: [{ url: 'https://media.test/shared.svg' }] },
    { id: 'b', mime_type: 'image/svg+xml', cdn_url: 'https://media.test/shared.svg', public_path: '/b.svg', aliases: [] }];
  const media = [{ id: 'b', cdn_url: 'https://media.test/shared.svg', share_copy: copy('b') }, { id: 'a', cdn_url: 'https://media.test/a.svg', share_copy: copy('a') },
    { cdn_url: 'https://media.test/orphan.svg', share_copy: copy('c', 'photo') }, { id: 'd', cdn_url: 'https://media.test/other.svg', share_copy: copy('d', 'photo') }];
  const publication = { site_url: 'https://site.test', settings: { logo: 'https://media.test/shared.svg' }, pages: [{ og_image: 'https://media.test/other.svg' }], contentTypes: [],
    media_manifest: { entries }, media };
  const page = image => `<html><head><meta property="og:image" content="${image}"><meta name="twitter:image" content="${image}"></head></html>`;
  await fs.writeFile(path.join(dir, 'index.html'), page('https://media.test/shared.svg'));
  await fs.mkdir(path.join(dir, 'other')); await fs.writeFile(path.join(dir, 'other/index.html'), page('https://media.test/other.svg'));
  await writeShareImages(dir, publication, async () => null);
  assert.match(await fs.readFile(path.join(dir, 'index.html'), 'utf8'), /content="https:\/\/media\.test\/share\/a\.png"/, 'entry a comes first');
  // No entry matches other.svg: the first item without an id (orphan) comes before the item with that CDN URL.
  assert.match(await fs.readFile(path.join(dir, 'other/index.html'), 'utf8'), /og:image" content="https:\/\/media\.test\/share\/c\.jpg"/);
  const raster = { ...publication, media: [{ id: 'p', cdn_url: 'https://media.test/p.jpg', mime_type: 'image/jpeg', size_bytes: 900000, width: 2400,
    variants: [1600, 1200, 800].map(width => ({ format: 'webp', width, cdn_url: `https://media.test/p-${width}.webp`, sha256: String(width % 10).repeat(64) })) }, { id: 'p2', cdn_url: 'https://media.test/p.jpg', mime_type: 'image/png' }] };
  assert.deepEqual(shareDerivativeSource(raster, 'https://media.test/p.jpg'), { url: 'https://media.test/p-1200.webp', sha256: '0'.repeat(64), size_bytes: undefined });
}));

async function fixture(run) {
  const dir = await fs.mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'large-publication-'));
  try { await run(dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

test('a Site with 17,000 media and 20,000 pages resolves its references and share roles in seconds', () => {
  const media = 17_000, pages = 20_000, api = i => `https://app.test/api/sites/s/media/m${i}/content`, cdn = i => `https://media.test/m${i}.jpg`;
  const pairs = Array.from({ length: media }, (_, i) => [[api(i), cdn(i)], [`https://old.test/up/${i}.jpg`, cdn(i)]]).flat();
  const publication = { site_url: 'https://site.test', settings: { logo: api(media - 1) }, contentTypes: [], media: [], media_manifest: { entries: [] },
    pages: Array.from({ length: pages }, (_, i) => ({ id: `p${i}`, og_image: api(i % media), html: `<p>Text</p><img src="${api((i * 7) % media)}"><a href="https://old.test/p${i}/">x</a>` })),
    reference_mapping: { format: 1, media: pairs, website_origins: ['https://old.test'] } };
  const started = Date.now();
  const resolved = resolveFrozenPublicationReferences(publication);
  assert.equal(resolved.pages[123].html, `<p>Text</p><img src="${cdn(861)}"><a href="https://site.test/p123/">x</a>`);
  const entries = Array.from({ length: media }, (_, i) => ({ id: `m${i}`, cdn_url: cdn(i), public_path: `/m${i}.jpg`, aliases: [{ url: `https://old.test/up/${i}.jpg` }] }));
  const selected = entries.filter(entry => isSelectedShareImage(resolved, entry)).length;
  assert.equal(selected, media, 'every image is some page\'s share image');
  // The two-pass resolution with one alternation of every key took about 40 s here; the lookups searched every source for every entry.
  assert.ok(Date.now() - started < 15_000, `${Date.now() - started} ms`);
});
