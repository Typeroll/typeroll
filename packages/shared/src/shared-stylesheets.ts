/**
 * Shared stylesheets (render version 37).
 *
 * The platform CSS every page of a site repeats (reset, base, theme tokens,
 * content well, the block styles of a page's block types and the site's
 * styles) is published as content-hashed files on the website's own origin
 * instead of inline in every page. The layout marks each such `<style>` with
 * `data-tr-shared-css="<name>"`; the publication's postprocess replaces each
 * marked element with a `<link rel="stylesheet">` at the same position, so the
 * cascade order is unchanged. A link in `<head>` blocks rendering exactly as
 * the inline style did. Page-specific CSS (a block's own CSS, page and site
 * custom CSS, footer spacing) stays inline.
 *
 * The extraction runs on the finished HTML of every build, including pages
 * restored from the render cache, so the files always exist for every page
 * that links them. A build path that never runs it keeps the marked styles
 * inline, which render identically.
 *
 * From render version 40 the files are minified. They stay shared files, so a
 * visitor who reads several pages downloads them once.
 *
 * A site whose visitors mostly read one page can set `stylesheet_delivery` to
 * `inline`: the same postprocess then leaves the CSS in the page, as a plain
 * `<style>` at the same position, and writes no files. The page needs no
 * stylesheet request before it is drawn; every page carries the CSS again.
 */
import { MINIFIED_STYLESHEETS_RENDER_VERSION, resolveRenderVersion, SHARED_STYLESHEETS_RENDER_VERSION } from './render-version.js';

/** The marker attribute on an inline `<style>` whose CSS is shared by pages. */
export const SHARED_STYLESHEET_ATTRIBUTE = 'data-tr-shared-css';
/** Directory of the shared files; `_headers` serves it with immutable caching. */
export const SHARED_STYLESHEET_DIRECTORY = '/_astro/';

const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const MARKED_STYLE = /<style data-tr-shared-css="([a-z][a-z0-9-]{0,31})">([\s\S]*?)<\/style>/g;
/** A published shared stylesheet: `/_astro/typeroll-<name>.<16 hex of its SHA-256>.css`. */
export const SHARED_STYLESHEET_PATH = /^\/_astro\/typeroll-[a-z][a-z0-9-]{0,31}\.([a-f0-9]{16})\.css$/;

/** Whether pages of this render version link their shared platform CSS instead of inlining it. */
export function usesSharedStylesheets(renderVersion: number | undefined): boolean {
  return resolveRenderVersion(renderVersion) >= SHARED_STYLESHEETS_RENDER_VERSION;
}

/** Values for `SiteSettings.stylesheet_delivery`. `files` is the default and is stored as an absent value. */
export const STYLESHEET_DELIVERIES = ['files', 'inline'] as const;
export type StylesheetDelivery = (typeof STYLESHEET_DELIVERIES)[number];
export function isStylesheetDelivery(value: unknown): value is StylesheetDelivery {
  return typeof value === 'string' && (STYLESHEET_DELIVERIES as readonly string[]).includes(value);
}
/** Whether the publication keeps the shared CSS in each page instead of in files. Anything but `inline` is `files`. */
export function inlinesSharedStylesheets(delivery: unknown): boolean {
  return delivery === 'inline';
}

/** Whether the publication minifies the shared stylesheet files. */
export function minifiesSharedStylesheets(renderVersion: number | undefined): boolean {
  return resolveRenderVersion(renderVersion) >= MINIFIED_STYLESHEETS_RENDER_VERSION;
}

/** The public path of a shared stylesheet with this name and SHA-256 (hex). */
export function sharedStylesheetPath(name: string, sha256: string): string {
  if (!NAME.test(name) || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid shared stylesheet');
  return `${SHARED_STYLESHEET_DIRECTORY}typeroll-${name}.${sha256.slice(0, 16)}.css`;
}

/**
 * Whether CSS reads the same from a file in /_astro/ as inline in a page. A
 * relative `url()`, `image-set()` string or `@import` resolves against the
 * stylesheet's address instead of the page's, so such CSS stays inline.
 */
export function isShareableCss(css: string): boolean {
  if (/@import\b/i.test(css) || /<\/style/i.test(css)) return false;
  const absolute = (value: string) => !value || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(value.trim());
  for (const match of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*))/gi)) {
    if (!absolute(match[1] ?? match[2] ?? match[3] ?? '')) return false;
  }
  for (const match of css.matchAll(/image-set\(([^;{}]*)/gi)) {
    for (const value of match[1]!.matchAll(/"([^"]*)"|'([^']*)'/g)) if (!absolute(value[1] ?? value[2] ?? '')) return false;
  }
  return true;
}

export interface SharedStylesheet {
  /** Public path, for example `/_astro/typeroll-platform.0123456789abcdef.css`. */
  path: string;
  css: string;
}

/**
 * Replace every marked `<style data-tr-shared-css>` of a page with a link to
 * its content-hashed file, at the same position. Returns the page and the
 * files it links (write each once per build). CSS that would read differently
 * from a file stays inline as a plain `<style>`; an empty one is dropped.
 * `sha256` returns the hex SHA-256 of the CSS as UTF-8; `minify` returns the CSS a file gets.
 * With `inline` (the site's `stylesheet_delivery`), every marked element stays
 * in the page as a plain `<style>` with the CSS a file would have had, and no
 * file is returned.
 */
export function extractSharedStylesheets(html: string, sha256: (css: string) => string, minify: (css: string) => string = css => css, options: { inline?: boolean } = {}): { html: string; stylesheets: SharedStylesheet[] } {
  const stylesheets: SharedStylesheet[] = [];
  const output = html.replace(MARKED_STYLE, (_element, name: string, source: string) => {
    if (!source.trim()) return '';
    if (!isShareableCss(source)) return `<style>${source}</style>`;
    const css = minify(source);
    // Minified CSS that could end the element early stays as the renderer wrote it.
    if (options.inline) return `<style>${/<\/style/i.test(css) ? source : css}</style>`;
    const path = sharedStylesheetPath(name, sha256(css));
    if (!stylesheets.some(sheet => sheet.path === path)) stylesheets.push({ path, css });
    return `<link rel="stylesheet" href="${path}">`;
  });
  return { html: output, stylesheets };
}
