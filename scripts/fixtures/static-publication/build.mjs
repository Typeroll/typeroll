import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { validationPublication } from '../packages/site-template/src/lib/publication-validation.mjs';
import { prepareMedia } from './media.mjs';
import { writeSiteIcons, readFrozenIcon } from './site-icons.mjs';
import { writeShareImages, readFrozenShareImage } from './share-images.mjs';
import { readPublicationContent } from './content.mjs';
import { resolveFrozenPublicationReferences } from './references.mjs';
import { createRenderPlan, inspectRenderCache, createRenderCacheEncoder, cacheInvalidations, hydrateRouteReceipt, MAX_RENDER_CACHE_BYTES, RENDER_CACHE_FORMAT, RENDER_CACHE_INPUT_FILE } from '../packages/site-template/src/lib/publication-render-cache.mjs';

console.log('TYPEROLL_BUILD_RUNTIME ' + JSON.stringify({ platform: process.platform, arch: process.arch, node: process.version }));
const timing = {}, buildStarted = Date.now(); let phaseStarted = buildStarted;
const markPhase = label => { const now = Date.now(); timing[label] = now - phaseStarted; phaseStarted = now; };
// The moment rendering must be done by (epoch ms), set by build engines that
// know their run's time budget. Without it the fixed limits below apply.
const renderDeadline = Number(process.env.TYPEROLL_BUILD_RENDER_DEADLINE ?? '');
const hasRenderDeadline = Number.isSafeInteger(renderDeadline) && renderDeadline > 0;
// Batched rendering: render at most this many changed routes in this run (see publication-route-cache.mjs).
const renderPortion = Number(process.env.TYPEROLL_RENDER_PORTION ?? '');
const hasRenderPortion = Number.isSafeInteger(renderPortion) && renderPortion > 0;
// Postprocessing, share images and validation follow Astro: about a minute plus 60 ms a page, at most 8 minutes.
const afterAstroReserve = pages => Math.min(8 * 60_000, 60_000 + pages * 60);
const seconds = ms => `${Math.round(ms / 1000)} s`;
/** What happened to a child process, as one machine-readable line and a readable sentence. */
function childOutcome(step, result, started, limit, pages) {
  const outcome = result.error?.code === 'ETIMEDOUT' ? 'timeout' : result.error ? 'spawn_error'
    : result.status === 134 || result.signal === 'SIGABRT' ? 'out_of_memory' : result.signal === 'SIGKILL' ? 'killed' : result.signal ? 'signal' : 'exit';
  const failure = { step, outcome, elapsed_ms: Date.now() - started, limit_ms: limit, pages, status: result.status ?? null, signal: result.signal ?? null, error: result.error?.code ?? null };
  console.error('TYPEROLL_BUILD_FAILURE ' + JSON.stringify(failure));
  return failure;
}

const buildYear = new Date().getUTCFullYear();
const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(await fs.readFile(path.join(root, 'publication-manifest.json'), 'utf8'));
if (manifest.format_version !== 1) throw new Error('Unsupported publication manifest');
for (const [relative, expected] of Object.entries(manifest.files)) {
  const target = path.resolve(root, relative);
  if (!target.startsWith(root) || relative.split('/').some((part) => part === '..' || part === '.' || !part) || relative.includes('\\')) throw new Error('Invalid manifest path');
  if (!(await fs.lstat(target)).isFile()) throw new Error('Publication source must be a regular file');
  const hash = createHash('sha256').update(await fs.readFile(target)).digest('hex');
  if (hash !== expected) throw new Error(`Publication file differs from its frozen manifest: ${relative}`);
}
let frozenPublication = await readPublicationContent(JSON.parse(await fs.readFile(path.join(root, 'publication.json'), 'utf8')), name => fs.readFile(path.join(root, name), 'utf8'), manifest);
const configurationHash = createHash('sha256').update(JSON.stringify({ settings: frozenPublication.settings, contentTypes: frozenPublication.contentTypes })).digest('hex');
// Resolved without copying what no reference changes; the frozen copy is not kept beside it.
const publication = resolveFrozenPublicationReferences(frozenPublication);
frozenPublication = null;
if (publication.format !== 'typeroll-static-publication' || publication.format_version !== 2) throw new Error('Unsupported publication format');
markPhase('source_verify');
let sameHostMedia;
if (process.env.TYPEROLL_BUILD_MEDIA_PREPARED) {
  const preparedPath = path.resolve(process.env.TYPEROLL_BUILD_MEDIA_PREPARED);
  if (!preparedPath.startsWith(root) || !(await fs.lstat(preparedPath)).isFile()) throw new Error('Invalid prepared media path');
  const prepared = JSON.parse(await fs.readFile(preparedPath, 'utf8'));
  if (prepared.publication_id !== publication.publication_id || !Array.isArray(prepared.media) || !Array.isArray(prepared.files)) throw new Error('Prepared media belongs to another publication');
  for (const file of prepared.files) if (!file.reused && !path.resolve(file.source).startsWith(path.join(root, '.publication-media') + path.sep)) throw new Error('Prepared media escaped its publication');
  publication.media = prepared.media;
  sameHostMedia = prepared.files;
} else sameHostMedia = await prepareMedia(publication, root);
markPhase('media_inputs');
const versionId = publication.version_id ?? 'main';
if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(versionId)) throw new Error('Invalid frozen publication version');
const work = path.join(root, '.publication-work');
await fs.rm(work, { recursive: true, force: true });
const cacheFile = path.join(root, '.publication-cache.json');
let previousCache = null, cacheSnapshotSha256 = null, cacheSnapshotBytes = null;
const cacheReport = { read: process.env.TYPEROLL_FULL_BUILD === '1' ? 'forced' : 'missing' };
if (process.env.TYPEROLL_FULL_BUILD !== '1') {
  try {
    const stat = await fs.lstat(cacheFile);
    if (!stat.isFile() || stat.isSymbolicLink()) cacheReport.read = 'invalid';
    else if (stat.size > MAX_RENDER_CACHE_BYTES) cacheReport.read = 'too_large';
    else {
      const cacheBytes = await fs.readFile(cacheFile);
      const result = inspectRenderCache(cacheBytes);
      previousCache = result.cache; cacheReport.read = result.read;
      if (previousCache) {
        cacheSnapshotSha256 = createHash('sha256').update(cacheBytes).digest('hex');
        cacheSnapshotBytes = cacheBytes;
      }
      cacheReport.read_bytes = stat.size;
    }
  } catch (error) { cacheReport.read = error.code === 'ENOENT' ? 'missing' : 'read_failed'; }
}
const cacheWork = path.join(work, 'render-cache');
await fs.mkdir(cacheWork, { recursive: true });
const renderPlan = createRenderPlan(publication, manifest, process.version, buildYear);
cacheReport.inputs = renderPlan.inputs;
cacheReport.invalidations = cacheInvalidations(previousCache, renderPlan);
await fs.writeFile(path.join(cacheWork, 'input.json'), JSON.stringify({
  plan: renderPlan, cache: null, cache_snapshot_sha256: cacheSnapshotSha256,
  ...(cacheSnapshotBytes ? { cache_file: RENDER_CACHE_INPUT_FILE } : {}),
}));
if (cacheSnapshotBytes) await fs.writeFile(path.join(work, RENDER_CACHE_INPUT_FILE), cacheSnapshotBytes);
cacheSnapshotBytes = null;
markPhase('cache_read');
const fixtures = path.join(work, 'fixtures');
const base = 'organizations/default/sites/default';
async function writeDoc(relative, doc) {
  const { id, ...data } = doc;
  const destination = path.join(fixtures, `${relative}.json`);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, JSON.stringify(data));
}
await writeDoc(base, publication.site);
await writeDoc(`${base}/versions/${versionId}`, { kind: versionId === 'main' ? 'main' : 'branch', robots_blocked: publication.robots_blocked === true });
await writeDoc(`${base}/versions/${versionId}/settings/default`, publication.settings);
// Site fields: values for {{site.fields.*}} and the definitions that pick formats.
if (publication.siteFields) await writeDoc(`${base}/versions/${versionId}/site_fields/default`, publication.siteFields);
// Live snippets are not versioned: one copy per site, as the CMS keeps them.
for (const snippet of publication.snippets ?? []) {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(snippet.id)) throw new Error('Invalid publication snippet ID');
  await writeDoc(`${base}/snippets/${snippet.id}`, snippet);
}
await writeDoc(`${base}/apps/default`, publication.apps ?? { apps: {} });
// Build output an app derived from this publication's frozen content. One doc
// rather than one per source: it is written and read whole, and source ids
// contain dots, which are not document names.
const derivedBytes = JSON.stringify(publication.derived ?? {});
const derivedUrl = `/_typeroll/derived/${createHash('sha256').update(derivedBytes).digest('hex')}.json`;
await writeDoc(`${base}/derived/default`, { sources: publication.derived ?? {}, url: Object.keys(publication.derived ?? {}).length ? derivedUrl : null });
await writeDoc(`${base}/extension_runtime/default`, publication.extensions ?? { installations: [] });
for (const form of publication.forms ?? []) await writeDoc(`${base}/forms/${form.id}`, form);
for (const type of publication.contentTypes) {
  await writeDoc(`${base}/versions/${versionId}/content_types/${type.id}`, type);
}
for (const [kind, records] of Object.entries({ pages: publication.pages, partials: publication.partials, menus: publication.menus ?? [], media: publication.media, block_types: publication.blockTypes ?? [], page_templates: publication.pageTemplates ?? [] })) {
  for (const doc of records) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(doc.id)) throw new Error('Invalid publication document ID');
    // The SVG of a Site logo's hover animation travels beside the media list, so engines that prepare media never handle it.
    const animation = kind === 'media' && Object.hasOwn(publication.logo_animations ?? {}, doc.id) ? { logo_animation_svg: publication.logo_animations[doc.id] } : {};
    await writeDoc(`${base}/${kind === 'media' ? '' : `versions/${versionId}/`}${kind}/${doc.id}`, { ...doc, ...animation });
  }
}
markPhase('fixtures');
const env = {
  PATH: process.env.PATH,
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  ...(process.env.NODE_OPTIONS ? { NODE_OPTIONS: process.env.NODE_OPTIONS } : {}),
  ASTRO_TELEMETRY_DISABLED: '1', TYPEROLL_ORG_ID: 'default', TYPEROLL_SITE_ID: 'default',
  TYPEROLL_VERSION_ID: versionId, TYPEROLL_FIXTURES_DIR: fixtures, TYPEROLL_SITE_URL: publication.site_url,
  TYPEROLL_RENDER_CACHE_WORK: cacheWork, TYPEROLL_BUILD_YEAR: String(buildYear), TYPEROLL_PUBLISHED_AT: String(publication.published_at ?? ''),
  ...(hasRenderPortion ? { TYPEROLL_RENDER_PORTION: String(renderPortion) } : {}),
  // The moment date-dependent site fields (today's opening hours) are built for; the build's own time otherwise.
  ...(Number.isFinite(Date.parse(process.env.TYPEROLL_BUILD_TIME ?? '')) ? { TYPEROLL_BUILD_TIME: process.env.TYPEROLL_BUILD_TIME } : {}),
};
const dist = path.join(root, 'dist');
await fs.rm(dist, { recursive: true, force: true });
// Invoke the pinned CLI with the current Node binary, bypassing host npm/asdf shims.
const require = createRequire(path.join(root, 'packages/site-template/package.json'));
const astroPackagePath = require.resolve('astro/package.json');
const astroPackage = JSON.parse(await fs.readFile(astroPackagePath, 'utf8'));
const astroCli = path.resolve(path.dirname(astroPackagePath), astroPackage.bin.astro);
const astroLimit = hasRenderDeadline ? Math.max(60_000, renderDeadline - afterAstroReserve(publication.pages.length) - Date.now()) : 10 * 60 * 1000;
const astroStarted = Date.now();
const result = spawnSync(process.execPath, [astroCli, 'build', '--outDir', dist], {
  cwd: path.join(root, 'packages/site-template'), env, stdio: 'inherit', timeout: astroLimit,
});
if (result.error || result.status !== 0) {
  const failure = childOutcome('astro', result, astroStarted, astroLimit, publication.pages.length);
  const elapsed = `after ${seconds(failure.elapsed_ms)}`;
  throw new Error('Static renderer build failed: ' + ({
    timeout: `Astro did not finish rendering ${failure.pages} pages within its time limit (${seconds(failure.limit_ms)}, stopped ${elapsed}).`,
    out_of_memory: `Astro ran out of memory rendering ${failure.pages} pages (${failure.signal ?? `exit ${failure.status}`} ${elapsed}).`,
    killed: `Astro was killed (SIGKILL) ${elapsed}, usually because the build machine ran out of memory.`,
    signal: `Astro was stopped by ${failure.signal} ${elapsed}.`,
    spawn_error: `Astro could not start (${failure.error}).`,
  }[failure.outcome] ?? `Astro exited with code ${failure.status} ${elapsed}.`));
}
markPhase('astro');
// A portion that deferred routes ends this run after saving what it rendered.
const portion = hasRenderPortion ? JSON.parse(await fs.readFile(path.join(work, 'render-portion.json'), 'utf8')) : null;
const portionOnly = Boolean(portion && portion.deferred > 0);
// Capture raw HTML before bundling/search/extension postprocessing. Every run
// rebuilds the complete route inventory and global output from this complete tree.
const cacheEncoder = createRenderCacheEncoder({ format: RENDER_CACHE_FORMAT, origins: renderPlan.origins, domainKey: renderPlan.domainKey, inputs: renderPlan.inputs });
const currentRoutes = new Set();
let rendered = 0, reused = 0, omittedRoutes = 0, receiptBytes = 0, referenceRoutes = 0, reusedHtmlBytes = 0;
for (const name of await fs.readdir(cacheWork)) {
  if (name === 'input.json') continue;
  const bytes = await fs.readFile(path.join(cacheWork, name), 'utf8'); receiptBytes += Buffer.byteLength(bytes);
  const receipt = JSON.parse(bytes);
  if (receipt.cache_reference) referenceRoutes++;
  const { pathname, reused: hit, reason, ...entry } = hydrateRouteReceipt(receipt, previousCache, cacheSnapshotSha256);
  if (currentRoutes.has(pathname)) throw Error('Duplicate render cache route');
  currentRoutes.add(pathname);
  if (hit && !portionOnly) {
    // Only the freshly discovered inventory emits reuse receipts. Never copy
    // removed routes or trust a cached filesystem path.
    const decoded = decodeURIComponent(pathname);
    if (!decoded.startsWith('/') || decoded.includes('\\') || decoded.split('/').some(part => part === '.' || part === '..') || /[\x00-\x1f]/.test(decoded)) throw new Error('Invalid cached route path');
    const destination = path.resolve(dist, '.' + decoded, 'index.html');
    if (!destination.startsWith(dist + path.sep)) throw new Error('Cached route escaped output');
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, entry.html);
    reusedHtmlBytes += Buffer.byteLength(entry.html);
  }
  if (typeof entry.html === 'string' && Buffer.byteLength(entry.html) <= 4 * 1024 * 1024) cacheEncoder.addRoute(pathname, entry);
  else omittedRoutes++;
  if (hit) reused++; else rendered++;
}
markPhase('cache_restore');
if (portionOnly) {
  // Not a publication output: dist is incomplete and is never uploaded. The
  // render cache, with every route rendered or reused so far, is the
  // checkpoint the next run continues from.
  const encoded = cacheEncoder.encode();
  if (encoded) { await fs.writeFile(cacheFile + '.tmp', encoded.bytes); await fs.rename(cacheFile + '.tmp', cacheFile); }
  else await fs.rm(cacheFile, { force: true });
  const result = { ...portion, reused, retained_routes: encoded?.retained_routes ?? 0, omitted_routes: omittedRoutes + (encoded ? encoded.omitted_routes : currentRoutes.size), stored_bytes: encoded?.bytes.length ?? 0 };
  await fs.writeFile(path.join(work, 'render-portion.json'), JSON.stringify(result));
  console.log('TYPEROLL_RENDER_TIMING ' + JSON.stringify({ total_ms: Date.now() - buildStarted, phases: timing }));
  await new Promise(resolve => process.stdout.write('TYPEROLL_RENDER_PORTION ' + JSON.stringify(result) + '\n', resolve));
  process.exit(0);
}
const report = { format: 1, mode: reused ? 'partial' : 'full', rendered, reused, total: rendered + reused,
  removed: Object.keys(previousCache?.routes ?? {}).filter(name => !currentRoutes.has(name)).length,
  reason: process.env.TYPEROLL_FULL_BUILD === '1' ? 'forced_full' : !previousCache ? 'no_valid_cache' : reused ? 'unchanged_routes_reused' : 'dependencies_changed', cache: cacheReport };
// The previous cache's HTML is not needed after restoring unchanged routes.
previousCache = null;
await build({ entryPoints: [path.join(root, 'scripts/postprocess.ts')], outfile: path.join(work, 'postprocess.mjs'), bundle: true, platform: 'node', format: 'esm', packages: 'external', alias: { '@typeroll/shared': path.join(root, 'packages/shared/src/index.ts') } });
const { postprocess, markPlannedLinks } = await import(path.join(work, 'postprocess.mjs'));
await postprocess(dist, publication);
if (Object.keys(publication.derived ?? {}).length) {
  const destination = path.join(dist, derivedUrl);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, derivedBytes);
}
markPhase('postprocess');
for (const file of new Map(sameHostMedia.map(file => [file.path, file])).values()) {
  const destination = path.resolve(dist, file.path.slice(1));
  if (!destination.startsWith(dist + path.sep)) throw new Error('Invalid public media path');
  try { await fs.access(destination); throw new Error('Media path collides with a generated page or asset'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  // The trusted uploader merges only these current, verified media paths.
  // A share image read only for its PNG copy stays on its own media host.
  if (file.reused || file.local_only) continue;
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.copyFile(file.source, destination);
}
markPhase('media_output');
await writeSiteIcons(dist, publication.settings, url => readFrozenIcon(publication, sameHostMedia, url));
markPhase('site_icons');
// Networks do not show SVG share images: give those pages a PNG copy.
// Large raster share images get a ~1200 px JPEG copy from a verified, locally prepared WebP variant.
// The first locally prepared file for a path or share copy, looked up instead of searched for each page.
let localFiles;
const localFile = (field, value) => {
  if (!localFiles) {
    localFiles = { path: new Map(), share_copy_sha256: new Map() };
    for (const file of sameHostMedia) if (file.source && !file.reused) for (const [name, files] of Object.entries(localFiles)) if (!files.has(file[name])) files.set(file[name], file);
  }
  return localFiles[field].get(value);
};
await writeShareImages(dist, publication, url => readFrozenShareImage(publication, sameHostMedia, url), async source => {
  let pathname;
  try { pathname = new URL(source.url).pathname; } catch { return null; }
  const file = localFile('path', pathname);
  return file ? fs.readFile(file.source) : null;
}, async copy => {
  const file = localFile('share_copy_sha256', copy.sha256);
  return file ? fs.readFile(file.source) : null;
});
markPhase('share_images');
const renderedRoutes = JSON.parse(await fs.readFile(path.join(work, 'routes.json'), 'utf8'));
const reusedFiles = Object.fromEntries(sameHostMedia.filter(file => file.reused).map(file => [file.path.slice(1), { sha256: file.sha256, size: file.size }]));
// A demo site's links to pages it does not have yet become planned links (no-op for ordinary sites).
if (publication.site?.kind === 'demo') {
  const planned = await markPlannedLinks(dist, publication, Object.keys(reusedFiles), renderedRoutes);
  console.log('TYPEROLL_PLANNED_LINKS ' + JSON.stringify(planned));
  markPhase('planned_links');
}
// Validate in a separate process: this one holds the whole frozen publication,
// which together with the validator's work exceeded the build's memory limit
// on sites with a few thousand pages. The validator gets only what it reads.
const validationInput = path.join(work, 'validation-input.json'), seoReportFile = path.join(work, 'seo-report.json');
await fs.writeFile(validationInput, JSON.stringify({ dist, options: {
  publication: validationPublication(publication), configurationHash, routes: renderedRoutes,
  sourceHash: createHash('sha256').update(JSON.stringify(manifest.files)).digest('hex'),
  reusedFiles,
} }));
await fs.rm(seoReportFile, { force: true });
const validationLimit = hasRenderDeadline ? Math.max(30_000, Math.min(20 * 60 * 1000, renderDeadline - Date.now())) : 20 * 60 * 1000;
const validationStarted = Date.now();
const validationRun = spawnSync(process.execPath, [path.join(root, 'scripts/validate.mjs'), validationInput, seoReportFile], {
  cwd: root, stdio: 'inherit', timeout: validationLimit,
  env: { PATH: process.env.PATH, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), ...(process.env.NODE_OPTIONS ? { NODE_OPTIONS: process.env.NODE_OPTIONS } : {}) },
});
if (validationRun.error || validationRun.status !== 0) {
  const failure = childOutcome('validation', validationRun, validationStarted, validationLimit, currentRoutes.size);
  throw new Error(failure.outcome === 'out_of_memory'
    ? `Publication validation ran out of memory checking ${currentRoutes.size} pages. The output was built but not published.`
    : failure.outcome === 'timeout'
      ? `Publication validation stopped at its time limit (${seconds(validationLimit)}, stopped after ${seconds(failure.elapsed_ms)}) checking ${currentRoutes.size} pages. The output was built but not published.`
      : `Publication validation stopped (${validationRun.error?.code ?? validationRun.signal ?? `exit ${validationRun.status}`}). The output was built but not published.`);
}
const validation = JSON.parse(await fs.readFile(seoReportFile, 'utf8'));
console.log('TYPEROLL_SEO_RESULT ' + JSON.stringify({ passed: validation.passed, errors: validation.error_count, warnings: validation.warning_count }));
if (!validation.passed) { console.error(JSON.stringify(validation.errors.slice(0, 10))); throw new Error('publication_validation_failed'); }
markPhase('validation');
// Commit cache only after the complete output succeeds; it never enters dist or Git.
try {
  const encoded = cacheEncoder.encode();
  if (!encoded) throw Error('Cache metadata exceeds its size limit');
  await fs.writeFile(cacheFile + '.tmp', encoded.bytes);
  await fs.rename(cacheFile + '.tmp', cacheFile);
  Object.assign(cacheReport, { save: encoded.retained_routes ? omittedRoutes + encoded.omitted_routes ? 'partial' : 'saved' : 'empty',
    encoding: 'gzip', stored_bytes: encoded.bytes.length, decoded_bytes: encoded.decoded_bytes,
    retained_routes: encoded.retained_routes, omitted_routes: omittedRoutes + encoded.omitted_routes });
} catch {
  cacheReport.save = 'write_failed';
  await fs.rm(cacheFile, { force: true }).catch(() => {});
}
markPhase('cache_save');
await fs.writeFile(path.join(work, 'render-report.json'), JSON.stringify(report));
console.log('TYPEROLL_RENDER_TIMING ' + JSON.stringify({ total_ms: Date.now() - buildStarted, phases: timing,
  cache: { receipt_bytes: receiptBytes, reference_routes: referenceRoutes, reused_html_bytes: reusedHtmlBytes } }));
console.log('TYPEROLL_RENDER_RESULT ' + JSON.stringify(report));
console.log(`Published ${publication.pages.length} content pages to dist/`);
