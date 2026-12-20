import { logSkipped } from '../runtime/error-log';
import crypto from 'node:crypto';
import {
  catalogFont, collectFontUsage, cssFontFaces, fontDelivery, fontPreloads, googleFontFileUrls, inlineFontFacesCss, matchFontWeight, resolveRenderVersion, rewriteGoogleFontCss,
  type Block, type BlockType, type FontPlan, type SiteFontFile, type SiteSettings,
} from '@typeroll/shared';
import { BROWSER_USER_AGENT, fetchGoogleFontsCss, MAX_FONT_BYTES } from '../extensions/theme-fonts';
import { fetchPublicAsset } from '../extensions/public-http';
import { createSafeFetch } from '../net/safe-fetch';
import { libraryFontFaceCss, plannedLibraryFiles, siteFontPlan } from './font-delivery';
import { listSiteFonts, readSiteFontBytes } from './font-library';

// The editor preview loads the same font files as the published site.
//
// Previews are sandboxed documents with an opaque origin: they send no
// cookies, and the browser loads their fonts with CORS. Self-hosted files
// (the site's uploaded fonts, and Google's when the site self-hosts) are
// therefore served by a signed, short-lived route that needs no session:
//
//   /api/preview-fonts/<token>/fonts.css     the stylesheet
//   /api/preview-fonts/<token>/<hash>.woff2  an uploaded file
//   /api/preview-fonts/google/<name>         a Google file, fetched by the portal
//
// The token signs the organization, site, the Google stylesheet URL and the
// uploaded file ids the stylesheet may name, so it reveals nothing else. The
// visitor's browser never contacts Google for a self-hosting site; Google's
// stylesheet and files are fetched by the portal and kept in a bounded
// in-memory cache keyed by their URL (and in the Workers edge cache, where
// the portal has one).
//
// A Google file's <name> is its fonts.gstatic.com path, base64url-encoded, so
// any portal instance can serve it without the stylesheet that named it:
// Google answers the same stylesheet with other file versions from instance
// to instance, and a name that had to match this instance's copy was not
// found about as often as it was. Google's files are public, versioned and
// immutable, so they need no token and are cached for a year. The token
// routes `g/h/<hash>` and `g/s/<path>` stay for stylesheets cached before.
//
// A page preview inlines the stylesheet's @font-face rules and preloads the
// files a published page at render version 29 preloads (fontPreloads), once
// the portal has Google's stylesheet cached; until then it links fonts.css,
// which caches it. The render never waits for Google.
//
// The preview plans the fonts of the page it shows (its body, template,
// header, footer and the global blocks they place) with the same planner as
// a publication, so it loads what that page loads once published. Google
// CDN delivery and font service stylesheets load from their CDN, as on the
// site. Fallback faces need the copied files and are left to the publication.

const TOKEN_TTL_SECONDS = 60 * 60;
const PURPOSE = 'typeroll-preview-fonts\n';
const GOOGLE_CSS = /^https:\/\/fonts\.googleapis\.com\/css2\?[^\s#]*$/;
const GOOGLE_FILE_PATH = /^s\/[A-Za-z0-9._~/-]+\.(woff2|woff|ttf|otf)$/;
const LIBRARY_FILE = /^([a-f0-9]{32})\.woff2$/;

interface FontTicket { o: string; s: string; e: number; g?: string; f?: string[] }

function secret(): string | null {
  const value = process.env.PREVIEW_HMAC_SECRET;
  return value && value.length >= 32 ? value : null;
}
const mac = (key: string, payload: string) => crypto.createHmac('sha256', key).update(PURPOSE + payload).digest('base64url');

/**
 * A token for the preview font route. It expires at the end of the next
 * hour, so the canvas, which renders on every edit, reuses one stylesheet URL
 * (and the browser's copy of it) for at least an hour.
 */
export function signPreviewFontToken(ticket: { orgId: string; siteId: string; googleCssUrl?: string | null; fileIds?: string[] }, now = Date.now()): string | null {
  const key = secret();
  if (!key) return null;
  const hour = TOKEN_TTL_SECONDS * 1000;
  const payload: FontTicket = { o: ticket.orgId, s: ticket.siteId, e: Math.ceil(now / hour) * TOKEN_TTL_SECONDS + TOKEN_TTL_SECONDS,
    ...(ticket.googleCssUrl ? { g: ticket.googleCssUrl } : {}), ...(ticket.fileIds?.length ? { f: [...ticket.fileIds].sort() } : {}) };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${encoded}.${mac(key, encoded)}`;
}

export function verifyPreviewFontToken(token: string | undefined | null, now = Date.now()): FontTicket | null {
  const key = secret();
  if (!key || typeof token !== 'string' || token.length > 8192) return null;
  const [encoded, signature, extra] = token.split('.');
  if (!encoded || !signature || extra !== undefined) return null;
  const expected = mac(key, encoded);
  if (expected.length !== signature.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return null;
  let ticket: FontTicket;
  try { ticket = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')); } catch { return null; }
  if (typeof ticket?.o !== 'string' || typeof ticket.s !== 'string' || typeof ticket.e !== 'number' || ticket.e * 1000 < now) return null;
  if (ticket.g !== undefined && (typeof ticket.g !== 'string' || !GOOGLE_CSS.test(ticket.g))) return null;
  if (ticket.f !== undefined && (!Array.isArray(ticket.f) || !ticket.f.every(id => typeof id === 'string'))) return null;
  return ticket;
}

// ── What a preview links ──────────────────────────────────────────────────

export interface PreviewFonts {
  plan: FontPlan;
  /** Stylesheets to link, in order: the signed self-hosted one (unless inlined), then Google's CDN. */
  stylesheets: string[];
  /** The self-hosted @font-face rules to inline instead of the signed stylesheet, or null. */
  facesCss: string | null;
  /** Font files to preload (fontPreloads), with the inlined rules. */
  preloads: string[];
  /** Whether a stylesheet is Google's CDN (for its preconnect). */
  googleCdn: boolean;
  /** Font service stylesheets, from their CDN. */
  services: string[];
}

/**
 * The fonts a preview of these blocks loads. `pageCss` is the shown page's own
 * custom CSS; the site's is read from `settings`, as a publication reads both.
 * A Fonts library that cannot be read leaves the uploaded fonts out of the preview.
 */
export async function previewFonts(orgId: string, siteId: string, settings: SiteSettings, blocks: Iterable<Block>, blockTypes: ReadonlyMap<string, Pick<BlockType, 'schema'>>, pageCss?: string | null): Promise<PreviewFonts> {
  let library: SiteFontFile[] = [];
  try { library = await listSiteFonts(orgId, siteId); }
  catch (error) { console.warn(JSON.stringify({ event: 'preview_fonts_library_unavailable', site_id: siteId, error: error instanceof Error ? error.message : String(error) })); }
  const renderVersion = resolveRenderVersion(settings.render_version);
  const usage = collectFontUsage({ styles: settings.styles, blocks, blockTypes, css: [settings.custom_css, pageCss], renderVersion });
  const plan = siteFontPlan(settings.fonts, usage, { renderVersion, library });
  const delivery = fontDelivery(settings.fonts);
  const fileIds = plannedLibraryFiles(plan, library).map(entry => entry.file.id);
  const selfHostedGoogle = delivery === 'self_hosted' ? plan.google_css_url : null;
  const token = selfHostedGoogle || fileIds.length ? signPreviewFontToken({ orgId, siteId, googleCssUrl: selfHostedGoogle, fileIds }) : null;
  const base = portalBase();
  const stylesheets: string[] = [];
  let facesCss: string | null = null, preloads: string[] = [];
  if (token) {
    // Inline only what is already cached: a cold instance links the stylesheet, whose request caches Google's answer.
    const google = selfHostedGoogle ? await cachedGoogleCss(selfHostedGoogle) : '';
    const own = `${base}/api/preview-fonts/`;
    const uploads = plannedLibraryFiles(plan, library).map(({ family, file }) => libraryFontFaceCss(family.family, file, `${own}${token}/${file.file.sha256.slice(0, 32)}.woff2`));
    const rules = google === undefined ? null : rewriteGoogleCssForPreview(google, `${own}google/`);
    if (rules !== null) {
      const allowed = (url: string) => {
        const path = url.startsWith(own) ? url.slice(own.length) : '';
        return /^google\/[A-Za-z0-9_-]+$/.test(path) || (path.startsWith(`${token}/`) && /^[a-f0-9]{32}\.woff2$/.test(path.slice(token.length + 1)));
      };
      facesCss = inlineFontFacesCss([rules, ...uploads].filter(Boolean).join('\n'), allowed);
    }
    if (facesCss) preloads = fontPreloads(plan, cssFontFaces(facesCss), { usage, styles: settings.styles });
    else stylesheets.push(`${base}/api/preview-fonts/${token}/fonts.css`);
  }
  // Only when the site chose Google's CDN. Without a signing secret (a bare local portal) the preview uses fallback fonts.
  const googleCdn = delivery === 'google' ? plan.google_css_url : null;
  if (googleCdn) stylesheets.push(googleCdn);
  return { plan, stylesheets, facesCss, preloads, googleCdn: !!googleCdn, services: plan.service_stylesheets };
}

/**
 * The path of Typeroll's stylesheet for one Google family in the font picker
 * and the settings previews: the weights nearest 400 and 700 of a catalog
 * family, the default weight of another name. Null without a signing secret.
 */
export function previewFamilyStylesheet(orgId: string, siteId: string, family: string): string | null {
  const known = catalogFont(family);
  const weights = known ? [...new Set([matchFontWeight(400, known.weights)!, matchFontWeight(700, known.weights)!])] : [];
  const name = encodeURIComponent(known?.family ?? family.trim()).replace(/%20/g, '+');
  const token = signPreviewFontToken({ orgId, siteId, googleCssUrl: `https://fonts.googleapis.com/css2?family=${name}${weights.length ? `:wght@${weights.join(';')}` : ''}&display=swap` });
  return token && `/api/preview-fonts/${token}/fonts.css`;
}

// ── Google files by name ──────────────────────────────────────────────────

const GSTATIC = 'https://fonts.gstatic.com/';
// A versioned family file (s/inter/v20/….woff2; sliced CJK files have dots in
// the name) or a kit URL (l/font?kit=…&skey=…&v=v20). Nothing else is served.
const GSTATIC_PATH = /^(?:s\/[a-z0-9]+\/v\d+\/[A-Za-z0-9_.-]+\.(?:woff2|woff|ttf|otf)|l\/font\?[A-Za-z0-9_=&.%-]+)$/;
const MAX_GOOGLE_NAME = 512;
const validGstaticPath = (path: string) => GSTATIC_PATH.test(path) && !path.includes('..') && path.length <= 380;

/** The self-describing name of a fonts.gstatic.com file: its path and query, base64url. Null for anything else. */
export function googleFontFileName(url: string): string | null {
  if (!url.startsWith(GSTATIC)) return null;
  const path = url.slice(GSTATIC.length);
  return validGstaticPath(path) ? Buffer.from(path, 'utf8').toString('base64url') : null;
}

/** The fonts.gstatic.com URL a name stands for, or null when it is not one `googleFontFileName` makes. */
export function googleFontFileUrl(name: string): string | null {
  if (typeof name !== 'string' || !name || name.length > MAX_GOOGLE_NAME || !/^[A-Za-z0-9_-]+$/.test(name)) return null;
  const path = Buffer.from(name, 'base64url').toString('utf8');
  // Only the canonical encoding, so one file has one name (and one cache entry).
  if (!validGstaticPath(path) || Buffer.from(path, 'utf8').toString('base64url') !== name) return null;
  return `${GSTATIC}${path}`;
}

/**
 * Google's @font-face rules pointing at the portal's token-free names under
 * `prefix`, or null when a file cannot be named (its rule would be lost).
 */
function rewriteGoogleCssForPreview(css: string, prefix: string): string | null {
  const local = new Map<string, string>();
  for (const url of googleFontFileUrls(css)) {
    const name = googleFontFileName(url);
    if (!name) return null;
    local.set(url, `${prefix}${name}`);
  }
  return rewriteGoogleFontCss(css, local);
}

// ── Caches ────────────────────────────────────────────────────────────────

/** A small LRU of Google responses by URL, bounded by entries and bytes. */
class ByteCache<T extends string | Uint8Array> {
  private entries = new Map<string, { value: T; at: number }>();
  private bytes = 0;
  constructor(private maxEntries: number, private maxBytes: number, private ttlMs: number) {}
  private size = (value: T) => typeof value === 'string' ? value.length : value.byteLength;
  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    if (Date.now() - entry.at > this.ttlMs) { this.bytes -= this.size(entry.value); return undefined; }
    this.entries.set(key, entry);
    return entry.value;
  }
  set(key: string, value: T) {
    const old = this.entries.get(key);
    if (old) { this.bytes -= this.size(old.value); this.entries.delete(key); }
    this.entries.set(key, { value, at: Date.now() });
    this.bytes += this.size(value);
    for (const [oldest, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries && this.bytes <= this.maxBytes) break;
      this.entries.delete(oldest);
      this.bytes -= this.size(entry.value);
    }
  }
  clear() { this.entries.clear(); this.bytes = 0; }
}
const GOOGLE_CSS_TTL_SECONDS = 24 * 60 * 60;
const googleCss = new ByteCache<string>(128, 4 * 1024 * 1024, GOOGLE_CSS_TTL_SECONDS * 1000);
const googleFiles = new ByteCache<Uint8Array>(512, 48 * 1024 * 1024, 7 * 24 * 60 * 60 * 1000);
/** Test hook. */
export const clearPreviewFontCache = () => { googleCss.clear(); googleFiles.clear(); };

/** The Workers edge cache, shared by the portal's instances in a location; absent elsewhere (Node, tests). */
type EdgeCache = { match(key: string): Promise<Response | undefined>; put(key: string, response: Response): Promise<void> };
const edgeCache = (): EdgeCache | null => (globalThis as { caches?: { default?: EdgeCache } }).caches?.default ?? null;
const portalBase = () => (process.env.PORTAL_PUBLIC_URL ?? '').replace(/\/$/, '');
/** The edge cache key of a Google stylesheet: a portal URL nothing routes to. */
const googleCssKey = (url: string) => { const base = portalBase(); return /^https:\/\//.test(base) ? `${base}/api/preview-fonts/_cache/css/${fileKey(url)}` : null; };
async function edgeGet(key: string | null): Promise<Response | undefined> {
  const cache = edgeCache();
  if (!cache || !key) return undefined;
  try { return await cache.match(key); } catch (error) { logSkipped('preview-fonts/edgeGet/match', error); return undefined; }
}
async function edgePut(key: string | null, response: Response): Promise<void> {
  const cache = edgeCache();
  if (!cache || !key) return;
  try { await cache.put(key, response); } catch (error) { logSkipped('preview-fonts/edgePut/put', error); /* the edge cache is an optimisation */ }
}

/** Google's stylesheet when this instance or the edge cache has it, without asking Google. */
async function cachedGoogleCss(url: string): Promise<string | undefined> {
  const css = googleCss.get(url);
  if (css !== undefined) return css;
  const cached = await edgeGet(googleCssKey(url));
  if (!cached) return undefined;
  const text = await cached.text();
  googleCss.set(url, text);
  return text;
}

/** Google's stylesheet, from a cache or Google, kept in both caches. */
async function googleStylesheet(url: string, fetchImpl: typeof fetch): Promise<string> {
  const cached = await cachedGoogleCss(url);
  if (cached !== undefined) return cached;
  const css = await fetchGoogleFontsCss(url, fetchImpl);
  googleCss.set(url, css);
  await edgePut(googleCssKey(url), new Response(css, { headers: { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': `public, max-age=${GOOGLE_CSS_TTL_SECONDS}` } }));
  return css;
}

// ── The routes ────────────────────────────────────────────────────────────

const defaultFetch = () => createSafeFetch({ label: 'Asset URL', maxRedirects: 0, timeoutMs: 15_000, maxBytes: 2 * 1024 * 1024 });
const headers = (contentType: string, cacheControl: string) => ({
  'Content-Type': contentType,
  // Sandboxed previews have an opaque origin; fonts load with CORS.
  'Access-Control-Allow-Origin': '*',
  'Cross-Origin-Resource-Policy': 'cross-origin',
  'Cache-Control': cacheControl,
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
});
/** Google's files are versioned and never change; uploaded files are named by their content hash but private to the site. */
const GOOGLE_FILE_CACHE = 'public, max-age=31536000, immutable';
const LIBRARY_FILE_CACHE = 'private, max-age=86400, immutable';
const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
const FONT_TYPES: Record<string, string> = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };
const fileKey = (url: string) => crypto.createHash('sha256').update(url).digest('hex').slice(0, 32);
/** From the file's signature, since an l/font?kit=… URL has no extension. */
const fontType = (bytes: Uint8Array) => {
  const tag = String.fromCharCode(...bytes.slice(0, 4));
  return tag === 'wOF2' ? 'font/woff2' : tag === 'wOFF' ? 'font/woff' : tag === 'OTTO' ? 'font/otf' : 'font/ttf';
};
/** WOFF2, WOFF, OpenType or TrueType, by signature. */
const isFontFile = (bytes: Uint8Array) => {
  const tag = String.fromCharCode(...bytes.slice(0, 4));
  return ['wOF2', 'wOFF', 'OTTO', 'true', '\0\x01\0\0'].includes(tag);
};
/** A Google font file, or null when the answer is not a font. */
async function googleFile(url: string, fetchImpl: typeof fetch): Promise<Uint8Array | null> {
  let bytes = googleFiles.get(url);
  if (!bytes) {
    bytes = await fetchPublicAsset(url, MAX_FONT_BYTES, fetchImpl, { 'User-Agent': BROWSER_USER_AGENT });
    if (!isFontFile(bytes)) return null;
    googleFiles.set(url, bytes);
  }
  return bytes;
}

/**
 * Serve /api/preview-fonts/google/<name>: any fonts.gstatic.com font file,
 * named by its own path (googleFontFileName), so every portal instance can
 * answer whichever stylesheet named it. `cacheKey` (the request URL) keeps
 * the answer in the Workers edge cache.
 */
export async function servePreviewGoogleFont(name: string, options: { fetchImpl?: typeof fetch; cacheKey?: string } = {}): Promise<Response> {
  const url = googleFontFileUrl(name);
  if (!url) return notFound();
  const key = options.cacheKey && /^https:\/\//.test(options.cacheKey) ? options.cacheKey : null;
  const cached = await edgeGet(key);
  if (cached) return cached;
  try {
    const bytes = await googleFile(url, options.fetchImpl ?? defaultFetch());
    if (!bytes) return notFound();
    const response = new Response(new Uint8Array(bytes), { status: 200, headers: headers(fontType(bytes), GOOGLE_FILE_CACHE) });
    await edgePut(key, response.clone());
    return response;
  } catch (error) {
    console.warn(JSON.stringify({ event: 'preview_fonts_unavailable', file: url, error: error instanceof Error ? error.message : String(error) }));
    return new Response('Fonts unavailable', { status: 502, headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
  }
}

/** Serve one path below /api/preview-fonts/<token>/. */
export async function servePreviewFont(token: string, file: string, fetchImpl: typeof fetch = defaultFetch()): Promise<Response> {
  const ticket = verifyPreviewFontToken(token);
  if (!ticket) return notFound();
  const allowed = new Set(ticket.f ?? []);
  const library = async () => allowed.size ? (await listSiteFonts(ticket.o, ticket.s)).filter(font => allowed.has(font.id)) : [];
  try {
    if (file === 'fonts.css') {
      const parts: string[] = [];
      if (ticket.g) {
        const css = await googleStylesheet(ticket.g, fetchImpl);
        // Token-free names any instance resolves (../google/<name>); a URL that has none keeps the hash of the full URL.
        const local = new Map(googleFontFileUrls(css).map(url => {
          const name = googleFontFileName(url);
          return [url, name ? `../google/${name}` : `g/h/${fileKey(url)}`];
        }));
        parts.push(rewriteGoogleFontCss(css, local));
      }
      // Family names match case-insensitively, as the planner matched the role's family to the files.
      for (const font of await library()) parts.push(libraryFontFaceCss(font.family, font, `${font.file.sha256.slice(0, 32)}.woff2`));
      return new Response(parts.filter(Boolean).join('\n') + '\n', { status: 200, headers: headers('text/css; charset=utf-8', `private, max-age=${TOKEN_TTL_SECONDS}`) });
    }
    const uploaded = LIBRARY_FILE.exec(file);
    if (uploaded) {
      const font = (await library()).find(candidate => candidate.file.sha256.startsWith(uploaded[1]));
      if (!font) return notFound();
      return new Response(new Uint8Array(await readSiteFontBytes(ticket.o, ticket.s, font, 'file')), { status: 200, headers: headers('font/woff2', LIBRARY_FILE_CACHE) });
    }
    const hashed = /^g\/h\/([a-f0-9]{32})$/.exec(file);
    if (ticket.g && hashed) {
      // Only files the signed stylesheet names. Portal instances cache the
      // stylesheet separately and Google's answer can change between fetches,
      // so a name this instance does not know refetches the stylesheet once.
      const find = (css: string) => googleFontFileUrls(css).find(url => fileKey(url) === hashed[1]);
      let url = find(await googleStylesheet(ticket.g, fetchImpl));
      if (!url) { const css = await fetchGoogleFontsCss(ticket.g, fetchImpl); googleCss.set(ticket.g, css); url = find(css); }
      if (!url) return notFound();
      const bytes = await googleFile(url, fetchImpl);
      if (!bytes) return notFound();
      return new Response(new Uint8Array(bytes), { status: 200, headers: headers(fontType(bytes), `private, max-age=${24 * 60 * 60}`) });
    }
    if (ticket.g && file.startsWith('g/')) {
      const path = file.slice(2);
      const match = GOOGLE_FILE_PATH.exec(path);
      if (!match) return notFound();
      const url = `https://fonts.gstatic.com/${path}`;
      // Files of a family the signed stylesheet names. Not the exact URL: portal
      // instances cache the stylesheet separately, and Google moves a family to a
      // new file version (s/<family>/v21/...) between fetches, so the browser may
      // ask one instance for a file another instance's stylesheet named.
      const css = await googleStylesheet(ticket.g, fetchImpl);
      const family = (candidate: string) => /^https:\/\/fonts\.gstatic\.com\/s\/([a-z0-9]+)\//.exec(candidate)?.[1];
      const families = new Set(googleFontFileUrls(css).map(family).filter(Boolean));
      if (!families.has(family(url))) return notFound();
      const bytes = await googleFile(url, fetchImpl);
      if (!bytes) return notFound();
      return new Response(new Uint8Array(bytes), { status: 200, headers: headers(FONT_TYPES[match[1]], `private, max-age=${24 * 60 * 60}`) });
    }
    return notFound();
  } catch (error) {
    console.warn(JSON.stringify({ event: 'preview_fonts_unavailable', site_id: ticket.s, error: error instanceof Error ? error.message : String(error) }));
    return new Response('Fonts unavailable', { status: 502, headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
  }
}
