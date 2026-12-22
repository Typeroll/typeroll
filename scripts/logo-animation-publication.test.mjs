import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { publicationBuildHarness } from './lib/publication-build-harness.mjs';

// The real renderer with a Site logo that plays on hover, a picture that keeps
// its original file and sizes from an image's own width.
const host = 'https://media.example.invalid';
const frames = (count, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 40">${Array.from({ length: count }, (_, index) => `<g id="frame-${index + 1}"><rect width="${index + 4}" height="40"/></g>`).join('')}<g id="wordmark" fill="currentColor"><path d="M48 10h8v20h-8z"/></g>${extra}</svg>`;
const variants = name => [320, 1024, 1600].flatMap(width => ['avif', 'webp'].map(format => ({ width, format, cdn_url: `${host}/${name}.w${width}.${format}`, size_bytes: width })));
const media = [
  { id: 'lamp', filename: 'lamp.svg', mime_type: 'image/svg+xml', cdn_url: `${host}/lamp.svg`, width: 160, height: 40, variants: [] },
  { id: 'strip', filename: 'strip.png', mime_type: 'image/png', cdn_url: `${host}/strip.png`, width: 1600, height: 400, variants: variants('strip.png') },
];
const chrome = (id, kind) => ({ id, name: id, kind, status: 'published', content_mode: 'blocks', blocks: [{ id: `${id}-logo`, type: 'template/site_logo', data: { image: `${host}/lamp.svg`, hover_animation: `${host}/lamp.svg` } }] });
const page = (id, extra) => ({ id, slug: id, title: id, status: 'published', content_mode: 'blocks', ...extra });
const img = attributes => `<img src="${host}/strip.png" alt="Strip" ${attributes}>`;
const publication = (render_version) => ({ format: 'typeroll-static-publication', format_version: 2, publication_id: 'c'.repeat(64), core_commit: 'c'.repeat(40), site_url: 'https://example.invalid', version_id: 'main',
  site: { name: 'Lamp & Co' }, settings: { site_name: 'Lamp & Co', trailing_slash: 'always', render_version },
  pages: [
    page('home', { path: '/', blocks: [{ id: 'text', type: 'core/html', data: { html: `<h1>Home</h1>${img('width="360"')}<p>x</p>${img('data-use-original')}` } }] }),
    page('saved', { content_mode: 'html', html_content: `<h1>Saved</h1>${img('width="1600" height="400"')}<p>x</p>${img('width="240"')}` }),
    page('plain', { blocks: [{ id: 'plain-text', type: 'core/prose', data: { html: '<p>Plain</p>' } }] }),
  ],
  media: structuredClone(media), logo_animations: { lamp: frames(4, '<style>path{stroke:none}</style>') },
  partials: [chrome('header', 'header'), chrome('footer', 'footer')], pageTemplates: [], contentTypes: [], blockTypes: [], forms: [] });
const sources = html => [...html.matchAll(/<source[^>]*type="image\/avif"[^>]*sizes="([^"]*)"/g)].map(match => match[1]);
const part = (html, tag) => html.match(new RegExp(`<${tag}[\\s>][\\s\\S]*?</${tag}>`))[0];

test('a published site plays its logo, keeps original files and sizes images by their own width', async t => {
  const value = publication(42);
  const harness = await publicationBuildHarness(value);
  t.after(harness.cleanup);
  const read = route => fs.readFile(path.join(harness.destination, 'dist', route), 'utf8');
  await harness.run();
  const home = await read('index.html');
  assert.match(part(home, 'header'), /<svg class="tr-logo-animation"[^>]*aria-hidden="true"[\s\S]*id="trl-h1-v"/);
  assert.match(part(home, 'footer'), /id="trl-f1-v"/);
  assert.equal((home.match(/<svg class="tr-logo-animation"/g) ?? []).length, 2);
  assert.doesNotMatch(home, /data-tr-hover|data-use-original|frame-1|wordmark/);
  assert.match(home, /\.trl-h1-s path:not\(\[data-tr-own\]\)\{stroke:none\}/);
  const stylesheets = await Promise.all((await fs.readdir(path.join(harness.destination, 'dist/_astro'))).filter(name => name.endsWith('.css')).map(name => read(`_astro/${name}`)));
  const css = stylesheets.join('\n') + home;
  assert.match(css, /@property --tr-logo-frame/);
  assert.match(css, /round\(var\(--tr-logo-frame\), ?1\)/);
  assert.match(css, /hover: ?hover/);
  const [first, second] = part(home, 'main').split('<p>x</p>');
  assert.deepEqual(sources(first), ['(max-width: 360px) 100vw, 360px']);
  assert.doesNotMatch(second, /<picture|srcset/);
  // The file's own width, which saving a page writes, is not the author's.
  assert.deepEqual(sources(part(await read('saved/index.html'), 'main')), ['100vw', 'auto, (max-width: 240px) 100vw, 240px']);

  assert.equal((await harness.run()).report.reused, 3);
  value.media[1].use_original = true;
  assert.equal((await harness.run()).report.rendered, 2, 'only the pages that show the picture are built again');
  assert.doesNotMatch(await read('saved/index.html'), /<picture/);
  value.logo_animations.lamp = frames(7);
  assert.equal((await harness.run()).report.rendered, 3, 'a changed animation reaches every page with the logo');
  assert.match(await read('plain/index.html'), /--tr-logo-last:6/);
  delete value.logo_animations;
  await harness.run();
  const without = await read('plain/index.html');
  assert.doesNotMatch(without, /<svg class="tr-logo-animation"|data-tr-hover/);
  assert.match(part(without, 'header'), /<img src="https:\/\/media\.example\.invalid\/lamp\.svg" alt="Lamp &amp; Co"/);
});

test('version 41 keeps the general size', async t => {
  const harness = await publicationBuildHarness(publication(41));
  t.after(harness.cleanup);
  await harness.run();
  const main = part(await fs.readFile(path.join(harness.destination, 'dist/index.html'), 'utf8'), 'main');
  assert.deepEqual(sources(main), ['100vw']);
});
