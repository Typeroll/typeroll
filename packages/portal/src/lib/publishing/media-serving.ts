import { createSafeFetch } from '../net/safe-fetch';

/**
 * Once a publication is done, read its home page and check that a sample of
 * the images it references (og:image, <img src>, the first candidate of each
 * srcset) answer 200, on every host they use. A publication whose images sit
 * on a host that does not serve them (an unattached media host, a removed R2
 * custom domain, a broken path rule) shows on its job at once. It runs once per
 * publication, is read-only and never changes anything.
 */

export interface MediaServingFailure { url: string; http_status: number | null; error?: string }
export interface MediaServingResult {
  status: 'serving' | 'failing' | 'waiting_for_dns' | 'inconclusive';
  checked: number;
  failing: MediaServingFailure[];
  /** The sharing image, when its address is on a host whose DNS does not point at the site yet. Expected, not a fault. */
  waiting?: MediaServingFailure[];
  error?: string;
}

export const MEDIA_SAMPLE_SIZE = 12;
const pageFetch = createSafeFetch({ label: 'Media serving check', maxRedirects: 2, timeoutMs: 10_000, maxBytes: 2 * 1024 * 1024 });
const mediaFetch = createSafeFetch({ label: 'Media serving check', maxRedirects: 3, timeoutMs: 10_000, maxBytes: 64 * 1024 });
const decode = (value: string) => value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

const shareImage = (html: string) => /<meta\s+property="og:image"\s+content="([^"]+)"/i.exec(html)?.[1];

/** Image URLs a page references, in document order, without duplicates. */
export function referencedImageUrls(html: string, pageUrl: string): string[] {
  const found: string[] = [];
  const add = (raw: string | undefined) => {
    if (!raw) return;
    try {
      const url = new URL(decode(raw.trim()), pageUrl);
      if (url.protocol === 'https:' && !found.includes(url.href)) found.push(url.href);
    } catch { /* not a URL */ }
  };
  add(shareImage(html));
  for (const match of html.matchAll(/<(img|source)\b[^>]*>/gi)) {
    const tag = match[0];
    add(/\ssrc="([^"]+)"/i.exec(tag)?.[1]);
    add(/\ssrcset="([^"]+)"/i.exec(tag)?.[1]?.split(',')[0]?.trim().split(/\s+/)[0]);
  }
  return found.filter(url => !url.startsWith('data:'));
}

/**
 * `awaitingHosts` are the future hosts of a domain change whose DNS has not switched. The page carries them already,
 * so its sharing image cannot answer yet. Only that image waits: one that visitors see on the page is a fault.
 */
export async function checkLiveMedia(websiteHost: string, opts: { fetchPage?: typeof fetch; fetchMedia?: typeof fetch; sample?: number; awaitingHosts?: readonly string[] } = {}): Promise<MediaServingResult> {
  const pageUrl = `https://${websiteHost}/`;
  let html: string;
  try {
    const response = await (opts.fetchPage ?? pageFetch)(pageUrl, { headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'Typeroll-Serving-Check/1.0' } });
    if (!response.ok) return { status: 'inconclusive', checked: 0, failing: [], error: `The home page answered HTTP ${response.status}.` };
    html = await response.text();
  } catch (error) {
    return { status: 'inconclusive', checked: 0, failing: [], error: error instanceof Error ? error.message : 'The home page could not be read.' };
  }
  const urls = referencedImageUrls(html, pageUrl).slice(0, opts.sample ?? MEDIA_SAMPLE_SIZE);
  const results = await Promise.all(urls.map(async (url): Promise<MediaServingFailure | 'ok' | 'unknown'> => {
    try {
      const response = await (opts.fetchMedia ?? mediaFetch)(url, { method: 'HEAD', headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'Typeroll-Serving-Check/1.0' } });
      void response.body?.cancel().catch(() => {});
      if (response.ok) return 'ok';
      // Server errors and rate limits say nothing about the file itself.
      if (response.status === 429 || response.status >= 500) return 'unknown';
      return { url, http_status: response.status };
    } catch (error) {
      // A host that does not resolve or refuses TLS does not serve the file.
      const message = error instanceof Error ? error.message : 'The request failed.';
      return /timed? ?out|abort/i.test(message) ? 'unknown' : { url, http_status: null, error: message };
    }
  }));
  const unserved = results.filter((result): result is MediaServingFailure => typeof result === 'object');
  const share = shareImage(html), onPage = share ? referencedImageUrls(html.replace(/<meta\b[^>]*>/gi, ''), pageUrl) : [];
  const waits = ({ url }: MediaServingFailure) => url === referencedImageUrls(html, pageUrl)[0] && !!share && !onPage.includes(url) && !!opts.awaitingHosts?.includes(new URL(url).hostname);
  const waiting = unserved.filter(waits), failing = unserved.filter(result => !waiting.includes(result));
  const conclusive = results.filter(result => result !== 'unknown').length;
  return { status: failing.length ? 'failing' : waiting.length ? 'waiting_for_dns' : conclusive ? 'serving' : 'inconclusive', checked: urls.length, failing, ...(waiting.length ? { waiting } : {}) };
}
