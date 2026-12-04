// Bundles connectors/<id>.json into src/connector-catalog.generated.ts.
// `node packages/shared/scripts/generate-connectors.mjs [--check]`
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = path.join(root, 'connectors');
const target = path.join(root, 'src/connector-catalog.generated.ts');
const all = fs.readdirSync(directory).filter(name => name.endsWith('.json')).sort().map(name => {
  const connector = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
  if (`${connector.id}.json` !== name) throw new Error(`${name} describes "${connector.id}"; name the file ${connector.id}.json`);
  return connector;
});
all.sort((a, b) => (a.order ?? 1e6) - (b.order ?? 1e6) || (a.id < b.id ? -1 : 1));
const output = `// Generated from packages/shared/connectors by scripts/generate-connectors.mjs. Do not edit.
import type { Connector } from './connectors.js';

export const CONNECTOR_CATALOG: readonly Connector[] = ${JSON.stringify(all, null, 2)};
`;
if (process.argv.includes('--check')) {
  if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== output) throw new Error('connector-catalog.generated.ts is out of date; run node packages/shared/scripts/generate-connectors.mjs');
} else fs.writeFileSync(target, output);
