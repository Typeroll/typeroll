import { isolatedPreviewOrigin, isPreviewHost, matchesPreviewOrigin, realOriginPreviewHeaders, previewOriginConfig, previewPurpose } from '../../../lib/preview-origin';
import { authorizeRequestTiming, measureRequestStep } from '../../../lib/runtime/request-timing';
import { withPreviewReadCache } from '../../../lib/datastore';
// GET /preview/{siteId}/{...slug}?t=<signed-token>
//
// Token-auth navigable preview for external agents. The token is minted by
// POST /api/v1/sites/{siteId}/preview-link and signed by lib/preview-signing.
// Verified inline (no DB hit, no session) and bound to one site + version.
//
// Internal links inside the rendered HTML are rewritten so clicking through
// stays in /preview/{siteId}/* AND keeps the same token attached, letting
// the agent's browser-MCP navigate the site without re-minting tokens per
// page.

import type { APIRoute } from 'astro';
import { renderPreview, renderPreviewBySlug, type PreviewOptions } from '../../../lib/render-preview';
import { previewDerivation } from '../../../lib/publishing/preview-derivation';
import { verifyActivePreviewToken } from '../../../lib/preview-signing';
import { rewritePreviewMediaUrls, withPreviewResponsiveImages } from '../../../lib/preview-media';
import { rateLimit } from '../../../lib/rate-limit';
import { isolatedPreviewHeaders, publicRequestOrigin } from '../../../lib/preview-headers';
import { injectPreviewNotices, previewStateHeaders, type PreviewNotice } from '../../../lib/preview-notices';
import {
  buildExtensionPreviewShell, previewBridgeId,
  extensionPreviewShellHeaders,
} from '../../../lib/extensions/preview-shell';

function plain(body: string, status: number, contentType = 'text/html; charset=utf-8'): Response {
  return new Response(body, {
    status,
    headers: {
      ...isolatedPreviewHeaders(),
      'Content-Type': contentType,
    },
  });
}

export const GET: APIRoute = async ({ params, request }) => {
  const siteId = params.siteId;
  if (!siteId) return plain('<h1>Missing siteId</h1>', 400);
  const url = new URL(request.url);
  const token = url.searchParams.get('t');
  const ticket = await verifyActivePreviewToken(token);
  if (!ticket) return plain('<h1>Invalid or expired preview link</h1>', 401);
  if (ticket.site_id !== siteId) return plain('<h1>Invalid preview link</h1>', 401);
  // A canvas ticket is served only on the canvas origin, every other ticket
  // only on the view origin, so script-running previews never share an
  // origin with an editor canvas.
  const purpose = previewPurpose(ticket);
  const realOrigin = matchesPreviewOrigin(request, ticket, purpose);
  if (isPreviewHost(url) && !realOrigin) return plain('<h1>Invalid preview origin</h1>', 403);
  const targetOrigin = isolatedPreviewOrigin(ticket, purpose);
  if (targetOrigin && !realOrigin) {
    const target = new URL(url.pathname + url.search, targetOrigin);
    return new Response(null, { status: 302, headers: { Location: target.href, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  }
  const editor = realOrigin && !!ticket.canvas && url.searchParams.get('embed') === '1';
  const canvasId = editor && /^[A-Za-z0-9_-]{16,128}$/.test(url.searchParams.get('canvas') ?? '') ? url.searchParams.get('canvas')! : undefined;
  const interactive = editor && url.searchParams.get('interactive') === '1';
  const parentOrigin = editor ? previewOriginConfig()!.portal : publicRequestOrigin(request);
  authorizeRequestTiming();

  // Rate-limit per token so a runaway scraper can't pull a snapshot loop.
  // 300/min, separate bucket from API key rate-limits.
  const rl = await rateLimit(`pv:${token}`, 300, 60_000);
  if (!rl.allowed) {
    return plain(
      '<h1>Preview rate limit exceeded</h1>',
      429,
    );
  }

  return withPreviewReadCache(async () => {
  const raw = (params.slug ?? '') as string;
  const slugParts = raw.split('/').filter(Boolean);

  // The dataset an app derived for this version, as a build writes it to
  // /_typeroll/derived/<sha256>.json. Fetched from the opaque preview frame,
  // so it allows any origin; the token in the URL is the capability.
  const derivedFile = /^_typeroll\/derived\/([0-9a-f]{64})\.json$/.exec(slugParts.join('/'));
  if (derivedFile) {
    const derivation = await previewDerivation(ticket.org_id, ticket.site_id, ticket.version_id, { contentRevision: false });
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (derivation.status === 'failed') return new Response(JSON.stringify({ error: 'derivation_failed', message: derivation.error?.message ?? 'Derivation failed' }), { status: 502, headers });
    // Content changed since the page was rendered: never answer with other data under this name.
    if (derivation.data_digest !== derivedFile[1] || !derivation.data) return new Response(JSON.stringify({ error: 'derived_data_changed', message: 'Content changed since this page was rendered. Reload the preview.' }), { status: 409, headers });
    return new Response(derivation.data, { status: 200, headers });
  }
  // The canvas origin renders only the script-free editor canvas.
  if (realOrigin && purpose === 'canvas' && !editor) return plain('<h1>Invalid preview origin</h1>', 403);

  // The shell owns navigation and tab-scoped Extension state. Customer HTML
  // runs on the isolated preview origin, or in an opaque fallback child.
  const isFrame = url.searchParams.get('frame') === '1';
  // ?consent=all|necessary answers the cookie banner for this review session;
  // the sandbox keeps no cookies, so the shell carries it to every page.
  const consentParam = url.searchParams.get('consent');
  const consentChoice = consentParam === 'all' || consentParam === 'necessary' ? consentParam : undefined;
  if (!isFrame && !editor) {
    return new Response(buildExtensionPreviewShell({
      pageUrl: request.url,
      realOrigin,
      siteId,
      bridgeId: previewBridgeId(`/preview/${siteId}`, token!),
      rootPath: `/preview/${siteId}`,
      storageScope: token!,
      carriedQuery: { t: token!, ...(consentChoice ? { consent: consentChoice } : {}) },
    }), { status: 200, headers: extensionPreviewShellHeaders() });
  }
  const bridgeId = url.searchParams.get('bridge') ?? '';
  if (!editor && !/^[0-9a-f-]{36}$/i.test(bridgeId)) return plain('<h1>Invalid preview frame</h1>', 400);
  // The review shell loads its frame with the scope's stable bridge; any other
  // bridge is a bare frame (preview-link frame_url) for screenshots and
  // rendering checks, which shows the page only, without preview notes.
  const bareFrame = !editor && bridgeId.toLowerCase() !== previewBridgeId(`/preview/${siteId}`, token!);

  // Link rewriting: keep clicks inside /preview/{siteId}/... AND carry the
  // same ?t= so the agent's browser hops between pages without re-auth.
  const browseRoot = `/preview/${siteId}`;
  const embedSuffix = `?t=${encodeURIComponent(token!)}${consentChoice ? `&consent=${consentChoice}` : ''}${editor ? `&embed=1${canvasId ? `&canvas=${canvasId}` : ''}${interactive ? '&interactive=1' : ''}${url.searchParams.get('saved') === '1' ? '&saved=1' : ''}` : ''}`;

  // Derived data comes from the version's accepted, published content, as its
  // next publication would see it, never from working copies or proposals.
  // A link made with a content revision recomputes it, to say when content changed since.
  const derivation = await measureRequestStep('preview_derivation', () => previewDerivation(ticket.org_id, ticket.site_id, ticket.version_id, { contentRevision: Boolean(ticket.cr) }));
  const derivedDataUrl = derivation.data_digest
    ? `${publicRequestOrigin(request)}${browseRoot}/_typeroll/derived/${derivation.data_digest}.json?t=${encodeURIComponent(token!)}` : '';

  let imageSizes: string | undefined;
  let renderVersion: number | undefined;
  let savedHtml = false;
  let appMarkupWarnings: string[] = [];
  const options: PreviewOptions = {
    onImageSizes: sizes => { imageSizes = sizes; },
    onRenderVersion: version => { renderVersion = version; },
    onSavedHtml: saved => { savedHtml = saved; },
    onExtensionMarkupWarnings: warnings => { appMarkupWarnings = warnings; },
    sharedMediaToken: token!,
      browseRoot,
      showBanner: false,
      embedSuffix,
      // Only tokens explicitly minted with include_working_copy render
      // unsaved editor edits — the flag is HMAC-signed into the ticket.
      includeWorkingCopies: ticket.wc === true && !(editor && url.searchParams.get('saved') === '1'),
      draftsInLists: ticket.dl === true,
      editorCanvasId: canvasId, editorCanvasParentOrigin: editor ? parentOrigin : undefined,
      annotate: interactive, editable: interactive,
      // Upgrade previews carry the target render version in the signed ticket.
      ...(typeof ticket.rv === 'number' ? { renderVersion: ticket.rv } : {}),
      // Standalone previews run site scripts without portal authority. The
      // editing canvas still omits them to protect its editing bridge.
      allowScripts: !editor,
      ...(consentChoice ? { consentChoice } : {}),
      extensionPreviewBridge: editor ? undefined : { id: bridgeId, parentOrigin },
      omitEmbedHelp: bareFrame,
      ...(derivation.status === 'succeeded' ? { derived: { sources: derivation.derived, dataUrl: derivedDataUrl } } : {}),
    };
  const html = editor && ticket.canvas?.page_id
    ? await renderPreview(ticket.org_id, ticket.site_id, ticket.canvas.page_id, ticket.version_id, options)
    : await renderPreviewBySlug(ticket.org_id, ticket.site_id, slugParts, ticket.version_id, options);
  if (!html) {
    return plain(
      `<!doctype html><meta charset=utf-8><title>Not found</title><body style="font:14px -apple-system;padding:2rem"><h1>No page at /${escapeHtml(raw)}</h1></body>`,
      404,
    );
  }
  // Private original references stay stable in CMS content. Only this expiring
  // response carries the preview capability; it is never persisted in content or Git.
  // A failed derivation is shown, not rendered as empty listings. Notices never
  // enter the frame's layout (it is what screenshots and visual comparison
  // capture): the frame carries them as a header and <meta>, and the shell
  // shows them as an overlay outside the frame.
  const notices: PreviewNotice[] = [];
  if (derivation.status === 'failed') {
    notices.push({ kind: 'derivation-failed', message: `App data could not be derived for this preview, so lists, counts and filters that use it are missing. ${derivation.error?.message ?? ''}`.trim() });
  }
  if (appMarkupWarnings.length) {
    notices.push({ kind: 'app-markup-unavailable', message: `An app could not provide its components for this preview, so they stay empty. ${appMarkupWarnings.map((warning) => warning.replace(/^extension_default_markup_unavailable: /, '')).join(' ')}`.slice(0, 1500) });
  }
  if (ticket.cr && derivation.content_revision && derivation.content_revision !== ticket.cr) {
    notices.push({ kind: 'content-changed', message: `Content changed since this preview link was created (revision ${ticket.cr.slice(0, 12)}, now ${derivation.content_revision.slice(0, 12)}). This page shows the current content; create new links to compare render versions on identical content.` });
  }
  const body = injectPreviewNotices(html, notices, { id: bridgeId, parentOrigin: publicRequestOrigin(request) });
  // Prepared AVIF/WebP variants, dimensions and loading as on the published site.
  const response = plain(await withPreviewResponsiveImages(rewritePreviewMediaUrls(body, siteId, token!), ticket.org_id, siteId, token!, imageSizes, renderVersion, savedHtml), 200);
  if (realOrigin) for (const [name, value] of Object.entries(realOriginPreviewHeaders())) response.headers.set(name, value);
  for (const [name, value] of Object.entries(previewStateHeaders(notices))) response.headers.set(name, value);
  return response;
  });
};

function escapeHtml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
