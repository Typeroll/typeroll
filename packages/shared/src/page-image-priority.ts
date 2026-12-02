import { Parser } from 'htmlparser2';

interface Range { start: number; end: number }
interface Picture { urls: string[] }
interface Frame { name: string; inert: boolean; main?: number; picture?: Picture }
interface Image { attrs: Record<string, string>; main?: number; urls: string[]; picture?: Picture }
export interface PageImagePriority {
  /** Only an explicit, unique outer main is safe to split for preview processing. */
  body: Range | null;
  document: boolean;
  headClose: number | null;
  preconnectOrigin: string | null;
}
// String limits are UTF-16 character counts, matching parser/slice indices.
const MAX_HTML_CHARACTERS = 8 * 1024 * 1024, MAX_HEAD_CHARACTERS = 1024 * 1024;
const MAX_TAGS = 100_000, MAX_DEPTH = 1024;
const INERT = new Set(['script', 'style', 'template', 'noscript', 'textarea', 'title', 'svg', 'math', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']);
const empty = (): PageImagePriority => ({ body: null, document: true, headClose: null, preconnectOrigin: null });
const candidates = (attrs: Record<string, string>) => [
  ...(attrs.src ? [attrs.src] : []),
  ...(attrs.srcset ? attrs.srcset.split(',').map(part => part.trim().split(/\s+/)[0] ?? '') : []),
];
function httpsOrigin(value: string, pageUrl: string): string | null {
  try {
    const url = new URL(value, pageUrl);
    return url.protocol === 'https:' && !url.username && !url.password ? url.origin : null;
  } catch { return null; }
}

/** Inspect actual HTML tokens, never apparent tags in script/style/comments or templates. */
export function pageImagePriority(html: string, pageUrl: string, existingHead = ''): PageImagePriority {
  if (html.length > MAX_HTML_CHARACTERS || existingHead.length > MAX_HEAD_CHARACTERS) return empty();
  const frames: Frame[] = [], mains: Array<Range & { closed: boolean }> = [], images: Image[] = [];
  const hints = new Set<string>(); let document = false, headClose: number | null = null, base = false, excessive = false, tags = 0, bodyDepth = 0;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (excessive) return;
      if (++tags > MAX_TAGS || frames.length >= MAX_DEPTH) { excessive = true; parser.pause(); return; }
      const parent = frames.at(-1), inert = Boolean(parent?.inert || INERT.has(name));
      const frame: Frame = { name, inert, main: parent?.main, picture: parent?.picture };
      if (!inert) {
        if (['html', 'head', 'body'].includes(name)) document = true;
        if (name === 'base') base = true;
        if (name === 'body') bodyDepth++;
        if (name === 'main') {
          // Fail immediately: scanning ancestors for every malformed main
          // made otherwise bounded input quadratic. Only active body frames count.
          if ((document && bodyDepth === 0) || mains.length > 0) { excessive = true; parser.pause(); return; }
          frame.main = mains.length; mains.push({ start: parser.endIndex + 1, end: -1, closed: false });
        }
        if (name === 'picture') frame.picture = { urls: [] };
        const picture = parent?.picture;
        if (name === 'source' && picture) picture.urls.push(...candidates(attrs));
        if (name === 'img') images.push({ attrs, main: frame.main, urls: candidates(attrs), picture });
        if (name === 'link' && attrs.rel?.toLowerCase().split(/\s+/).includes('preconnect')) {
          const origin = httpsOrigin(attrs.href ?? '', pageUrl); if (origin) hints.add(origin);
        }
      }
      frames.push(frame);
    },
    onclosetag(name, implied) {
      if (excessive) return;
      const frame = frames.pop();
      if (!frame || frame.name !== name) { excessive = true; parser.pause(); return; }
      if (!frame.inert && name === 'body') bodyDepth--;
      if (!frame.inert && name === 'main' && frame.main !== undefined) {
        const main = mains[frame.main]!; main.end = parser.startIndex; main.closed = !implied && main.end >= main.start;
      }
      if (!frame.inert && name === 'head' && !implied) headClose = parser.startIndex;
    },
  }, { decodeEntities: true });
  try { parser.end(html); } catch { return empty(); }
  if (excessive) return empty();
  const body = mains.length === 1 && mains[0]!.closed ? { start: mains[0]!.start, end: mains[0]!.end } : null;
  if (document && !body || mains.length > 0 && !body) return { body: null, document, headClose, preconnectOrigin: null };
  const first = images.find(image => (!body || image.main === 0) && image.attrs.fetchpriority?.toLowerCase() === 'high' && image.attrs.loading?.toLowerCase() !== 'lazy');
  let preconnectOrigin: string | null = null;
  if (first && !base && !Object.hasOwn(first.attrs, 'crossorigin')) {
    const origins = [...first.urls, ...first.picture?.urls ?? []].map(url => httpsOrigin(url, pageUrl));
    const origin = origins[0];
    if (origin && origins.every(value => value === origin) && origin !== httpsOrigin(pageUrl, pageUrl)) preconnectOrigin = origin;
  }
  // Author hints remain untouched. Only parse this small fragment when a new
  // hint would otherwise be emitted; never parse the whole page a second time.
  if (preconnectOrigin && existingHead) {
    let depth = 0, tags = 0, invalidHead = false;
    const headParser = new Parser({ onopentag(name, attrs) {
      if (++tags > MAX_TAGS || ++depth > MAX_DEPTH) { invalidHead = true; headParser.pause(); return; }
      if (name === 'base') base = true;
      if (name === 'link' && attrs.rel?.toLowerCase().split(/\s+/).includes('preconnect')) {
        const origin = httpsOrigin(attrs.href ?? '', pageUrl); if (origin) hints.add(origin);
      }
    }, onclosetag() { depth--; } }, { decodeEntities: true });
    try { headParser.end(existingHead); } catch { invalidHead = true; }
    if (invalidHead) preconnectOrigin = null;
  }
  if (base || preconnectOrigin && hints.has(preconnectOrigin)) preconnectOrigin = null;
  return { body, document, headClose, preconnectOrigin };
}

/** Signed previews inject this only after the composed body received its loading defaults. */
export function withPageImagePreconnect(html: string, pageUrl: string): string {
  const { preconnectOrigin, headClose } = pageImagePriority(html, pageUrl);
  if (!preconnectOrigin || headClose === null) return html;
  const href = preconnectOrigin.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  return html.slice(0, headClose) + `<link rel="preconnect" href="${href}" data-tr-image-preconnect>` + html.slice(headClose);
}
