import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createStaticPublicationProject, projectStaticPublication, sealPublicationProject, withSiteKind } from './lib/static-publication.mjs';

const page = (id, extra = {}) => ({ id, title: id, slug: id, status: 'published', content_mode: 'html', html_content: `<h1>${id}</h1>`, ...extra });
const input = (site, { planned = true } = {}) => ({
  site, settings: { site_name: 'GIF Demo', language: 'sv', render_version: 10, trailing_slash: 'always', fonts: { delivery: 'google' } },
  pages: [
    page('home', { slug: '', html_content: `<h1>Hem</h1><p><a class="btn" href="/om-oss/">Om oss</a>${planned ? '<a class="btn" href="/matcher/">Matcher</a>' : ''}</p>` }),
    page('om-oss', { html_content: '<h1>Om oss</h1><p><a href="/">Hem</a></p>' }),
    page('draft', { status: 'draft', slug: 'nyheter' }),
  ],
  partials: [{ id: 'header', kind: 'header', status: 'published', content_mode: 'html', html_content: `<nav><a href="/">Hem</a><a href="/om-oss/">Om oss</a>${planned ? '<a href="/nyheter/">Nyheter</a>' : ''}</nav>` }],
  contentTypes: [], forms: [], extensions: [], blockTypes: [], pageTemplates: [], media: [], redirects: [],
});
const project = site => projectStaticPublication(site, { siteUrl: 'https://demo.example.test', coreCommit: 'a'.repeat(40), publishedAt: '2026-12-10T00:00:00Z', noindex: true });

async function build(temp, name, publication) {
  const destination = path.join(temp, name);
  await createStaticPublicationProject(publication, destination);
  await fs.symlink(fileURLToPath(new URL('../node_modules', import.meta.url)), path.join(destination, 'node_modules'), 'dir');
  await fs.writeFile(path.join(destination, 'package-lock.json'), '{"lockfileVersion":3}');
  const run = async () => {
    await sealPublicationProject(destination);
    const result = spawnSync(process.execPath, ['scripts/build.mjs'], { cwd: destination, env: {}, encoding: 'utf8', timeout: 120000 });
    const report = JSON.parse(await fs.readFile(path.join(destination, '.publication-work/seo-report.json'), 'utf8').catch(() => { throw new Error(result.stderr + result.stdout); }));
    const read = file => fs.readFile(path.join(destination, 'dist', file), 'utf8');
    return { result, report, read };
  };
  return { destination, run };
}

test('only a demo site carries its kind into the publication', () => {
  assert.equal(project(input({ name: 'Demo', kind: 'demo' })).site.kind, 'demo');
  for (const site of [{ name: 'Site' }, { name: 'Site', kind: null }, { name: 'Site', kind: 'unknown' }]) {
    assert.equal(Object.hasOwn(project(input(site)).site, 'kind'), false);
  }
  // A domain change republishes a frozen snapshot: it takes the site's kind as it is now.
  assert.deepEqual(withSiteKind({ name: 'Demo', domain: 'demo.test', kind: 'demo' }, { kind: null }), { name: 'Demo', domain: 'demo.test' });
  assert.deepEqual(withSiteKind({ name: 'Demo' }, { kind: 'demo' }), { name: 'Demo', kind: 'demo' });
  assert.deepEqual(withSiteKind(undefined, {}), {});
});

test('a demo build publishes planned links; the same content as an ordinary site fails; a demo without them is byte-identical', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'tr-demo-planned-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));

  const demo = await build(temp, 'demo', project(input({ name: 'GIF Demo', kind: 'demo' })));
  const first = await demo.run();
  assert.equal(first.result.status, 0, first.result.stderr + first.result.stdout);
  assert.equal(first.report.passed, true);
  assert.deepEqual(first.report.warnings.filter(issue => issue.code === 'internal_target_planned').map(issue => issue.message.split(' is linked')[0]),
    ['Planned page on a demo site: /nyheter/', 'Planned page on a demo site: /matcher/']);
  assert.match(first.result.stdout, /TYPEROLL_PLANNED_LINKS \{"pages":3,"links":4\}/);
  const home = await first.read('index.html');
  assert.match(home, /<a data-tr-planned aria-haspopup="dialog" href="\/nyheter\/">Nyheter<\/a>/);
  assert.match(home, /<a data-tr-planned aria-haspopup="dialog" class="btn" href="\/matcher\/">Matcher<\/a>/);
  assert.match(home, /<a href="\/om-oss\/">Om oss<\/a>/);
  assert.equal(home.split('<script data-tr-planned-links>').length, 2);
  assert.match(home, /Den här sidan är inte byggd än/);
  assert.match(home, /<\/script>\s*<\/body>/);
  // The header is on every page, the 404 page included.
  assert.match(await first.read('om-oss/index.html'), /data-tr-planned aria-haspopup="dialog" href="\/nyheter\/"/);
  assert.match(await first.read('404.html'), /data-tr-planned aria-haspopup="dialog" href="\/nyheter\/"/);

  // A warm build restores the unmarked HTML from the cache and marks it again.
  const warm = await demo.run();
  assert.equal(warm.result.status, 0, warm.result.stderr);
  assert.ok(JSON.parse(await fs.readFile(path.join(demo.destination, '.publication-work/render-report.json'), 'utf8')).reused > 0);
  assert.equal(await warm.read('index.html'), home);
  const cache = await fs.readFile(path.join(demo.destination, '.publication-cache.json'));
  assert.ok(!(await import('node:zlib')).gunzipSync(cache).toString().includes('data-tr-planned'), 'the render cache never holds planned-link markup');

  // Promoted (or never a demo): the same content fails publication on the broken targets.
  const ordinary = await build(temp, 'ordinary', project(input({ name: 'GIF Demo' })));
  const strict = await ordinary.run();
  assert.notEqual(strict.result.status, 0);
  assert.equal(strict.report.passed, false);
  assert.deepEqual([...new Set(strict.report.errors.map(issue => issue.code))], ['internal_target_missing']);
  assert.ok(strict.report.errors.some(issue => issue.message === 'Broken internal target: /nyheter/'));

  // Without planned links a demo renders exactly what an ordinary site renders.
  const plainDemo = await (await build(temp, 'plain-demo', project(input({ name: 'GIF Demo', kind: 'demo' }, { planned: false })))).run();
  const plainSite = await (await build(temp, 'plain-site', project(input({ name: 'GIF Demo' }, { planned: false })))).run();
  assert.equal(plainDemo.result.status, 0, plainDemo.result.stderr);
  assert.equal(plainSite.result.status, 0, plainSite.result.stderr);
  assert.match(plainDemo.result.stdout, /TYPEROLL_PLANNED_LINKS \{"pages":0,"links":0\}/);
  assert.equal(plainDemo.report.artifact_tree_sha256, plainSite.report.artifact_tree_sha256);
  for (const file of ['index.html', 'om-oss/index.html', '404.html']) assert.equal(await plainDemo.read(file), await plainSite.read(file));
});
