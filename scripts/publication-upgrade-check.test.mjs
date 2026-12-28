import assert from 'node:assert/strict';
import test from 'node:test';
import { logoProblems, midProblems, previousReleases, upgradeProblems } from './publication-upgrade-check.mjs';

test('checks the newest earlier Core releases, never the release being made or a later one', () => {
  const tags = ['core-v0.2.9', 'core-v0.2.71', 'core-v0.2.73', 'core-v0.2.74', 'core-v0.2.75', 'mcp-v0.45.55', 'core-v0.2.72', ''];
  assert.deepEqual(previousReleases(tags, '0.2.74'), ['core-v0.2.73', 'core-v0.2.72', 'core-v0.2.71']);
  assert.deepEqual(previousReleases(tags, '0.2.74', 1), ['core-v0.2.73']);
  assert.deepEqual(previousReleases(tags, '0.2.9'), []);
});

test('an upgrade must keep every published file byte-identical and not prepare media again', () => {
  const previous = { recipe_version: 'v2', writes: [], files: { '/media/hero.jpg': 'a'.repeat(64), '/media/hero.jpg.v2.w320.x.webp': 'b'.repeat(64) } };
  assert.deepEqual(upgradeProblems(previous, { recipe_version: 'v2', writes: ['media/hero.jpg.prepared-v2.abc.json'], files: { ...previous.files } }), []);
  const problems = upgradeProblems(previous, { recipe_version: 'v2', writes: ['media/hero.jpg.v2.w320.x.webp'], files: { '/media/hero.jpg': 'c'.repeat(64) } });
  assert.equal(problems.length, 3);
  assert.match(problems.join('\n'), /hero\.jpg changed bytes/);
  assert.match(problems.join('\n'), /w320\.x\.webp is no longer published/);
  assert.match(problems.join('\n'), /written again under the same recipe version/);
  // A new recipe version prepares variants under new keys; that is the intended way to change them.
  assert.deepEqual(upgradeProblems({ ...previous, files: {} }, { recipe_version: 'v3', writes: ['media/hero.jpg.v3.w320.x.webp'], files: {} }), []);
});

test('the site logo\'s logo variants are written once by the first release that knows them, then never again', () => {
  const logo = 'media/upgradecheck/logo.png.logo-l1.w80.0123456789abcdef.webp';
  const before = { recipe_version: 'v3', logo_recipe: null, writes: [], files: {} };
  const after = { recipe_version: 'v3', logo_recipe: 'l1', writes: [logo], files: {} };
  assert.deepEqual(upgradeProblems(before, after), []);
  assert.match(upgradeProblems({ ...before, logo_recipe: 'l1' }, after).join('\n'), /written again under the same recipe version: .*logo-l1/);
  // Other variants written again still count, also next to a first logo.
  assert.equal(upgradeProblems(before, { ...after, writes: [logo, 'media/upgradecheck/hero.jpg.v3.w320.x.webp'] }).length, 1);
});

test('a v3 publication must publish the site logo\'s logo variants, so the logo path is not skipped silently', () => {
  assert.deepEqual(logoProblems({ logo_recipe: 'l1', files: { '/media/logo.png': 'a', '/media/logo.png.logo-l1.w80.0123456789abcdef.webp': 'b' } }), []);
  assert.match(logoProblems({ logo_recipe: 'l1', files: { '/media/logo.png': 'a', '/media/hero.jpg.v3.w320.x.webp': 'b' } }).join(''), /no logo variants \(recipe l1\)/);
  // A source without the logo recipe has nothing to check.
  assert.deepEqual(logoProblems({ logo_recipe: null, files: {} }), []);
});

test('mid variants are written once by the first release that knows them, then never again', () => {
  const mid = 'media/upgradecheck/hero.jpg.mid-m1.w768.0123456789abcdef.avif';
  const before = { recipe_version: 'v3', logo_recipe: 'l1', mid_recipe: null, writes: [], files: {} };
  const after = { recipe_version: 'v3', logo_recipe: 'l1', mid_recipe: 'm1', writes: [mid, 'media/upgradecheck/hero.jpg.mid-m1.0123456789abcdef.receipt.json'], files: {} };
  assert.deepEqual(upgradeProblems(before, after), []);
  assert.match(upgradeProblems({ ...before, mid_recipe: 'm1' }, after).join('\n'), /written again under the same recipe version: .*mid-m1/);
  // An ordinary variant or a logo variant written again still counts, also next to a first mid variant.
  assert.equal(upgradeProblems(before, { ...after, writes: [mid, 'media/upgradecheck/hero.jpg.v3.w1024.x.avif'] }).length, 1);
  assert.equal(upgradeProblems(before, { ...after, writes: [mid, 'media/upgradecheck/logo.png.logo-l1.w80.x.webp'] }).length, 1);
});

test('a v3 publication must publish the wide image\'s mid variants and none for a narrow image', () => {
  const hero = '/media/hero.jpg.mid-m1.w768.0123456789abcdef.webp';
  assert.deepEqual(midProblems({ mid_recipe: 'm1', files: { '/media/hero.jpg': 'a', [hero]: 'b' } }), []);
  assert.match(midProblems({ mid_recipe: 'm1', files: { '/media/hero.jpg': 'a' } }).join(''), /no mid variants \(recipe m1\)/);
  assert.match(midProblems({ mid_recipe: 'm1', files: { [hero]: 'b', '/media/logo.png.mid-m1.w768.0123456789abcdef.webp': 'c' } }).join(''), /narrower than 1024 px got a mid variant/);
  // A source without the mid recipe has nothing to check.
  assert.deepEqual(midProblems({ mid_recipe: null, files: {} }), []);
});
