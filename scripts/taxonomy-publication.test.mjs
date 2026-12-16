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
const article = (id, category, date) => page(id, { content_type: 'news', fields: { category }, date_published: date });
const event = (id, topic, date) => page(id, { content_type: 'events', fields: { topic }, date_published: date });

// A news site: the categories are a site taxonomy linked from the articles'
// select field. Three are converted choices whose ids are the old values
// ("Sport"), one is new and unused. /news/ lists the articles (two per page)
// with category pages; an article shows its category in a field list; the
// header menu lists every category. One article's address is a category's
// address. With `shared`, events link the same taxonomy from their own field
// and the list shows them too.
const TAXONOMY = { id: 'topics', label: 'Topics', archive_path: '/news/{term}/', terms: [
  { id: 'Sport', label: 'Sports', slug: 'sport', heading: 'All about sport', intro: 'Matches and results.\n\nUpdated daily.', seo_title: 'Sport news' },
  { id: 'Culture', label: 'Culture', slug: 'culture', seo_description: 'Books, film and music.' },
  { id: 'economy', label: 'Economy', slug: 'economy' },
  { id: 'Weather', label: 'Weather', slug: 'storm' },
] };
function input(renderVersion, { taxonomy = true, used = true, shared = false } = {}) {
  const choices = { options: ['Sport', 'Culture', 'economy', 'Weather'], option_labels: ['Sports', 'Culture', 'Economy', 'Weather'], ...(taxonomy ? { taxonomy: 'topics' } : {}) };
  const category = { name: 'category', type: 'select', label: 'Category', ...choices };
  return {
    site: { name: 'Example' }, settings: { site_name: 'Example', trailing_slash: 'always', render_version: renderVersion, ...(taxonomy ? { taxonomies: [structuredClone(TAXONOMY)] } : {}) },
    contentTypes: [
      { id: 'news', name: 'news', label_singular: 'Article', label_plural: 'Articles', route_template: '/news/{slug}', template: 'article', fields: [category] },
      ...(shared ? [{ id: 'events', name: 'events', label_singular: 'Event', label_plural: 'Events', route_template: '/events/{slug}', fields: [{ name: 'topic', type: 'select', label: 'Topic', ...choices }] }] : []),
    ],
    pageTemplates: [{ id: 'article', label: 'Article', applies_to: 'content_type:news', status: 'published', blocks: [
      { id: 'article-body', type: 'template_content_slot', data: {} },
      ...(used ? [{ id: 'article-fields', type: 'core/field_list', data: { fields: [{ field: 'category' }] } }] : []),
    ] }],
    pages: [
      page('home', { path: '/' }),
      page('news', { blocks: [
        { id: 'news-heading', type: 'core/heading', data: { text: '{{page.title}}', level: 'h1' } },
        { id: 'news-list', type: 'core/page_list', data: { content_type: 'news', sort_by: 'title', sort_order: 'asc', paginate: 2,
          ...(used ? { category_field: 'category' } : {}), ...(shared ? { content_types: ['events'] } : {}) } },
      ] }),
      article('alpha', 'Sport', '2026-12-01'), article('beta', 'Sport', '2026-12-02'), article('gamma', 'Sport', '2026-12-03'),
      article('delta', 'Culture', '2026-12-04'), article('storm', 'Weather', '2026-12-05'),
      ...(shared ? [event('bravo', 'Sport', '2026-12-06'), event('echo', 'economy', '2026-12-07')] : []),
    ],
    partials: [{ id: 'header', name: 'Header', kind: 'header', status: 'published', content_mode: 'blocks', blocks: [
      { id: 'header-nav', type: 'core/navigation_links', data: { source: 'menu', menu: 'main', submenus: 'expanded' } },
    ] }],
    menus: [{ id: 'main', name: 'Main', items: [
      { id: 'news', type: 'page', page_id: 'news', children: used ? [{ id: 'categories', type: 'terms', taxonomy: 'topics' }] : [] },
    ] }],
    media: [], forms: [], extensions: [], blockTypes: [], redirects: [],
  };
}

const titles = html => [...html.matchAll(/class="block-postcard-title"[^>]*>(?:<a[^>]*>)?<span>(\w+)<\/span>/g)].map(match => match[1]);
const heading = html => html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, '').trim();
const description = html => html.match(/<meta name="description" content="([^"]*)"/)?.[1];
const titleOf = html => html.match(/<title>([^<]*)<\/title>/)?.[1];
const robots = html => html.match(/<meta name="robots" content="([^"]*)"/)?.[1];
const canonical = html => html.match(/<link rel="canonical" href="([^"]*)"/)?.[1];
const categoryLinks = html => [...(html.match(/<nav class="tr-list-categories"[\s\S]*?<\/nav>/)?.[0] ?? '').matchAll(/href="([^"]+)"[^>]*>([^<]*)</g)].map(match => `${match[2]} ${match[1]}`);
const menuLinks = html => [...(html.match(/<ul class="block-nav-sub[\s\S]*?<\/ul>/)?.[0] ?? '').matchAll(/href="([^"]+)"[^>]*>([^<]*)</g)].map(match => `${match[2]} ${match[1]}`);
const fieldLinks = html => [...(html.match(/data-block="field_list"[\s\S]*?<\/section>/)?.[0] ?? '').matchAll(/<a href="([^"]+)">([^<]*)</g)].map(match => `${match[2]} ${match[1]}`);

test('a taxonomy publishes an archive page per term, linked from articles and the menu', async t => {
  const publication = projectStaticPublication(input(37), identity);
  const harness = await publicationBuildHarness(publication);
  t.after(harness.cleanup);
  const read = route => fs.readFile(path.join(harness.destination, 'dist', route), 'utf8');
  await harness.run();

  // The list page links every term, in term order, at the taxonomy's address.
  const news = await read('news/index.html');
  assert.deepEqual(categoryLinks(news), ['All /news/', 'Sports /news/sport/', 'Culture /news/culture/', 'Economy /news/economy/', 'Weather /news/storm/']);
  assert.equal(heading(news), 'News');

  // A term's archive page: its heading, intro and SEO texts, paginated under its own address.
  const sport = await read('news/sport/index.html');
  assert.deepEqual(titles(sport), ['Alpha', 'Beta']);
  assert.equal(heading(sport), 'All about sport');
  assert.equal(titleOf(sport), 'Sport news');
  assert.equal(description(sport), 'Matches and results.');
  // The intro is a Text block above the category links.
  assert.match(sport, /<div class="tr-list-category-intro"><div data-block="prose"[^>]*><p>Matches and results\.<\/p><p>Updated daily\.<\/p><\/div><\/div>/);
  assert.ok(sport.indexOf('tr-list-category-intro') < sport.indexOf('class="tr-list-categories"'));
  assert.match(sport, /<link rel="canonical" href="https:\/\/example.invalid\/news\/sport\/"/);
  assert.match(sport, /<a href="\/news\/sport\/page\/2\/" rel="next">/);
  assert.match(sport, /aria-current="page">Sports</);
  const second = await read('news/sport/page/2/index.html');
  assert.deepEqual(titles(second), ['Gamma']);
  assert.equal(heading(second), 'All about sport');
  // A numbered page has a title of its own and no copied description; the intro is on page 1 only.
  assert.equal(titleOf(second), 'Sport news – Page 2');
  assert.equal(description(second), undefined);
  assert.doesNotMatch(second, /tr-list-category-intro/);
  assert.equal(canonical(second), 'https://example.invalid/news/sport/page/2/');
  await assert.rejects(read('news/sport/page/3/index.html'));
  // So does a numbered page of the plain list.
  const newsSecond = await read('news/page/2/index.html');
  assert.equal(titleOf(newsSecond), 'News – Page 2');
  assert.equal(description(newsSecond), undefined);

  // Without texts of its own: the label as heading, "<list>: <label>" as title.
  const culture = await read('news/culture/index.html');
  assert.equal(heading(culture), 'Culture');
  assert.equal(titleOf(culture), 'News: Culture');
  assert.equal(description(culture), 'Books, film and music.');
  // A term no article has yet still has its page, kept out of search engines.
  const economy = await read('news/economy/index.html');
  assert.deepEqual(titles(economy), []);
  assert.equal(heading(economy), 'Economy');
  assert.match(robots(economy), /noindex/);
  assert.match(economy, /<p class="tr-list-empty-term">Nothing here yet\.<\/p>/);
  assert.doesNotMatch(robots(sport), /noindex/);

  // An article links its category to the archive page, with the term's name.
  assert.deepEqual(fieldLinks(await read('news/alpha/index.html')), ['Sports /news/sport/']);
  // The menu lists every term under News.
  assert.deepEqual(menuLinks(news), ['Sports /news/sport/', 'Culture /news/culture/', 'Economy /news/economy/', 'Weather /news/storm/']);

  // The article at /news/storm/ keeps its address; that term gets no page, which is a warning.
  assert.match(await read('news/storm/index.html'), /storm text/);
  const report = JSON.parse(await fs.readFile(path.join(harness.destination, '.publication-work/seo-report.json'), 'utf8'));
  assert.equal(report.passed, true, JSON.stringify(report.errors));
  assert.deepEqual(report.warnings.filter(warning => warning.code === 'category_page_address_taken').map(warning => warning.message), [
    'Category page /news/storm/ of the list on /news/ is not generated: the Page "Storm" (storm) has that address.',
  ]);
  const sitemap = await read('sitemap.xml');
  for (const loc of ['/news/sport/', '/news/sport/page/2/', '/news/culture/']) assert.ok(sitemap.includes(`<loc>https://example.invalid${loc}</loc>`), loc);
  assert.ok(!sitemap.includes('/news/economy/'), 'an empty term is not in the sitemap');

  // A renamed and re-addressed term: the articles keep their value and
  // follow; the old archive page is gone and every link points to the new one.
  const terms = publication.settings.taxonomies[0].terms;
  Object.assign(terms.find(term => term.id === 'Sport'), { label: 'Sports and games', slug: 'sports' });
  const warm = await harness.run();
  assert.ok(warm.report.rendered > 0);
  await assert.rejects(read('news/sport/index.html'));
  assert.deepEqual(titles(await read('news/sports/index.html')), ['Alpha', 'Beta']);
  assert.deepEqual(fieldLinks(await read('news/alpha/index.html')), ['Sports and games /news/sports/']);
  assert.deepEqual(menuLinks(await read('news/delta/index.html')).slice(0, 1), ['Sports and games /news/sports/']);
  assert.deepEqual(categoryLinks(await read('news/index.html')).slice(0, 2), ['All /news/', 'Sports and games /news/sports/']);
});

test('a taxonomy changes nothing until it is used, and nothing before render version 37', async t => {
  const output = async value => {
    const harness = await publicationBuildHarness(projectStaticPublication(value, identity));
    t.after(harness.cleanup);
    await harness.run(true);
    return harness.output();
  };
  // A field that holds a taxonomy nobody lists, links or puts in a menu renders as the plain choice field.
  assert.deepEqual(await output(input(37, { used: false })), await output(input(37, { taxonomy: false, used: false })));
  // Before render version 37 a used taxonomy renders as the plain choice field too.
  const v36 = await output(input(36));
  assert.deepEqual(v36, await output(input(36, { taxonomy: false })));
  assert.deepEqual(Object.keys(v36).filter(name => /^news\/(sport|culture|economy)\//.test(name)), []);
});

test('a taxonomy shared by two content types publishes one archive with both', async t => {
  const publication = projectStaticPublication(input(37, { shared: true }), identity);
  assert.equal(publication.contentTypes.find(type => type.id === 'events').fields[0].taxonomy, 'topics');
  const harness = await publicationBuildHarness(publication);
  t.after(harness.cleanup);
  const read = route => fs.readFile(path.join(harness.destination, 'dist', route), 'utf8');
  await harness.run();

  // Articles and events are merged and sorted together, two per page.
  assert.deepEqual(titles(await read('news/sport/index.html')), ['Alpha', 'Beta']);
  assert.deepEqual(titles(await read('news/sport/page/2/index.html')), ['Bravo', 'Gamma']);
  // A term only events have is no longer empty.
  const economy = await read('news/economy/index.html');
  assert.deepEqual(titles(economy), ['Echo']);
  assert.doesNotMatch(robots(economy), /noindex/);
  // Events keep their own pages and addresses.
  assert.match(await read('events/bravo/index.html'), /bravo text/);
});

test('term archives name themselves canonical, whatever the list page says', async t => {
  const value = input(37);
  value.pages.find(entry => entry.id === 'news').canonical_url = 'https://elsewhere.invalid/news/';
  const harness = await publicationBuildHarness(projectStaticPublication(value, identity));
  t.after(harness.cleanup);
  const read = route => fs.readFile(path.join(harness.destination, 'dist', route), 'utf8');
  await harness.run();
  assert.equal(canonical(await read('news/index.html')), 'https://elsewhere.invalid/news/');
  assert.equal(canonical(await read('news/sport/index.html')), 'https://example.invalid/news/sport/');
});

// A term's own blocks: shown on the first page of its archive just above and
// below the list, carried by the site's taxonomy, and their media selected.
function withTermBlocks(value) {
  const terms = value.settings.taxonomies[0].terms;
  Object.assign(terms[0], {
    blocks_before: [{ id: 'sport-above', type: 'core/prose', data: { html: '<p>Above the sport list, see <a href="/news/alpha/">Alpha</a>.</p>' } }],
    blocks_after: [{ id: 'sport-below', type: 'core/prose', data: { html: '<p>Below the sport list.</p>' } }],
  });
  return value;
}

test('a term’s own blocks publish on the first page of its archive, around the list', async t => {
  const publication = projectStaticPublication(withTermBlocks(input(37)), identity);
  const term = publication.settings.taxonomies[0].terms[0];
  assert.deepEqual(term.blocks_before.map(block => block.id), ['sport-above']);
  const harness = await publicationBuildHarness(publication);
  t.after(harness.cleanup);
  const read = route => fs.readFile(path.join(harness.destination, 'dist', route), 'utf8');
  await harness.run();

  const sport = await read('news/sport/index.html');
  const above = sport.indexOf('Above the sport list'), below = sport.indexOf('Below the sport list');
  assert.ok(above > 0 && above < sport.indexOf('tr-list-categories'), 'above the list');
  assert.ok(below > sport.lastIndexOf('block-postcard-title'), 'below the list');
  for (const route of ['news/sport/page/2/index.html', 'news/index.html', 'news/culture/index.html']) {
    const html = await read(route);
    assert.ok(!html.includes('Above the sport list') && !html.includes('Below the sport list'), route);
  }

  // Changing the blocks re-renders the first archive page.
  const terms = publication.settings.taxonomies[0].terms;
  terms[0].blocks_after[0].data.html = '<p>New text below.</p>';
  await harness.run();
  assert.match(await read('news/sport/index.html'), /New text below\./);
});

test('a term’s own blocks select their media and change nothing before render version 37', async t => {
  const media = [{ id: 'm1', filename: 'stadium.jpg', cdn_url: 'https://media.example.invalid/stadium.jpg', mime_type: 'image/jpeg', width: 800, height: 600 },
    { id: 'm2', filename: 'unused.jpg', cdn_url: 'https://media.example.invalid/unused.jpg', mime_type: 'image/jpeg', width: 800, height: 600 }];
  const value = withTermBlocks(input(37));
  value.settings.taxonomies[0].terms[0].blocks_before.push({ id: 'sport-image', type: 'core/image', data: { src: 'https://media.example.invalid/stadium.jpg', alt: 'Stadium' } });
  assert.deepEqual(projectStaticPublication({ ...value, media }, identity).media.map(item => item.id), ['m1']);
  // Term blocks cross the publication boundary as a Page's blocks do: only known block types.
  const broken = withTermBlocks(input(37));
  broken.settings.taxonomies[0].terms[0].blocks_before[0].type = 'user/missing';
  assert.throws(() => projectStaticPublication(broken, identity), /Unsupported publication block type/);

  const output = async input => {
    const harness = await publicationBuildHarness(projectStaticPublication(input, identity));
    t.after(harness.cleanup);
    await harness.run(true);
    return harness.output();
  };
  assert.deepEqual(await output(withTermBlocks(input(36))), await output(input(36, { taxonomy: false })));
});
