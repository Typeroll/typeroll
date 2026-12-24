import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  buildExport, findExportSite, isExportBuildError, loadThemeFontVendor, mirrorExportMedia, missingPlatformFiles,
  nodeVersionError, privateMediaAddress, rewriteMediaAddresses, writeBuildTree,
} from './lib/export-build.mjs';

const PORTAL = 'https://portal.test';
const STORAGE = 'https://storage.test';
const KEY = 'tr_test_key';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const address = (id, site = 'default') => `${PORTAL}/api/sites/${site}/media/${id}/content`;

async function temporary(t, prefix) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}
const writeJson = async (file, value) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, JSON.stringify(value)); };

/** An unpacked export: one site with a ready private file, an abandoned upload and a file on a public host. */
async function exportFixture(t, { pages = {} } = {}) {
  const exportDir = await temporary(t, 'tr-export-');
  const siteDir = path.join(exportDir, 'organizations/default/sites/default');
  await writeJson(`${siteDir}.json`, { name: 'Mirror test' });
  await writeJson(path.join(siteDir, 'versions/main.json'), { name: 'Main', kind: 'main', robots_blocked: false });
  await writeJson(path.join(siteDir, 'versions/main/settings/default.json'), { site_name: 'Mirror test', fonts: { heading: 'Inter', body: 'Inter' }, logo: address('ready') });
  await writeJson(path.join(siteDir, 'media/ready.json'), {
    filename: 'my photo.png', cdn_url: address('ready'), mime_type: 'image/png', size_bytes: PNG.byteLength, sha256: sha256(PNG), width: 1, height: 1,
    storage: { state: 'ready' }, variants: [{ width: 640, format: 'webp', cdn_url: `${address('ready')}?variant=w640.webp` }],
  });
  await writeJson(path.join(siteDir, 'media/abandoned.json'), { filename: 'never.png', cdn_url: address('abandoned'), storage: { state: 'uploading' } });
  await writeJson(path.join(siteDir, 'media/public.json'), { filename: 'cdn.png', cdn_url: 'https://media.example.com/cdn.png' });
  for (const [id, page] of Object.entries(pages)) await writeJson(path.join(siteDir, `versions/main/pages/${id}.json`), page);
  await writeJson(path.join(exportDir, 'export-manifest.json'), { format: 'typeroll-content-export', format_version: 1, site_id: 'default', version_id: 'main' });
  return { exportDir, siteDir };
}

/** The portal and its storage: the portal answers a bearer key with a redirect to a signed address. */
function fakePortal(files = { ready: PNG }) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const authorization = new Headers(init.headers ?? {}).get('authorization');
    calls.push({ url: url.href, authorization, redirect: init.redirect });
    if (url.origin === PORTAL) {
      if (authorization !== `Bearer ${KEY}`) return new Response('{"error":"Unauthorized"}', { status: 401 });
      const id = /\/media\/([^/]+)\/content$/.exec(url.pathname)?.[1];
      if (!files[id]) return new Response('{"error":"Media not found."}', { status: 404 });
      return new Response(null, { status: 302, headers: { Location: `${STORAGE}/signed/${id}?X-Amz-Signature=abc` } });
    }
    if (url.origin === STORAGE) {
      // Storage refuses a request that carries another service's credential.
      if (authorization) return new Response('credential leaked', { status: 400 });
      return new Response(files[/\/signed\/([^/?]+)/.exec(url.pathname)[1]], { status: 200 });
    }
    throw new Error(`unexpected request to ${url.origin}`);
  };
  return { fetchImpl, calls };
}

test('an unsupported Node.js is named with the version that is needed', () => {
  assert.equal(nodeVersionError('v22.23.4', '>=22.23.4'), null);
  assert.equal(nodeVersionError('v22.24.0', '>=22.23.4'), null);
  assert.equal(nodeVersionError('v24.0.0', '>=22.23.4'), null);
  for (const old of ['v22.23.1', 'v22.9.9', 'v20.19.0']) {
    const message = nodeVersionError(old, '>=22.23.4');
    assert.match(message, /Node\.js 22\.23\.4 or later is needed/);
    assert.ok(message.includes(old.slice(1)));
  }
  // A range in a form this does not read is left to the renderer.
  assert.equal(nodeVersionError('v18.0.0', '^22 || ^24'), null);
});

test('the repository declares the Node.js range the build entry point checks', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const range = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).engines.node;
  assert.match(range, /^>=\d+\.\d+\.\d+$/);
  const minimum = range.slice(2);
  assert.equal(nodeVersionError(`v${minimum}`, range), null);
  assert.ok(nodeVersionError('v0.0.1', range).includes(minimum));
  // The guide states the same minimum.
  const guide = await fs.readFile(path.join(root, 'packages/docs-site/src/content/docs/guides/export-and-backup.mdx'), 'utf8');
  assert.ok(guide.includes(`Node.js ${minimum}`), `export-and-backup.mdx must name Node.js ${minimum}`);
});

test('a private library address is recognised with or without its origin', () => {
  assert.deepEqual(privateMediaAddress(address('abc')), { origin: PORTAL, siteId: 'default', mediaId: 'abc' });
  assert.deepEqual(privateMediaAddress('/api/sites/s1/media/abc/content'), { origin: null, siteId: 's1', mediaId: 'abc' });
  assert.equal(privateMediaAddress('https://media.example.com/cdn.png'), null);
  assert.equal(privateMediaAddress(`see ${address('abc')}`), null);
});

test('references are rewritten in markup, variants and nested data, and only for mirrored files', () => {
  const local = new Map([['ready', '/_typeroll/media/ready/photo.png']]);
  const remaining = new Set();
  const page = {
    image: address('ready'),
    blocks: [{ data: { html: `<img src="${address('ready')}" srcset="${address('ready')}?variant=w640.webp 640w"><img src='/api/sites/default/media/ready/content'><img src="${address('gone')}">` } }],
    other_site: address('ready', 'another'), count: 3, none: null,
  };
  const rewritten = rewriteMediaAddresses(page, 'default', local, remaining);
  assert.equal(rewritten.image, '/_typeroll/media/ready/photo.png');
  assert.equal(rewritten.blocks[0].data.html,
    `<img src="/_typeroll/media/ready/photo.png" srcset="/_typeroll/media/ready/photo.png 640w"><img src='/_typeroll/media/ready/photo.png'><img src="${address('gone')}">`);
  assert.equal(rewritten.other_site, address('ready', 'another'));
  assert.deepEqual([rewritten.count, rewritten.none], [3, null]);
  assert.deepEqual([...remaining], ['gone']);
  assert.equal(page.image, address('ready'), 'the export itself is not changed');
});

test('media is downloaded with the key sent to the portal only, verified and reused', async t => {
  const { siteDir } = await exportFixture(t);
  const mediaDir = await temporary(t, 'tr-export-media-');
  const portal = fakePortal();
  const mirror = await mirrorExportMedia({ siteDir, siteId: 'default', mediaDir, portalUrl: PORTAL, apiKey: KEY, fetchImpl: portal.fetchImpl });

  assert.deepEqual([...mirror.localPaths], [['ready', '/_typeroll/media/ready/my_photo.png']]);
  assert.deepEqual(mirror.unfinished, ['abandoned'], 'an upload that never completed is not requested');
  assert.deepEqual(mirror.failed, []);
  assert.deepEqual([mirror.downloaded, mirror.reused, mirror.external], [1, 0, 1]);
  assert.deepEqual(await fs.readFile(path.join(mediaDir, 'ready/my_photo.png')), PNG);
  assert.deepEqual(portal.calls, [
    { url: address('ready'), authorization: `Bearer ${KEY}`, redirect: 'manual' },
    { url: `${STORAGE}/signed/ready?X-Amz-Signature=abc`, authorization: null, redirect: 'manual' },
  ]);

  const again = fakePortal();
  const second = await mirrorExportMedia({ siteDir, siteId: 'default', mediaDir, portalUrl: PORTAL, apiKey: KEY, fetchImpl: again.fetchImpl });
  assert.deepEqual([second.downloaded, second.reused, again.calls.length], [0, 1, 0]);
});

test('a file that is missing or differs from its checksum is reported, not saved', async t => {
  const { siteDir } = await exportFixture(t);
  await writeJson(path.join(siteDir, 'media/lost.json'), { filename: 'lost.png', cdn_url: address('lost'), storage: { state: 'ready' } });
  const mediaDir = await temporary(t, 'tr-export-media-');
  const mirror = await mirrorExportMedia({ siteDir, siteId: 'default', mediaDir, portalUrl: PORTAL, apiKey: KEY, fetchImpl: fakePortal({ ready: Buffer.from('other bytes') }).fetchImpl });
  assert.deepEqual(mirror.failed, [
    { id: 'lost', reason: 'HTTP 404' },
    { id: 'ready', reason: 'the downloaded file does not match the checksum in the export' },
  ]);
  assert.equal(mirror.localPaths.size, 0);
  assert.deepEqual(await fs.readdir(mediaDir), []);
});

test('the key is never sent to a host the caller did not name, and its absence is explained', async t => {
  const { siteDir } = await exportFixture(t);
  const mediaDir = await temporary(t, 'tr-export-media-');
  const portal = fakePortal();
  const base = { siteDir, siteId: 'default', mediaDir, fetchImpl: portal.fetchImpl };
  await assert.rejects(mirrorExportMedia({ ...base, portalUrl: 'https://app.typeroll.com', apiKey: KEY }),
    error => isExportBuildError(error) && /media files are on https:\/\/portal\.test, not on https:\/\/app\.typeroll\.com/.test(error.message));
  await assert.rejects(mirrorExportMedia({ ...base, portalUrl: PORTAL, apiKey: undefined }),
    error => isExportBuildError(error) && /Set TYPEROLL_API_KEY/.test(error.message) && /--skip-media/.test(error.message));
  await assert.rejects(mirrorExportMedia({ ...base, portalUrl: 'http://portal.test', apiKey: KEY }), /must use HTTPS/);
  assert.equal(portal.calls.length, 0);
});

test('the build tree drops records without a file and keeps the export unchanged', async t => {
  const { exportDir, siteDir } = await exportFixture(t, { pages: { home: { title: 'Home', image: address('ready'), stale: address('abandoned') } } });
  await writeJson(path.join(siteDir, 'records/notebook/entry/n1.json'), { note: address('gone') });
  const before = await fs.readFile(path.join(siteDir, 'versions/main/pages/home.json'), 'utf8');
  const site = await findExportSite(exportDir);
  assert.deepEqual([site.org, site.site, site.version], ['default', 'default', 'main']);
  const workDir = await temporary(t, 'tr-export-work-');
  const mirror = { localPaths: new Map([['ready', '/_typeroll/media/ready/my_photo.png']]), unfinished: ['abandoned'] };
  const remaining = await writeBuildTree({ exportDir, workDir, site, mirror });

  const built = path.join(workDir, 'organizations/default/sites/default');
  assert.deepEqual((await fs.readdir(path.join(built, 'media'))).sort(), ['public.json', 'ready.json']);
  const record = JSON.parse(await fs.readFile(path.join(built, 'media/ready.json'), 'utf8'));
  assert.equal(record.cdn_url, '/_typeroll/media/ready/my_photo.png');
  assert.equal(record.variants, undefined, 'variants name files that were not mirrored');
  assert.deepEqual([record.width, record.height], [1, 1]);
  assert.equal(JSON.parse(await fs.readFile(path.join(built, 'versions/main/settings/default.json'), 'utf8')).logo, '/_typeroll/media/ready/my_photo.png');
  assert.deepEqual(remaining, ['abandoned'], 'page references without a file are reported; working records are not');
  assert.equal(await fs.readFile(path.join(siteDir, 'versions/main/pages/home.json'), 'utf8'), before);
});

test('an export directory that is not one, or holds several sites, is explained', async t => {
  const empty = await temporary(t, 'tr-export-empty-');
  await assert.rejects(findExportSite(empty), /not an unpacked content export/);
  const { exportDir } = await exportFixture(t);
  await writeJson(path.join(exportDir, 'organizations/default/sites/second/versions/main/settings/default.json'), {});
  await assert.rejects(findExportSite(exportDir), /holds 2 sites/);
  assert.equal((await findExportSite(exportDir, { site: 'second' })).site, 'second');
});

test('the font copier loads and leaves a site that uses the Google CDN alone', async t => {
  const workDir = await temporary(t, 'tr-export-fonts-');
  const vendorThemeFonts = await loadThemeFontVendor(workDir);
  const unreachable = async () => { throw new Error('no network in tests'); };
  assert.deepEqual(await vendorThemeFonts(path.join(workDir, 'out'), { heading: 'Inter', body: 'Inter', delivery: 'google' }, unreachable), { delivery: 'google', files: 0, bytes: 0 });
  assert.deepEqual(await vendorThemeFonts(path.join(workDir, 'out'), { heading: 'system-ui', body: 'system-ui' }, unreachable), { delivery: 'none', files: 0, bytes: 0 });
});

test('a built export serves its own pictures and the font stylesheet its pages link', async t => {
  // The renderer's own fixture site, as an export would hold it, with a page that shows a private library file.
  const root = fileURLToPath(new URL('../', import.meta.url));
  const exportDir = await temporary(t, 'tr-export-site-');
  await fs.cp(path.join(root, 'packages/site-template/fixtures/organizations/default'), path.join(exportDir, 'organizations/default'), { recursive: true });
  const siteDir = path.join(exportDir, 'organizations/default/sites/default');
  await writeJson(path.join(siteDir, 'media/ready.json'), { filename: 'photo.png', cdn_url: address('ready'), mime_type: 'image/png', size_bytes: PNG.byteLength, sha256: sha256(PNG), width: 1, height: 1, storage: { state: 'ready' } });
  await writeJson(path.join(siteDir, 'media/abandoned.json'), { filename: 'never.png', cdn_url: address('abandoned'), storage: { state: 'uploading' } });
  await writeJson(path.join(siteDir, 'versions/main/pages/gallery.json'), {
    title: 'Gallery', slug: 'gallery', path: '/gallery', content_type: 'page', content_mode: 'blocks', status: 'published', fields: {},
    blocks: [{ id: 'g1', type: 'core/html', data: { html: `<h1>Gallery</h1><img src="${address('ready')}" alt="A photo">` } }],
  });
  const outDir = await temporary(t, 'tr-export-out-');
  const mediaDir = await temporary(t, 'tr-export-media-');
  const fontCalls = [];
  const vendorFonts = async (buildDir, fonts) => {
    fontCalls.push({ buildDir, fonts });
    await fs.mkdir(path.join(buildDir, '_typeroll/fonts'), { recursive: true });
    await fs.writeFile(path.join(buildDir, '_typeroll/fonts/fonts.css'), '/* test */\n');
    return { delivery: 'self_hosted', files: 0, bytes: 0 };
  };
  const lines = [];
  const result = await buildExport({ exportDir, outDir, mediaDir, siteUrl: 'https://www.example.test', portalUrl: PORTAL, apiKey: KEY, fetchImpl: fakePortal().fetchImpl, vendorFonts, log: line => lines.push(line) });

  const gallery = await fs.readFile(path.join(outDir, 'gallery/index.html'), 'utf8');
  assert.match(gallery, /<img[^>]*src="\/_typeroll\/media\/ready\/photo\.png"/);
  assert.ok(!gallery.includes('/api/sites/'), 'no address that only the portal can answer is left in the page');
  assert.deepEqual(await fs.readFile(path.join(outDir, '_typeroll/media/ready/photo.png')), PNG);
  assert.ok(gallery.includes('https://www.example.test/gallery/'));

  // The fixture site self-hosts Inter: every page links the stylesheet, so the build has to write it.
  assert.ok(gallery.includes('href="/_typeroll/fonts/fonts.css"'));
  assert.equal(fontCalls.length, 1);
  assert.equal(fontCalls[0].buildDir, outDir);
  assert.deepEqual(fontCalls[0].fonts, { heading: 'Inter', body: 'Inter', size_base: 16 });
  assert.deepEqual(await missingPlatformFiles(outDir), []);
  assert.deepEqual(result.remaining, []);
  assert.ok(lines.some(line => /left out 1 media record whose upload never completed: abandoned/.test(line)));

  // Without the stylesheet the same output is refused, which is what a bare `astro build` leaves behind.
  await fs.rm(path.join(outDir, '_typeroll/fonts/fonts.css'));
  assert.deepEqual(await missingPlatformFiles(outDir), ['/_typeroll/fonts/fonts.css']);
  await fs.rm(path.join(outDir, '_typeroll/media/ready/photo.png'));
  assert.deepEqual(await missingPlatformFiles(outDir), ['/_typeroll/fonts/fonts.css', '/_typeroll/media/ready/photo.png']);
});

test('a build stops before rendering when a media file cannot be downloaded', async t => {
  const { exportDir } = await exportFixture(t);
  const outDir = await temporary(t, 'tr-export-out-');
  const mediaDir = await temporary(t, 'tr-export-media-');
  let built = false;
  const options = { exportDir, outDir, mediaDir, siteUrl: 'https://www.example.test', portalUrl: PORTAL, apiKey: KEY, fetchImpl: fakePortal({}).fetchImpl, log: () => {},
    runBuild: async () => { built = true; }, vendorFonts: async () => ({ delivery: 'none', files: 0, bytes: 0 }) };
  await assert.rejects(buildExport(options), error => isExportBuildError(error) && /1 media file could not be downloaded:\n {2}ready: HTTP 404/.test(error.message));
  assert.equal(built, false);
  await assert.rejects(buildExport({ ...options, siteUrl: undefined }), /--site-url/);
  const allowed = await buildExport({ ...options, allowMissingMedia: true });
  assert.equal(built, true);
  assert.deepEqual(allowed.remaining, ['ready']);
});
