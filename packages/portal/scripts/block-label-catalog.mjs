// The portal's `blocks` catalogs: the editor's words for the built-in block types.
//
//   node packages/portal/scripts/block-label-catalog.mjs            write catalogs/<language>/blocks.json
//   node packages/portal/scripts/block-label-catalog.mjs --check    fail when one of them is out of date
//   node packages/portal/scripts/block-label-catalog.mjs --strings  print each distinct English text once, as JSON
//   node packages/portal/scripts/block-label-catalog.mjs --translations <dir>
//       read the translations from <dir> instead of ./block-label-translations
//
// English is generated from packages/shared (builtInBlockLabelEntries), so a new
// block or field shows up here by running the script; the catalog test fails until then.
//
// The other languages are generated from the tables in ./block-label-translations:
// <language>.json is { "<English text>": "<translation>" }, one translation per distinct
// text, so the same label reads the same in every block. A text the table lacks fails
// the run: add it to each table and run the script again. <language>.keys.json is
// { "<catalog key>": "<translation>" } for the few places where one English word means
// two things (a slider's step, a scroll step). Edit the tables, never the generated
// catalogs/<language>/blocks.json.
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
const at = args.indexOf('--translations');
const tables = at >= 0 ? path.resolve(args[at + 1] ?? '') : path.join(portal, 'scripts/block-label-translations');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

/** A language's catalog from its table: every English entry, translated. */
function translated(language) {
  const table = readJson(path.join(tables, `${language}.json`));
  const missing = [...new Set(Object.values(english))].filter(text => typeof table[text] !== 'string' || !table[text].trim());
  if (missing.length) throw new Error(`${language}: ${missing.length} texts have no translation in ${path.join(tables, `${language}.json`)}, e.g. ${JSON.stringify(missing.slice(0, 5))}`);
  const exceptionsFile = path.join(tables, `${language}.keys.json`);
  const exceptions = fs.existsSync(exceptionsFile) ? readJson(exceptionsFile) : {};
  const unknown = Object.keys(exceptions).filter(key => !(key in english));
  if (unknown.length) throw new Error(`${language}.keys.json names keys that do not exist: ${unknown.join(', ')}`);
  return Object.fromEntries(Object.entries(english).map(([key, text]) => [key, exceptions[key] ?? table[text]]));
}

if (args.includes('--strings')) {
  process.stdout.write(serialize([...new Set(Object.values(english))]));
} else {
  const wanted = { en: english, ...Object.fromEntries(LANGUAGES.map(language => [language, translated(language)])) };
  for (const [language, catalog] of Object.entries(wanted)) {
    const target = path.join(catalogs, language, 'blocks.json');
    if (!args.includes('--check')) fs.writeFileSync(target, serialize(catalog));
    else if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== serialize(catalog)) {
      throw new Error(`catalogs/${language}/blocks.json is out of date; run node packages/portal/scripts/block-label-catalog.mjs`);
    }
  }
}
