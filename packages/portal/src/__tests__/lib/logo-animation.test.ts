// The Site logo's hover animation from the stored file to the preview, the
// publication, the API and the write warnings.
vi.mock('../../lib/publishing/media-migration-queue', () => ({ enqueueMediaMigration: vi.fn(async () => {}) }));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { MAIN_VERSION_ID, buildCoreBlockRegistry, paths, type Media } from '@typeroll/shared';
import { lampLogo } from '../../../../shared/src/__tests__/animated-logo-fixture';
import { GetObjectCommand, PutObjectCommand, S3Client } from '../../lib/net/s3';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { singleBlockWriteWarnings, treeWriteWarnings } from '../../lib/block-write-warnings';
import { logoAnimationReport, logoAnimationValues, publicLogoAnimationReport, publicationLogoAnimations, withLogoAnimations } from '../../lib/media/logo-animation';
import { publicationMediaManifest } from '../../lib/publishing/media-manifest';
import { captureImpact, compareImpact } from '../../lib/publishing/impact';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';
import { getOrganizationDomains, saveOrganizationDomains } from '../../lib/publishing/domain-config';

const ORG = 'org', SITE = 'site', ctx = { orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID };
const account = 'a'.repeat(32), bucket = 'customer-private';
const sha = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const address = (id: string) => `https://cms.example.com/api/sites/${SITE}/media/${id}/content`;
const objects = new Map<string, Buffer>();
let reads = 0;

/** A finished upload, stored as it is: no sanitized marker, as before SVG files were sanitized. */
async function stored(id: string, bytes: string, extra: Partial<Media> & Record<string, unknown> = {}) {
  const key = `private/media/abcdefghij/originals/${id}`;
  objects.set(key, Buffer.from(bytes));
  const media = { filename: `${id}.svg`, mime_type: 'image/svg+xml', cdn_url: address(id), sha256: sha(bytes), size_bytes: Buffer.byteLength(bytes), created_at: '2026-01-01T00:00:00Z',
    storage: { provider: 'organization_r2' as const, account_id: account, bucket, key, generation: 'r', state: 'ready' as const, grant_expires_at: '' }, ...extra };
  await getStore().setDoc(`${paths.media(ORG, SITE)}/${id}`, media);
  return { id, ...media } as Media & { id: string };
}
const logo = (value: string, id = 'logo') => ({ id, type: 'template/site_logo', data: { hover_animation: value } });
const header = (value: string) => ({ id: 'header', name: 'Header', kind: 'header', status: 'published', content_mode: 'blocks', blocks: [{ id: 'bar', type: 'core/container', data: {}, children: [logo(value)] }] });

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); objects.clear(); reads = 0;
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.com');
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.spyOn(S3Client.prototype, 'send').mockImplementation(async (command: any) => {
    if (command instanceof GetObjectCommand) {
      reads++;
      const body = objects.get(command.input.Key);
      if (!body) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
      return { Body: { transformToByteArray: async () => new Uint8Array(body) }, ContentLength: body.length, ETag: '"e"' } as never;
    }
    if (command instanceof PutObjectCommand) { objects.set(command.input.Key, Buffer.from(command.input.Body as Uint8Array)); return { ETag: '"e"' } as never; }
    return {} as never;
  });
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'Lamp & Co', media_id: 'abcdefghij', created_at: '2026-01-01T00:00:00Z' });
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01T00:00:00Z', robots_blocked: false });
  await getStore().setDoc(connectionPath(ORG, 'cloudflare'), { revision: 'r', status: 'connected', media_ready: true, cloudflare: { account_id: account, bucket, public_bucket: 'customer-public' },
    encrypted_credentials: sealCredentials(ORG, 'cloudflare', { access_key_id: 'synthetic', secret_access_key: 'synthetic' }) });
  const config = await getOrganizationDomains(ORG);
  await saveOrganizationDomains(ORG, { revision: config.revision, sites_domain: 'demos.example.com', media_host: 'media.example.net', dns_mode: 'external' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('a file as a logo animation', () => {
  it('works for an SVG uploaded before the release, sanitized as it is read', async () => {
    const media = await stored('old', lampLogo({ after: '<script>alert(1)</script><path d="M0 0" onclick="alert(2)"/>' }));
    const report = await logoAnimationReport(ORG, media);
    expect(report).toMatchObject({ usable: true, frames: 6, width: 160, height: 40, notes: [] });
    expect(report.svg).not.toMatch(/script|onclick|alert/);
    expect(await publicLogoAnimationReport(ORG, media)).not.toHaveProperty('svg');
    // The same file is read from storage once.
    expect(reads).toBe(1);
  });

  it('is refused with a plain reason', async () => {
    const reason = async (media: Media & { id: string }) => { const report = await publicLogoAnimationReport(ORG, media); return report.usable ? null : [report.code, report.reason]; };
    expect(await reason(await stored('photo', 'x', { filename: 'photo.png', mime_type: 'image/png' }))).toEqual(['not_svg', expect.stringContaining('not an SVG')]);
    expect(await reason(await stored('one', lampLogo({ frames: 1 })))).toEqual(['too_few_frames', expect.stringContaining('one frame')]);
    expect(await reason(await stored('broken', '<svg xmlns="http://www.w3.org/2000/svg"><g>'))).toEqual(['invalid_svg', expect.any(String)]);
    expect(await reason(await stored('huge', 'x', { size_bytes: 5 * 1024 * 1024 }))).toEqual(['too_large', expect.stringContaining('100 KB')]);
    const uploading = await stored('uploading', lampLogo());
    expect(await reason({ ...uploading, storage: { ...uploading.storage!, state: 'uploading' } })).toEqual(['not_ready', expect.any(String)]);
    // Other bytes than the record names are never used.
    expect(await reason({ ...await stored('swapped', lampLogo({ frames: 3 })), sha256: sha('other') })).toEqual(['unavailable', expect.any(String)]);
  });

  it('never takes markup that a record carries', async () => {
    const hostile = lampLogo({ frames: 4 });
    const photo = await stored('photo', 'x', { filename: 'photo.png', mime_type: 'image/png', logo_animation_svg: hostile });
    const lamp = await stored('lamp', lampLogo({ frames: 3 }), { logo_animation_svg: hostile });
    const [first, second] = await withLogoAnimations(ORG, [photo, lamp], [photo.cdn_url, lamp.cdn_url]);
    expect(first).not.toHaveProperty('logo_animation_svg');
    expect(second!.logo_animation_svg).not.toBe(hostile);
    expect(second!.logo_animation_svg).toContain('frame-3');
    expect((await withLogoAnimations(ORG, [lamp], []))[0]).not.toHaveProperty('logo_animation_svg');
  });
});

describe('in the preview', () => {
  const page = { id: 'home', title: 'Home', slug: 'home', content_mode: 'blocks', status: 'published', blocks: [{ id: 'h', type: 'core/heading', data: { text: 'Home' } }], html_content: '' };
  const write = async (value: string) => {
    await getStore().setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/home`, page);
    await getStore().setDoc(`${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/header`, header(value));
    await getStore().setDoc(`${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/footer`, { ...header(value), id: 'footer', name: 'Footer', kind: 'footer' });
  };

  it('is written into the editor canvas, once for each logo', async () => {
    await write((await stored('lamp', lampLogo())).cdn_url);
    const { renderPreview } = await import('../../lib/render-preview');
    const html = (await renderPreview(ORG, SITE, 'home', MAIN_VERSION_ID, {}))!;
    expect(html.match(/<svg class="tr-logo-animation"/g)).toHaveLength(2);
    expect(html).toContain('id="trl-b1-v"'); expect(html).toContain('id="trl-b2-v"');
    expect(html).toContain('.tr-logo-strip');
    expect(html).not.toContain('data-tr-hover');
  });

  it('is written into a shared preview, whose addresses carry a token', async () => {
    const lamp = await stored('lamp', lampLogo());
    const { rewritePreviewMediaUrls, withPreviewResponsiveImages } = await import('../../lib/preview-media');
    await write(lamp.cdn_url);
    const { renderPreview } = await import('../../lib/render-preview');
    const html = (await renderPreview(ORG, SITE, 'home', MAIN_VERSION_ID, { sharedMediaToken: 'token' }))!;
    expect(html).toContain('data-tr-hover-animation');
    const out = await withPreviewResponsiveImages(rewritePreviewMediaUrls(html, SITE, 'token'), ORG, SITE, 'token', undefined, 42);
    expect(out.match(/<svg class="tr-logo-animation"/g)).toHaveLength(2);
    expect(out).toContain('id="trl-h1-v"'); expect(out).toContain('id="trl-f1-v"');
    expect(out).not.toContain('data-tr-hover');
  });

  it('gives way to the ordinary picture when the file does not work', async () => {
    await write((await stored('one', lampLogo({ frames: 1 }))).cdn_url);
    const { renderPreview } = await import('../../lib/render-preview');
    const html = (await renderPreview(ORG, SITE, 'home', MAIN_VERSION_ID, {}))!;
    expect(html).not.toMatch(/<svg class="tr-logo-animation"|data-tr-hover/);
    expect(html).toContain('<img');
  });
});

describe('in a publication', () => {
  it('is frozen by media id, from sanitized markup, and the reference follows the file', async () => {
    const lamp = await stored('lamp', lampLogo({ after: '<script>alert(1)</script>' }));
    const result = await publicationMediaManifest(ORG, SITE, { partials: [header(lamp.cdn_url)] }, 'site.demos.example.com');
    expect(Object.keys(result.logoAnimations!)).toEqual(['lamp']);
    expect(result.logoAnimations!.lamp).toMatch(/^<svg .*frame-6/);
    expect(result.logoAnimations!.lamp).not.toContain('script');
    expect(result.warnings).toEqual([]);
    expect(JSON.stringify(result.media)).not.toContain('frame-1');
    expect((result.content.partials[0] as any).blocks[0].children[0].data.hover_animation).toBe(result.media[0]!.cdn_url);
  });

  it('reads nothing for a site without one, and leaves the publication as it was', async () => {
    const lamp = await stored('lamp', lampLogo(), { svg_sanitized: { sha256: sha(lampLogo()) } });
    const result = await publicationMediaManifest(ORG, SITE, { partials: [{ ...header(''), blocks: [{ id: 'i', type: 'core/image', data: { src: lamp.cdn_url } }] }] }, 'site.demos.example.com');
    expect(result.logoAnimations).toBeNull();
    expect(reads).toBe(0);
  });

  it('warns and shows the ordinary logo when the file does not play', async () => {
    const one = await stored('one', lampLogo({ frames: 1 }));
    const result = await publicationMediaManifest(ORG, SITE, { partials: [header(one.cdn_url)] }, 'site.demos.example.com');
    expect(result.logoAnimations).toBeNull();
    expect(result.warnings).toEqual([expect.stringMatching(/^The hover animation one\.svg of the Site logo does not play, and the ordinary logo is shown\. The SVG has one frame/)]);
  });

  it('waits for storage instead of losing the animation', async () => {
    const lamp = await stored('lamp', lampLogo({ frames: 9 }));
    objects.clear();
    await expect(publicationLogoAnimations(ORG, { partials: [header(lamp.cdn_url)] }, [lamp], item => [item.cdn_url], item => item.id)).rejects.toMatchObject({ status: 503, code: 'media_storage_unavailable' });
  });

  it('finds a file that a custom block type\'s own setting names', async () => {
    const lamp = await stored('lamp', lampLogo()), other = await stored('drawing', lampLogo({ frames: 0 }));
    const content = { blockTypes: [{ id: 'site/brand', composition: [logo('{{props.moving}}')] }], pages: [{ id: 'p', blocks: [{ id: 'b', type: 'site/brand', data: { moving: lamp.cdn_url, art: other.cdn_url } }] }] };
    expect(logoAnimationValues(content)).toEqual(['{{props.moving}}']);
    const result = await publicationLogoAnimations(ORG, content, [lamp, other], item => [item.cdn_url], item => item.id);
    expect(Object.keys(result.animations!)).toEqual(['lamp']);
    expect(result.warnings).toEqual([]);
  });

  it('counts as a change when the file or its original setting changes', () => {
    const publication = { version_id: 'main', core_commit: 'c', partials: [header(address('lamp'))], extensions: null };
    const at = (extra: Record<string, unknown> = {}) => captureImpact(publication, ORG, SITE, [{ id: 'lamp', cdn_url: address('lamp'), filename: 'lamp.svg', sha256: 'a', ...extra }]);
    expect(compareImpact(at(), at({ sha256: 'b' })).changes.map(change => change.id)).toEqual(['lamp']);
    expect(compareImpact(at(), at({ use_original: true })).changes.map(change => change.id)).toEqual(['lamp']);
    expect(at({ use_original: false })).toEqual(at());
  });
});

describe('write warnings', () => {
  const registry = buildCoreBlockRegistry();
  it('name the logo whose file will not play, for a tree and for one block', async () => {
    const one = await stored('one', lampLogo({ frames: 1 })), lamp = await stored('lamp', lampLogo());
    const tree = (value: string) => treeWriteWarnings(ctx, header(value).blocks, registry).then(list => list.filter(warning => warning.code === 'site_logo_animation_unusable'));
    expect(await tree(one.cdn_url)).toEqual([expect.objectContaining({ block_id: 'logo', path: 'blocks[0].children[0].data.hover_animation', message: expect.stringContaining('one frame') })]);
    expect(await tree(lamp.cdn_url)).toEqual([]);
    expect(await tree('{{props.moving}}')).toEqual([]);
    expect(await tree('https://elsewhere.invalid/logo.svg')).toEqual([expect.objectContaining({ message: expect.stringContaining('media library') })]);
    const single = (data: Record<string, unknown>) => singleBlockWriteWarnings(ctx, [logo(one.cdn_url)], 'logo', { data }, registry).then(list => list.map(warning => warning.code));
    expect(await single({ hover_animation: one.cdn_url })).toEqual(['site_logo_animation_unusable']);
    expect(await single({ hover_duration_ms: 500 })).toEqual([]);
  });
});
