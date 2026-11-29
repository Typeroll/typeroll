import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createStaticPublicationProject } from './lib/static-publication.mjs';
import { freezePublicationDependencyLock } from './lib/publication-dependency-lock.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-publication-template-'));
try {
  const destination = path.join(temporary, 'project');
  await createStaticPublicationProject({ format: 'typeroll-static-publication', format_version: 2, pages: [], partials: [], media: [] }, destination);
  await freezePublicationDependencyLock(destination);
  const files = {};
  async function walk(directory, prefix = '') {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'publication.json') continue;
      const relative = prefix + entry.name;
      if (entry.isDirectory()) await walk(path.join(directory, entry.name), `${relative}/`);
      else if (entry.isFile()) files[relative] = await fs.readFile(path.join(directory, entry.name), 'utf8');
      else throw new Error('Publication source contains a symlink');
    }
  }
  await walk(destination);
  const version = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
  const template = JSON.stringify({ format: 'typeroll-publication-template', version, files });
  await fs.writeFile(path.join(root, 'publication-template.json'), template);
  // The portal Worker reads its own copy through the ASSETS binding (no filesystem on Workers).
  const asset = path.join(root, 'packages/portal/public/_typeroll/publication-template.json');
  await fs.mkdir(path.dirname(asset), { recursive: true });
  await fs.writeFile(asset, template);
  console.log(`Frozen publication build template ${version}: ${Object.keys(files).length} source files`);
} finally { await fs.rm(temporary, { recursive: true, force: true }); }
