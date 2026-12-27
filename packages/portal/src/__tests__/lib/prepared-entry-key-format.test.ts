import { expect, it } from 'vitest';
import { preparedEntryKey } from '../../../../../scripts/fixtures/static-publication/media-prepared.mjs';
import currentMediaSource from '../../../../../scripts/fixtures/static-publication/media.mjs?raw';
import { preparedEntryKeyFormat } from '../../lib/builds/media-key-format';

// The coordinator narrows media grants only when an engine and a frozen source declare
// the same PREPARED_ENTRY_KEY_FORMAT (runner-http.ts). If this pinned key changes, the
// formula changed: bump PREPARED_ENTRY_KEY_FORMAT in scripts/fixtures/static-publication/media.mjs
// and then update the pins below.
it('pins the prepared-entry key formula to the declared key format', () => {
  expect(preparedEntryKeyFormat(currentMediaSource)).toBe(5);
  const manifest = { media_recipe: 'v3', account_id: 'a'.repeat(32), original_bucket: 'originals', public_bucket: 'public', site_prefix: 'sites/site',
    delivery: 'separate', website_host: 'www.example.com', media_host: 'media.example.com', share_background: '#ffffff', entries: [] as unknown[] };
  const entry = { id: 'm1', source_key: 'originals/m1.jpg', sha256: 'c'.repeat(64), size_bytes: 10, mime_type: 'image/jpeg', public_key: 'sites/site/m1.jpg',
    public_path: '/m1.jpg', cdn_url: 'https://media.example.com/m1.jpg' };
  const publication = { publication_id: 'p'.repeat(64), media_manifest: { ...manifest, entries: [entry] }, retained_media_manifests: [] };
  expect(preparedEntryKey(publication, publication.media_manifest, entry, false)).toBe('3cf566f06e9acc3d6c4d01899cef1f237d75011f4d074037ddc794abf84e409e');
  // Format 4: only a site logo's key names its logo recipe; every other key is unchanged.
  const logo = { ...entry, logo_source: true };
  const withLogo = { ...publication, media_manifest: { ...manifest, entries: [logo] } };
  expect(preparedEntryKey(withLogo, withLogo.media_manifest, logo, false)).not.toBe('3cf566f06e9acc3d6c4d01899cef1f237d75011f4d074037ddc794abf84e409e');
  // Format 5: an image marked for a mid variant names its mid recipe; an unmarked key is still the pin above.
  const mid = { ...entry, mid_source: true };
  const withMid = { ...publication, media_manifest: { ...manifest, entries: [mid] } };
  const midKey = preparedEntryKey(withMid, withMid.media_manifest, mid, false);
  expect(midKey).not.toBe('3cf566f06e9acc3d6c4d01899cef1f237d75011f4d074037ddc794abf84e409e');
  expect(midKey).not.toBe(preparedEntryKey(withLogo, withLogo.media_manifest, logo, false));
});

it('reads only an exact top-level key format declaration', () => {
  expect(preparedEntryKeyFormat('export const PREPARED_ENTRY_KEY_FORMAT = 3;')).toBe(3);
  expect(preparedEntryKeyFormat('export async function prepareMediaBatch() {}')).toBeNull();
  expect(preparedEntryKeyFormat('// export const PREPARED_ENTRY_KEY_FORMAT = 3;')).toBeNull();
  expect(preparedEntryKeyFormat(undefined)).toBeNull();
});
