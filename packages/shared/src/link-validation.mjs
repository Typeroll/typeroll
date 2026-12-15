// One set of link rules for every check that looks at authored links: the
// internal link check, the page importer, the pre-build publication gate and
// the post-build publication validator. Plain JavaScript without imports, so
// the frozen publication build can load it next to the renderer.
//
// A rule's severity is fixed here. `error` is exactly what post-build
// publication validation refuses (`internal_target_missing`), so a pre-build
// pass implies the post-build link validation passes for the links it sees;
// everything else is a `warning` and never blocks a publication.

/** Severity per issue code. */
export const LINK_ISSUE_SEVERITY = Object.freeze({
  // Blocking: the build's validator refuses these as internal_target_missing.
  link_invalid: 'error',
  link_target_missing: 'error',
  link_redirect_loop: 'error',
  // Malformed but tolerated by the build: reported, never blocking.
  link_empty: 'warning',
  link_whitespace: 'warning',
  link_scheme_doubled: 'warning',
  link_scheme_slashes: 'warning',
  link_scheme_unknown: 'warning',
  link_host_invalid: 'warning',
  link_relative: 'warning',
  // Target findings the build reports as warnings, or does not check.
  link_redirected: 'warning',
  link_target_planned: 'warning',
  link_target_owned_elsewhere: 'warning',
  link_target_unverified: 'warning',
  link_fragment_missing: 'warning',
});

/** The code the post-build validator reports for each target rule (its report format is unchanged). */
export const POST_BUILD_LINK_CODE = Object.freeze({
  link_invalid: 'internal_target_missing',
  link_redirect_loop: 'internal_target_missing',
  link_target_missing: 'internal_target_missing',
  link_redirected: 'internal_redirect',
  link_target_planned: 'internal_target_planned',
  link_target_owned_elsewhere: 'external_route_owned_elsewhere',
});

/** Schemes a published page keeps in an href; the renderer drops every other one. */
export const RENDERED_LINK_SCHEMES = Object.freeze(['http', 'https', 'mailto', 'tel']);

/**
 * The severity of a finding. A value that may not render as a link (a `url`
 * field, a custom Page field, an href of another element than `<a>`) is never
 * an error: the build checks only rendered `<a href>`s.
 */
export function linkIssueSeverity(code, options = {}) {
  const severity = LINK_ISSUE_SEVERITY[code] ?? 'warning';
  return severity === 'error' && options.mayNotRender ? 'warning' : severity;
}

/** Whether an href carries a template binding, filled in only when the page renders. */
export const linkHasBinding = href => /\{[{#/]?/u.test(String(href));

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const quoted = href => JSON.stringify(href.length > 200 ? `${href.slice(0, 200)}…` : href);

/** The scheme of an href as the renderer reads it (ASCII whitespace and controls ignored), lowercased, or null. */
export function linkScheme(href) {
  const match = SCHEME.exec(String(href).trim().replace(/[\u0000- ]/g, ''));
  return match ? match[1].toLowerCase() : null;
}

/**
 * The malformed-URL finding of one href, or null. One finding per href, the
 * most important first: an href the build cannot parse is an error, the rest
 * are warnings. `{{…}}` bindings, `#…` fragments and `?…` queries are not
 * checked here.
 *
 * @param {string} href the attribute or field value as authored
 * @param {{ attribute?: boolean }} [options] attribute: the value is an HTML
 *   href attribute, where an empty value is a finding (an empty link field
 *   just means "no link").
 */
export function linkSyntaxIssue(href, options = {}) {
  const raw = String(href ?? '');
  const value = raw.trim();
  if (!value) return options.attribute ? { code: 'link_empty', message: 'Empty link: href="" points nowhere. Remove the link or give it a destination.' } : null;
  if (linkHasBinding(value) || value.startsWith('#') || value.startsWith('?')) return null;
  const scheme = linkScheme(value);
  const space = /\s/u.test(value);
  if (scheme && !RENDERED_LINK_SCHEMES.includes(scheme)) {
    const typo = /^h?t{1,2}p{1,2}s?$/i.test(scheme);
    return { code: 'link_scheme_unknown', message: `Link with an unknown scheme ${scheme}: ${quoted(value)}. The published page drops it (only http, https, mailto and tel are kept)${typo ? '. Did you mean https:?' : '.'}` };
  }
  if (!scheme || scheme === 'http' || scheme === 'https') {
    let parsed = null;
    try { parsed = new URL(value, 'https://link-check.invalid/page/'); } catch { /* unparseable */ }
    if (!parsed) {
      return { code: 'link_invalid', message: `Malformed link: ${quoted(value)} is not a valid URL${space ? ' (it contains a space)' : ''}. The build refuses it.` };
    }
  }
  if (scheme === 'http' || scheme === 'https') {
    const rest = value.slice(scheme.length + 1);
    if (/^\/*(?:https?|mailto|tel|ftp)(?::|\/\/)/i.test(rest)) {
      return { code: 'link_scheme_doubled', message: `Link with a doubled scheme: ${quoted(value)}. Keep one scheme, for example https://example.com/.` };
    }
    if (!/^\/\/[^/]/.test(rest)) {
      return { code: 'link_scheme_slashes', message: `Link with ${rest.startsWith('/') ? 'the wrong number of' : 'no'} slashes after ${scheme}: ${quoted(value)}. Write ${scheme}://host/path.` };
    }
  }
  if (space) return { code: 'link_whitespace', message: `Link with a space in it: ${quoted(value)}. Remove the space or encode it as %20.` };
  if (scheme === 'http' || scheme === 'https') {
    let host = '';
    try { host = new URL(value).hostname; } catch { /* handled above */ }
    if (host && !host.includes('.') && !host.startsWith('[')) {
      return { code: 'link_host_invalid', message: `Link to a host without a domain: ${quoted(value)}. A public address needs a full domain name such as example.com.` };
    }
  }
  if (!scheme && !value.startsWith('/')) {
    const domain = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/:?#]|$)/i.test(value);
    return { code: 'link_relative', message: `Relative link without a leading slash: ${quoted(value)}. It resolves against each page's own address${domain ? '; for an external site write https:// in front' : '; start an in-site link with /'}.` };
  }
  return null;
}

/**
 * The verdict on a resolved link target. `result` has the shape both checks
 * produce: the post-build validator from the artifact's files and
 * `_redirects`, the pre-build check from the routes the publication will serve.
 *
 * @param {{ invalid?: boolean; loop?: boolean; external?: boolean; file?: unknown; redirected?: boolean }} result
 * @param {{ demo?: boolean; owner?: string | null }} [options] demo: the site is a demo, whose links to pages
 *   not built yet are planned; owner: the independent deployment that owns the target path, if any.
 * @returns {{ code: string } | null}
 */
export function linkTargetIssue(result, options = {}) {
  if (result.invalid) return { code: 'link_invalid' };
  if (result.loop) return { code: 'link_redirect_loop' };
  if (!result.external && !result.file) {
    if (!result.redirected && options.owner) return { code: 'link_target_owned_elsewhere' };
    if (options.demo) return { code: 'link_target_planned' };
    return { code: 'link_target_missing' };
  }
  if (result.redirected) return { code: 'link_redirected' };
  return null;
}

/**
 * The finding for a `#fragment` that names no id on the Page it lands on, or
 * null when it resolves. A `/#x` or `/other#x` link whose fragment exists on
 * the linking Page itself is a same-page anchor written as a link to another
 * Page: the message says to write `#x`.
 */
export function linkFragmentIssue({ href, fragment, resolves, targetPath, sourcePath = null, sourceHasFragment = false }) {
  if (resolves) return null;
  const samePage = sourcePath !== null && targetPath !== sourcePath && sourceHasFragment;
  return {
    code: 'link_fragment_missing',
    message: samePage
      ? `Link ${quoted(href)} opens ${targetPath} instead of the heading on this page: ${targetPath} has no id "${fragment}", this page has. Write #${fragment}.`
      : `Link ${quoted(href)} points at #${fragment}, but ${targetPath} has no element with that id.`,
  };
}

const LINK_KEY = /^(?:href|link)$|_(?:href|link)$/iu;
const URL_KEY = /^url$|_url$/iu;
const SKIPPED_KEYS = new Set(['part_styles', 'style_overrides', 'style_id', 'responsive_breakpoints', 'css', 'inline_style']);
const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
/** HTML character references in an attribute value, decoded the way the build's parser reads them. */
export function decodeHtmlAttribute(value) {
  return String(value).replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/giu, (entity, dec, hex, name) => {
    if (dec || hex) { const code = Number.parseInt(dec ?? hex, dec ? 10 : 16); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity; }
    return ENTITIES[name.toLowerCase()] ?? entity;
  });
}

/**
 * Every link in authored content: href attributes in HTML strings and the
 * values of link fields (`href`, `link`, `*_href`, `*_link`, `url`, `*_url`).
 * Each occurrence names the innermost block holding it (`{ id, type }`, a
 * value with a string `type` and a `data` object) and its field. `mayNotRender`
 * marks values that need not render as a `<a href>`: `url` fields, a link
 * object's `url` beside a `page_id`, and hrefs of other elements than `<a>`.
 *
 * @param {unknown} value
 * @param {{ field?: string; mayNotRender?: boolean }} [options] field: the name of the value itself
 *   (for example `html_content`); mayNotRender: every link found here may not render.
 * @returns {Array<{ href: string; attribute: boolean; block: { id: string | null; type: string } | null; field: string; mayNotRender: boolean }>}
 */
export function collectLinks(value, options = {}) {
  const out = [];
  const seen = new Set();
  const visit = (entry, block, field, key, inherited) => {
    if (key && SKIPPED_KEYS.has(key)) return;
    if (typeof entry === 'string') {
      if (entry.includes('href')) {
        for (const tag of entry.matchAll(/<([a-z][a-z0-9-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/giu)) {
          for (const attr of tag[2].matchAll(/(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/giu)) {
            out.push({ href: decodeHtmlAttribute(attr[1] ?? attr[2] ?? attr[3] ?? ''), attribute: true, block, field, mayNotRender: inherited || tag[1].toLowerCase() !== 'a' });
          }
        }
      }
      if (key && (LINK_KEY.test(key) || URL_KEY.test(key)) && entry.trim()) {
        out.push({ href: entry, attribute: false, block, field, mayNotRender: inherited || !LINK_KEY.test(key) });
      }
      return;
    }
    if (!entry || typeof entry !== 'object' || seen.has(entry)) return;
    seen.add(entry);
    if (Array.isArray(entry)) { for (const item of entry) visit(item, block, field, key, inherited); return; }
    const node = /** @type {Record<string, unknown>} */ (entry);
    const own = typeof node.type === 'string' && node.type && node.data && typeof node.data === 'object' && !Array.isArray(node.data)
      ? { id: typeof node.id === 'string' && node.id ? node.id : null, type: node.type } : null;
    // A link object ({ page_id, url }) renders its page's address while that page is published; the url is a fallback.
    const pageLink = typeof node.page_id === 'string' && node.page_id.trim() !== '';
    const linkObject = Boolean(key && LINK_KEY.test(key));
    for (const [childKey, child] of Object.entries(node)) {
      const childField = own ? (childKey === 'data' ? '' : childKey) : !field ? childKey : block ? field : `${field}.${childKey}`;
      const childKeyForRules = linkObject && childKey === 'url' ? 'href' : childKey;
      visit(child, own ?? block, childField, childKeyForRules, inherited || (pageLink && childKey === 'url'));
    }
  };
  visit(value, null, options.field ?? '', options.field ?? '', options.mayNotRender === true);
  return out;
}

/** A path compared the way the build's file index does: decoded, without trailing slash. */
export function normalizeLinkPath(path) {
  let decoded = String(path);
  try { decoded = decodeURI(decoded); } catch { /* keep the raw path */ }
  return decoded.replace(/\/+$/u, '') || '/';
}
