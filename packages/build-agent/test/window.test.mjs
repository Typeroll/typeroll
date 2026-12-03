// The window: the portal's look, the canonical logos and a T-wheel animation
// that redraws never restart.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { test } from 'node:test';

const read = name => fs.readFile(new URL(name, import.meta.url), 'utf8');
const html = await read('../src/electron/renderer/index.html'), css = await read('../src/electron/renderer/styles.css'), script = await read('../src/electron/renderer/renderer.js');

test('the logos are the brand\'s own files', async () => {
  assert.equal(await read('../src/electron/renderer/brand/typeroll-main-white.svg'), await read('../../../docs/brand/typeroll-main-white.svg'));
  assert.equal(await read('../src/core/typeroll-main.svg'), await read('../../../docs/brand/typeroll-main.svg'));
  const shape = svg => [...svg.matchAll(/\sd="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(shape(html), shape(await read('../../../docs/brand/typeroll-symbol-full.svg')));
  for (const name of ['../build/icon.png', '../build/icon-mac.png']) {
    const png = await fs.readFile(new URL(name, import.meta.url));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1024, 1024], name);
  }
});

test('everything the window loads is bundled', async () => {
  const policy = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  assert.equal(policy, "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'");
  const files = [...html.matchAll(/(?:src|href)="([^"]+)"/g), ...css.matchAll(/url\(([^)]+)\)/g)].map(match => match[1]);
  assert.ok(files.length >= 5);
  for (const file of files) await fs.access(new URL(`../src/electron/renderer/${file}`, import.meta.url));
  assert.doesNotMatch(html, / style="|<script>|<style/);
});

test('the working animation is outside what is redrawn, and stands still on request', () => {
  assert.ok(html.indexOf('class="press"') > 0 && html.indexOf('class="press"') < html.indexOf('<main id="app">'));
  assert.doesNotMatch(script, /press__|'press'/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.press \* \{ animation: none !important/);
  assert.ok(script.indexOf('innerHTML') < 0);
});

test('the animation runs while there is work, and only then', () => {
  const start = script.indexOf('function workInProgress()'), end = script.indexOf('\n}\n', start) + 2;
  const work = (snapshot, screen = 'main') => new Function('snapshot', 'screen', 'siteName', `${script.slice(start, end)} return workInProgress();`)(
    { update: null, setup: null, image: { state: 'ready' }, engine: { ok: true, state: 'running' }, agent: { active: [] }, ...snapshot }, screen, id => `Site ${id}`);
  assert.equal(work({}), null);
  assert.equal(work({ agent: null }), null);
  assert.equal(work({ update: { status: 'waiting_for_builds', version: '0.2.0' } }), null);
  assert.deepEqual(work({ agent: { active: [{ site_id: 'a' }] } }), { title: 'Building', detail: 'Site a' });
  assert.deepEqual(work({ agent: { active: [{ site_id: 'a' }, { site_id: 'b' }, { site_id: 'a' }] } }), { title: '3 builds running', detail: 'Site a, Site b' });
  assert.equal(work({ signing_in: { started_at: 1 }, agent: null }).title, 'Waiting for your approval');
  assert.equal(work({ setup: { status: 'running', path: 'p', plan: { paths: [{ id: 'p', title: 'Install' }] } } }).detail, 'Install');
  assert.equal(work({ image: { state: 'building' } }).title, 'Preparing');
  assert.equal(work({ engine: { ok: false, state: 'checking' } }).title, 'Checking');
  assert.equal(work({ setup: { status: 'detecting' } }, 'setup').title, 'Checking');
  assert.equal(work({ setup: { status: 'detected', environment: {}, plan: { paths: [] } } }, 'setup'), null);
  assert.equal(work({ update: { status: 'installing', version: '0.2.0' } }).title, 'Updating');
});
