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

const recipePath = new URL('../../../../scripts/fixtures/static-publication/media-recipe.mjs', import.meta.url).href;
const { generatedVariantSourcesFor } = await import(recipePath);
const currentBase = 'https://media.test/current.jpg', currentHash = 'a'.repeat(64);
function currentFixture(options: { base?: string; width?: number; costs?: number[] } = {}) {
  const base = options.base ?? currentBase, width = options.width ?? 770;
  const widths = [...[320, 640, 1024, 1920].filter(value => value < width), width];
  const rows = widths.flatMap((width, i) => (['avif', 'webp'] as const).map(format => ({ width, format,
    cdn_url: `${base}.v3.${i === widths.length - 1 ? 'original' : `w${width}`}.${currentHash.slice(0, 16)}.${format}`,
    sha256: 'b'.repeat(64), size_bytes: options.costs?.[i] ?? width })));
  const aliases = [base, ...rows.map(variant => variant.cdn_url)];
  const original = { ...image(base, rows), mime_type: 'image/jpeg', sha256: currentHash,
    source_width: width, source_height: 835, width, height: 835, animated: false,
    generated_variant_sources: [], registered_variant_aliases: [] };
  const registered = { ...original, registered_variant_aliases: aliases,
    generated_variant_sources: generatedVariantSourcesFor(aliases, currentHash, width, width) };
  const picture = (order = rows.filter(row => row.format === 'avif')) => `<picture><source media="(min-width: 20px)" type="image/avif" sizes="50vw" srcset="${order.map(row => `${row.cdn_url} ${row.width}w`).join(', ')}"><img src="${base}"></picture>`;
  return { original, registered, rows, aliases, picture };
}
async function traced(html: string, media: Media[]) {
  return captureDependencies(() => transformBodyForSeo(html, trackedMediaLookup(buildMediaLookup(media))));
}

it('keeps current verified v3 picture receipts stable when the first publication records their complete aliases', async () => {
  for (const width of [150, 770, 2500]) {
    const f = currentFixture({ width }), html = f.picture();
    const originalMetadata = JSON.stringify([f.original, f.registered]);
    const before = await traced(html, [f.original]), after = await traced(html, [f.registered]);
    expect(after.value).toBe(before.value);
    expect(after.dependencies).toEqual(before.dependencies);
    expect(dependenciesMatch(before.dependencies, { media: buildMediaLookup([f.registered]) })).toBe(true);
    expect(before.dependencies.some((entry: { kind: string }) => entry.kind === 'media_variant')).toBe(true);
    expect(JSON.stringify([f.original, f.registered])).toBe(originalMetadata);
  }
});

it('preserves authored current candidate order, constraints and cost pruning before and after the alias append', async () => {
  for (const costs of [[320, 640, 770], [400, 900, 600]]) {
    const f = currentFixture({ costs }), rows = f.rows.filter(row => row.format === 'avif');
    const html = f.picture([rows[2], rows[0], rows[1]]);
    const before = await traced(html, [f.original]), after = await traced(html, [f.registered]);
    expect(after.value).toBe(before.value);
    expect(after.value).toContain('media="(min-width: 20px)"');
    expect(after.value).toContain('sizes="50vw"');
    expect(after.value.indexOf(`${rows[2].cdn_url} 770w`)).toBeLessThan(after.value.indexOf(`${rows[0].cdn_url} 320w`));
    expect(dependenciesMatch(before.dependencies, { media: buildMediaLookup([f.registered]) })).toBe(true);
  }
});

it('still invalidates current picture consumers on real costs, source identity, dimensions and derivative association changes', async () => {
  const f = currentFixture(), before = await traced(f.picture(), [f.registered]);
  const changes = [
    { ...f.registered, sha256: currentHash.slice(0, 32) + 'c'.repeat(32) },
    { ...f.registered, width: 771 },
    { ...f.registered, source_width: 771 },
    { ...f.registered, mime_type: 'image/png' },
    { ...f.registered, variants: f.rows.map((row, i) => i ? row : { ...row, size_bytes: 12345 }) },
    { ...f.registered, variants: f.rows.map((row, i) => i ? row : { ...row, sha256: 'c'.repeat(64) }) },
    { ...f.registered, variants: f.rows.slice(1) },
  ];
  for (const changed of changes) expect(dependenciesMatch(before.dependencies, { media: buildMediaLookup([changed]) })).toBe(false);
  expect(dependenciesMatch(before.dependencies, { media: buildMediaLookup([f.registered, image(b)]) })).toBe(true);
});

it('does not normalize malformed or incompatible registered proof into a verified current proof', async () => {
  for (const patch of [{ source_sha256: 'invalid' }, { recipe: 'v4' }, { width: 771 }, { format: 'jpeg' }]) {
    const f = currentFixture(), before = await traced(f.picture(), [f.original]);
    const changed = { ...f.registered, generated_variant_sources: f.registered.generated_variant_sources.map((proof: Record<string, unknown>) => ({ ...proof, ...patch })) };
    expect(dependenciesMatch(before.dependencies, { media: buildMediaLookup([changed]) })).toBe(false);
  }
});

it('keeps the actual fallback image dependency when a current source uses another image as fallback', async () => {
  const f = currentFixture(), html = f.picture().replace(`<img src="${currentBase}">`, `<img src="${b}">`);
  const before = await traced(html, [f.original, image(b)]);
  expect(dependenciesMatch(before.dependencies, { media: buildMediaLookup([f.registered, image(b)]) })).toBe(true);
  expect(dependenciesMatch(before.dependencies, { media: buildMediaLookup([f.registered, { ...image(b), height: 900 }]) })).toBe(false);
});

it('keeps unknown and custom source receipts negative until their exact association becomes available', async () => {
  const f = currentFixture(), unknown = `${currentBase}.v3.w640.${currentHash.slice(0, 16)}.avif`;
  const html = `<picture><source type="image/avif" srcset="${unknown} 640w"><img src="${b}"></picture>`;
  const before = await traced(html, [image(b)]);
  expect(dependenciesMatch(before.dependencies, { media: buildMediaLookup([f.registered, image(b)]) })).toBe(false);
  const custom = `<picture><source type="image/avif" srcset="https://custom.test/art.avif 640w"><img src="${b}"></picture>`;
  const untouched = await traced(custom, [f.original, image(b)]);
  expect(dependenciesMatch(untouched.dependencies, { media: buildMediaLookup([f.registered, image(b)]) })).toBe(true);
});

it('retains explicit provenance invalidation for legacy v2 and moved v3 alias lists', async () => {
  for (const recipe of ['v2', 'v3']) {
    const f = currentFixture(), aliasBase = recipe === 'v2' ? currentBase : 'https://old.test/moved.jpg';
    const aliases = [aliasBase, ...[320, 640, 770].flatMap(width => ['avif', 'webp'].map(format => `${aliasBase}.${recipe}.${width === 770 ? 'original' : `w${width}`}.${currentHash.slice(0, 16)}.${format}`))];
    const proofs = generatedVariantSourcesFor(aliases, currentHash, 770, 770);
    const html = `<picture><source type="image/avif" srcset="${proofs.find((proof: { format: string }) => proof.format === 'avif').variants.map((row: { url: string; width: number }) => `${row.url} ${row.width}w`).join(', ')}"><img src="${currentBase}"></picture>`;
    const before = await traced(html, [f.original]);
    const changed = { ...f.original, registered_variant_aliases: aliases, generated_variant_sources: proofs };
    const after = await traced(html, [changed]);
    expect(after.value).not.toBe(before.value);
    expect(dependenciesMatch(before.dependencies, { media: buildMediaLookup([changed]) })).toBe(false);
  }
});

it('invalidates legacy source adoption when the complete proof set crosses the renderer bound', async () => {
  const f = currentFixture(), aliases = Array.from({ length: 50 }, (_, index) => `https://alias.test/image${index}.jpg`)
    .flatMap(base => [base, ...[320, 640, 770].flatMap(width => ['avif', 'webp'].map(format =>
      `${base}.v2.${width === 770 ? 'original' : `w${width}`}.${currentHash.slice(0, 16)}.${format}`))]);
  const beforeProofs = generatedVariantSourcesFor(aliases, currentHash, 770, 770);
  expect(beforeProofs).toHaveLength(100);
  const proof = beforeProofs.find((proof: { format: string }) => proof.format === 'avif');
  const html = `<picture><source type="image/avif" srcset="${proof.variants.map((row: { url: string; width: number }) => `${row.url} ${row.width}w`).join(', ')}"><img src="${currentBase}"></picture>`;
  const original = { ...f.original, registered_variant_aliases: aliases, generated_variant_sources: beforeProofs };
  const afterAliases = [...aliases, ...f.aliases], afterProofs = generatedVariantSourcesFor(afterAliases, currentHash, 770, 770);
  expect(afterProofs).toHaveLength(102);
  const updated = { ...f.original, registered_variant_aliases: afterAliases, generated_variant_sources: afterProofs };
  const before = await traced(html, [original]), after = await traced(html, [updated]);
  expect(after.value).not.toBe(before.value);
  expect(dependenciesMatch(before.dependencies, { media: buildMediaLookup([updated]) })).toBe(false);
});

it('does not discard meaningful proof for duplicate owners, animation or incomplete verified current metadata', async () => {
  for (const change of ['duplicate', 'animated', 'missing_hash', 'missing_bytes', 'missing_variant']) {
    const f = currentFixture({ costs: [400, 900, 600] });
    const beforeMedia: Media[] = [f.original], afterMedia: Media[] = [f.registered];
    if (change === 'duplicate') {
      const duplicate = { ...image('https://other.test/source.jpg', f.rows), sha256: currentHash };
      beforeMedia.push(duplicate); afterMedia.push(duplicate);
    } else if (change === 'animated') {
      Object.assign(f.original, { animated: true, variants: [] }); Object.assign(f.registered, { animated: true, variants: [] });
    } else {
      const rows = change === 'missing_variant' ? f.rows.slice(1) : f.rows.map((row, i) => i ? row : { ...row, ...(change === 'missing_hash' ? { sha256: undefined } : { size_bytes: 0 }) });
      Object.assign(f.original, { variants: rows }); Object.assign(f.registered, { variants: rows });
    }
    const before = await traced(f.picture(), beforeMedia), after = await traced(f.picture(), afterMedia);
    expect(dependenciesMatch(before.dependencies, { media: buildMediaLookup(afterMedia) })).toBe(false);
    if (['duplicate', 'animated'].includes(change)) expect(after.value).not.toBe(before.value);
  }
});

it('reuses the untouched route on a one-Page edit plus the first current-alias ledger append', async () => {
  const { mkdtemp, writeFile, readFile, mkdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const cachePath = new URL('../../../site-template/src/lib/publication-render-cache.mjs', import.meta.url).href;
  const { createRenderPlan, routeFingerprint, digest } = await import(cachePath);
  const routePath = new URL('../../../site-template/src/lib/publication-route-cache.mjs', import.meta.url).href;
  const { selectChangedRoutes } = await import(routePath + '?current-alias-regression');
  const f = currentFixture(), initialPages = [{ id: 'edited', html_content: '<p>before</p>' }, { id: 'image', html_content: f.picture() }];
  const publication = { site_url: 'https://website.test', version_id: 'test', pages: initialPages };
  const beforePlan = createRenderPlan(publication, { files: {} });
  const prior: Record<string, unknown> = {};
  for (const page of initialPages) {
    const rendered = await traced(page.html_content, [f.original]), pathname = `/${page.id}/`;
    prior[pathname] = { html: rendered.value, sha256: digest(rendered.value), dependencies: rendered.dependencies,
      dependencyHash: digest(rendered.dependencies), fingerprint: routeFingerprint(beforePlan, pathname, { page }) };
  }
  const nextPages = [{ ...initialPages[0], html_content: '<p>after</p>' }, initialPages[1]], plan = createRenderPlan({ ...publication, pages: nextPages }, { files: {} });
  const temporary = await mkdtemp(path.join(tmpdir(), 'typeroll-current-proof-')), work = path.join(temporary, 'work');
  const previousWork = process.env.TYPEROLL_RENDER_CACHE_WORK, previousUrl = process.env.TYPEROLL_SITE_URL;
  try {
    await mkdir(work); await writeFile(path.join(work, 'input.json'), JSON.stringify({ plan, cache: { routes: prior } }));
    process.env.TYPEROLL_RENDER_CACHE_WORK = work; process.env.TYPEROLL_SITE_URL = publication.site_url;
    const routes = nextPages.map(page => ({ params: { slug: page.id }, props: { page } }));
    const changed = await selectChangedRoutes(routes, { media: buildMediaLookup([f.registered]) }, 'always');
    expect(changed.map((route: { props: { page: { id: string } } }) => route.props.page.id)).toEqual(['edited']);
    expect(JSON.parse(await readFile(path.join(work, digest('/image/') + '.json'), 'utf8')).reused).toBe(true);
  } finally {
    if (previousWork === undefined) delete process.env.TYPEROLL_RENDER_CACHE_WORK; else process.env.TYPEROLL_RENDER_CACHE_WORK = previousWork;
    if (previousUrl === undefined) delete process.env.TYPEROLL_SITE_URL; else process.env.TYPEROLL_SITE_URL = previousUrl;
    await rm(temporary, { recursive: true, force: true });
  }
});
