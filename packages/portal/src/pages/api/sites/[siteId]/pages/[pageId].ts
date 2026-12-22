import { pageFooterSpacingWarnings } from '../../../../../lib/footer-spacing-warnings';
import { customCssWriteError } from '../../../../../lib/custom-css-write';
import { pageAddress, pageContentType, validatePagePresentation } from '../../../../../lib/page-fields';
import { requiredFieldsRefusal } from '../../../../../lib/required-fields';
import type { APIRoute } from 'astro';
import { requireSiteAccess, json, requirePermission } from '../../../../../lib/access';
import { vstore } from '../../../../../lib/version-store';
import { snapshotRevision } from '../../../../../lib/revisions';
import { buildMediaLookup, transformBodyForSeo, lintBodyForSeo } from '../../../../../lib/seo-transform';
import { sanitizeBody } from '../../../../../lib/sanitize';
import {
  isLivePageStatus,
  removeAutoRedirectsTargeting,
  retireRedirectsShadowingUrl,
} from '../../../../../lib/redirect-hygiene';
import { visibilityAfterWrite } from '../../../../../lib/page-visibility';
import { readWorkingCopy } from '../../../../../lib/working-copy';
import { structureLockRefusal } from '../../../../../lib/structure-lock';
import type { Page } from '@typeroll/shared';
import { mediaSummaries } from '../../../../../lib/media/media-list';
import { mediaReferenceIssue } from '../../../../../lib/media/write-readiness';
import { resolveContentMedia } from '../../../../../lib/media/media-field-writes';
import { siteBlockRegistry } from '../../../../../lib/block-write-warnings';
import { discardWorkingCopy } from '../../../../../lib/working-copy';

// Whitelist of fields that the editor can update. Everything else is silently
// ignored so a compromised client can't write arbitrary fields (status flags,
// timestamps from before, etc.).
const ALLOWED_FIELDS: Array<keyof Page> = [
  'title',
  'slug',
  'parent',
  'sort_order',
  'template',
  'content_mode',
  'blocks',
  'html_content',
  'breadcrumb_label', 'seo_title',
  'append_seo_suffix',
  'seo_description',
  'og_title', 'og_description', 'og_image',
  'seo_image_alt',
  'canonical_url', 'footer_spacing',
  'noindex', 'nofollow', 'own_page',
  'lastmod_override',
  'json_ld',
  'schema_type',
  'service',
  'kind',
  'author',
  'image_sizes_default',
  'custom_css',
  'status',
  'date_published',
  'date_updated',
  'publish_at',
  'unpublish_at',
];

export const PUT: APIRoute = async ({ request, cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const { session, site, versionId, owner_org_id } = guard.value;
  const { pageId } = params;
  if (!pageId) return json({ error: 'Missing pageId' }, 400);

  const body = (await request.json()) as Partial<Page>;
  const update: Record<string, unknown> = {};
  for (const key of ALLOWED_FIELDS) {
    if (key in body) update[key] = body[key];
  }
  update.date_updated = new Date().toISOString();
  if ('date_published' in update) {
    const value = update.date_published;
    if (value === '' || value === null) update.date_published = null;
    else if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?$/.test(value) || Number.isNaN(Date.parse(value)))
      return json({ error: 'Publication date must be an ISO 8601 date, such as 2026-12-07.' }, 400);
  }

  // Chain-read the existing doc (branch override OR base fallback). On a
  // branch this is the "fork on first write" — we materialise a full
  // override at the branch path so the chain reader stops finding the base
  // copy. Read it up front so the SEO transform can resolve the page-level
  // `image_sizes_default` even when this PUT only touches the body.
  const existing = await vstore.page(owner_org_id, site.id, versionId, pageId);
  if (!existing) return json({ error: 'Page not found' }, 404);
  // The first publication dates the page, as a scheduled publication does.
  if (update.status === 'published' && existing.status !== 'published' && !existing.date_published && !('date_published' in update)) {
    update.date_published = update.date_updated;
  }
  // A handed-over site may lock its structure: the blocks keep their ids, order
  // and types, and the page its template and content mode.
  const lockCtx = { orgId: owner_org_id, siteId: site.id, versionId, canDesign: guard.value.design };
  const structural = ('template' in update && String(update.template ?? '') !== String(existing.template ?? ''))
    || ('content_mode' in update && update.content_mode !== existing.content_mode);
  const locked = await structureLockRefusal(lockCtx, structural ? undefined : 'blocks' in update ? { before: existing.blocks, after: update.blocks as Page['blocks'] } : { before: [], after: [] });
  if (locked) return locked;
  const cssError = (update.custom_css ?? '') === (existing.custom_css ?? '') ? null : customCssWriteError(update.custom_css);
  if (cssError) return json({ error: cssError }, 400);

  const type = await pageContentType({ orgId: owner_org_id, siteId: site.id, versionId }, existing);
  if (type) {
    const error = await validatePagePresentation({ orgId: owner_org_id, siteId: site.id, versionId }, type, { ...existing, ...update });
    if (error) return json({ error }, 400);
    const incomplete = requiredFieldsRefusal(type, { ...existing, ...update } as Page, existing, { actor: 'portal' });
    if (incomplete) return json({ error: incomplete.message, code: incomplete.code, details: incomplete.details }, 400);
  }

  // SEO/Core Web Vitals transform: defaults loading="lazy"+decoding="async"
  // on non-leading <img>, injects width/height/alt from the Media collection,
  // and wraps Cloudflare-hosted images in <picture> with srcset variants
  // when CF_IMAGE_ORIGIN is set. Idempotent.
  let warnings: string[] = [];
  if (typeof update.html_content === 'string' && update.html_content) {
    const media = await mediaSummaries(owner_org_id, site.id);
    const lookup = buildMediaLookup(media);
    // Responsive-image `sizes` default: page-level (incoming PUT or stored)
    // overrides the site-wide setting; a per-<img> `sizes` still wins inside
    // the transform.
    const settings = await vstore.settings(owner_org_id, site.id, versionId);
    const defaultSizes =
      (update.image_sizes_default as string | undefined) ||
      existing.image_sizes_default ||
      settings?.image_sizes_default ||
      undefined;
    // Store sanitized HTML, as page creation and working-copy commits do;
    // rendering sanitizes again, but nothing should read raw stored HTML.
    const clean = sanitizeBody(update.html_content, settings?.iframe_allowed_hosts);
    const transformed = transformBodyForSeo(clean, lookup, {
      deferImageLoading: true,
      cfImageOrigin: process.env.CF_IMAGE_ORIGIN || undefined,
      defaultSizes,
    });
    update.html_content = transformed;
    warnings = lintBodyForSeo(transformed);
  }
  const media = await resolveContentMedia(lockCtx, update, existing, { fields: async () => type?.fields ?? [], registry: () => siteBlockRegistry(lockCtx) });
  if ('issue' in media) return json({ error: media.issue.message, code: media.issue.code, details: media.issue.details }, media.issue.status);
  Object.assign(update, media.value);
  const mediaIssue = await mediaReferenceIssue(lockCtx, update, existing);
  if (mediaIssue) return json({ error: mediaIssue.message, code: mediaIssue.code, details: mediaIssue.details }, 409);
  const layout_warnings = await pageFooterSpacingWarnings(lockCtx, { ...existing, ...update } as Page, update, type?.template);
  await snapshotRevision({
    orgId: owner_org_id,
    siteId: site.id,
    versionId,
    kind: 'page',
    resourceIds: [pageId],
    doc: existing as unknown as Record<string, unknown>,
    createdBy: session.email ?? 'unknown',
  });
  await vstore.writePage(owner_org_id, site.id, versionId, pageId, update as Partial<Page>, { actor: 'portal', actorId: session.userId, expected: existing });

  // Slug/status changes can put a live page on a URL an existing redirect
  // still claims — retire that redirect, or the next deploy's `_redirects`
  // shadows the page on Cloudflare Pages (redirects win over static files).
  if ('slug' in update || 'status' in update) {
    const fresh = await vstore.page(owner_org_id, site.id, versionId, pageId);
    if (fresh && isLivePageStatus(fresh.status)) {
      const url = await pageAddress({ orgId: owner_org_id, siteId: site.id, versionId }, fresh);
      if (url) await retireRedirectsShadowingUrl(owner_org_id, site.id, versionId, url);
    }
  }
  const [saved, draft] = await Promise.all([vstore.page(owner_org_id, site.id, versionId, pageId), readWorkingCopy(lockCtx, { kind: 'page', id: pageId })]);
  const visibility = await visibilityAfterWrite(lockCtx, { page: saved ?? existing, unsaved: Boolean(draft), before: existing });
  return json({ ok: true, visibility, seo_warnings: warnings, ...(layout_warnings.length ? { layout_warnings } : {}) });
};

export const GET: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const { session, site, versionId, owner_org_id } = guard.value;
  const { pageId } = params;
  if (!pageId) return json({ error: 'Missing pageId' }, 400);

  const page = await vstore.page(owner_org_id, site.id, versionId, pageId);
  if (!page) return json({ error: 'Not found' }, 404);
  return json(page);
};

export const DELETE: APIRoute = async ({ cookies, params, locals }) => {
  const guard = await requireSiteAccess(cookies, params.siteId, locals);
  if (!guard.ok) return guard.response;
  const writeCheck = requirePermission(guard.value, 'write');
  if (!writeCheck.ok) return writeCheck.response;
  const { session, site, versionId, owner_org_id } = guard.value;
  const { pageId } = params;
  if (!pageId) return json({ error: 'Missing pageId' }, 400);
  const locked = await structureLockRefusal({ orgId: owner_org_id, siteId: site.id, versionId, canDesign: guard.value.design });
  if (locked) return locked;

  const existing = await vstore.page(owner_org_id, site.id, versionId, pageId);
  if (!existing) return json({ error: 'Page not found' }, 404);
  await vstore.deletePage(owner_org_id, site.id, versionId, pageId);
  // Its unsaved draft goes too, as in the REST API.
  await discardWorkingCopy({ orgId: owner_org_id, siteId: site.id, versionId }, { kind: 'page', id: pageId });
  // Auto-generated redirects pointing at the deleted page's URL would 301
  // visitors into a 404 — drop them. Manual redirects are kept on purpose.
  const url = await pageAddress({ orgId: owner_org_id, siteId: site.id, versionId }, existing);
  const removed = url ? await removeAutoRedirectsTargeting(owner_org_id, site.id, versionId, url) : [];
  const visibility = await visibilityAfterWrite({ orgId: owner_org_id, siteId: site.id, versionId }, { page: existing, deleted: true, before: existing });
  return json({ ok: true, visibility, removed_redirects: removed.map(rule => ({ from_path: rule.from_path, to_path: rule.to_path })) });
};
