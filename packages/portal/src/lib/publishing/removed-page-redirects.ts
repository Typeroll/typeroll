// Cloudflare Pages may keep serving a removed file at the public address for
// up to a week, per data center, and a later deployment does not clear it. It
// evaluates `_redirects` before it looks for any file, so a rule for the old
// address takes effect as soon as the publication is live. Each page address
// the previous publication served and this one does not gets a temporary rule
// to the nearest page above it, kept for as long as an old copy can live.

import { createHash } from 'node:crypto';
import { contentPagePath, DEFAULT_CONTENT_TYPE, isQueryRedirect, isRedirectPattern, markdownPathFor, matchRedirect, pagesRedirectCapacity, type ContentType, type Page, type Redirect, type TrailingSlashPolicy } from '@typeroll/shared';

/** Cloudflare documents up to a week; a day more covers the time a publication takes. */
export const REMOVED_PAGE_FORWARD_DAYS = 8;
/** A site that drops a whole section at once forwards its newest removals only. */
export const REMOVED_PAGE_FORWARD_LIMIT = 250;
/** Rules left free for the host alias and what a build engine adds. */
const RESERVED_RULES = 20;

/** The frozen rule, and when its page was first missing from a publication. */
export interface RemovedPageRedirect extends Redirect { removed_at: string }
type Publication = { pages?: Page[]; contentTypes?: ContentType[]; redirects?: Redirect[]; settings?: { trailing_slash?: TrailingSlashPolicy } };

const bare = (path: string) => path.replace(/\/+$/, '') || '/';

/** The addresses of a frozen publication's pages, without their trailing slash. */
export function publishedPagePaths(publication: Pick<Publication, 'pages' | 'contentTypes'> | null | undefined): string[] {
  const types = new Map([[DEFAULT_CONTENT_TYPE.id, DEFAULT_CONTENT_TYPE], ...(publication?.contentTypes ?? []).map(type => [type.id, type] as const)]);
  return [...new Set((publication?.pages ?? []).flatMap(page => {
    const type = types.get(page.content_type ?? DEFAULT_CONTENT_TYPE.id);
    const path = type && contentPagePath(page, type);
    return path ? [bare(path)] : [];
  }))];
}

/** The nearest published page above a removed address, the home page at last. */
function nearestPage(path: string, live: ReadonlySet<string>): string | null {
  for (let parent = path; parent !== '/';) {
    parent = parent.slice(0, parent.lastIndexOf('/')) || '/';
    if (live.has(parent)) return parent === '/' ? '/' : `${parent}/`;
  }
  return null;
}

const ruleId = (path: string) => `removed-page-${createHash('sha256').update(path).digest('hex').slice(0, 32)}`;

/** The site's own rules: everything in `redirects` except the generated ones of an earlier publication. */
export function withoutRemovedPageRedirects<T extends { id?: string }>(redirects: T[] | undefined): T[] {
  return (redirects ?? []).filter(rule => !rule.id?.startsWith('removed-page-'));
}

/**
 * The rules for addresses that stopped being published, for `frozen` as it is
 * about to be published. Addresses the site forwards itself keep its own rule,
 * and a page that is published again at its old address ends its rule.
 */
export function removedPageRedirects(options: { previousPaths: string[]; previous?: RemovedPageRedirect[]; frozen: Publication; now: string }): { removed: RemovedPageRedirect[]; skipped: number } {
  const { frozen } = options;
  const live = new Set(publishedPagePaths(frozen));
  live.add('/');
  const oldest = Date.parse(options.now) - REMOVED_PAGE_FORWARD_DAYS * 86_400_000;
  const removed = new Map<string, string>();
  for (const rule of options.previous ?? []) if (Date.parse(rule.removed_at) > oldest) removed.set(bare(rule.from_path), rule.removed_at);
  for (const path of options.previousPaths) if (!removed.has(path)) removed.set(path, options.now);
  const authored = withoutRemovedPageRedirects(frozen.redirects).filter(rule => !isQueryRedirect(rule.from_path));
  const exact = new Set(authored.map(rule => bare(rule.from_path)));
  const patterns = authored.filter(rule => isRedirectPattern(rule.from_path));
  const candidates = [...removed].filter(([path]) => path !== '/' && !live.has(path) && !exact.has(path)
    && !patterns.some(rule => [path, `${path}/`].some(source => matchRedirect(rule.from_path, rule.to_path, source) !== null)))
    .sort(([a, aAt], [b, bAt]) => bAt.localeCompare(aAt) || a.localeCompare(b));
  // Each address takes three of the hosting service's rules: both spellings of its trailing slash, and its Markdown copy.
  const room = Math.floor((pagesRedirectCapacity(authored, frozen.settings).remaining_static - RESERVED_RULES) / 3);
  const kept = candidates.slice(0, Math.max(0, Math.min(REMOVED_PAGE_FORWARD_LIMIT, room)));
  return {
    removed: kept.flatMap(([path, removed_at]) => {
      const to_path = nearestPage(path, live);
      // Temporary, so a browser does not remember it when the page returns.
      return to_path ? [{ id: ruleId(path), from_path: `${path}/`, to_path, status_code: 302 as const, auto_generated: true, removed_at }] : [];
    }),
    skipped: candidates.length - kept.length,
  };
}

/** Puts the rules into the publication about to be frozen; returns the warning for addresses that got none. */
export function freezeRemovedPageRedirects(frozen: Publication & { removed_page_redirects?: RemovedPageRedirect[] }, options: { previousPaths: string[]; previous?: RemovedPageRedirect[]; now: string }): string[] {
  const { removed, skipped } = removedPageRedirects({ ...options, frozen });
  if (removed.length) frozen.removed_page_redirects = removed; else delete frozen.removed_page_redirects;
  // A page's Markdown copy for AI agents has an address of its own, and an old copy of its own.
  frozen.redirects = [...withoutRemovedPageRedirects(frozen.redirects), ...removed.flatMap(({ removed_at: _at, ...rule }) =>
    [rule, { ...rule, id: `${rule.id}-md`, from_path: markdownPathFor(rule.from_path) }])];
  return skipped ? [`${skipped} removed page ${skipped === 1 ? 'address is' : 'addresses are'} not forwarded, because ${removed.length} already are or the site has as many redirects as its hosting allows. An old copy of those pages can stay visible to visitors with the direct link for up to a week. Add a redirect for an address that must stop showing at once.`] : [];
}
