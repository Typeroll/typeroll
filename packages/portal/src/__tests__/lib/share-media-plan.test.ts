import { expect, it } from 'vitest';
import { pagesRedirectsFile } from '@typeroll/shared';
import { freezeShareMediaFallback } from '../../lib/publishing/share-media-plan';
import { shareFallbackPlan, staticShareRedirects } from '../../../../../scripts/fixtures/static-publication/share-fallback.mjs';

function publication(count = 1) {
  return { publication_id: 'a'.repeat(64), site: { domain: 'www.site.test' }, settings: { trailing_slash: 'ignore' }, redirects: [] as any[],
    bulk_redirects_enabled: false, media_manifest: { delivery: 'r2', account_id: 'b'.repeat(32), original_bucket: 'private', public_bucket: 'public',
      site_prefix: 'media/site', website_host: 'www.site.test', media_host: 'media.site.test', share_background: '#102030',
      entries: Array.from({ length: count }, (_, i) => ({ id: `photo${i}`, mime_type: 'image/png', sha256: String(i + 1).repeat(64), size_bytes: 1234,
        source_key: `private/media/site/originals/${i}`, public_key: `media/site/photo${i}`, public_path: `/photo${i}`, cdn_url: `https://media.site.test/photo${i}`,
        share_source: true, aliases: [{ key: `media/site/legacy${i}`, url: `https://old.site.test/photo${i}` }] })) } };
}
const rules = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `r${i}`, from_path: `/old${i}.jpg`, to_path: `/new${i}.jpg`, status_code: 301 }));

it('freezes only the exact existing native-rule capacity and preserves authored redirects', () => {
  const pub = publication(); pub.redirects = rules(1999); const original = structuredClone(pub.redirects);
  freezeShareMediaFallback(pub);
  expect(shareFallbackPlan(pub)).toMatchObject({ format: 1, static_redirects: 1999, max_copies: 1 });
  expect(pub.redirects).toEqual(original);
  const two = publication(2); two.redirects = rules(1999); freezeShareMediaFallback(two);
  expect(two.media_manifest).not.toHaveProperty('share_fallback');
});

it('counts all frozen rules conservatively even when rendered pages may later shadow some', () => {
  const pub: any = publication(); pub.redirects = rules(2000);
  pub.pages = [{ id: 'live', path: '/old0.jpg', status: 'published' }];
  freezeShareMediaFallback(pub);
  expect(pub.media_manifest).not.toHaveProperty('share_fallback');
  expect(pub.redirects).toHaveLength(2000);
});

it('uses the real trailing-slash expansion and ignores patterns and host aliases for static capacity', () => {
  const pub: any = publication(); pub.settings.trailing_slash = 'always'; pub.site.domain_alias = 'alias.site.test';
  pub.redirects = [{ id: 'slash', from_path: '/old/', to_path: '/new/', status_code: 301 },
    { id: 'pattern', from_path: '/archive/:slug', to_path: '/articles/:slug', status_code: 301 }];
  const exact = pagesRedirectsFile(pub.redirects, pub.settings, pub.site);
  expect(staticShareRedirects(exact)).toBe(2);
  freezeShareMediaFallback(pub);
  expect(shareFallbackPlan(pub)).toMatchObject({ static_redirects: 2, max_copies: 1 });
});

it('does not count Bulk Redirect comments as extra native slots or invent room at a full native limit', () => {
  const pub = publication(); pub.redirects = rules(2002); pub.bulk_redirects_enabled = true;
  const exact = pagesRedirectsFile(pub.redirects, pub.settings as any, pub.site, { bulkOverflow: true });
  expect(staticShareRedirects(exact)).toBe(2000);
  expect(exact.split('\n').filter(line => line.startsWith('#')).length).toBeGreaterThan(0);
  freezeShareMediaFallback(pub); expect(pub.media_manifest).not.toHaveProperty('share_fallback');
  expect(pub.redirects).toHaveLength(2002);
});

it('removes stale plans and recomputes from current frozen rules instead of reusing assertions', () => {
  const pub: any = publication(); freezeShareMediaFallback(pub); expect(shareFallbackPlan(pub)).not.toBeNull();
  pub.redirects = rules(2000); freezeShareMediaFallback(pub); expect(pub.media_manifest).not.toHaveProperty('share_fallback');
  pub.redirects = rules(3); freezeShareMediaFallback(pub); expect(shareFallbackPlan(pub)).toMatchObject({ static_redirects: 3 });
});

it('falls back without changing ordinary validation ownership when rules or manifests are malformed', () => {
  for (const redirect of [{ id: 'invalid', from_path: '/' + 'x'.repeat(1001), to_path: '/target', status_code: 301 },
    { id: 'invalid', from_path: '/path', to_path: '/' + 'x'.repeat(1001), status_code: 301 }]) {
    const pub: any = publication(); freezeShareMediaFallback(pub); const authored = [redirect]; pub.redirects = authored;
    expect(() => freezeShareMediaFallback(pub)).not.toThrow();
    expect(pub.media_manifest).not.toHaveProperty('share_fallback'); expect(pub.redirects).toBe(authored);
  }
  const invalid: any = publication(); invalid.media_manifest.share_fallback = { format: 1, static_redirects: 0, max_copies: 1, scope: 'stale' };
  invalid.media_manifest.entries = null;
  expect(() => freezeShareMediaFallback(invalid)).not.toThrow(); expect(invalid.media_manifest).not.toHaveProperty('share_fallback');
  expect(() => freezeShareMediaFallback({})).not.toThrow();
});

it('new source, alias, role and vector background require a newly frozen matching plan', () => {
  for (const mutate of [
    (pub: any) => { pub.media_manifest.entries[0].sha256 = 'f'.repeat(64); },
    (pub: any) => { pub.media_manifest.entries[0].aliases[0].url += '-new'; },
    (pub: any) => { pub.media_manifest.entries[0].cdn_url = 'https://other.test/photo'; },
    (pub: any) => { pub.media_manifest.entries[0].share_source = false; },
  ]) {
    const pub: any = publication(); freezeShareMediaFallback(pub); mutate(pub); expect(shareFallbackPlan(pub)).toBeNull();
    freezeShareMediaFallback(pub); if (pub.media_manifest.entries[0].share_source) expect(shareFallbackPlan(pub)).not.toBeNull();
    else expect(pub.media_manifest).not.toHaveProperty('share_fallback');
  }
  const vector: any = publication(); vector.media_manifest.entries[0].mime_type = 'image/svg+xml'; freezeShareMediaFallback(vector);
  vector.media_manifest.share_background = '#332211'; expect(shareFallbackPlan(vector)).toBeNull();
  freezeShareMediaFallback(vector); expect(shareFallbackPlan(vector)).not.toBeNull();
});
