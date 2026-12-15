import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validatePublication, validationPublication, outputDigest } from '../packages/site-template/src/lib/publication-validation.mjs';
import { seoReport, outputDigest as trustedDigest } from '../packages/portal/src/lib/builds/contract.mjs';
import { robotsAllows } from '../packages/site-template/src/lib/robots-policy.mjs';

const origin = 'https://example.test';
const html = (pathname, body = '', { canonical = origin + pathname, robots = 'index,follow', schema = '', title = pathname, description = pathname } = {}) => `<!doctype html><html><head><title>${title}</title><meta name="description" content="${description}"><link rel="canonical" href="${canonical}"><meta name="robots" content="${robots}">${schema}</head><body>${body}</body></html>`;
const ld = value => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
function fixture() {
  return { publication: { publication_id: 'a'.repeat(64), site_url: origin, settings: {}, contentTypes: [] }, sourceHash: 'b'.repeat(64),
    files: { 'index.html': html('/', '<a href="/companies/">Companies</a>'),
      'companies/index.html': html('/companies/', '<a href="/companies/abc/" aria-label="ABC"><img src="/logo.png" alt=""></a>'),
      'companies/abc/index.html': html('/companies/abc/', '<h1>ABC</h1>', { schema: ld({ '@type': 'BreadcrumbList', itemListElement: [
        { position: 1, item: origin + '/' }, { position: 2, item: origin + '/companies/' }, { position: 3, item: origin + '/companies/abc/' },
      ] }) }),
      'sitemap.xml': `<urlset><url><loc>${origin}/companies/abc/</loc></url></urlset>`, 'robots.txt': 'User-agent: *\nAllow: /',
    }, routes: [{ pathname: '/companies/abc/', page_id: 'abc', canonical: origin + '/companies/abc/', breadcrumbs: [{ item: origin + '/' }, { item: origin + '/companies/' }, { item: origin + '/companies/abc/' }] }] };
}
test('correct artifact passes with an identity-bound report', () => {
  const report = validatePublication(fixture());
  assert.deepEqual(report.errors, []);
  assert.equal(seoReport(report, 'a'.repeat(64)).passed, true);
  assert.throws(() => seoReport(report, 'c'.repeat(64)), /report_invalid/);
  const files = { b: { sha256: 'b'.repeat(64), size: 2 }, a: { sha256: 'a'.repeat(64), size: 1 } };
  assert.equal(outputDigest(files), trustedDigest(files));
});
test('large redirect tables do not rebuild URL patterns for each link and loop probe', () => {
  const f = fixture();
  const count = 200;
  f.files._redirects = Array.from({ length: count }, (_, i) => `/old-${i}/ /companies/ 301`).join('\n');
  f.files['index.html'] += Array.from({ length: 30 }, () => '<a href="/companies/abc/">ABC company</a>').join('');
  const NativeURL = globalThis.URL, NativeRegExp = globalThis.RegExp;
  let urls = 0, patterns = 0;
  try {
    globalThis.URL = class extends NativeURL { constructor(...args) { super(...args); urls++; } };
    globalThis.RegExp = class extends NativeRegExp { constructor(...args) { super(...args); patterns++; } };
    assert.deepEqual(validatePublication(f).errors, []);
  } finally { globalThis.URL = NativeURL; globalThis.RegExp = NativeRegExp; }
  // An operation budget, not a machine-dependent timing assertion. Keep all
  // redirect-loop probes and link checks without compiling the table again.
  assert(urls < count * 20, `Constructed ${urls} URLs for ${count} rules`);
  assert(patterns < count * 20, `Compiled ${patterns} patterns for ${count} rules`);
});

test('redirect optimization preserves rule order, named captures and repeated link findings', () => {
  const f = fixture();
  f.files['index.html'] += '\n<a href="/old/abc/">First ABC</a>\n<a href="/old/abc/">Second ABC</a>\n<a href="/old/missing/">Missing company</a>';
  f.files._redirects = '/old/:company/ /companies/:company/ 301\n/old/abc/ /companies/ 301';
  const report = validatePublication(f);
  assert.equal(report.errors.filter(e => e.code === 'internal_target_missing').length, 1);
  assert.equal(report.warnings.filter(e => e.code === 'internal_redirect').length, 2);
  assert.equal(new Set(report.warnings.filter(e => e.code === 'internal_redirect').map(e => e.source.line)).size, 2);
  // A broad earlier rule must continue to win over a later exact rule.
  f.files._redirects = '/old/* /missing/:splat 301\n/old/abc/ /companies/ 301';
  assert.equal(validatePublication(f).errors.filter(e => e.code === 'internal_target_missing').length, 3);
  f.files._redirects = '/old/abc/ /companies/ 301\n/old/* /missing/:splat 301';
  assert.equal(validatePublication(f).errors.filter(e => e.code === 'internal_target_missing').length, 1);
});

test('redirect match reuse stays within one artifact and preserves host and status matching', () => {
  const f = fixture();
  f.files['index.html'] += '<a href="/old/">Old company</a>';
  f.files._redirects = 'https://other.test/old/ /missing/ 301\n/old/ /missing/ 200\n/old/ /missing/ invalid\n/old/ /companies/abc/ 301';
  assert.deepEqual(validatePublication(f).errors, []);
  delete f.files['companies/abc/index.html'];
  assert(validatePublication(f).errors.some(e => e.code === 'internal_target_missing'));
});
test('inspection product uses documented Googlebot fallback, not UA substring matching', () => {
  const policy = 'User-agent: *\nDisallow: /\nUser-agent: Googlebot\nAllow: /';
  assert.equal(robotsAllows(policy, '/companies/', 'Google-InspectionTool'), true);
  assert.equal(robotsAllows(policy, '/companies/', 'Otherbot'), false);
  assert.equal(robotsAllows(policy + '\nUser-agent: Google-InspectionTool\nDisallow: /private/', '/private/', 'Google-InspectionTool'), false);
});
for (const [name, mutate, code] of [
  ['slug-only breadcrumb', f => { f.files['companies/abc/index.html'] = f.files['companies/abc/index.html'].replace(`"item":"${origin}/companies/abc/"`, `"item":"${origin}/abc"`); }, 'breadcrumb_route'],
  ['dotted schema map', f => { f.publication.contentTypes = [{ id: 'supplier', schema_field_map: { city: 'address.addressLocality' } }]; }, 'schema_mapping_unsupported'],
  ['primitive JSON-LD', f => { f.files['index.html'] += ld('not a node'); }, 'jsonld_malformed'],
  ['image sitemap noindex', f => { f.files['sitemap-images.xml'] = f.files['sitemap.xml']; f.files['sitemap.xml'] = '<urlset/>'; f.files['companies/abc/index.html'] = f.files['companies/abc/index.html'].replace('index,follow', 'noindex,follow'); }, 'sitemap_route_invalid'],
  ['named redirect loop', f => { f.files._redirects = '/old/:page /new/:page 301\n/new/:page /old/:page 301'; }, 'redirect_loop'],
  ['wildcard redirect loop', f => { f.files._redirects = '/old/* /new/:splat 301\n/new/* /old/:splat 301'; }, 'redirect_loop'],
  ['invalid JSON-LD', f => { f.files['index.html'] += '<script type="application/ld+json">{</script>'; }, 'jsonld_malformed'],
  ['dotted JSON-LD', f => { f.files['index.html'] += ld({ '@type': 'Organization', 'address.addressRegion': 'AZ' }); }, 'schema_property_invalid'],
  ['broken target', f => { f.files['index.html'] += '<a data-block-id="broken" href="/missing/">Missing</a>'; }, 'internal_target_missing'],
  ['redirect loop', f => { f.files._redirects = '/a /b 301\n/b /a 301'; }, 'redirect_loop'],
  ['unnamed linked image', f => { f.files['companies/index.html'] = f.files['companies/index.html'].replace(' aria-label="ABC"', ''); }, 'image_link_unnamed'],
  ['duplicate canonical', f => { f.files['index.html'] += `<link rel="canonical" href="${origin}/">`; }, 'canonical_conflict'],
  ['unconfigured cross-domain canonical', f => { f.files['index.html'] = html('/', '', { canonical: 'https://elsewhere.test/' }); }, 'canonical_conflict'],
  ['redirect in sitemap', f => { f.files._redirects = '/companies/abc/ /companies/ 301'; }, 'sitemap_route_invalid'],
  ['noindex in sitemap', f => { f.files['companies/abc/index.html'] = f.files['companies/abc/index.html'].replace('index,follow', 'noindex,follow'); }, 'sitemap_route_invalid'],
  ['homepage breadcrumb', f => { f.files['index.html'] += ld({ '@type': 'BreadcrumbList', itemListElement: [{ position: 1, item: origin + '/' }] }); }, 'breadcrumb_count'],
]) test(`rejects ${name} with a source locator`, () => {
  const f = fixture(); mutate(f); const report = validatePublication(f);
  assert.equal(report.passed, false);
  const issue = report.errors.find(issue => issue.code === code);
  assert.ok(issue, JSON.stringify(report)); assert.ok(issue.source.file); assert.ok(issue.source.line >= 1); assert.ok(issue.url);
});
test('intentional noindex, configured canonical, decorative image, fragments, repeated contextual links pass', () => {
  const f = fixture();
  f.files['private/index.html'] = html('/private/', '<img alt="" src="x.png"><a href="#client-filter">Filter</a>', { robots: 'noindex,follow' });
  f.files['syndicated/index.html'] = html('/syndicated/', '', { canonical: 'https://other.test/original/' });
  f.routes.push({ pathname: '/syndicated/', canonical: 'https://other.test/original/' });
  f.files['index.html'] += '<nav><a href="/private/">State pages</a></nav><footer><a href="/private/#dynamic">State pages</a></footer>';
  const result = validatePublication(f); assert.deepEqual(result.errors, []);
  assert.ok(!result.warnings.some(issue => issue.code === 'list_destination_repeated'));
});
test('editorial constraints revisit unchanged HTML and change configuration identity', () => {
  const f = fixture(); f.files['index.html'] = f.files['index.html'].replace('</body>', '<p>wave-1 supplier pages. Compare earnings.</p></body>');
  const before = validatePublication(f);
  f.publication.settings.seo_review = { forbidden_markers: ['wave-1'], claims: [{ phrase: 'compare earnings', guidance: 'The directory does not provide earnings comparisons; review the promise.' }] };
  const after = validatePublication(f);
  assert.equal(after.passed, true);
  assert.notEqual(after.configuration_sha256, before.configuration_sha256);
  assert.equal(after.artifact_tree_sha256, before.artifact_tree_sha256);
  assert.ok(after.warnings.some(issue => issue.code === 'forbidden_internal_marker'));
  assert.ok(after.warnings.some(issue => issue.code === 'editorial_claim_review'));
});
test('formatted image links retain their alt-based accessible name', () => {
  const f = fixture();
  f.files['index.html'] += '<a href="/companies/">\n  <img alt="Browse companies" src="logo.png">\n</a>';
  const report = validatePublication(f);
  assert.deepEqual(report.errors, []);
});
test('editorial warnings identify the affected content block and metadata field', () => {
  const f = fixture();
  f.files['index.html'] = html('/', '<section data-source-block-id="intro"><p>Internal research wave.</p></section>', { description: 'Compare earnings.' });
  f.publication.settings.seo_review = { forbidden_markers: ['internal research'], claims: [{ phrase: 'compare earnings', guidance: 'Review this promise.' }] };
  const report = validatePublication(f);
  assert.equal(report.warnings.find(issue => issue.code === 'forbidden_internal_marker').source.block_id, 'intro');
  assert.equal(report.warnings.find(issue => issue.code === 'editorial_claim_review').source.field, 'seo_description');
});
test('metadata, heading, list and navigation warnings never rewrite or reject copy', () => {
  const f = fixture(); f.files['index.html'] = html('/', '<h1>One</h1><h3>Three</h3><ul><li><a href="/companies/">About</a></li><li><a href="/companies/">Companies</a></li></ul>', { title: 'Fundraising Fundraising', description: '' });
  const original = JSON.stringify(f.files), report = validatePublication(f);
  assert.equal(report.passed, true); assert.equal(JSON.stringify(f.files), original);
  for (const code of ['title_repeated_word', 'heading_jump', 'metadata_missing', 'generic_link_text', 'list_destination_repeated']) assert.ok(report.warnings.some(issue => issue.code === code), code);
});

test('declared independently hosted routes are outside this artifact, not unchecked prefixes', () => {
  const f = fixture();
  f.files['index.html'] += '<a href="/docs/?view=all#intro">Documentation</a>';
  f.publication.settings.external_routes = [{ path: '/docs/', owner: 'Documentation deployment' }];
  const report = validatePublication(f);
  assert.deepEqual(report.errors, []);
  assert.ok(report.warnings.some(issue => issue.code === 'external_route_owned_elsewhere'));
  f.files['index.html'] += '<a href="/docs/missing/">Missing documentation</a><a href="/missing/">Missing page</a>';
  assert.equal(validatePublication(f).errors.filter(issue => issue.code === 'internal_target_missing').length, 2);
});
test('external ownership cannot mask local pages, breadcrumbs, sitemap errors or malformed declarations', () => {
  for (const external_routes of [[{ path: '/', owner: 'Other' }], [{ path: '/docs/*', owner: 'Other' }], [{ path: '/docs/', owner: '' }]]) {
    const f = fixture(); f.publication.settings.external_routes = external_routes;
    assert.ok(validatePublication(f).errors.some(issue => issue.code === 'external_route_invalid'));
  }
  const f = fixture();
  f.publication.settings.external_routes = [{ path: '/companies/', owner: 'Other' }];
  assert.ok(validatePublication(f).errors.some(issue => issue.code === 'external_route_conflict'));
  f.publication.settings.external_routes = [{ path: '/docs/', owner: 'Docs' }];
  f.files['sitemap.xml'] = `<urlset><url><loc>${origin}/docs/</loc></url></urlset>`;
  assert.ok(validatePublication(f).errors.some(issue => issue.code === 'sitemap_route_invalid'));
  f.files['companies/abc/index.html'] = f.files['companies/abc/index.html'].replace(`"item":"${origin}/companies/"`, `"item":"${origin}/docs/"`);
  assert.ok(validatePublication(f).errors.some(issue => issue.code === 'breadcrumb_route'));
});

test('own-origin stylesheets must be in the artifact, and a shared stylesheet must match its content hash', () => {
  const css = '@layer typeroll.platform{body{margin:0}}';
  const file = `_astro/typeroll-platform.${createHash('sha256').update(css).digest('hex').slice(0, 16)}.css`;
  const linking = href => { const f = fixture(); f.files['index.html'] = f.files['index.html'].replace('</head>', `<link rel="stylesheet" href="${href}"></head>`); return f; };
  const published = linking('/' + file); published.files[file] = css;
  assert.deepEqual(validatePublication(published).errors, []);
  assert.deepEqual(validatePublication(published).warnings.filter(issue => issue.code.startsWith('stylesheet')), []);
  // A shared stylesheet the build did not write fails closed.
  const missing = validatePublication(linking('/' + file));
  assert.equal(missing.passed, false);
  assert.deepEqual(missing.errors.map(issue => [issue.code, issue.source.element]), [['stylesheet_missing', 'link']]);
  const changed = linking('/' + file); changed.files[file] = css + '\n';
  assert.deepEqual(validatePublication(changed).errors.map(issue => issue.code), ['stylesheet_mismatch']);
  // A stylesheet the site links itself is reported but does not stop the publication.
  const own = validatePublication(linking('/theme.css'));
  assert.equal(own.passed, true);
  assert.deepEqual(own.warnings.filter(issue => issue.code === 'stylesheet_missing').map(issue => issue.message), ['Stylesheet not in this publication: /theme.css']);
  for (const href of ['https://fonts.example.net/css2?family=Inter', '/docs/site.css']) {
    const f = linking(href); f.publication.settings.external_routes = [{ path: '/docs/site.css', owner: 'Documentation deployment' }];
    assert.deepEqual(validatePublication(f).warnings.filter(issue => issue.code === 'stylesheet_missing'), [], href);
  }
});

test('report reader accepts in-flight previous reports but not unknown validator versions', () => {
  const report = validatePublication(fixture());
  assert.equal(seoReport({ ...report, version: 1 }, report.publication_id).version, 1);
  assert.throws(() => seoReport({ ...report, version: 999 }, report.publication_id), /report_invalid/);
});

// Use the actual installed-engine contract, not a restatement of its guard.
test('current validator reports remain readable by the previously released customer executor', async () => {
  const source = execFileSync('git', ['show', 'core-v0.2.74:packages/portal/src/lib/builds/contract.mjs'], { encoding: 'utf8' });
  const previous = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const f = fixture();
  f.files['index.html'] += '<a href="/docs/">Documentation</a>';
  f.publication.settings.external_routes = [{ path: '/docs/', owner: 'Documentation deployment' }];
  const current = validatePublication(f);
  assert.throws(() => previous.seoReport({ ...current, version: 2 }, f.publication.publication_id), /report_invalid/);
  const decoded = previous.seoReport(current, f.publication.publication_id);
  assert.equal(decoded.passed, true);
  assert.equal(decoded.artifact_tree_sha256, current.artifact_tree_sha256);
  assert.equal(decoded.source_sha256, current.source_sha256);
  assert.ok(decoded.warnings.some(issue => issue.code === 'external_route_owned_elsewhere'));
});

test('a Page at the address of a category page is a warning naming the address, the list Page and the Page', () => {
  const f = fixture();
  f.routes.push({ pathname: '/companies/', page_id: 'companies', canonical: origin + '/companies/', breadcrumbs: [],
    category_conflicts: [{ path: '/companies/abc/', page_id: 'abc', title: 'ABC' }] });
  const report = validatePublication(f);
  assert.equal(report.passed, true);
  assert.deepEqual(report.errors, []);
  const warnings = report.warnings.filter(warning => warning.code === 'category_page_address_taken');
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].url, origin + '/companies/');
  assert.deepEqual(warnings[0].source, { file: 'companies/index.html', line: 1, page_id: 'companies', field: 'category_field' });
  assert.equal(warnings[0].message, 'Category page /companies/abc/ of the list on /companies/ is not generated: the Page "ABC" (abc) has that address.');
  assert.deepEqual(validatePublication(fixture()).warnings.filter(warning => warning.code === 'category_page_address_taken'), []);
});
test('a demo site publishes links to pages it does not have yet as planned-page warnings', () => {
  const links = '<a href="/nyheter/">Nyheter</a><a href="/matcher/">Matcher</a><a href="https://example.test/nyheter/">Nyheter igen</a>';
  const ordinary = fixture();
  ordinary.files['index.html'] = html('/', '<a href="/companies/">Companies</a>' + links);
  ordinary.files['companies/index.html'] = html('/companies/', '<a href="/companies/abc/" aria-label="ABC"><img src="/logo.png" alt=""></a><a href="/nyheter/">Nyheter</a>');
  const strict = validatePublication(ordinary);
  assert.equal(strict.passed, false);
  assert.deepEqual(strict.errors.map(issue => [issue.code, issue.message]), [
    ['internal_target_missing', 'Broken internal target: /nyheter/'], ['internal_target_missing', 'Broken internal target: /matcher/'],
    ['internal_target_missing', 'Broken internal target: https://example.test/nyheter/'], ['internal_target_missing', 'Broken internal target: /nyheter/'],
  ]);
  assert.ok(!strict.warnings.some(issue => issue.code === 'internal_target_planned'));

  const demo = { ...ordinary, publication: { ...ordinary.publication, site: { name: 'Demo', kind: 'demo' } } };
  const lenient = validatePublication(demo);
  assert.equal(lenient.passed, true);
  assert.deepEqual(lenient.errors, []);
  const planned = lenient.warnings.filter(issue => issue.code === 'internal_target_planned');
  // One warning per planned path, located at its first link and counting the pages that link to it.
  assert.deepEqual(planned.map(issue => issue.message), [
    'Planned page on a demo site: /nyheter/ is linked from 2 pages but not built yet. Visitors see a "not built yet" notice instead of a missing page.',
    'Planned page on a demo site: /matcher/ is linked from 1 page but not built yet. Visitors see a "not built yet" notice instead of a missing page.',
  ]);
  assert.deepEqual(planned[0].source, { file: 'index.html', line: 1, element: 'a' });
  assert.equal(seoReport(lenient, 'a'.repeat(64)).warnings.filter(issue => issue.code === 'internal_target_planned').length, 2);
});

test('a demo site keeps every other check blocking', () => {
  const f = fixture();
  f.publication = { ...f.publication, site: { kind: 'demo' } };
  f.files['index.html'] = html('/', '<a href="/companies/">Companies</a><a href="http://[bad">Bad</a><a href="/loop/">Loop</a><a href="/x/"><img src="/x.png" alt=""></a>', { canonical: origin + '/elsewhere/' });
  f.files._redirects = '/loop/ /loop-b/ 301\n/loop-b/ /loop/ 301';
  const report = validatePublication(f);
  assert.equal(report.passed, false);
  const codes = report.errors.map(issue => issue.code);
  for (const code of ['canonical_conflict', 'internal_target_missing', 'image_link_unnamed', 'redirect_loop']) assert.ok(codes.includes(code), code);
  // The invalid URL and the redirect loop stay errors; only the missing page is planned.
  assert.deepEqual(report.errors.filter(issue => issue.code === 'internal_target_missing').map(issue => issue.message), ['Broken internal target: http://[bad', 'Broken internal target: /loop/']);
  assert.deepEqual(report.warnings.filter(issue => issue.code === 'internal_target_planned').map(issue => issue.message.split(' is ')[0]), ['Planned page on a demo site: /x/']);
});

test('a promoted demo (no kind) is checked strictly again', () => {
  const f = fixture();
  f.files['index.html'] = html('/', '<a href="/companies/">Companies</a><a href="/nyheter/">Nyheter</a>');
  for (const site of [undefined, { name: 'Promoted' }, { name: 'Promoted', kind: null }, { kind: 'site' }]) {
    const report = validatePublication({ ...f, publication: { ...f.publication, site } });
    assert.equal(report.passed, false);
    assert.deepEqual(report.errors.map(issue => issue.code), ['internal_target_missing']);
  }
});

test('the validation input keeps only what the validator reads and gives the same report', () => {
  const f = fixture();
  const full = { ...f.publication, robots_blocked: false, site: { name: 'Example', kind: 'demo', domain: 'example.test' },
    settings: { site_name: 'Example', colors: { primary: '#000' }, seo_review: { forbidden_markers: ['TODO'] }, external_routes: [{ path: '/docs/', owner: 'Docs' }] },
    contentTypes: [{ id: 'company', name: 'company', fields: [{ name: 'logo', type: 'image' }], schema_field_map: { logo: 'image' } }],
    pages: Array.from({ length: 3 }, (_, i) => ({ id: `p${i}`, blocks: [{ type: 'core/text', data: { text: 'x'.repeat(1000) } }] })), media: [{ id: 'm', url: '/m.jpg' }] };
  const slim = validationPublication(full);
  assert.deepEqual(Object.keys(slim).sort(), ['contentTypes', 'publication_id', 'robots_blocked', 'settings', 'site', 'site_url']);
  assert.deepEqual(slim.site, { kind: 'demo' });
  assert.deepEqual(slim.contentTypes, [{ id: 'company', schema_field_map: { logo: 'image' } }]);
  assert.deepEqual(Object.keys(slim.settings).sort(), ['external_routes', 'seo_review']);
  const configurationHash = 'c'.repeat(64);
  assert.deepEqual(validatePublication({ ...fixture(), publication: slim, configurationHash }), validatePublication({ ...fixture(), publication: full, configurationHash }));
});

test('validation memory does not grow with the number of pages', async t => {
  // Each page has a robots token, a finding with a block id and a title key: all
  // were slices of the page's HTML and kept every page in memory until the end.
  const dist = await fs.mkdtemp(path.join(os.tmpdir(), 'tr-validation-memory-'));
  t.after(() => fs.rm(dist, { recursive: true, force: true }));
  const filler = `<p>Innehåll på svenska ${'å'.repeat(60)}</p>`.repeat(1800); // ~150 KB of two-byte text
  for (let i = 0; i < 500; i++) {
    const pathname = i ? `/news/item-${i}/` : '/';
    await fs.mkdir(path.join(dist, pathname), { recursive: true });
    await fs.writeFile(path.join(dist, pathname, 'index.html'), html(pathname,
      `<div data-block-id="block-with-a-long-identifier-${i}"><a href="/news/missing-${i}/">Saknas</a></div>${filler}`,
      { robots: 'index, follow, max-image-preview:large', title: `nyhet nummer ${i} med en lång titel` }));
  }
  const module = new URL('../packages/site-template/src/lib/publication-validation.mjs', import.meta.url).href;
  const script = `const { validatePublicationDirectory } = await import(${JSON.stringify(module)});
    const report = await validatePublicationDirectory(${JSON.stringify(dist)}, { publication: { publication_id: 'p', site_url: ${JSON.stringify(origin)}, settings: {}, contentTypes: [] } });
    console.log(JSON.stringify({ pages: report.checked_pages, errors: report.error_count }));`;
  // About 150 MB of page text in memory at once would not fit in 64 MB.
  const output = execFileSync(process.execPath, ['--max-old-space-size=64', '--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output), { pages: 500, errors: 500 });
});
