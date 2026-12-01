import test from 'node:test';
import assert from 'node:assert/strict';
import { createShareFallbackPlan, shareFallbackPlan, staticShareRedirects, validPreparedShareCopy, SHARE_REDIRECT_LIMIT } from './fixtures/static-publication/share-fallback.mjs';
import { shareCopyTarget } from './fixtures/static-publication/media-recipe.mjs';

const clone = value => structuredClone(value);
function manifest(count = 1, mime = 'image/png') {
  return { delivery: 'r2', account_id: 'a'.repeat(32), original_bucket: 'originals', public_bucket: 'public', site_prefix: 'media/site',
    website_host: 'www.site.test', media_host: 'media.site.test', share_background: '#102030', entries: Array.from({ length: count }, (_, i) => ({
      id: `image${i}`, source_key: `private/media/site/originals/image${i}`, sha256: String(i + 1).repeat(64), size_bytes: 12345,
      mime_type: mime, public_key: `media/site/image${i}`, public_path: `/image${i}`, cdn_url: `https://media.site.test/image${i}`, share_source: true,
      aliases: [{ key: `media/site/old-image${i}`, url: `https://old.site.test/image${i}` },
        { key: `media/site/older-image${i}`, url: `https://older.site.test/image${i}` }],
    })) };
}
const redirects = count => Array.from({ length: count }, (_, i) => `/from${i} /to${i} 301`).join('\n');
function planned(count = 1, mime = 'image/png', fixed = 0) {
  const media = manifest(count, mime); media.share_fallback = createShareFallbackPlan(media, redirects(fixed));
  return { media_manifest: media };
}

test('1999 fixed rules plus one share copy fit; two copies retain the full fallback', () => {
  assert.equal(SHARE_REDIRECT_LIMIT, 2000);
  const one = planned(1, 'image/png', 1999);
  assert.equal(one.media_manifest.share_fallback.static_redirects, 1999);
  assert.equal(one.media_manifest.share_fallback.max_copies, 1);
  assert.deepEqual(shareFallbackPlan(one), one.media_manifest.share_fallback);
  assert.equal(createShareFallbackPlan(manifest(2), redirects(1999)), null);
  assert.equal(createShareFallbackPlan(manifest(), redirects(2000)), null);
});

test('native static accounting excludes blank lines, comments, bulk markers and patterns', () => {
  const text = '\n# comment\n# typeroll-bulk-redirect {"from_path":"/overflow"}\n/a /b 301\n/path/:slug /target/:slug 301\n/* /:splat 301\nhttps://old.test/* https://new.test/:splat 301!\n/a/:name/file /b 302\n/.well-known/file /asset 301\n';
  assert.equal(staticShareRedirects(text), 2);
  const plan = createShareFallbackPlan(manifest(), text);
  assert.equal(plan.static_redirects, 2);
  assert.equal(plan.max_copies, 1);
});

test('whole-library counting is conservative for duplicate targets and unselected images', () => {
  const media = manifest(2); media.entries.push({ ...clone(media.entries[0]), id: 'same-target' });
  media.entries.push({ ...clone(media.entries[0]), id: 'ordinary', share_source: false });
  const plan = createShareFallbackPlan(media, '');
  assert.equal(plan.max_copies, 3, 'overcounting duplicate targets is safe; an ordinary image adds no copy');
  assert.equal(shareFallbackPlan({ media_manifest: { ...media, share_fallback: plan } }).max_copies, 3);
});

for (const [name, mutate] of Object.entries({
  sourceBytes: m => { m.entries[0].sha256 = 'f'.repeat(64); },
  sourceKey: m => { m.entries[0].source_key += '-new'; },
  sourceSize: m => { m.entries[0].size_bytes++; },
  account: m => { m.account_id = 'b'.repeat(32); },
  originalBucket: m => { m.original_bucket = 'other-originals'; },
  publicBucket: m => { m.public_bucket = 'other-public'; },
  namespace: m => { m.site_prefix = 'media/other'; },
  publicKey: m => { m.entries[0].public_key += '-new'; },
  publicPath: m => { m.entries[0].public_path += '-new'; },
  cdnAddress: m => { m.entries[0].cdn_url = 'https://other.test/image0'; },
  aliasAddress: m => { m.entries[0].aliases[0].url += '-new'; },
  aliasKey: m => { m.entries[0].aliases[0].key += '-new'; },
  websiteHost: m => { m.website_host = 'other-site.test'; },
  mediaHost: m => { m.media_host = 'other-media.test'; },
  role: m => { m.entries[0].share_source = false; },
  mime: m => { m.entries[0].mime_type = 'image/svg+xml'; },
  identity: m => { m.entries[0].id = 'another-image'; },
})) test(`a frozen proof cannot survive ${name} drift`, () => {
  const pub = planned(); mutate(pub.media_manifest); assert.equal(shareFallbackPlan(pub), null);
});

test('SVG card background changes invalidate scope, but editorial text and alias order do not', () => {
  const card = planned(1, 'image/svg+xml'); card.media_manifest.share_background = '#332211';
  assert.equal(shareFallbackPlan(card), null);
  const pub = planned(); const before = pub.media_manifest.share_fallback;
  Object.assign(pub.media_manifest.entries[0], { alt: 'Updated alt', title: 'Updated title', caption: 'Updated caption' });
  assert.deepEqual(shareFallbackPlan(pub), before);
  pub.media_manifest.entries[0].aliases.reverse(); assert.deepEqual(shareFallbackPlan(pub), before);
});

test('legacy snapshots, static or same-host media, and missing remote share targets keep fallbacks', () => {
  assert.equal(shareFallbackPlan({}), null);
  assert.equal(shareFallbackPlan({ media_manifest: manifest() }), null);
  for (const change of [m => { m.delivery = 'static'; }, m => { m.media_host = m.website_host; }, m => { m.entries[0].share_source = false; }, m => { m.entries[0].mime_type = 'application/pdf'; }, m => { m.entries = []; }]) {
    const media = manifest(); change(media); assert.equal(createShareFallbackPlan(media, ''), null);
  }
  assert.equal(createShareFallbackPlan(manifest(), null), null);
});

test('malformed or over-budget proof fields cannot authorize omission', () => {
  for (const mutation of [
    p => { p.format = 2; }, p => { p.static_redirects = -1; }, p => { p.static_redirects = 0.1; }, p => { p.static_redirects = '0'; },
    p => { p.static_redirects = Number.NaN; }, p => { p.static_redirects = Number.POSITIVE_INFINITY; }, p => { p.static_redirects = 2000; },
    p => { p.max_copies = '1'; }, p => { p.max_copies = 0; }, p => { p.scope = 'unrelated'; }, p => { delete p.scope; },
  ]) { const pub = planned(); mutation(pub.media_manifest.share_fallback); assert.equal(shareFallbackPlan(pub), null); }
});

test('prepared metadata must describe the exact current remote target and bounded bytes', () => {
  const pub = planned(), media = pub.media_manifest, entry = media.entries[0], target = shareCopyTarget(media, entry);
  const copy = { kind: target.kind, url: target.url, mime_type: target.mime_type, sha256: 'd'.repeat(64), size_bytes: 1234, width: 1200, height: 800 };
  assert.equal(validPreparedShareCopy(pub, media, entry, { share_copy: copy }, true), true);
  for (const mutate of [c => { c.url = 'https://other.test/copy'; }, c => { c.kind = 'card'; }, c => { c.mime_type = 'image/png'; },
    c => { c.sha256 = 'not-a-digest'; }, c => { c.size_bytes = 0; }, c => { c.size_bytes = 25 * 1024 * 1024 + 1; },
    c => { c.width = 0; }, c => { c.height = -1; }, c => { c.width = 1.1; }, c => { c.height = Number.POSITIVE_INFINITY; }]) {
    const altered = clone(copy); mutate(altered); assert.equal(validPreparedShareCopy(pub, media, entry, { share_copy: altered }, true), false);
  }
  assert.equal(validPreparedShareCopy(pub, media, entry, {}, true), false);
  const notSelected = { ...entry, share_source: false };
  assert.equal(validPreparedShareCopy(pub, media, notSelected, { share_copy: copy }, true), false);
  assert.equal(validPreparedShareCopy(pub, media, entry, {}, false), true, 'an ordinary remote image needs no share metadata');
});
