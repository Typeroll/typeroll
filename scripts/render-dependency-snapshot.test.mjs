import test from 'node:test';
import assert from 'node:assert/strict';
import { createDependencyMatcher, dependenciesMatch } from '../packages/site-template/src/lib/publication-dependencies.mjs';
import { digest } from '../packages/site-template/src/lib/publication-render-cache.mjs';

test('one frozen selection replays shared dependencies once, without trusting stored hashes', () => {
  const calls = new Map(), current = { menu: [{ id: 'one', title: 'One', path: '/one/' }], image: { width: 320 }, fields: { title: 'Site' } };
  const read = (key, value) => { calls.set(key, (calls.get(key) ?? 0) + 1); return value; };
  const resolvers = {
    media: { byUrl: { get: key => read('media:' + key, key === 'image' ? current.image : undefined) } },
    menuPages: () => read('menu', current.menu), siteFields: () => read('fields', current.fields),
    backlinks: { one: ['two'] }, navigation: id => read('navigation:' + id, { previous: id }),
    snippet: id => read('snippet:' + id, { text: id }), clock: input => read('clock', input), derived: config => read('derived', config),
  };
  const entries = [
    { kind: 'menu_pages', hash: digest(current.menu) }, { kind: 'site_fields', hash: digest(current.fields) },
    { kind: 'media', url: 'image', hash: digest(current.image) }, { kind: 'media', url: 'missing', hash: digest(null) },
    { kind: 'backlinks', id: 'one', hash: digest(['two']) }, { kind: 'navigation', id: 'one', hash: digest({ previous: 'one' }) },
    { kind: 'snippet', id: 'one', hash: digest({ text: 'one' }) }, { kind: 'clock', input: { day: 1 }, hash: digest({ day: 1 }) },
    { kind: 'derived', config: { source: 'one' }, hash: digest({ source: 'one' }) },
  ];
  const match = createDependencyMatcher(resolvers);
  for (let i = 0; i < 261; i++) assert.equal(match(structuredClone(entries)), true);
  assert.ok([...calls.values()].every(count => count === 1));
  assert.equal(match([{ ...entries[0], hash: '0'.repeat(64) }]), false, 'a previous route cannot bless a mismatching stored receipt');
  assert.equal(match([{ kind: 'unknown', hash: digest(null) }]), false);
  assert.equal(match(undefined), false);
  current.menu[0].title = 'New title'; current.image.width = 640; current.fields.title = 'New site';
  assert.equal(createDependencyMatcher(resolvers)(entries), false, 'a new selection never inherits earlier current hashes');
  assert.equal(dependenciesMatch(entries, resolvers), false, 'the legacy direct API still observes current resolver values');
});

test('snapshot replay retains query membership and visited record integrity', () => {
  let calls = 0;
  const rows = [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }];
  const resolvers = { query: () => { calls++; return rows; } };
  const entries = [{ kind: 'query', config: { content_type: 'page' }, members: digest(['one', 'two']), reads: { 0: digest(rows[0]) } }];
  const match = createDependencyMatcher(resolvers);
  assert.equal(match(entries), true); assert.equal(match(structuredClone(entries)), true); assert.equal(calls, 1);
  assert.equal(match([{ ...entries[0], reads: { 1: '0'.repeat(64) } }]), false);
  rows.push({ id: 'new' });
  assert.equal(createDependencyMatcher(resolvers)(entries), false);
});

test('hash retention is bounded and overflow continues to verify every dependency', () => {
  let value = null, calls = 0;
  const match = createDependencyMatcher({ media: { byUrl: { get: () => { calls++; return value; } } } });
  for (let i = 0; i < 20000; i++) assert.equal(match([{ kind: 'media', url: String(i), hash: digest(null) }]), true);
  const entry = { kind: 'media', url: 'overflow', hash: digest(null) };
  assert.equal(match([entry]), true); value = { width: 10 };
  assert.equal(match([entry]), false, 'overflow is checked again rather than accepted without a retained hash');
  assert.equal(calls, 20002);
});

test('a resolver failure never becomes an accepted memoized dependency', () => {
  let fail = true;
  const match = createDependencyMatcher({ menuPages: () => { if (fail) throw Error('unavailable'); return []; } });
  const entries = [{ kind: 'menu_pages', hash: digest([]) }];
  assert.equal(match(entries), false); fail = false; assert.equal(match(entries), true);
});

test('shared hashes remain distinct by media URL, record ID and structured resolver input', () => {
  const image = url => ({ url, width: url === 'a' ? 100 : 200 });
  const match = createDependencyMatcher({
    media: { byUrl: { get: image } }, navigation: id => ({ next: id }),
    snippet: id => ({ text: id }), derived: config => ({ result: config.filter }), clock: input => input.day,
  });
  for (const [first, second, firstValue, secondValue] of [
    [{ kind: 'media', url: 'a' }, { kind: 'media', url: 'b' }, image('a'), image('b')],
    [{ kind: 'navigation', id: 'a' }, { kind: 'navigation', id: 'b' }, { next: 'a' }, { next: 'b' }],
    [{ kind: 'snippet', id: 'a' }, { kind: 'snippet', id: 'b' }, { text: 'a' }, { text: 'b' }],
    [{ kind: 'derived', config: { filter: 'a' } }, { kind: 'derived', config: { filter: 'b' } }, { result: 'a' }, { result: 'b' }],
    [{ kind: 'clock', input: { day: 1 } }, { kind: 'clock', input: { day: 2 } }, 1, 2],
  ]) {
    assert.equal(match([{ ...first, hash: digest(firstValue) }]), true);
    assert.equal(match([{ ...second, hash: digest(firstValue) }]), false);
    assert.equal(match([{ ...second, hash: digest(secondValue) }]), true);
  }
});
