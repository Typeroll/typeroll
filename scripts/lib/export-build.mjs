// Builds a static site from a content export (portal lib/export.ts) with the
// open-source renderer, as a self-contained result:
//
//   - media the export names by its private library address
//     (/api/sites/<site>/media/<id>/content, which answers 401 to visitors) is
//     downloaded through the portal with an API key and served from the built
//     site, and every reference is rewritten to that copy;
//   - the theme's webfonts are copied into the build, so the stylesheet every
//     page links (/_typeroll/fonts/fonts.css) exists.
//
// The export directory itself is never changed, apart from the downloaded
// files in its `media/` directory, which a second run reuses.
//
// Only Node built-ins are imported at module level: build-export.mjs checks
// the Node version before anything else can fail on an unsupported one.

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repositoryRoot = () => fileURLToPath(new URL('../../', import.meta.url));

/** Where the built site serves the mirrored library files. */
export const MEDIA_PUBLIC_DIRECTORY = '/_typeroll/media/';

/**
 * Why this Node.js cannot build, or null. `range` is the repository's
 * `engines.node` (">=22.23.4"); a range in another form is not judged.
 */
export function nodeVersionError(current, range) {
  const wanted = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(String(range ?? '').trim());
  const have = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(current ?? ''));
  if (!wanted || !have) return null;
  for (let index = 1; index <= 3; index++) {
    const difference = Number(have[index]) - Number(wanted[index]);
    if (difference > 0) return null;
    if (difference < 0) {
      return `Node.js ${wanted.slice(1).join('.')} or later is needed to build a Typeroll site; this is Node.js ${have.slice(1).join('.')}. `
        + 'Install a newer Node.js (the repository\'s .node-version names the one its tests use), run `npm ci` again and repeat the build.';
    }
  }
  return null;
}

class ExportBuildError extends Error {}
const fail = message => { throw new ExportBuildError(message); };
export const isExportBuildError = error => error instanceof ExportBuildError;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const isDirectory = target => fs.stat(target).then(stat => stat.isDirectory(), () => false);
const directories = async target => (await fs.readdir(target, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory()).map(entry => entry.name);

/** The one site an unpacked export holds, or the one the caller names. */
export async function findExportSite(exportDir, wanted = {}) {
  const organizations = path.join(exportDir, 'organizations');
  if (!await isDirectory(organizations)) {
    fail(`${exportDir} is not an unpacked content export: it has no organizations/ directory. Unzip the export and pass that directory.`);
  }
  const found = [];
  for (const org of await directories(organizations)) {
    for (const site of await directories(path.join(organizations, org, 'sites'))) found.push({ org, site });
  }
  const matches = found.filter(entry => (!wanted.org || entry.org === wanted.org) && (!wanted.site || entry.site === wanted.site));
  if (matches.length !== 1) {
    fail(matches.length
      ? `The export holds ${matches.length} sites (${matches.map(entry => `${entry.org}/${entry.site}`).join(', ')}). Name one with --org and --site.`
      : `No site${wanted.site ? ` "${wanted.site}"` : ''} was found under ${organizations}.`);
  }
  const { org, site } = matches[0];
  const siteDir = path.join(organizations, org, 'sites', site);
  const versions = await directories(path.join(siteDir, 'versions'));
  let manifestVersion;
  try { manifestVersion = JSON.parse(await fs.readFile(path.join(exportDir, 'export-manifest.json'), 'utf8')).version_id; } catch { /* an export without its manifest still builds */ }
  const version = wanted.version ?? (versions.includes(manifestVersion) ? manifestVersion : versions.length === 1 ? versions[0] : versions.includes('main') ? 'main' : null);
  if (!version || !versions.includes(version)) fail(`The export has no version${version ? ` "${version}"` : ' to build'} under ${path.join(siteDir, 'versions')}.`);
  return { org, site, version, siteDir };
}

// The portal's private address of a library file (portal lib/media/readiness.ts),
// with or without its origin and its ?variant= query.
const PRIVATE_ADDRESS = /(https?:\/\/[^\s"'<>\\/]+)?\/api\/sites\/([A-Za-z0-9_%.-]+)\/media\/([A-Za-z0-9_%.-]+)\/content(?:\?[^\s"'<>\\#)]*)?(?=[#\s"'<>),\]\\]|$)/g;
const decoded = value => { try { return decodeURIComponent(value); } catch { return null; } };

/** `{ origin, siteId, mediaId }` when the whole value is one private library address. */
export function privateMediaAddress(value) {
  if (typeof value !== 'string') return null;
  PRIVATE_ADDRESS.lastIndex = 0;
  const match = PRIVATE_ADDRESS.exec(value);
  if (!match || match.index !== 0 || match[0].length !== value.length) return null;
  const siteId = decoded(match[2]), mediaId = decoded(match[3]);
  return siteId && mediaId ? { origin: match[1] ?? null, siteId, mediaId } : null;
}

/**
 * A direct upload that was never finalized (portal `unfinishedUpload`): the
 * record reserves an identity and has no file. Exports from Core 0.3.163 and
 * earlier still list these.
 */
export const unfinishedUpload = media => media?.storage?.state === 'uploading' && !media.import_pending && !media.source_url;

/** Rewrite every private address of a mirrored file inside one string. */
function rewriteString(value, siteId, localPaths, remaining) {
  if (!value.includes('/content')) return value;
  return value.replace(PRIVATE_ADDRESS, (address, _origin, site, media) => {
    const mediaId = decoded(media);
    if (decoded(site) !== siteId || !mediaId) return address;
    const local = localPaths.get(mediaId);
    if (!local) remaining?.add(mediaId);
    return local ?? address;
  });
}

/** A copy of `value` with every reference to a mirrored file pointing at its copy in the built site. */
export function rewriteMediaAddresses(value, siteId, localPaths, remaining) {
  if (typeof value === 'string') return rewriteString(value, siteId, localPaths, remaining);
  if (Array.isArray(value)) return value.map(item => rewriteMediaAddresses(item, siteId, localPaths, remaining));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewriteMediaAddresses(item, siteId, localPaths, remaining)]));
  }
  return value;
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const safeFileName = name => (String(name ?? '').split('/').pop() || 'file').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_').slice(0, 200) || 'file';

async function readMediaRecords(siteDir) {
  const directory = path.join(siteDir, 'media');
  const records = [];
  for (const name of (await fs.readdir(directory).catch(() => [])).sort()) {
    if (!name.endsWith('.json')) continue;
    records.push({ id: name.slice(0, -'.json'.length), ...JSON.parse(await fs.readFile(path.join(directory, name), 'utf8')) });
  }
  return records;
}

/**
 * The bytes of one private library file. The API key travels only in the
 * request to the portal's own address; the storage address the portal
 * redirects to is signed and gets no credential.
 */
async function downloadPrivateFile(address, apiKey, fetchImpl) {
  let response = await fetchImpl(address, { redirect: 'manual', headers: { Authorization: `Bearer ${apiKey}` } });
  let location = address;
  for (let hop = 0; [301, 302, 303, 307, 308].includes(response.status); hop++) {
    const next = response.headers.get('location');
    if (!next || hop >= 5) throw new Error('the portal redirected without a usable address');
    location = new URL(next, location).href;
    response = await fetchImpl(location, { redirect: 'manual' });
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** What is wrong with these bytes for this record, or null. */
function integrityError(media, bytes) {
  if (typeof media.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(media.sha256)) {
    return sha256(bytes) === media.sha256.toLowerCase() ? null : 'the downloaded file does not match the checksum in the export';
  }
  if (!bytes.byteLength) return 'the downloaded file is empty';
  return Number.isSafeInteger(media.size_bytes) && media.size_bytes > 0 && media.size_bytes !== bytes.byteLength
    ? `the downloaded file has ${bytes.byteLength} bytes; the export says ${media.size_bytes}` : null;
}

/**
 * Download every library file the export names by a private address into
 * `mediaDir/<id>/<filename>`. A file already there and intact is kept.
 *
 * Returns the mirrored files (`localPaths`: media id → address in the built
 * site), the records without a file (`unfinished`), those that stay on their
 * own public address (`external`) and the ones that failed (`failed`).
 */
export async function mirrorExportMedia({ siteDir, siteId, mediaDir, portalUrl, apiKey, fetchImpl = fetch, concurrency = 4, log = () => {} }) {
  const records = await readMediaRecords(siteDir);
  const result = { localPaths: new Map(), files: [], unfinished: [], external: 0, failed: [], downloaded: 0, reused: 0 };
  const wanted = [];
  for (const media of records) {
    if (unfinishedUpload(media)) { result.unfinished.push(media.id); continue; }
    const address = privateMediaAddress(media.cdn_url);
    if (!address) { if (media.cdn_url) result.external += 1; continue; }
    if (!SAFE_ID.test(media.id) || address.mediaId !== media.id || address.siteId !== siteId) {
      result.failed.push({ id: media.id, reason: 'its address does not name this media record' });
      continue;
    }
    wanted.push({ media, address });
  }
  if (!wanted.length) return result;

  let portal;
  try { portal = new URL(portalUrl); } catch { fail(`The portal address "${portalUrl}" is not a URL. Pass --portal https://<your portal>.`); }
  if (portal.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(portal.hostname)) fail('The portal address must use HTTPS: the API key is sent to it.');
  const foreign = wanted.find(({ address }) => address.origin && address.origin !== portal.origin);
  if (foreign) {
    fail(`The export's media files are on ${foreign.address.origin}, not on ${portal.origin}. Pass --portal ${foreign.address.origin} if that is your portal; the API key is sent only to the portal you name.`);
  }
  if (!apiKey) {
    fail(`${wanted.length} media file${wanted.length === 1 ? '' : 's'} in this export can only be read through the portal (${portal.origin}). `
      + 'Set TYPEROLL_API_KEY to an API key for the site so the build can download them, or pass --skip-media to build without them (their pictures will not load for visitors).');
  }

  const queue = [...wanted];
  async function worker() {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const { media } = item;
      const name = safeFileName(media.filename);
      const file = path.join(mediaDir, media.id, name);
      try {
        let bytes = await fs.readFile(file).catch(() => null);
        if (bytes && !integrityError(media, bytes)) result.reused += 1;
        else {
          bytes = await downloadPrivateFile(`${portal.origin}/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(media.id)}/content`, apiKey, fetchImpl);
          const problem = integrityError(media, bytes);
          if (problem) throw new Error(problem);
          await fs.mkdir(path.dirname(file), { recursive: true });
          await fs.writeFile(file, bytes);
          result.downloaded += 1;
          log(`downloaded ${media.id}/${name} (${bytes.byteLength} bytes)`);
        }
        result.localPaths.set(media.id, `${MEDIA_PUBLIC_DIRECTORY}${media.id}/${name}`);
        result.files.push({ id: media.id, name, file });
      } catch (error) {
        result.failed.push({ id: media.id, reason: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, wanted.length)) }, worker));
  result.failed.sort((a, b) => a.id < b.id ? -1 : 1);
  result.files.sort((a, b) => a.id < b.id ? -1 : 1);
  return result;
}

// Smaller renditions of a library file. They name files that were not
// mirrored, so a mirrored record keeps only its original.
const VARIANT_FIELDS = ['variants', 'logo_variants', 'mid_variants', 'generated_variant_sources', 'registered_variant_aliases'];

/**
 * Write the tree the renderer builds from: the export's documents with every
 * reference to a mirrored file rewritten, and without the media records that
 * have no file. Returns the ids of private files that are still referenced.
 */
export async function writeBuildTree({ exportDir, workDir, site, mirror }) {
  const remaining = new Set();
  const siteRelative = path.relative(exportDir, site.siteDir);
  const unfinished = new Set(mirror.unfinished);
  async function copy(relative) {
    for (const entry of await fs.readdir(path.join(exportDir, relative), { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) { await copy(child); continue; }
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      let doc = JSON.parse(await fs.readFile(path.join(exportDir, child), 'utf8'));
      if (path.dirname(child) === path.join(siteRelative, 'media')) {
        const id = entry.name.slice(0, -'.json'.length);
        if (unfinished.has(id)) continue;
        if (mirror.localPaths.has(id)) doc = Object.fromEntries(Object.entries(doc).filter(([key]) => !VARIANT_FIELDS.includes(key)));
      }
      // Site records are working data the renderer never reads; their addresses are not page references.
      const counted = child.startsWith(path.join(siteRelative, 'records') + path.sep) ? undefined : remaining;
      const target = path.join(workDir, child);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, JSON.stringify(rewriteMediaAddresses(doc, site.site, mirror.localPaths, counted)));
    }
  }
  await copy('organizations');
  return [...remaining].sort();
}

/** Run the renderer's own build (`astro build`) against a fixtures tree. */
export function runAstroBuild({ fixturesDir, outDir, env }) {
  const template = path.join(repositoryRoot(), 'packages/site-template');
  const astro = path.join(path.dirname(createRequire(path.join(template, 'package.json')).resolve('astro/package.json')), 'bin/astro.mjs');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [astro, 'build', '--outDir', outDir], {
      cwd: template, stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, ...env, TYPEROLL_FIXTURES_DIR: fixturesDir },
    });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new ExportBuildError(`The site build failed (astro build exited with ${code}). Its output above says why.`)));
  });
}

/**
 * The portal's own copier of the theme's Google webfonts
 * (lib/extensions/theme-fonts.ts), which build engines without frozen fonts
 * use too. It writes /_typeroll/fonts/fonts.css and the files it names.
 */
export async function loadThemeFontVendor(workDir) {
  const { build } = await import('esbuild');
  const root = repositoryRoot();
  const outfile = path.join(workDir, 'theme-fonts.mjs');
  await build({
    entryPoints: [path.join(root, 'packages/portal/src/lib/extensions/theme-fonts.ts')], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent',
    alias: { '@typeroll/shared': path.join(root, 'packages/shared/src/index.ts') },
    // Bundled dependencies that still call require() for a Node built-in.
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  });
  return (await import(pathToFileURL(outfile).href)).vendorThemeFonts;
}

async function htmlFiles(directory) {
  const found = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await htmlFiles(child));
    else if (entry.name.endsWith('.html')) found.push(child);
  }
  return found;
}

/**
 * What the built pages load from the site's own platform directory
 * (/_typeroll/…: fonts and mirrored media) without the file being there.
 */
export async function missingPlatformFiles(outDir) {
  const missing = new Set();
  const checked = new Map();
  for (const file of await htmlFiles(outDir)) {
    const html = await fs.readFile(file, 'utf8');
    for (const match of html.matchAll(/(?:src|href)=["']?(\/_typeroll\/[^"'\s>?#]+)/g)) {
      const address = match[1];
      if (!checked.has(address)) checked.set(address, await fs.stat(path.join(outDir, decoded(address) ?? address)).then(stat => stat.isFile(), () => false));
      if (!checked.get(address)) missing.add(address);
    }
  }
  return [...missing].sort();
}

/**
 * Build the export into `outDir`. `fetchImpl`, `runBuild` and `vendorFonts`
 * are replaceable so tests stay offline.
 */
export async function buildExport(options) {
  const log = options.log ?? (message => console.log(`[export-build] ${message}`));
  const exportDir = path.resolve(options.exportDir);
  const site = await findExportSite(exportDir, { org: options.org, site: options.site, version: options.version });
  const siteDoc = JSON.parse(await fs.readFile(`${site.siteDir}.json`, 'utf8').catch(() => '{}'));
  const siteUrl = options.siteUrl || siteDoc.live_base_url;
  if (!siteUrl) fail('Say which address the site will be served at: pass --site-url https://www.example.com (or set TYPEROLL_SITE_URL). Canonical links and the sitemap use it.');
  const outDir = path.resolve(options.outDir ?? path.join(repositoryRoot(), 'packages/site-template/dist'));
  const mediaDir = path.resolve(options.mediaDir ?? path.join(exportDir, 'media'));

  const empty = { localPaths: new Map(), files: [], external: 0, failed: [], downloaded: 0, reused: 0 };
  const mirror = options.skipMedia
    ? { ...empty, unfinished: (await readMediaRecords(site.siteDir)).filter(unfinishedUpload).map(media => media.id) }
    : await mirrorExportMedia({ siteDir: site.siteDir, siteId: site.site, mediaDir, portalUrl: options.portalUrl ?? 'https://app.typeroll.com', apiKey: options.apiKey, fetchImpl: options.fetchImpl, log });
  if (mirror.unfinished.length) log(`left out ${mirror.unfinished.length} media record${mirror.unfinished.length === 1 ? '' : 's'} whose upload never completed: ${mirror.unfinished.join(', ')}`);
  if (mirror.failed.length) {
    const list = mirror.failed.map(entry => `  ${entry.id}: ${entry.reason}`).join('\n');
    if (!options.allowMissingMedia) {
      fail(`${mirror.failed.length} media file${mirror.failed.length === 1 ? '' : 's'} could not be downloaded:\n${list}\nNothing was built. Fix the cause and run the build again (files already downloaded are kept), or pass --allow-missing-media to build without them.`);
    }
    log(`could not download ${mirror.failed.length} media file(s); their pictures will not load:\n${list}`);
  }
  if (!options.skipMedia) log(`media: ${mirror.downloaded} downloaded, ${mirror.reused} already in ${mediaDir}, ${mirror.external} stay on their own public address`);

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-export-build-'));
  try {
    const fixturesDir = path.join(workDir, 'fixtures');
    const remaining = await writeBuildTree({ exportDir, workDir: fixturesDir, site, mirror });
    await (options.runBuild ?? runAstroBuild)({ fixturesDir, outDir, env: { TYPEROLL_ORG_ID: site.org, TYPEROLL_SITE_ID: site.site, TYPEROLL_VERSION_ID: site.version, TYPEROLL_SITE_URL: siteUrl } });

    for (const { id, name, file } of mirror.files) {
      const target = path.join(outDir, MEDIA_PUBLIC_DIRECTORY, id, name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.copyFile(file, target);
    }

    // An export carries the font settings, not a frozen font plan or files:
    // the pages link the stylesheet this writes.
    const settings = JSON.parse(await fs.readFile(path.join(fixturesDir, path.relative(exportDir, site.siteDir), 'versions', site.version, 'settings', 'default.json'), 'utf8').catch(() => '{}'));
    const vendorFonts = options.vendorFonts ?? await loadThemeFontVendor(workDir);
    const fonts = await vendorFonts(outDir, settings.fonts);
    if (fonts.error) log(`the theme fonts could not be copied from Google Fonts (${fonts.error}); pages use local fallback fonts. Run the build again to retry.`);
    else if (fonts.delivery === 'self_hosted') log(`fonts: ${fonts.files} file${fonts.files === 1 ? '' : 's'} copied into the site`);

    const missing = await missingPlatformFiles(outDir);
    if (missing.length) fail(`The built pages load files that are not in the build:\n${missing.map(address => `  ${address}`).join('\n')}`);
    if (remaining.length) {
      log(`${remaining.length} media file${remaining.length === 1 ? ' is' : 's are'} still referenced by the portal's private address and will not load for visitors: ${remaining.join(', ')}`);
    }
    log(`built ${outDir}`);
    return { outDir, site, mirror, fonts, remaining };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}
