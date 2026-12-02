import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { paths, type Media } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';
import { S3Client, GetObjectCommand } from '../../lib/net/s3';
import { hydratePreparedWidths, preparedImageMetadata, preparedVariantSlots, privateMediaReadUrl } from '../../lib/publishing/media-storage';
import { withPreviewResponsiveImages } from '../../lib/preview-media';
import { recordPublishedMedia } from '../../lib/publishing/published-media';
import { withBackgroundTasks } from '../../lib/runtime/background-tasks';

const source = 'a'.repeat(64), account = 'b'.repeat(32), path = `${paths.media('org', 'site')}/image`;
function receipt(): NonNullable<Media['prepared_image']> {
  return { format: 1, recipe: 'v3', source_sha256: source, recipe_sha256: 'c'.repeat(64), mime_type: 'image/png',
    width: 770, height: 835, source_width: 770, source_height: 835, pages: 1, animated: false, source_format: 'png',
    variants: [320, 640, 770].flatMap(width => (['webp', 'avif'] as const).map(format => ({ width, slot: width === 770 ? 'original' : `w${width}`, format,
      sha256: 'd'.repeat(64), size_bytes: format === 'avif' ? ({ 320: 1000, 640: 62335, 770: 39586 }[width]!) : width * 10 }))) };
}
function media(): Media {
  return { id: 'image', filename: 'photo.png', mime_type: 'image/png', created_at: '2026-01-01', cdn_url: '/api/sites/site/media/image/content', sha256: source,
    storage: { provider: 'organization_r2', state: 'ready', account_id: account, bucket: 'private', key: `private/media/abcdefghij/originals/${source}/photo.png`, generation: 'g1', grant_expires_at: '' },
    preparation: { state: 'ready', recipe: 'v3', source_sha256: source } };
}
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-preparation-key-32characters');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.com');
  await getStore().setDoc(paths.site('org', 'site'), { media_id: 'abcdefghij', publishing_mode: 'customer_git' });
  await getStore().setDoc(connectionPath('org', 'cloudflare'), { revision: 'r', status: 'connected', media_ready: true,
    cloudflare: { account_id: account, bucket: 'private', public_bucket: 'public' },
    encrypted_credentials: sealCredentials('org', 'cloudflare', { access_key_id: 'synthetic-key', secret_access_key: 'synthetic-secret' }) });
  await getStore().setDoc(path, media());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
function mockReceipt(value: unknown, length?: number) {
  return vi.spyOn(S3Client.prototype, 'send').mockImplementation(async command => {
    expect(command).toBeInstanceOf(GetObjectCommand);
    expect((command as GetObjectCommand).input).toMatchObject({ Bucket: 'private', Key: `private/media/abcdefghij/prepared/v3/${source}/metadata.png.json` });
    return { ContentLength: length, Body: new ReadableStream({ start(controller) { controller.enqueue(Buffer.from(JSON.stringify(value))); controller.close(); } }) } as never;
  });
}

it('hydrates only whitelisted actual dimensions, bytes and SHA from one bounded private receipt', async () => {
  const send = mockReceipt({ ...receipt(), unexpected: 'do not persist arbitrary receipt JSON' });
  await hydratePreparedWidths('org', 'site', [media()]);
  const saved = await getStore().getDoc<Media>(path);
  expect(saved?.prepared_image).toEqual(receipt());
  expect(saved?.prepared_width).toBe(770);
  expect(saved?.width).toBeUndefined();
  expect(JSON.stringify(saved)).not.toContain('unexpected');
  await hydratePreparedWidths('org', 'site', [saved!]);
  expect(send).toHaveBeenCalledTimes(1);
});

it('rejects wrong-source, incomplete, unsigned, malformed, oversized or concurrent receipts without certifying a preview', async () => {
  for (const invalid of [{ ...receipt(), source_sha256: 'f'.repeat(64) }, { ...receipt(), recipe: 'v2' }, { ...receipt(), variants: [] },
    { ...receipt(), height: 0 }, { ...receipt(), source_width: 4, source_height: 8 }, { ...receipt(), variants: receipt().variants.map((v, i) => i ? v : { ...v, sha256: 'bad' }) }]) {
    const send = mockReceipt(invalid); await hydratePreparedWidths('org', 'site', [media()]); send.mockRestore();
    expect((await getStore().getDoc<Media>(path))?.prepared_image).toBeUndefined();
  }
  const oversized = mockReceipt(receipt(), 16385); await hydratePreparedWidths('org', 'site', [media()]); oversized.mockRestore();
  expect((await getStore().getDoc<Media>(path))?.prepared_image).toBeUndefined();
  const streamed = mockReceipt({ padding: 'x'.repeat(16385) }); await hydratePreparedWidths('org', 'site', [media()]); streamed.mockRestore();
  expect((await getStore().getDoc<Media>(path))?.prepared_image).toBeUndefined();
  const send = mockReceipt(receipt());
  const original = send.getMockImplementation()!;
  send.mockImplementation(async (...args) => { await getStore().updateDoc(path, { preparation: { state: 'ready', recipe: 'v2', source_sha256: source } }); return original(...args); });
  await hydratePreparedWidths('org', 'site', [media()]);
  expect((await getStore().getDoc<Media>(path))?.prepared_image).toBeUndefined();
});

it('authorizes only actual verified recipe, slot and format and never invents animated variants', async () => {
  await getStore().updateDoc(path, { prepared_image: receipt() });
  const current = (await getStore().getDoc<Media>(path))!;
  expect(preparedVariantSlots(current)).toEqual([{ slot: 'w320', width: 320 }, { slot: 'w640', width: 640 }, { slot: 'original', width: 770 }]);
  const url = new URL(await privateMediaReadUrl('org', 'site', 'image', 60, { variant: 'w640.avif' }));
  expect(url.pathname).toBe(`/private/private/media/abcdefghij/prepared/v3/${source}/w640.avif`);
  await expect(privateMediaReadUrl('org', 'site', 'image', 60, { variant: 'w1024.avif' })).rejects.toMatchObject({ code: 'media_variant_unavailable' });
  const animated = { ...receipt(), animated: true, pages: 2, variants: [] };
  await getStore().updateDoc(path, { prepared_image: animated });
  expect(preparedVariantSlots((await getStore().getDoc<Media>(path))!)).toEqual([]);
  await expect(privateMediaReadUrl('org', 'site', 'image', 60, { variant: 'original.webp' })).rejects.toMatchObject({ code: 'media_variant_unavailable' });
  for (const patch of [{ sha256: 'e'.repeat(64) }, { storage: { ...current.storage!, state: 'uploading' as const } }, { preparation: { state: 'ready' as const, recipe: 'v2', source_sha256: source } }]) {
    expect(preparedImageMetadata({ ...current, ...patch })).toBeNull();
  }
});

it('preview uses verified dimensions and the same per-format byte frontier, with original fallback while preparation is unavailable', async () => {
  await getStore().updateDoc(path, { prepared_image: receipt() });
  const html = '<img src="/preview/site/media/image?token=synthetic">';
  const output = await withPreviewResponsiveImages(html, 'org', 'site', 'synthetic');
  const avif = /<source type="image\/avif"[^>]+>/.exec(output)![0], webp = /<source type="image\/webp"[^>]+>/.exec(output)![0];
  expect(avif).not.toContain('w640.avif'); expect(avif).toContain('original.avif 770w');
  expect(webp).toContain('w640.webp 640w');
  expect(output).toContain('width="770"'); expect(output).toContain('height="835"');
  await getStore().updateDoc(path, { prepared_image: { ...receipt(), pages: 2, animated: true, variants: [] } });
  expect(await withPreviewResponsiveImages(html, 'org', 'site', 'synthetic')).not.toContain('<source');
  await getStore().updateDoc(path, { preparation: undefined, prepared_image: undefined });
  expect(await withPreviewResponsiveImages(html, 'org', 'site', 'synthetic')).not.toContain('<source');
});

it('preview reconciles complete old generated pictures and removes their static alternatives for animations while preserving custom sources', async () => {
  const base = 'https://old.media.test/photo.png';
  const aliases = [base, ...[320, 640, 770].flatMap(width => ['webp', 'avif'].map(format => `${base}.v2.${width === 770 ? 'original' : `w${width}`}.${source.slice(0, 16)}.${format}`))];
  await getStore().updateDoc(path, { prepared_image: receipt(), source_aliases: aliases });
  const old = [320, 640, 770].map(width => `${base}.v2.${width === 770 ? 'original' : `w${width}`}.${source.slice(0, 16)}.avif ${width}w`).join(', ');
  const tag = `<source media="(width > 10px)" data-authored="kept" type="image/avif" srcset="${old}" sizes="80vw">`;
  const img = '<img src="/preview/site/media/image?token=synthetic">';
  const html = `<picture>${tag}${img}</picture>`;
  const updated = await withPreviewResponsiveImages(html, 'org', 'site', 'synthetic');
  expect(updated).toContain('<source media="(width > 10px)" data-authored="kept" type="image/avif"');
  expect(updated).toContain('variant=original.avif 770w'); expect(updated).not.toContain('w640.avif'); expect(updated).toContain('sizes="80vw"');
  await getStore().updateDoc(path, { prepared_image: { ...receipt(), pages: 2, animated: true, variants: [] } });
  const animated = await withPreviewResponsiveImages(html, 'org', 'site', 'synthetic');
  expect(animated).not.toContain('<source'); expect(animated).toContain('<img src="/preview/site/media/image?token=synthetic"');
  const custom = '<source media="(max-width: 400px)" type="image/avif" srcset="https://custom.test/crop.avif 400w">';
  expect(await withPreviewResponsiveImages(`<picture>${custom}${img}</picture>`, 'org', 'site', 'synthetic')).toContain(custom);
  expect(await withPreviewResponsiveImages(`<picture>${tag}<img src="https://other.test/fallback.jpg"></picture>${img}`, 'org', 'site', 'synthetic')).toContain(tag);
});

it('a qualified ordinary v3 publication advances previews with bounded detached metadata hydration and no new upload', async () => {
  await getStore().updateDoc(path, { preparation: { state: 'ready', recipe: 'v2', source_sha256: source }, width: 770 });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const send = mockReceipt(receipt()), original = send.getMockImplementation()!;
  send.mockImplementation(async (...args) => { await gate; return original(...args); });
  const pending: Promise<unknown>[] = [], file = media();
  const entry = { id: file.id, sha256: source, cdn_url: 'https://media.test/photo.png', public_path: '/photo.png', aliases: [], media_recipe: 'v3',
    source_key: file.storage!.key, source_generation: file.storage!.generation, source_account_id: file.storage!.account_id, source_bucket: file.storage!.bucket };
  try {
    await withBackgroundTasks(task => { pending.push(task); }, () => recordPublishedMedia('org', 'site', [entry], { main: false }));
    expect((await getStore().getDoc<Media>(path))?.preparation).toMatchObject({ recipe: 'v3', state: 'ready', source_sha256: source });
    expect(pending).toHaveLength(1);
    release(); await Promise.all(pending);
    expect((await getStore().getDoc<Media>(path))?.prepared_image).toEqual(receipt());
    const html = await withPreviewResponsiveImages('<img src="/preview/site/media/image?token=synthetic">', 'org', 'site', 'synthetic');
    expect(html).toContain('original.avif 770w'); expect(html).not.toContain('w640.avif');
  } finally { release(); await Promise.all(pending); }
});

it('publication completion does not downgrade unknown newer preparation or certify a concurrent storage generation', async () => {
  const send = mockReceipt(receipt()), file = media();
  const entry = { id: file.id, sha256: source, cdn_url: 'https://media.test/photo.png', public_path: '/photo.png', aliases: [], media_recipe: 'v3',
    source_key: file.storage!.key, source_generation: file.storage!.generation, source_account_id: file.storage!.account_id, source_bucket: file.storage!.bucket };
  await getStore().updateDoc(path, { preparation: { state: 'ready', recipe: 'v4', source_sha256: source } });
  await recordPublishedMedia('org', 'site', [entry], { main: false });
  expect((await getStore().getDoc<Media>(path))?.preparation?.recipe).toBe('v4'); expect(send).not.toHaveBeenCalled();
  await getStore().updateDoc(path, { preparation: { state: 'ready', recipe: 'v2', source_sha256: source }, storage: { ...file.storage!, generation: 'concurrent' } });
  await recordPublishedMedia('org', 'site', [entry], { main: false });
  expect((await getStore().getDoc<Media>(path))?.preparation?.recipe).toBe('v2'); expect(send).not.toHaveBeenCalled();
});

it('publication completion never fabricates raster preparation or summary reads for SVG, PDF, icons or unsupported codecs', async () => {
  const send = mockReceipt(receipt()), file = media();
  const entry = { id: file.id, sha256: source, cdn_url: 'https://media.test/file', public_path: '/file', aliases: [], media_recipe: 'v3',
    source_key: file.storage!.key, source_generation: file.storage!.generation, source_account_id: file.storage!.account_id, source_bucket: file.storage!.bucket };
  for (const mime_type of ['image/svg+xml', 'application/pdf', 'image/x-icon', 'image/heic', 'image/bmp', 'image/jxl']) {
    await getStore().updateDoc(path, { mime_type, preparation: undefined });
    await recordPublishedMedia('org', 'site', [entry], { main: false });
    expect((await getStore().getDoc<Media>(path))?.preparation).toBeUndefined();
  }
  expect(send).not.toHaveBeenCalled();
});
