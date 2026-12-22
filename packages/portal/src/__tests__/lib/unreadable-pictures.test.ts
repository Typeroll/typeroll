// A stored picture that cannot be read is found before a build, and named with
// where it is used and what to do. The incident: a small PNG with a wrong
// checksum was accepted, and every publication of the site then failed with a
// message that named neither the picture nor a page.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { paths, type Media } from '@typeroll/shared';
import { GetObjectCommand, S3Client } from '../../lib/net/s3';
import { getStore } from '../../lib/datastore';
import { connectionPath, getConnection, sealCredentials } from '../../lib/publishing/connections';
import { getOrganizationDomains, saveOrganizationDomains } from '../../lib/publishing/domain-config';
import { publicationMediaManifest } from '../../lib/publishing/media-manifest';
import { customerDeployError } from '../../lib/publishing/customer-messages';
import { mediaReadiness } from '../../lib/media/readiness';
import { unreadableInBuild, unreadableInUse } from '../../lib/media/unreadable-pictures';
import { png } from '../helpers/pictures';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const objects = new Map<string, Uint8Array>();
let reads = 0;
const whole = png('whole'), wrong = png('wrong').slice(), cut = png('cut').slice(0, -12);
wrong[wrong.length - 12 - 8]! ^= 1;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const url = (id: string) => `https://cms.example.com/api/sites/site/media/${id}/content`;
const record = (id: string) => getStore().getDoc<Media>(`${paths.media('org', 'site')}/${id}`);
async function store(id: string, body: Uint8Array, extra: Partial<Media> = {}) {
  const key = `private/media/abcdefghij/originals/${sha(body)}/${id}.png`;
  objects.set(key, body);
  await getStore().setDoc(`${paths.media('org', 'site')}/${id}`, { filename: `${id}.png`, mime_type: 'image/png', cdn_url: url(id), sha256: sha(body), size_bytes: body.length, created_at: '',
    storage: { provider: 'organization_r2', account_id: 'a'.repeat(32), bucket: 'private', key, state: 'ready' }, ...extra });
}
const image = (id: string) => ({ id: `block-${id}`, type: 'core/image', data: { src: url(id) } });
const content = () => ({ pages: [{ id: 'home', title: 'Home', blocks: [image('whole'), image('wrong')] }, { id: 'about', title: 'About', fields: { portrait: url('wrong') } }],
  partials: [{ id: 'footer', name: 'Footer', blocks: [image('cut')] }], pageTemplates: [], settings: {} });
const publish = (options: { dryRun?: boolean } = {}, frozen: Record<string, unknown> = content()) => publicationMediaManifest('org', 'site', frozen, 'site.demos.example.com', undefined, options);

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); objects.clear(); reads = 0;
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.spyOn(S3Client.prototype, 'send').mockImplementation(async (command: unknown) => {
    if (!(command instanceof GetObjectCommand)) return {} as never;
    reads++;
    const body = objects.get(command.input.Key!);
    if (!body) throw new Error('storage unavailable');
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(command.input.Range ?? '')!;
    const part = body.slice(Number(from), Number(to) + 1);
    return { Body: { transformToByteArray: async () => part }, ContentLength: part.length, ETag: '"stored"' } as never;
  });
  await getStore().setDoc(paths.site('org', 'site'), { media_id: 'abcdefghij', publishing_mode: 'customer_git' });
  await getConnection('org', 'cloudflare');
  await getStore().updateDoc(connectionPath('org', 'cloudflare'), { status: 'connected', media_ready: true, cloudflare: { account_id: 'a'.repeat(32), bucket: 'private', public_bucket: 'public' },
    encrypted_credentials: sealCredentials('org', 'cloudflare', { access_key_id: 'synthetic', secret_access_key: 'synthetic' }) });
  await saveOrganizationDomains('org', { revision: (await getOrganizationDomains('org')).revision, sites_domain: 'demos.example.com', media_host: 'media.example.net', dns_mode: 'external' });
  await store('whole', whole); await store('wrong', wrong); await store('cut', cut);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('a publication', () => {
  it('stops before a build and names every picture, where it is used and what to do', async () => {
    const error = await publish().catch(problem => problem);
    expect(error).toMatchObject({ status: 409, code: 'media_unreadable', details: { unreadable_media_total: 2 } });
    expect(error.details.unreadable_media).toEqual(expect.arrayContaining([
      { media_id: 'wrong', filename: 'wrong.png', reason: expect.any(String), used_by: [{ kind: 'page', id: 'home', title: 'Home' }, { kind: 'page', id: 'about', title: 'About' }], used_by_total: 2 },
      { media_id: 'cut', filename: 'cut.png', reason: expect.any(String), used_by: [{ kind: 'partial', id: 'footer', title: 'Footer' }], used_by_total: 1 }]));
    expect(error.message).toMatch(/^The site was not published: the picture (?:wrong|cut)\.png, used in “.+”, cannot be read\./);
    expect(error.message).toContain('1 more picture has the same problem. Upload the picture again or choose another one, save, and publish again.');
    // Marked, so readiness and the plan say it without reading the files again.
    expect(mediaReadiness((await record('wrong'))!)).toMatchObject({ state: 'failed', selectable: false, message: expect.stringContaining('Upload the picture again') });
    expect(await record('whole')).toMatchObject({ picture_checked: sha(whole) });
    const before = reads;
    await expect(publish()).rejects.toMatchObject({ code: 'media_unreadable' });
    expect(reads).toBe(before);
  });

  it('does the same in a dry run, which writes nothing', async () => {
    await expect(publish({ dryRun: true })).rejects.toMatchObject({ code: 'media_unreadable' });
    expect(await record('wrong')).not.toHaveProperty('unreadable_picture');
    expect(await record('whole')).not.toHaveProperty('picture_checked');
  });

  it('goes on when the damaged pictures are not used, or were replaced', async () => {
    await expect(publish({}, { pages: [{ id: 'home', title: 'Home', blocks: [image('whole')] }] })).resolves.toMatchObject({ manifest: { entries: [{ id: 'whole' }] } });
    await expect(publish()).rejects.toMatchObject({ code: 'media_unreadable' });
    await store('wrong', png('new'), (({ preparation, unreadable_picture }) => ({ preparation, unreadable_picture }))((await record('wrong'))!));
    await store('cut', png('newer'));
    expect(mediaReadiness((await record('wrong'))!).state).toBe('ready');
    await expect(publish()).resolves.toMatchObject({ manifest: { entries: expect.any(Array) } });
  });

  it('leaves a file it cannot fetch now to the build, which reads every picture', async () => {
    objects.clear();
    await expect(publish()).resolves.toMatchObject({ manifest: { entries: expect.any(Array) } });
    expect(await record('wrong')).not.toHaveProperty('picture_checked');
  });
});

it('is known before a publication is started, from the saved content', async () => {
  await getStore().setDoc(paths.version('org', 'site', 'main'), { name: 'Main', kind: 'main', created_at: '2026-01-01T00:00:00Z' });
  await getStore().setDoc(paths.settings('org', 'site'), { site_name: 'Site', language: 'en' });
  await getStore().setDoc(paths.page('org', 'site', 'home'), { title: 'Home', slug: '', status: 'published', content_mode: 'blocks', blocks: [image('wrong')] });
  expect(await unreadableInUse('org', 'site', 'main')).toEqual([]);
  await expect(publish()).rejects.toMatchObject({ code: 'media_unreadable' });
  expect(await unreadableInUse('org', 'site', 'main')).toEqual([expect.objectContaining({ media_id: 'wrong', used_by: [{ kind: 'page', id: 'home', title: 'Home' }] })]);
});

it('names the picture that stopped a build, and marks it for the next publication', async () => {
  const publicUrl = 'https://media.example.net/media/abcdefghij/wrong.png';
  const frozen = async () => ({ pages: [{ id: 'home', title: 'Home', blocks: [{ id: 'b', type: 'core/image', data: { src: publicUrl } }] }], media_manifest: { entries: [{ id: 'wrong', sha256: sha(wrong), cdn_url: publicUrl, public_path: '/wrong.png' }] } });
  const task = (cause: string) => ({ status: 'failed' as const, error_code: 'media_build_process_exit_1', error_detail: { cause, lines: [] } });
  const picture = await unreadableInBuild({ orgId: 'org', siteId: 'site' }, task('Error: PNG animation could not be verified · step=inspect_image media="wrong" file="/wrong.png" object="wrong.png" attempts=1') as never, frozen);
  expect(picture).toMatchObject({ media_id: 'wrong', filename: 'wrong.png', used_by: [{ kind: 'page', id: 'home', title: 'Home' }] });
  expect(await record('wrong')).toMatchObject({ unreadable_picture: true, preparation: { state: 'unreadable', source_sha256: sha(wrong) } });
  // Storage trouble says nothing about the picture.
  expect(await unreadableInBuild({ orgId: 'org', siteId: 'site' }, task('Error: media_transfer_interrupted · step=inspect_image media="whole" file="/whole.png" attempts=3') as never, frozen)).toBeNull();
});

describe('what an editor reads', () => {
  const picture = { media_id: 'wrong', filename: 'wrong.png', reason: 'x', used_by: [{ kind: 'page' as const, id: 'home', title: 'Home' }, { kind: 'partial' as const, id: 'footer', title: 'Footer' }], used_by_total: 3 };
  it('is plain, with links to the picture and to what uses it', () => {
    const error = customerDeployError({ status: 'failed', failure: { code: 'media_unreadable', unreadable_media: [picture], unreadable_media_total: 1 } }, 'The site was not published: the picture …', 'club');
    expect(error.text).toBe('The site was not published: one picture cannot be read. The live site has not changed.');
    expect(error.issues).toEqual([{ text: 'wrong.png cannot be read. Its file is probably damaged or incomplete.', action: expect.stringContaining('Replace the picture in the media library'), used: true, more: 1,
      link: { href: '/app/sites/club/media?q=wrong.png', label: 'Open the picture' }, pages: [{ path: 'Home', href: '/app/sites/club/pages/home' }, { path: 'Footer', href: '/app/sites/club/partials/footer' }] }]);
  });
  it('is plain for a job from before pictures were named too', () => {
    const error = customerDeployError({ status: 'failed', failure: { code: 'media_build_process_exit_1', diagnostic: { cause: 'Error: PNG animation could not be verified', lines: ['TYPEROLL_MEDIA_FAILURE step=inspect_image media="m1" file="/media/abc/logo.png" object="x" attempts=1'] } } }, 'PNG animation could not be verified · step=inspect_image', 'club');
    expect(error.text).not.toContain('PNG animation');
    expect(error.issues[0]).toMatchObject({ text: expect.stringContaining('logo.png cannot be read'), link: { href: '/app/sites/club/media?q=logo.png' } });
    expect(error.technical).toContain('PNG animation could not be verified');
  });
});
