import { previewUrlOrigin } from '../../../../../lib/preview-origin';
import { randomUUID } from 'node:crypto';
// POST /api/v1/sites/{siteId}/preview-link
//
// Mints a signed URL the agent can paste into its own browser/Playwright
// MCP. The URL navigates to the preview route with a query-token attached;
// the preview route accepts that token, renders from the DB (drafts
// included), and rewrites internal links so the agent can click through
// the site within the same token.

import type { APIRoute } from 'astro';
import { apiError, apiResponse, requireApiKey } from '../../../../../lib/api-auth';
import { vstore } from '../../../../../lib/version-store';
import { signPreviewTicket, isPreviewSigningConfigured } from '../../../../../lib/preview-signing';
import { contentPagePath, DEFAULT_CONTENT_TYPE, isRenderVersion, LATEST_RENDER_VERSION, resolveRenderVersion } from '@typeroll/shared';
import { previewDerivation, receiptOf } from '../../../../../lib/publishing/preview-derivation';
import { buildExtensionRuntimeSnapshot } from '../../../../../lib/extensions/runtime-snapshot';

export const POST: APIRoute = async ({ request, params }) => {
  // Stores nothing, so it does not use up the write limit that saving shares;
  // it still needs write permission, as before.
  const guard = await requireApiKey(request, params.siteId, { readRateLimit: true });
  if (!guard.ok) return guard.response;
  const ctx = guard.value;
  if (!isPreviewSigningConfigured()) {
    return apiError('PREVIEW_HMAC_SECRET is not configured on this server', 503);
  }
  const body = (await request.json().catch(() => ({}))) as {
    page_id?: string;
    slug?: string;
    ttl_seconds?: number;
    /** Render editor working copies (unsaved autosaved edits) too. Signed
     *  into the token, so it can't be toggled on an existing link. */
    include_working_copy?: boolean;
    /** Lists show draft pages and records too. Signed into the token. */
    drafts_in_lists?: boolean;
    /** Preview with this platform render version (an upgrade preview). */
    render_version?: number;
    /** Also return frame_url, the bare rendered page for screenshots and iframes. */
    include_frame_url?: boolean;
  };
  if (body.render_version !== undefined && !isRenderVersion(body.render_version)) {
    return apiError(`render_version must be an integer from 1 to ${LATEST_RENDER_VERSION}`, 400);
  }

  let targetSlug = body.slug?.trim() ?? '';
  if (body.page_id) {
    const page = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, body.page_id);
    if (!page) return apiError(`Page ${body.page_id} not found`, 404);
    const type = await vstore.contentType(ctx.orgId, ctx.siteId, ctx.versionId, page.content_type ?? 'page')
      ?? ((page.content_type ?? 'page') === 'page' ? DEFAULT_CONTENT_TYPE : null);
    if (!type) return apiError('Content type not found', 404);
    const path = contentPagePath(page, type);
    if (path === null) return apiError(page.own_page === false ? 'This record has no page of its own. Preview a page with a list that shows it.' : 'This content type has no public URL. Preview the page in the editor.', 400);
    targetSlug = path.replace(/^\/+/, '');
  }
  if (!targetSlug || targetSlug === 'home') targetSlug = '';

  // What this link shows, so two links can be compared: the accepted content
  // revision, the render version, the app releases, and the receipt of the
  // derivation the next publication would run on that content. A failed
  // derivation is reported here and shown in the preview, never hidden.
  // Only the app releases are read here: what a publication needs beyond them
  // (a public form endpoint, for one) is the derivation's to report, not a reason to refuse a link.
  const [derivation, extensions, settings] = await Promise.all([
    previewDerivation(ctx.orgId, ctx.siteId, ctx.versionId),
    buildExtensionRuntimeSnapshot(ctx.orgId, ctx.siteId, { reconcileBlocks: false, strict: true, versionId: ctx.versionId }),
    vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId),
  ]);

  const { token, expiresAt } = signPreviewTicket({
    orgId: ctx.orgId,
    siteId: ctx.siteId,
    versionId: ctx.versionId,
    ttlSeconds: body.ttl_seconds,
    includeWorkingCopies: body.include_working_copy === true,
    draftsInLists: body.drafts_in_lists === true,
    renderVersion: body.render_version,
    contentRevision: derivation.content_revision,
    previewEpoch: ctx.site.preview_epoch,
    // A personal connection mints for its person; keys and installations carry none.
    mintedBy: ctx.personalUserId,
  });

  // Astro's Node adapter on Cloud Run drops X-Forwarded-Host and reports
  // request.url with hostname='localhost' (same quirk that bit the CSRF
  // check). Prefer PORTAL_PUBLIC_URL (set by the deploy workflow to the
  // canonical portal URL) and fall back to request.url for self-hosted
  // / local-dev cases where the env isn't set.
  const portalUrl = process.env.PORTAL_PUBLIC_URL?.replace(/\/+$/, '');
  const origin = previewUrlOrigin({ org_id: ctx.orgId, site_id: ctx.siteId, version_id: ctx.versionId }, 'view', portalUrl ?? new URL(request.url).origin);
  const path = `/preview/${ctx.siteId}/${targetSlug}`.replace(/\/+$/, '/') || `/preview/${ctx.siteId}`;
  const url = `${origin}${path}${path.includes('?') ? '&' : '?'}t=${encodeURIComponent(token)}`;
  return apiResponse(ctx, {
    url,
    // The bare frame only on request: url is the address people get, so a
    // response handed on as it is cannot lead anyone to the wrong one.
    ...(body.include_frame_url === true ? {
      frame_url: `${url}&frame=1&bridge=${randomUUID()}`,
      frame_limitations: 'For screenshots, rendering checks and iframes only; never give it to a person. Give people url: it is the review address with Extension state and navigation.',
    } : {}),
    expires_at: expiresAt,
    version_id: ctx.versionId,
    include_working_copy: body.include_working_copy === true,
    drafts_in_lists: body.drafts_in_lists === true,
    render_version: body.render_version ?? resolveRenderVersion(settings?.render_version),
    site_render_version: resolveRenderVersion(settings?.render_version),
    content_revision: derivation.content_revision,
    apps: extensions.installations.map(({ installation_id, extension_id, version }) => ({ installation_id, extension_id, version })),
    derivation: receiptOf(derivation),
  }, 200, body);
};
