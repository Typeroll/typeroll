#!/usr/bin/env node
// Builds packages/portal/public/font-samples: for each catalog family one small
// WOFF2 file with only the characters of the font picker's sample lines, so
// the list shows every family without the browser contacting Google. Run by
// hand after the catalog (build-font-catalog.mjs) or the samples change; the
// build and the tests never fetch anything.
//
//   node scripts/fonts/build-font-samples.mjs
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// The shared package is TypeScript source.
const bundle = await build({
  stdin: { contents: "export { FONT_CATALOG } from './font-catalog'; export { FONT_SAMPLES, matchFontWeight } from './font-plan';", resolveDir: fileURLToPath(new URL('../../packages/shared/src/', import.meta.url)) },
  bundle: true, write: false, format: 'esm', platform: 'node',
});
const { FONT_CATALOG, FONT_SAMPLES, matchFontWeight } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

const directory = new URL('../../packages/portal/public/font-samples/', import.meta.url);
// A browser that Google answers with WOFF2.
const headers = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36' };
const characters = [...new Set(Object.values(FONT_SAMPLES).map((sample) => sample.heading).join(''))].filter((char) => char.trim()).sort().join('');
// The same rule as fontSampleSlug in the portal.
const slug = (family) => family.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function get(url) {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(url, { headers });
    if (response.ok) return response;
    if (attempt === 4 || (response.status < 500 && response.status !== 429)) throw new Error(`${response.status} ${url}`);
    await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
  }
}

async function sample({ family, weights }) {
  const css = await (await get(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}:wght@${matchFontWeight(400, weights)}&text=${encodeURIComponent(characters)}`)).text();
  const urls = [...css.matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g)].map((match) => match[1]);
  if (urls.length !== 1) throw new Error(`${family}: ${urls.length} files`);
  const bytes = Buffer.from(await (await get(urls[0])).arrayBuffer());
  if (bytes.subarray(0, 4).toString('latin1') !== 'wOF2') throw new Error(`${family}: not WOFF2`);
  return bytes;
}

const files = new Map();
const queue = [...FONT_CATALOG];
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let font = queue.shift(); font; font = queue.shift()) files.set(`${slug(font.family)}.woff2`, await sample(font));
}));
if (files.size !== FONT_CATALOG.length) throw new Error('Two families share a file name');
// Written only when every family was fetched.
mkdirSync(directory, { recursive: true });
for (const name of readdirSync(directory)) if (name.endsWith('.woff2')) rmSync(new URL(name, directory));
for (const [name, bytes] of files) writeFileSync(new URL(name, directory), bytes);
writeFileSync(new URL('samples.json', directory), `${JSON.stringify({ characters, families: FONT_CATALOG.map((font) => font.family) })}\n`);
console.log(`${files.size} samples, ${[...files.values()].reduce((sum, bytes) => sum + bytes.length, 0)} bytes, largest ${Math.max(...[...files.values()].map((bytes) => bytes.length))}`);
