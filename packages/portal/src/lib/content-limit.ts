// Editors limited to some content types ("may only change News").
//
// Such a person resolves to permission `read` plus the list of content types
// they may change, so every write route refuses them unless it is listed here.
// The site guards (requireSiteAccess, loadSiteContext and the API key guard)
// call contentWriteDecision for the request being served and raise the
// permission to `write` for that one request when it changes a page of an
// allowed type, uploads an image or makes a preview link. A new write route
// stays closed until somebody adds it to CONTENT_ROUTES.
//
// What a path cannot tell is decided where the body is read: createPage (the
// new page's type), batch-write (each page), making a block global and
// restoring a revision. Publishing has its own rule: lib/publishing/content-limit.ts.

import { paths, type Media } from '@typeroll/shared';
import { getStore } from './datastore';
import { routedPath } from './site-member-surface';
import { vstore } from './version-store';

type ContentTarget =
  | { kind: 'page'; pageId: string }
  | { kind: 'media'; mediaId: string }
  /** The route checks the content type itself, or the action changes no content. */
  | { kind: 'open' };

interface ContentRoute { methods: readonly string[]; path: RegExp; target: (match: RegExpExecArray) => ContentTarget }

const ID = '([^/]+)';
const page = (match: RegExpExecArray): ContentTarget => ({ kind: 'page', pageId: match[1]! });
const media = (match: RegExpExecArray): ContentTarget => ({ kind: 'media', mediaId: match[1]! });
const open = (): ContentTarget => ({ kind: 'open' });
const route = (methods: string, path: string, target: ContentRoute['target']): ContentRoute => ({ methods: methods.split(' '), path: new RegExp(`^${path}$`), target });

const SHARED_ROUTES: ContentRoute[] = [
  route('PUT POST DELETE', `/working-copy/page/${ID}`, page),
  route('POST', '/preview-link', open),
  route('POST', '/media/upload-url', open),
  route('POST', `/media/${ID}/finalize`, open),
  // The texts of a file they uploaded themselves.
  route('PUT PATCH', `/media/${ID}`, media),
];

/** The portal's session routes (/api/sites/{siteId}…). */
const SESSION_ROUTES: ContentRoute[] = [
  ...SHARED_ROUTES,
  route('POST', '/pages/create', open),
  // lib/app-content checks every content type the source fills.
  route('POST', `/content-sources/${ID}/(?:fetch|accept|show)`, open),
  route('PUT DELETE', `/pages/${ID}`, page),
  route('POST PATCH PUT DELETE', `/pages/${ID}/blocks`, page),
  route('POST', `/pages/${ID}/(?:address|blocks/reusable|duplicate|mode|revisions|visibility)`, page),
];

/** The public API (/api/v1/sites/{siteId}…), which MCP calls. */
const API_ROUTES: ContentRoute[] = [
  ...SHARED_ROUTES,
  route('POST', '/pages', open),
  route('POST', `/content-sources/${ID}/(?:fetch|accept|show)`, open),
  route('POST', '/pages/batch-write', open),
  route('PATCH PUT DELETE', `/pages/${ID}`, page),
  route('POST PATCH PUT DELETE', `/pages/${ID}/blocks`, page),
  route('POST', `/pages/${ID}/(?:mode|visibility|blocks/(?:responsive|duplicate|detach|insert-template)|revisions/[^/]+/restore)`, page),
  route('POST PATCH PUT DELETE', `/containers/page/${ID}/blocks`, page),
  route('POST', `/containers/page/${ID}/blocks/(?:responsive|duplicate)`, page),
  route('POST', '/media/(?:import|upload-links)', open),
];

/** The portal's pages whose whole purpose is editing one page. */
const EDITOR_PAGES: ContentRoute[] = [route('GET HEAD', `/pages/${ID}(?:/settings)?`, page)];

const SITE_PATH = /^\/(api\/v1|api|app)\/sites\/[^/]+(\/.*)?$/;

function contentTarget(pathname: string, method: string): ContentTarget | null {
  const path = routedPath(pathname);
  const site = path === null ? null : SITE_PATH.exec(path);
  if (!site) return null;
  const routes = site[1] === 'app' ? EDITOR_PAGES : site[1] === 'api' ? SESSION_ROUTES : API_ROUTES;
  for (const entry of routes) {
    const match = entry.methods.includes(method) ? entry.path.exec(site[2] ?? '') : null;
    if (match) return entry.target(match);
  }
  return null;
}

/** Whether a page of this content type is within the limit; no limit covers everything. */
export function contentTypeAllowed(limit: readonly string[] | null | undefined, contentType: string | null | undefined): boolean {
  return !limit || limit.includes(contentType || 'page');
}

export const CONTENT_LIMIT_CODE = 'content_type_not_allowed';
export function contentLimitMessage(limit: readonly string[]): string {
  return limit.length
    ? `Your access to this site covers only these content types: ${limit.join(', ')}. Ask an administrator of the site to change the rest.`
    : 'Your access to this site covers only chosen content types, and none is chosen yet. Ask an administrator of the site to choose them.';
}
export function contentLimitRefusal(limit: readonly string[]) {
  return { error: contentLimitMessage(limit), code: CONTENT_LIMIT_CODE, details: { content_types: [...limit] } } as const;
}

/**
 * Whether a limited person's request may write. False also for a page that
 * does not exist: restoring a deleted page would otherwise skip the check.
 */
export async function contentWriteAllowed(input: {
  pathname: string; method: string; orgId: string; siteId: string; versionId: string;
  limit: readonly string[];
  /** How this person's uploads are recorded (`Media.uploaded_by`). */
  uploaders: readonly string[];
}): Promise<boolean> {
  const target = contentTarget(input.pathname, input.method);
  if (!target || !input.limit.length) return false;
  if (target.kind === 'open') return true;
  if (target.kind === 'page') {
    const doc = await vstore.page(input.orgId, input.siteId, input.versionId, target.pageId);
    return !!doc && contentTypeAllowed(input.limit, doc.content_type);
  }
  const doc = await getStore().getDoc<Media>(`${paths.media(input.orgId, input.siteId)}/${target.mediaId}`);
  return !!doc?.uploaded_by && input.uploaders.includes(doc.uploaded_by);
}
