#!/usr/bin/env node
// Build a static site from an unpacked content export:
//
//   TYPEROLL_API_KEY=… node scripts/build-export.mjs /path/to/site-export \
//     --site-url https://www.example.com
//
// See packages/docs-site/src/content/docs/guides/export-and-backup.mdx.

import fs from 'node:fs';
import { buildExport, isExportBuildError, nodeVersionError } from './lib/export-build.mjs';

const USAGE = `Usage: node scripts/build-export.mjs <unpacked export directory> [options]

  --site-url <url>        Address the site will be served at (or TYPEROLL_SITE_URL).
  --portal <url>          Portal the export came from (or TYPEROLL_PORTAL_URL).
                          Default: https://app.typeroll.com
  --out <directory>       Where the site is built. Default: packages/site-template/dist
  --media-dir <directory> Where downloaded media is kept. Default: <export>/media
  --org <id> --site <id>  Which site to build, when the export holds several.
  --version <id>          Which version to build. Default: the exported one.
  --skip-media            Do not download media; private files will not load.
  --allow-missing-media   Build even when some media files cannot be downloaded.

TYPEROLL_API_KEY: an API key for the site, used to download media that only
the portal can read. It is sent to the portal and nowhere else.`;

// First: an unsupported Node.js otherwise fails later, inside the renderer.
const engines = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).engines?.node;
const unsupported = nodeVersionError(process.version, engines);
if (unsupported) {
  console.error(unsupported);
  process.exit(1);
}

const VALUE_OPTIONS = { '--site-url': 'siteUrl', '--portal': 'portalUrl', '--out': 'outDir', '--media-dir': 'mediaDir', '--org': 'org', '--site': 'site', '--version': 'version' };
const FLAGS = { '--skip-media': 'skipMedia', '--allow-missing-media': 'allowMissingMedia' };
const options = {
  siteUrl: process.env.TYPEROLL_SITE_URL, portalUrl: process.env.TYPEROLL_PORTAL_URL, apiKey: process.env.TYPEROLL_API_KEY,
  org: process.env.TYPEROLL_ORG_ID, site: process.env.TYPEROLL_SITE_ID, version: process.env.TYPEROLL_VERSION_ID,
};
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (arg === '--help' || arg === '-h') { console.log(USAGE); process.exit(0); }
  if (VALUE_OPTIONS[arg]) {
    if (args[index + 1] === undefined) { console.error(`${arg} needs a value.\n\n${USAGE}`); process.exit(2); }
    options[VALUE_OPTIONS[arg]] = args[++index];
  } else if (FLAGS[arg]) options[FLAGS[arg]] = true;
  else if (arg.startsWith('-') || options.exportDir) { console.error(`Unknown argument: ${arg}\n\n${USAGE}`); process.exit(2); }
  else options.exportDir = arg;
}
options.exportDir ??= process.env.TYPEROLL_FIXTURES_DIR;
if (!options.exportDir) { console.error(USAGE); process.exit(2); }

try {
  await buildExport(options);
} catch (error) {
  if (!isExportBuildError(error)) throw error;
  console.error(`[export-build] ${error.message}`);
  process.exit(1);
}
