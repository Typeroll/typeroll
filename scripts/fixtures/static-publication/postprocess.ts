import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { transformSync } from 'esbuild';
import { bundleBlockAssets } from './source/bundle-blocks';
import { buildSearchIndexIfUsed } from './source/search-index';
import { aiContentSignal, applyQueryRedirects, injectExtensionMarkup, isExtensionAssetPath, markdownRoutesShadowedByRedirects, pagesRedirectsFile, pagesShadowedByRedirect, pageRobots, withoutMarkdownAlternate } from '@typeroll/shared';
import type { Redirect, TrailingSlashPolicy } from '@typeroll/shared';
import { publicationPagesHeaders } from './source/pages-headers';
import { vendorExtensionAssets } from './source/extensions/assets';
import { vendorThemeFonts, writeFrozenThemeFonts, type FrozenThemeFonts } from './source/extensions/theme-fonts';
import type { ExtensionRuntimeSnapshot, FrozenExtensionMarkup } from '@typeroll/shared';
import { extractSharedStylesheets, inlinesSharedStylesheets, minifiesSharedStylesheets, withPlannedLinks } from '@typeroll/shared';
// @ts-ignore -- the validator is plain JavaScript; planned links resolve exactly as it does.
import { artifactIndex, artifactTargets, externalRouteOwners, plannedTarget } from '../packages/site-template/src/lib/publication-validation.mjs';

export async function postprocess(dist: string, publication: { bulk_redirects_enabled?: boolean; publication_id: string; previous_website_hosts?: string[]; transport_compression?: { hosts?: string[] } | null; pages_dev_compression?: boolean; robots_blocked?: boolean; site: { domain?: string; domain_alias?: string }; settings: { render_version?: number; stylesheet_delivery?: string; sitewide_noindex?: boolean; sitewide_nofollow?: boolean; ai_crawler_policy?: string; trailing_slash?: TrailingSlashPolicy; fonts?: { heading?: string; body?: string; mono?: string; delivery?: 'self_hosted' | 'google' } }; redirects?: Redirect[]; extensions?: ExtensionRuntimeSnapshot; theme_fonts?: FrozenThemeFonts; extension_markup?: FrozenExtensionMarkup }) {
  // App contract default markup was frozen with the publication: write it (and its files) before search indexing.
  if (publication.extension_markup) await writeExtensionMarkup(dist, publication.extension_markup);
  await bundleBlockAssets(dist);
  // Render version 37: shared platform CSS becomes content-hashed files, also for pages restored from the render cache.
  // A site with stylesheet_delivery "inline" keeps it in each page instead.
  await writeSharedStylesheets(dist, publication.settings.render_version, publication.settings.stylesheet_delivery);
  await buildSearchIndexIfUsed(dist);
  if (publication.extensions?.installations?.length) await vendorExtensionAssets(dist, publication.extensions);
  // Typeroll froze the font files with the publication; older snapshots and
  // local harnesses copy them here. A self-hosted site never ships without them.
  if (publication.theme_fonts) await writeFrozenThemeFonts(dist, publication.theme_fonts);
  else {
    const fonts = await vendorThemeFonts(dist, publication.settings.fonts, fetch, { cacheDir: path.join(dist, '..', '.publication-fonts') });
    if (fonts.error) throw new Error(`theme_fonts_unavailable: ${fonts.error}`);
  }
  if (!/^[a-f0-9]{64}$/.test(publication.publication_id)) throw new Error('Invalid publication identity');
  // Hosts with Typeroll's verified Configuration Rule (transport_compression) may drop no-transform, and so may the project's own pages.dev addresses (pages_dev_compression); every other host keeps it.
  const headers = publicationPagesHeaders({
    global: {
      'X-Typeroll-Publication': publication.publication_id,
      ...((publication.settings.sitewide_noindex || publication.settings.sitewide_nofollow || publication.robots_blocked) ? { 'X-Robots-Tag': pageRobots({}, publication.settings, publication.robots_blocked) } : {}),
      // Cloudflare (Markdown for Agents) treats an origin Content-Signal header as authoritative.
      ...(aiContentSignal(publication.settings.ai_crawler_policy) ? { 'Content-Signal': aiContentSignal(publication.settings.ai_crawler_policy)! } : {}),
    },
    website_host: publication.site.domain, previous_website_hosts: publication.previous_website_hosts, transport_compression: publication.transport_compression, pages_dev_compression: publication.pages_dev_compression === true,
  });
  await fs.writeFile(path.join(dist, '_headers'), headers);
  const routes: string[] = [], markdownRoutes: string[] = [];
  async function walk(directory: string, prefix = '') {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const relative = prefix + entry.name;
      if (entry.isDirectory()) await walk(path.join(directory, entry.name), relative + '/');
      else if (entry.isFile() && relative.endsWith('.html') && relative !== '404.html' && !relative.endsWith('/404.html')) routes.push('/' + relative.replace(/index\.html$/, '').replace(/\.html$/, ''));
      else if (entry.isFile() && (relative === 'index.md' || relative.endsWith('/index.md'))) markdownRoutes.push('/' + relative);
    }
  }
  await walk(dist);
  // The marker identifies the publication and nothing else: the sitemap is the public list of pages.
  const marker = '.well-known/typeroll/publication.json';
  await fs.mkdir(path.dirname(path.join(dist, marker)), { recursive: true });
  await fs.writeFile(path.join(dist, marker), JSON.stringify({ id: publication.publication_id }));
  const livePaths = new Set(routes);
  const safeRedirects = (publication.redirects ?? []).filter(rule => !pagesShadowedByRedirect(rule.from_path, rule.to_path, livePaths).length);
  // Pages applies _redirects before static files: a rule such as /blog/:slug would
  // answer /blog/index.md with its redirect. Leave such Markdown files out and
  // stop announcing them, so the publication never lists a file it cannot serve.
  for (const route of markdownRoutesShadowedByRedirects(markdownRoutes, safeRedirects)) {
    const file = path.join(dist, route.slice(1));
    await fs.rm(file, { force: true });
    const html = path.join(path.dirname(file), 'index.html');
    const text = await fs.readFile(html, 'utf8').catch(() => null);
    if (text !== null) await fs.writeFile(html, withoutMarkdownAlternate(text));
  }
  const redirects = pagesRedirectsFile(safeRedirects, publication.settings, publication.site, { bulkOverflow: publication.bulk_redirects_enabled === true });
  if (redirects) await fs.writeFile(path.join(dist, '_redirects'), redirects);
  await applyQueryRedirects(safeRedirects, {
    exists: relative => fs.access(path.join(dist, relative)).then(() => true, () => false),
    read: relative => fs.readFile(path.join(dist, relative), 'utf8'),
    write: (relative, text) => fs.writeFile(path.join(dist, relative), text),
  });
}

/**
 * Moves every `<style data-tr-shared-css>` of every page (render version 37)
 * into its content-hashed file under /_astro/ and links it in its place
 * (shared-stylesheets.ts). One page at a time, so memory does not grow with
 * the site; each file is written once, minified from render version 40.
 * With `delivery` "inline" (the site's stylesheet_delivery) the CSS stays in
 * each page as a plain `<style>`, minified the same way, and no file is written.
 */
export async function writeSharedStylesheets(dist: string, renderVersion?: number, delivery?: string): Promise<{ pages: number; files: number }> {
  const inline = inlinesSharedStylesheets(delivery);
  const written = new Set<string>();
  let pages = 0;
  const minified = new Map<string, string>();
  // No `target`: the CSS keeps the syntax the renderer wrote. CSS esbuild cannot read stays as it is.
  const minify = (css: string) => {
    if (!minifiesSharedStylesheets(renderVersion)) return css;
    let small = minified.get(css);
    if (small === undefined) {
      try { small = transformSync(css, { loader: 'css', minify: true, logLevel: 'silent' }).code.trim() || css; } catch { small = css; }
      minified.set(css, small);
    }
    return small;
  };
  const sha256 = (css: string) => createHash('sha256').update(css, 'utf8').digest('hex');
  async function walk(directory: string): Promise<void> {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile() && entry.name.endsWith('.html')) {
        const html = await fs.readFile(file, 'utf8');
        if (!html.includes('data-tr-shared-css=')) continue;
        const result = extractSharedStylesheets(html, sha256, minify, { inline });
        for (const sheet of result.stylesheets) {
          if (written.has(sheet.path)) continue;
          const target = path.join(dist, sheet.path.slice(1));
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, sheet.css);
          written.add(sheet.path);
        }
        await fs.writeFile(file, result.html);
        pages++;
      }
    }
  }
  await walk(dist);
  return { pages, files: written.size };
}

async function writeExtensionMarkup(dist: string, frozen: FrozenExtensionMarkup) {
  for (const app of Object.values(frozen.apps ?? {})) {
    for (const asset of app.assets ?? []) {
      if (!isExtensionAssetPath(asset.path)) throw new Error('Invalid app asset path');
      const file = path.join(dist, asset.path.slice(1));
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, Buffer.from(asset.body_base64, 'base64'));
    }
  }
  async function walk(directory: string): Promise<void> {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile() && entry.name.endsWith('.html')) {
        const html = await fs.readFile(file, 'utf8');
        const next = injectExtensionMarkup(html, frozen);
        if (next !== html) await fs.writeFile(file, next);
      }
    }
  }
  await walk(dist);
}

/**
 * Demo sites only (publication.site.kind "demo"): marks links to addresses
 * this artifact does not serve as planned links and adds the small dialog
 * runtime to the pages that have them. Runs on the complete output, after
 * media is in place and right before validation, with the validator's own
 * target resolution, so a link is marked exactly when the validator reports
 * its target as planned. Pages without planned links stay byte-identical.
 */
export async function markPlannedLinks(dist: string, publication: { site_url: string; site?: { kind?: string | null }; settings?: Record<string, unknown> }, servedElsewhere: string[] = [], routes: Array<{ pathname: string }> = []): Promise<{ pages: number; links: number }> {
  if (publication.site?.kind !== 'demo') return { pages: 0, links: 0 };
  const names: string[] = [], pages: string[] = [];
  async function walk(directory: string, prefix = '') {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (entry.isDirectory()) await walk(path.join(directory, entry.name), name + '/');
      else if (entry.isFile()) { names.push(name); if (name.endsWith('.html')) pages.push(name); }
    }
  }
  await walk(dist);
  const base = new URL(publication.site_url);
  const redirectsSource = await fs.readFile(path.join(dist, '_redirects'), 'utf8').catch(() => '');
  const { target } = artifactTargets({ base, index: artifactIndex([...names, ...servedElsewhere]), redirectsSource });
  const owners = externalRouteOwners(publication.settings);
  // Relative hrefs resolve against the page's public address, as the validator reads it.
  const key = (pathname: string) => decodeURI(pathname).replace(/\/index\.html$/, '/').replace(/\/$/, '') || '/';
  const routePaths = new Map(routes.map(entry => [key(entry.pathname), entry.pathname]));
  let marked = 0, links = 0;
  for (const name of pages) {
    const pathname = name === 'index.html' ? '/' : '/' + name.replace(/(^|\/)index\.html$/, '$1');
    const pageUrl = new URL(routePaths.get(key(pathname)) ?? pathname, base).href;
    const file = path.join(dist, name);
    const html = await fs.readFile(file, 'utf8');
    const result = withPlannedLinks(html, href => plannedTarget(target(href, pageUrl), owners));
    if (!result.count) continue;
    await fs.writeFile(file, result.html);
    marked++; links += result.count;
  }
  return { pages: marked, links };
}
