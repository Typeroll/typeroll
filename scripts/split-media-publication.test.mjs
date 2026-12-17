// Media split out of publication.json (content/media/, Core 0.3.134): a parts build source keeps a large
// Site's media lists in pages of 500 entries. The frozen renderer reads them back to the same publication,
// so the built site is byte-identical to the one built from the single publication.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { projectStaticPublication, createStaticPublicationProject, sealPublicationProject } from './lib/static-publication.mjs';
import { MEDIA_PAGE_ENTRIES, publicationContentFiles, readPublicationContent, restorePublicationMedia } from './fixtures/static-publication/content.mjs';

const identity = { siteUrl: 'https://example.invalid', coreCommit: 'a'.repeat(40), publishedAt: '2026-09-06T12:00:00Z' };
const IMAGES = 1100;
const image = i => `https://media.example.invalid/${i}.png`;

/** A Site whose pages show 1,100 images, so publication.media holds three pages of entries. */
function input() {
  const pages = Array.from({ length: 22 }, (_, page) => ({ id: `page-${page}`, slug: page ? `page-${page}` : '', title: `Page ${page}`, status: 'published', content_mode: 'html',
    html_content: `<h1>Page ${page}</h1>${Array.from({ length: IMAGES / 22 }, (_, i) => `<img src="${image(page * (IMAGES / 22) + i)}" alt="Image ${i}" />`).join('')}` }));
  return {
    site: { name: 'Synthetic Site', domain: 'example.invalid' },
    settings: { site_name: 'Synthetic Site', colors: { primary: '#112233' }, fonts: { heading: 'system-ui', body: 'system-ui', size_base: 16 } },
    pages, partials: [],
    media: Array.from({ length: IMAGES }, (_, i) => ({ id: `image-${i}`, filename: `${i}.png`, cdn_url: image(i), width: 640, height: 320, alt_text: `Alt ${i}`,
      variants: [{ cdn_url: `https://media.example.invalid/${i}-320.webp`, format: 'webp', width: 320, size_bytes: 100 + i }] })),
    forms: [], extensions: [], contentTypes: [], blockTypes: [], pageTemplates: [], redirects: [], apps: null,
  };
}

async function outputFiles(root, prefix = '') {
  const files = {};
  for (const entry of await fs.readdir(path.join(root, prefix), { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(files, await outputFiles(root, relative));
    else files[relative] = createHash('sha256').update(await fs.readFile(path.join(root, relative))).digest('hex');
  }
  return files;
}

async function build(tmp, name, publication, splitMedia) {
  const destination = path.join(tmp, name);
  await createStaticPublicationProject(publication, destination, { splitMedia });
  await fs.symlink(fileURLToPath(new URL('../node_modules', import.meta.url)), path.join(destination, 'node_modules'), 'dir');
  await fs.writeFile(path.join(destination, 'package-lock.json'), '{"lockfileVersion":3}');
  await sealPublicationProject(destination);
  const prepared = path.join(await fs.realpath(destination), 'prepared-media.json');
  await fs.writeFile(prepared, JSON.stringify({ publication_id: publication.publication_id, media: publication.media, files: [] }));
  const result = spawnSync(process.execPath, ['scripts/build.mjs'], { cwd: destination, env: { TYPEROLL_BUILD_MEDIA_PREPARED: prepared, TYPEROLL_BUILD_TIME: '2026-11-09T10:30:00Z' }, encoding: 'utf8', timeout: 180_000 });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return { destination, output: await outputFiles(path.join(destination, 'dist')) };
}

test('split media pages read back to the single publication.json value, key order included', async () => {
  const publication = projectStaticPublication(input(), identity);
  for (const manifest of [undefined, { media_recipe: 'v3', entries: publication.media }, { media_recipe: 'v3', entries: publication.media.slice(0, 7).map(entry => ({ ...entry, public_path: `/media/${entry.id}.png` })) }]) {
    const value = manifest ? { ...publication, media_manifest: manifest } : publication;
    const single = publicationContentFiles(value), split = publicationContentFiles(value, { splitMedia: true });
    const manifestOf = files => ({ files: Object.fromEntries(Object.entries(files).map(([name, text]) => [name, createHash('sha256').update(text).digest('hex')])) });
    const read = files => readPublicationContent(JSON.parse(files['publication.json']), async name => files[name], manifestOf(files));
    assert.equal(JSON.stringify(await read(split)), JSON.stringify(await read(single)));
    assert.equal(JSON.stringify(await restorePublicationMedia(JSON.parse(split['publication.json']), async name => split[name], manifestOf(split))), JSON.stringify(JSON.parse(single['publication.json'])));
    const pages = Object.keys(split).filter(name => name.startsWith('content/media/'));
    assert.equal(pages.length, Math.ceil(IMAGES / MEDIA_PAGE_ENTRIES));
    assert.ok(!JSON.parse(split['publication.json']).media);
    // A manifest that lists the same entries as `media` reads the same pages instead of a copy.
    assert.equal(Object.keys(split).some(name => name.startsWith('content/media-manifest/')), Boolean(manifest && manifest.entries !== publication.media));
  }
});

test('split media pages are verified like every other content file', async () => {
  const publication = { ...projectStaticPublication(input(), identity) };
  const files = publicationContentFiles(publication, { splitMedia: true });
  const metadata = JSON.parse(files['publication.json']);
  const manifest = { files: Object.fromEntries(Object.keys(files).map(name => [name, 'hash'])) };
  const read = async name => files[name];
  const { ['content/media/0001.json']: _page, ...unlisted } = manifest.files;
  await assert.rejects(restorePublicationMedia(metadata, read, { files: unlisted }), /Unverified publication media page/);
  const traversal = structuredClone(metadata); traversal.content_files.media.media.files[0] = '../publication.json';
  await assert.rejects(restorePublicationMedia(traversal, read, { files: { ...manifest.files, '../publication.json': 'x' } }), /Unverified publication media page/);
  const miscount = structuredClone(metadata); miscount.content_files.media.media.count += 1;
  await assert.rejects(restorePublicationMedia(miscount, read, manifest), /Invalid publication media index/);
  const short = structuredClone(metadata);
  await assert.rejects(restorePublicationMedia(short, async name => name === 'content/media/0000.json' ? '[]' : files[name], manifest), /Invalid publication media index/);
  const both = { ...structuredClone(metadata), media: [] };
  await assert.rejects(restorePublicationMedia(both, read, manifest), /Invalid publication media index/);
  const unknown = structuredClone(metadata); unknown.content_files.media.other = { count: 1, files: ['content/media/0000.json'] };
  await assert.rejects(restorePublicationMedia(unknown, read, manifest), /Invalid publication media index/);
  // A publication without split media is returned as it is.
  const plain = JSON.parse(publicationContentFiles(publication)['publication.json']);
  assert.equal(await restorePublicationMedia(plain, read, manifest), plain);
});

test('a frozen project built from split media is byte-identical to one built from the single publication.json', { timeout: 600_000 }, async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tr-split-media-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const publication = projectStaticPublication(input(), identity);
  assert.equal(publication.media.length, IMAGES);
  // The manifest lists its own copies (with public paths), so both media lists are split.
  publication.media_manifest = { media_recipe: 'v3', entries: publication.media.slice(0, 600).map(entry => ({ ...entry, public_path: `/media/${entry.id}.png` })) };
  const single = await build(tmp, 'single', publication, false);
  const split = await build(tmp, 'split', publication, true);
  const sealed = Object.keys(JSON.parse(await fs.readFile(path.join(split.destination, 'publication-manifest.json'), 'utf8')).files);
  assert.ok(sealed.includes('content/media/0002.json') && sealed.includes('content/media-manifest/0001.json'));
  assert.ok(!(await fs.readFile(path.join(split.destination, 'publication.json'), 'utf8')).includes('"variants"'));
  assert.ok(Object.keys(single.output).length > 22);
  assert.deepEqual(split.output, single.output);
  const html = await fs.readFile(path.join(split.destination, 'dist/page-3/index.html'), 'utf8');
  assert.ok(html.includes('150-320.webp'), 'the page renders its images with the variants of the restored media');
});
