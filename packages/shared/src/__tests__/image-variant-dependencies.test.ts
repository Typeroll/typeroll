import { expect, it } from 'vitest';
import { buildMediaLookup, transformBodyForSeo } from '../seo-transform';
import type { Media } from '../types';

const dependencyPath = new URL('../../../site-template/src/lib/publication-dependencies.mjs', import.meta.url).href;
const { captureDependencies, trackedMediaLookup, dependenciesMatch, refreshDependencies } = await import(dependencyPath);
const a = 'https://media.test/a.jpg', b = 'https://media.test/b.jpg';
const small = 'https://media.test/a640.avif', big = 'https://media.test/a770.avif';
const html = `<picture><source type="image/avif" srcset="${small} 640w, ${big} 770w"><img src="${b}"></picture>`;
const image = (url: string, variants: unknown[] = []) => ({ id: url, filename: 'photo.jpg', created_at: '', cdn_url: url, width: 770, height: 835, variants }) as Media;
const variants = (smallBytes = 62335) => [{ width: 640, format: 'avif', cdn_url: small, sha256: 'a'.repeat(64), size_bytes: smallBytes },
  { width: 770, format: 'avif', cdn_url: big, sha256: 'b'.repeat(64), size_bytes: 39586 }];

it('records exact source variant ownership and costs even when the picture fallback is another image', async () => {
  const media = [image(a, variants()), image(b)];
  const { value, dependencies } = await captureDependencies(() => transformBodyForSeo(html, trackedMediaLookup(buildMediaLookup(media))));
  expect(value).not.toContain(`${small} 640w`);
  expect(dependencies.filter((entry: { kind: string }) => entry.kind === 'media_variant').map((entry: { url: string }) => entry.url)).toEqual([small, big]);
  expect(dependenciesMatch(dependencies, { media: buildMediaLookup(media) })).toBe(true);
  expect(dependenciesMatch(dependencies, { media: buildMediaLookup([image(a, variants(1000)), image(b)]) })).toBe(false);
  expect(dependenciesMatch(dependencies, { media: buildMediaLookup([...media, image('https://unrelated.test/photo.jpg')]) })).toBe(true);
});

it('records missing associations and missing cost proof so later preparation invalidates only the source page', async () => {
  for (const media of [[image(b)], [image(a, variants().map(variant => ({ ...variant, sha256: undefined, size_bytes: 0 }))), image(b)]]) {
    const { dependencies } = await captureDependencies(() => transformBodyForSeo(html, trackedMediaLookup(buildMediaLookup(media))));
    const changed = { media: buildMediaLookup([image(a, variants()), image(b)]) };
    expect(dependenciesMatch(dependencies, changed)).toBe(false);
    const refreshed = refreshDependencies(dependencies, changed, '', '', (value: unknown) => value);
    expect(dependenciesMatch(refreshed, changed)).toBe(true);
    const unrelated = await captureDependencies(() => transformBodyForSeo(`<img src="${b}">`, trackedMediaLookup(buildMediaLookup(media))));
    expect(dependenciesMatch(unrelated.dependencies, changed)).toBe(true);
  }
});

it('records ambiguous variant association changes without depending on the whole media library', async () => {
  const media = [image(a, variants()), image('https://media.test/duplicate.jpg', variants()), image(b)];
  const { value, dependencies } = await captureDependencies(() => transformBodyForSeo(html, trackedMediaLookup(buildMediaLookup(media))));
  expect(value).toContain(`${small} 640w`);
  expect(dependenciesMatch(dependencies, { media: buildMediaLookup([image(a, variants()), image(b)]) })).toBe(false);
});

it('does not invalidate ordinary image output when publication only records new generated aliases', async () => {
  const original = image(a, variants()), lookup = buildMediaLookup([original]);
  const { dependencies } = await captureDependencies(() => transformBodyForSeo(`<img src="${a}">`, trackedMediaLookup(lookup)));
  const updated = { ...original, registered_variant_aliases: [a, small, big], generated_variant_sources: [{ source_sha256: 'a'.repeat(64), variants: [{ url: small, width: 640 }] }] };
  expect(dependenciesMatch(dependencies, { media: buildMediaLookup([updated]) })).toBe(true);
  expect(dependenciesMatch(dependencies, { media: buildMediaLookup([image(a, variants(1000))]) })).toBe(false);
});
