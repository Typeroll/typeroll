import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { projectStaticPublication } from './lib/static-publication.mjs';
import { publicationBuildHarness } from './lib/publication-build-harness.mjs';

const bundle = await build({ stdin: { contents: "export { CORE_BLOCK_TYPES } from './packages/shared/src/core-blocks.ts';", resolveDir: process.cwd() }, bundle: true, platform: 'node', format: 'esm', write: false });
const { CORE_BLOCK_TYPES } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));

const identity = { siteUrl: 'https://example.invalid', coreCommit: 'e'.repeat(40), publishedAt: '2026-12-15T10:00:00Z', noindex: false, coreBlockTypes: CORE_BLOCK_TYPES };
const page = (id, extra = {}) => ({ id, slug: id, title: `${id[0].toUpperCase()}${id.slice(1)}`, status: 'published', content_mode: 'blocks',
  blocks: [{ id: `${id}-text`, type: 'core/prose', data: { html: `<p>${id} text</p>` } }], ...extra });
const post = id => page(id, { content_type: 'post' });

// A custom block type whose composition holds a paginated list: items per
// page from a prop, inside a show-if on another prop. The news Page shows it
// with two per page; the quiet Page hides the list.
const archiveType = {
  id: 'post_archive', name: 'post_archive', label: 'Post archive', category: 'custom', container: false, origin: 'user', created_at: '2026-12-01T00:00:00Z',
  schema: [{ name: 'per_page', type: 'number', label: 'Per page', default: 3 }, { name: 'show', type: 'boolean', label: 'Show', default: true }],
  composition: [{ id: 'if', type: 'core/show_if', data: { condition: '{{props.show}}' }, children: [
    { id: 'list', type: 'core/page_list', data: { content_type: 'post', sort_by: 'title', sort_order: 'asc', paginate: '{{props.per_page}}' } },
  ] }],
};

function input(renderVersion) {
  return {
    site: { name: 'Example' }, settings: { site_name: 'Example', trailing_slash: 'always', render_version: renderVersion },
    contentTypes: [{ id: 'post', name: 'post', label_singular: 'Post', label_plural: 'Posts', route_template: '/posts/{slug}', fields: [] }],
    pages: [
      page('home', { path: '/' }),
      page('news', { blocks: [{ id: 'news-archive', type: 'post_archive', data: { per_page: 2 } }] }),
      page('quiet', { blocks: [{ id: 'quiet-archive', type: 'post_archive', data: { show: false } }] }),
      post('alpha'), post('beta'), post('delta'), post('gamma'), post('omega'),
    ],
    partials: [], media: [], forms: [], extensions: [], blockTypes: [archiveType], pageTemplates: [], redirects: [],
  };
}

const titles = html => [...html.matchAll(/class="block-postcard-title"[^>]*>(?:<a[^>]*>)?<span>(\w+)<\/span>/g)].map(match => match[1]);

test('a paginated list in a custom block type publishes the pages its pager links to (render version 37)', async t => {
  const harness = await publicationBuildHarness(projectStaticPublication(input(37), identity));
  t.after(harness.cleanup);
  const read = route => fs.readFile(path.join(harness.destination, 'dist', route), 'utf8');
  await harness.run();

  const news = await read('news/index.html');
  assert.deepEqual(titles(news), ['Alpha', 'Beta']);
  assert.match(news, /<a href="\/news\/page\/2\/" rel="next">/);
  assert.match(news, /href="\/news\/page\/3\/"/);
  assert.doesNotMatch(news, /\/news\/page\/4\//);
  const second = await read('news/page/2/index.html');
  assert.deepEqual(titles(second), ['Delta', 'Gamma']);
  assert.match(second, /data-page-number="2"/);
  assert.deepEqual(titles(await read('news/page/3/index.html')), ['Omega']);
  await assert.rejects(read('news/page/4/index.html'));
  // The hidden list plans no pages.
  await assert.rejects(read('quiet/page/2/index.html'));
});

test('a paginated list in a custom block type is planned as before on render version 36', async t => {
  // No numbered pages are generated, so the pager's links stay broken and
  // publication validation stops the publication, as it did before.
  const harness = await publicationBuildHarness(projectStaticPublication(input(36), identity));
  t.after(harness.cleanup);
  await assert.rejects(harness.run(true), /internal_target_missing[^\n]*Broken internal target: \/news\/page\/2\//);
});
