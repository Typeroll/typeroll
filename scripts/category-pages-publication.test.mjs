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
const post = (id, topic, kind) => page(id, { content_type: 'post', fields: { topic, kind } });
const list = (id, extra) => ({ id, type: 'core/page_list', data: { content_type: 'post', sort_by: 'title', sort_order: 'asc', ...extra } });

// A news page lists posts with category pages per topic (a reference to term
// Pages, two per page), a kinds page per kind (a choice with a Unicode value).
// A real Page already has the address of one category page. The kinds page
// names the category in its heading and meta description.
function input(renderVersion, categories = true) {
  const opt = data => categories ? data : {};
  return {
    site: { name: 'Example' }, settings: { site_name: 'Example', trailing_slash: 'always', render_version: renderVersion },
    contentTypes: [
      { id: 'topic', name: 'topic', label_singular: 'Topic', label_plural: 'Topics', route_template: '/topics/{slug}', fields: [] },
      { id: 'post', name: 'post', label_singular: 'Post', label_plural: 'Posts', route_template: '/posts/{slug}', fields: [
        { name: 'topic', type: 'page_ref', label: 'Topic', ref_content_type: 'topic' },
        { name: 'kind', type: 'select', label: 'Kind', options: ['Guide', 'Москва'] },
      ] },
    ],
    pages: [
      page('home', { path: '/' }),
      page('news', { blocks: [list('news-list', { paginate: 2, ...opt({ category_field: 'topic' }) })] }),
      page('kinds', { seo_description: 'Every {{category.label}} post ({{category.count}}).', blocks: [
        { id: 'kinds-heading', type: 'core/heading', data: { text: 'Kinds {{category.label}}', level: 'h1' } },
        list('kinds-list', opt({ category_field: 'kind', category_path: 'type' })),
      ] }),
      // The library shows a global block whose list has category pages.
      page('library', { blocks: [{ id: 'library-ref', type: 'core/global_block', data: { global_block_id: 'shelf' } }] }),
      page('taken', { path: '/news/topic/tools/' }),
      page('events', { content_type: 'topic' }), page('tools', { content_type: 'topic' }),
      post('alpha', 'events', 'Guide'), post('beta', 'events', 'Москва'), post('gamma', 'events', 'Guide'),
      post('delta', 'tools', 'Guide'),
    ],
    partials: [{ id: 'shelf', name: 'Shelf', kind: 'free', status: 'published', content_mode: 'blocks',
      blocks: [{ id: 'shelf-section', type: 'core/section', data: {}, children: [list('shelf-list', opt({ category_field: 'kind', category_path: 'kind', ...(renderVersion >= 37 ? { paginate: 3 } : {}) }))] }] }],
    media: [], forms: [], extensions: [], blockTypes: [], pageTemplates: [], redirects: [],
  };
}

const titles = html => [...html.matchAll(/class="block-postcard-title"[^>]*>(?:<a[^>]*>)?<span>(\w+)<\/span>/g)].map(match => match[1]);
const heading = html => html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, '').trim();
const description = html => html.match(/<meta name="description" content="([^"]*)"/)?.[1];
const titleOf = html => html.match(/<title>([^<]*)<\/title>/)?.[1];
const categoryLinks = html => [...(html.match(/<nav class="tr-list-categories"[\s\S]*?<\/nav>/)?.[0] ?? '').matchAll(/href="([^"]+)"/g)].map(match => match[1]);

test('a list with category pages publishes a page per value, linked, paginated and in the sitemap', async t => {
  const publication = projectStaticPublication(input(37), identity);
  const harness = await publicationBuildHarness(publication);
  t.after(harness.cleanup);
  const read = route => fs.readFile(path.join(harness.destination, 'dist', route), 'utf8');
  await harness.run();

  const news = await read('news/index.html');
  assert.deepEqual(categoryLinks(news), ['/news/', '/news/topic/events/', '/news/topic/tools/']);
  assert.deepEqual(titles(news), ['Alpha', 'Beta']);

  const events = await read('news/topic/events/index.html');
  assert.deepEqual(titles(events), ['Alpha', 'Beta']);
  assert.equal(titleOf(events), 'News: Events');
  assert.equal(description(events), 'News: Events');
  assert.match(events, /<link rel="canonical" href="https:\/\/example.invalid\/news\/topic\/events\/"/);
  assert.match(events, /<a href="\/news\/topic\/events\/page\/2\/" rel="next">/);
  assert.match(events, /aria-current="page">Events</);
  assert.doesNotMatch(events, /name="robots" content="[^"]*noindex/);
  const second = await read('news/topic/events/page/2/index.html');
  assert.deepEqual(titles(second), ['Gamma']);
  assert.match(second, /<link rel="canonical" href="https:\/\/example.invalid\/news\/topic\/events\/page\/2\/"/);
  assert.match(second, /data-page-number="2"/);
  assert.equal(titleOf(second), 'News: Events – Page 2');

  // A real Page keeps its address; the category page is not generated there,
  // which the publication reports as a warning that does not stop it.
  assert.match(await read('news/topic/tools/index.html'), /taken text/);
  const report = JSON.parse(await fs.readFile(path.join(harness.destination, '.publication-work/seo-report.json'), 'utf8'));
  assert.equal(report.passed, true);
  assert.deepEqual(report.warnings.filter(warning => warning.code === 'category_page_address_taken').map(warning => [warning.url, warning.source.page_id, warning.message]), [
    ['https://example.invalid/news/', 'news', 'Category page /news/topic/tools/ of the list on /news/ is not generated: the Page "Taken" (taken) has that address.'],
  ]);

  // A choice value in another script, under the list's own address segment.
  const kinds = await read('kinds/index.html');
  assert.deepEqual(categoryLinks(kinds), ['/kinds/', '/kinds/type/guide/', '/kinds/type/%D0%BC%D0%BE%D1%81%D0%BA%D0%B2%D0%B0/']);
  const moscow = await read('kinds/type/москва/index.html');
  const guide = await read('kinds/type/guide/index.html');
  assert.deepEqual(titles(moscow), ['Beta']);
  assert.deepEqual(titles(guide), ['Alpha', 'Delta', 'Gamma']);
  assert.equal(heading(kinds), 'Kinds');
  assert.equal(heading(guide), 'Kinds Guide');
  assert.equal(heading(moscow), 'Kinds Москва');
  assert.equal(description(kinds), 'Every post ().');
  assert.equal(description(guide), 'Every Guide post (3).');
  assert.equal(description(moscow), 'Every Москва post (1).');
  const pageTitles = [news, kinds, events, guide, moscow].map(titleOf);
  assert.equal(new Set(pageTitles).size, pageTitles.length, pageTitles.join(', '));

  // A list in a global block: its Page gets the category pages, and the
  // archive pages its pager links to (a paginated list in a global block
  // without category pages still gets none, as before).
  const library = await read('library/index.html');
  assert.deepEqual(categoryLinks(library), ['/library/', '/library/kind/guide/', '/library/kind/%D0%BC%D0%BE%D1%81%D0%BA%D0%B2%D0%B0/']);
  assert.deepEqual(titles(library), ['Alpha', 'Beta', 'Delta']);
  assert.match(library, /<a href="\/library\/page\/2\/" rel="next">/);
  assert.deepEqual(titles(await read('library/page/2/index.html')), ['Gamma']);
  const shelfGuide = await read('library/kind/guide/index.html');
  assert.deepEqual(titles(shelfGuide), ['Alpha', 'Delta', 'Gamma']);
  assert.equal(titleOf(shelfGuide), 'Library: Guide');
  assert.match(shelfGuide, /aria-current="page">Guide</);
  assert.deepEqual(titles(await read('library/kind/москва/index.html')), ['Beta']);

  const sitemap = await read('sitemap.xml');
  for (const loc of ['/news/topic/events/', '/news/topic/events/page/2/', '/kinds/type/guide/', '/library/kind/guide/']) assert.ok(sitemap.includes(`<loc>https://example.invalid${loc}</loc>`), loc);

  // A record that changes topic: the routes follow, the old page is gone and
  // the list page and its category pages render again rather than from the cache.
  publication.pages.find(entry => entry.id === 'gamma').fields.topic = 'tools';
  publication.pages.find(entry => entry.id === 'taken').path = '/taken/';
  const warm = await harness.run();
  assert.ok(warm.report.reused > 0);
  const warmReport = JSON.parse(await fs.readFile(path.join(harness.destination, '.publication-work/seo-report.json'), 'utf8'));
  assert.deepEqual(warmReport.warnings.filter(warning => warning.code === 'category_page_address_taken'), []);
  await assert.rejects(read('news/topic/events/page/2/index.html'));
  const eventsAfter = await read('news/topic/events/index.html');
  assert.deepEqual(titles(eventsAfter), ['Alpha', 'Beta']);
  assert.doesNotMatch(eventsAfter, /rel="next"/);
  assert.deepEqual(titles(await read('news/topic/tools/index.html')), ['Delta', 'Gamma']);
  assert.deepEqual(categoryLinks(await read('news/index.html')), ['/news/', '/news/topic/events/', '/news/topic/tools/']);
});

test('category pages change nothing before render version 37 or without the setting', async t => {
  const output = async value => {
    const harness = await publicationBuildHarness(projectStaticPublication(value, identity));
    t.after(harness.cleanup);
    await harness.run(true);
    return harness.output();
  };
  const generated = files => Object.keys(files).filter(name => /^(news\/topic\/events|kinds\/type|library\/kind|library\/page)\//.test(name));
  const v36 = await output(input(36));
  assert.deepEqual(v36, await output(input(36, false)));
  assert.deepEqual(generated(v36), []);
  assert.deepEqual(generated(await output(input(37, false))), []);
});
