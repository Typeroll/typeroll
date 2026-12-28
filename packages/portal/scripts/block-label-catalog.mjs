// The portal's `blocks` catalogs: the editor's words for the built-in block types.
//
//   node packages/portal/scripts/block-label-catalog.mjs            write catalogs/en/blocks.json from the definitions
//   node packages/portal/scripts/block-label-catalog.mjs --check    fail when it is out of date
//   node packages/portal/scripts/block-label-catalog.mjs --strings  print each distinct English text once, as JSON
//   node packages/portal/scripts/block-label-catalog.mjs --translations <dir>
//       also write catalogs/<language>/blocks.json from <dir>/<language>.json, a table of
//       { "<English text>": "<translation>" }: one translation per distinct text, so the
//       same label reads the same in every block. A text the table lacks fails the run.
//       <dir>/<language>.keys.json, when present, is { "<catalog key>": "<translation>" } for the
//       few places where one English word means two things (a slider's step, a scroll step).
//
// English is generated from packages/shared (builtInBlockLabelEntries), so a new
// block or field shows up here by running the script; the catalog test fails until then.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const portal = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalogs = path.join(portal, 'src/i18n/catalogs');
const LANGUAGES = ['sv', 'es', 'de', 'fr', 'nl'];
const serialize = catalog => `${JSON.stringify(catalog, null, 2)}\n`;

async function englishEntries() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'block-labels-'));
  const outfile = path.join(directory, 'block-labels.mjs');
  try {
    await build({
      entryPoints: [path.resolve(portal, '../shared/src/block-labels.ts')],
      outfile, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent',
    });
    const { builtInBlockLabelEntries } = await import(pathToFileURL(outfile).href);
    return builtInBlockLabelEntries();
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const english = await englishEntries();
const args = process.argv.slice(2);
const target = path.join(catalogs, 'en/blocks.json');

if (args.includes('--strings')) {
  process.stdout.write(serialize([...new Set(Object.values(english))]));
} else if (args.includes('--check')) {
  if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== serialize(english)) {
    throw new Error('catalogs/en/blocks.json is out of date; run node packages/portal/scripts/block-label-catalog.mjs');
  }
} else {
  fs.writeFileSync(target, serialize(english));
  const at = args.indexOf('--translations');
  if (at >= 0) {
    const directory = path.resolve(args[at + 1] ?? '');
    for (const language of LANGUAGES) {
      const table = JSON.parse(fs.readFileSync(path.join(directory, `${language}.json`), 'utf8'));
      const missing = [...new Set(Object.values(english))].filter(text => typeof table[text] !== 'string' || !table[text].trim());
      if (missing.length) throw new Error(`${language}: ${missing.length} texts have no translation, e.g. ${JSON.stringify(missing.slice(0, 5))}`);
      const exceptions = fs.existsSync(path.join(directory, `${language}.keys.json`)) ? JSON.parse(fs.readFileSync(path.join(directory, `${language}.keys.json`), 'utf8')) : {};
      const unknown = Object.keys(exceptions).filter(key => !(key in english));
      if (unknown.length) throw new Error(`${language}.keys.json names keys that do not exist: ${unknown.join(', ')}`);
      fs.writeFileSync(path.join(catalogs, language, 'blocks.json'), serialize(Object.fromEntries(Object.entries(english).map(([key, text]) => [key, exceptions[key] ?? table[text]]))));
    }
  }
}
