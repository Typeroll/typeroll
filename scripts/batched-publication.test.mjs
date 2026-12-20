import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { publicationBuildHarness } from './lib/publication-build-harness.mjs';

const page = (id, links = '') => ({ id, slug: id, title: `Page ${id}`, status: 'published', content_mode: 'html', html_content: `<h1>Page ${id}</h1><p>Body of ${id}.</p>${links}` });
const publication = () => {
  const ids = Array.from({ length: 7 }, (_, index) => `page-${index + 1}`);
  return { format: 'typeroll-static-publication', format_version: 2, publication_id: 'b'.repeat(64),
    core_commit: 'a'.repeat(40), site_url: 'https://example.invalid', version_id: 'main', site: { name: 'Batched' },
    settings: { site_name: 'Batched', trailing_slash: 'always' },
    pages: [{ ...page('home', ids.map(id => `<a href="/${id}/">${id}</a>`).join(' ')), slug: '' }, ...ids.map(id => page(id))],
    media: [], partials: [], contentTypes: [], pageTemplates: [], blockTypes: [], forms: [] };
};

test('a publication rendered in portions over several runs has exactly the output of one full build', async t => {
  const harness = await publicationBuildHarness(publication()); t.after(harness.cleanup);
  await harness.run(true);
  const single = await harness.output();

  // Start without any render cache, as a first publication would.
  await fs.rm(path.join(harness.destination, '.publication-cache.json'), { force: true });
  const portions = [];
  for (let run = 0; run < 10; run++) {
    const result = await harness.run(false, { TYPEROLL_RENDER_PORTION: '3' });
    portions.push(result.portion);
    if (result.report) { assert.equal(result.report.mode, 'partial'); break; }
    assert.match(result.stdout, /TYPEROLL_RENDER_PORTION /);
    // An unfinished portion leaves no publishable output behind it, only the checkpoint.
    assert.equal(result.portion.rendered, 3);
    assert.equal(result.portion.omitted_routes, 0);
  }
  assert.ok(portions.length >= 3, `expected several portions, got ${portions.length}`);
  const deferred = portions.map(portion => portion.deferred);
  assert.deepEqual(deferred, [...deferred].sort((a, b) => b - a), 'every portion makes progress');
  assert.equal(deferred.at(-1), 0);
  assert.deepEqual(await harness.output(), single);
});

test('a run that goes on with the next portions in its own directory has exactly the output of one full build', async t => {
  const harness = await publicationBuildHarness(publication()); t.after(harness.cleanup);
  await harness.run(true);
  const single = await harness.output();
  await fs.rm(path.join(harness.destination, '.publication-cache.json'), { force: true });
  const first = await harness.run(false, { TYPEROLL_RENDER_PORTION: '3' });
  assert.equal(first.portion.rendered, 3);
  const second = await harness.run(false, { TYPEROLL_RENDER_PORTION: '2' }, { again: true });
  assert.equal(second.portion.rendered, 2);
  assert.equal(second.portion.deferred, first.portion.deferred - 2);
  const last = await harness.run(false, { TYPEROLL_RENDER_PORTION: '1000' }, { again: true });
  assert.equal(last.portion.deferred, 0);
  // Only the rest is rendered; the earlier portions come from the run's own cache.
  assert.equal(last.report.rendered, second.portion.deferred);
  assert.deepEqual(await harness.output(), single);
});

test('a portion at least as large as the changed routes is an ordinary complete build', async t => {
  const harness = await publicationBuildHarness(publication()); t.after(harness.cleanup);
  await harness.run(true);
  const single = await harness.output();
  await fs.rm(path.join(harness.destination, '.publication-cache.json'), { force: true });
  const result = await harness.run(false, { TYPEROLL_RENDER_PORTION: '1000' });
  assert.equal(result.portion.deferred, 0);
  assert.equal(result.report.mode, 'full');
  assert.deepEqual(await harness.output(), single);
});
