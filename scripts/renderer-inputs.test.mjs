import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStaticPublicationProject } from './lib/static-publication.mjs';
import { rendererModules } from './lib/renderer-inputs.mjs';
import { NOT_RENDERED, rendererSourceDigest } from '../packages/site-template/src/lib/publication-render-identity.mjs';

const CONTENT = 'packages/site-template/src/lib/content.ts';
const INDEX = 'packages/shared/src/index.ts';

/** The project that build-static-publication-template.mjs freezes for every publication. */
async function frozenProject(t) {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-renderer-inputs-'));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const destination = path.join(temporary, 'project');
  await createStaticPublicationProject({ format: 'typeroll-static-publication', format_version: 2, pages: [], partials: [], media: [] }, destination);
  const files = {};
  for (const entry of await fs.readdir(destination, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(destination, file).split(path.sep).join('/')] = await fs.readFile(file, 'utf8');
  }
  return files;
}

test('the page renderer uses no module that its identity leaves out', async t => {
  const files = await frozenProject(t);
  const { reached, hasEffects } = rendererModules(files);
  // The walk really followed the renderer, through the index and dynamic imports.
  for (const name of ['render-blocks', 'live-list', 'snippet-blocks', 'type-constants', 'data-paths'])
    assert.ok(reached.has(`packages/shared/src/${name}.ts`), `${name} is part of the renderer`);
  for (const name of NOT_RENDERED) {
    assert.ok(name in files, `${name} no longer exists: remove it from NOT_RENDERED`);
    assert.ok(!reached.has(name), `The renderer uses ${name}: remove it from NOT_RENDERED, or published pages stay old`);
    assert.ok(!hasEffects(name), `${name} runs code when it loads: remove it from NOT_RENDERED`);
  }
});

test('every way to start using a left out module is noticed', async t => {
  const files = await frozenProject(t);
  const target = 'packages/shared/src/site-dns.ts';
  const name = files[target].match(/^export (?:function|const) (\w+)/m)[1];
  const uses = (file, code) => rendererModules({ ...files, [file]: `${code}\n${files[file]}` }).reached.has(target);
  assert.equal(uses(CONTENT, ''), false);
  for (const code of [
    `import { ${name} } from '@typeroll/shared';`,
    `import { ${name} as renamed } from '@typeroll/shared';`,
    `import * as everything from '@typeroll/shared';`,
    `async function load() { const { ${name} } = await import('@typeroll/shared'); }`,
    `async function load() { return (await import('@typeroll/shared')).${name}; }`,
  ]) assert.equal(uses(CONTENT, code), true, code);
  assert.equal(uses('packages/shared/src/render-blocks.ts', `import { ${name} } from './site-dns.js';`), true);
  assert.equal(uses('packages/shared/src/render-blocks.ts', `export { ${name} } from './site-dns.js';`), true);
  assert.equal(uses(CONTENT, `import type { ${name} } from '@typeroll/shared';`), false);
  assert.throws(() => uses(CONTENT, "import { lost } from './missing.js';"), /outside the project/);
});

test('portal code and types keep the renderer identity; rendering code and its constants change it', async t => {
  const files = await frozenProject(t);
  const before = rendererSourceDigest(files);
  for (const name of NOT_RENDERED) assert.equal(rendererSourceDigest({ ...files, [name]: 'changed' }), before, name);
  for (const name of [INDEX, CONTENT, 'packages/shared/src/render-blocks.ts', 'packages/shared/src/type-constants.ts', 'packages/shared/src/data-paths.ts', 'packages/shared/src/field-list.ts'])
    assert.notEqual(rendererSourceDigest({ ...files, [name]: 'changed' }), before, name);
});
