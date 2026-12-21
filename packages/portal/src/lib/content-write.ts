// The universal content-write entry for AGENT surfaces (chat AI, v1 REST,
// MCP). Implements the platform's buffer model:
//
//   ALL content writes land in the working copy (the draft layer).
//   Publish state (`status`, `date_published`) applies immediately.
//   Save is always explicit — `save: true` commits in the same call,
//   commitWorkingCopy() is the standalone Save.
//
// The portal editors implement the same model client-side (autosave to the
// working copy, Publish-menu Save commits); this module is the server-side
// equivalent so every surface shares one write semantics. Deploys, shared
// preview links and default previews only ever see committed content.

import { contentPagePath, pageAuthorityFields, type Page } from '@typeroll/shared';
import { addressOwner } from './page-manage';
import { vstore } from './version-store';
import { withWriteReadCache } from './datastore';
import { measureRequestStep } from './runtime/request-timing';
import { apiConflictMessage, applyFieldAuthority, type WriteActor } from './field-authority';
import { pageAddress, pageContentType, routePageExcerpt } from './page-fields';
import { requiredFieldsRefusal } from './required-fields';
import { markSiteDirty } from './auto-deploy';
import { sanitizeBody } from './sanitize';
import { diffSanitizationDetails, type SanitizationWarningDetail } from './sanitize-warnings';
import { validatePathField } from './page-paths';
import { isLivePageStatus, retireRedirectsShadowingUrl } from './redirect-hygiene';
import { HTML_MODE_REMOVED, htmlModeRemovedMessage } from './html-mode';
import { bodyHtmlBlocks, bodyHtmlInputError, effectiveTemplateBlocks, type DuplicateH1Warning } from './page-body-policy';
import {
  commitWorkingCopy,
  filterWcFields,
  mergePageDraftFields,
  mergeWorkingCopy,
  overlayWorkingCopy,
  readWorkingCopy,
  WorkingCopyError,
  type CommitResult,
  type WcCtx,
  type WcTarget,
} from './working-copy';

/** Publish-state fields — never drafted, always applied to the saved doc.
 *  publish_at/unpublish_at are the scheduled-publishing timers the sweep
 *  (lib/scheduled-publish.ts) fires on; like status they must never ride
 *  in a working copy. Items share the page's schedule fields. */
const IMMEDIATE_PAGE_FIELDS = ['status', 'date_published', 'publish_at', 'unpublish_at'] as const;
const IMMEDIATE_FIELDS = ['status'] as const;

export interface ContentWriteResult {
  layout_warnings?: CommitResult['layout_warnings'];
  /** Content fields staged in the working copy. */
  staged: string[];
  /** Publish-state fields applied to the saved doc right away. */
  applied_immediately: string[];
  /** Whether `save: true` committed the working copy. */
  committed: boolean;
  seo_warnings: string[];
  sanitization_warnings: string[];
  sanitization_details: SanitizationWarningDetail[];
  auto_redirects: CommitResult['auto_redirects'];
  retired_redirects: CommitResult['retired_redirects'];
  /** Body warnings of this write, e.g. `duplicate_h1` when body_html had the template's H1. */
  warnings: DuplicateH1Warning[];
}

/**
 * Stage a content write. Throws WorkingCopyError on invalid input/missing
 * targets so callers can map to their surface's error shape.
 */
export async function applyContentWrite(
  ctx: WcCtx,
  target: WcTarget,
  rawFields: Record<string, unknown>,
  opts: {
    save?: boolean; updatedBy: string; actor?: WriteActor; overrideReason?: string; answerSources?: Record<string, { source_url?: string; import_run_id?: string }>;
    /** Restoring a page's own revision: its stored html_content comes back as it was. */
    allowHtmlContent?: boolean;
  },
): Promise<ContentWriteResult> {
  return measureRequestStep('content_write', () => withWriteReadCache(() => applyContentWriteUncached(ctx, target, rawFields, opts)));
}

async function applyContentWriteUncached(
  ctx: WcCtx, target: WcTarget, rawFields: Record<string, unknown>,
  opts: Parameters<typeof applyContentWrite>[3],
): Promise<ContentWriteResult> {
  const result: ContentWriteResult = {
    staged: [],
    applied_immediately: [],
    committed: false,
    seo_warnings: [],
    sanitization_warnings: [],
    sanitization_details: [],
    auto_redirects: [],
    retired_redirects: [],
    warnings: [],
  };
  const fields = { ...rawFields };
  const rawHtml = rawFields.html_content;
  if (fields.status !== undefined && !['draft', 'review', 'unlisted', 'published'].includes(String(fields.status))) throw new WorkingCopyError('Invalid publication status', 400);

  // Page-specific input validation — fail fast at draft-write time, not
  // at commit when the agent has already moved on.
  if (target.kind === 'page') {
    if (fields.slug !== undefined && String(fields.slug).includes('/')) {
      throw new WorkingCopyError(
        'Invalid slug: page slugs must be a single path segment without slashes. Use the `path` field for nested URLs.',
        400,
      );
    }
    if ('path' in fields) {
      const pathCheck = validatePathField(fields.path as string | undefined);
      if (!pathCheck.ok) throw new WorkingCopyError(`Invalid path: ${pathCheck.error}`, 400);
      if (pathCheck.path === '') delete fields.path;
      else fields.path = pathCheck.path;
    }
  }

  // Sanitize HTML at draft-write time so the agent sees the warnings in the
  // write response (the renderer re-sanitizes at output; commit re-runs the
  // partial sanitize — both idempotent).
  if (typeof fields.html_content === 'string' && fields.html_content) {
    const raw = fields.html_content;
    const settings = await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId);
    const clean = sanitizeBody(raw, settings?.iframe_allowed_hosts);
    fields.html_content = clean;
    const diff = diffSanitizationDetails(raw, clean);
    result.sanitization_warnings = diff.messages;
    result.sanitization_details = diff.details;
  }

  // Split publish-state fields from content fields.
  const immediateKeys = target.kind === 'page'
    ? IMMEDIATE_PAGE_FIELDS
    : IMMEDIATE_FIELDS;
  const immediate: Record<string, unknown> = {};
  for (const k of immediateKeys) {
    if (k in fields) {
      immediate[k] = fields[k];
      delete fields[k];
    }
  }

  let goesLive = false;
  if (target.kind === 'page') {
    const page = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id);
    if (!page) throw new WorkingCopyError('Page not found', 404);
    const type = await pageContentType(ctx, page);
    if (!type) throw new WorkingCopyError('Content type not found', 400);
    const bodyError = bodyHtmlInputError(fields);
    if (bodyError) throw new WorkingCopyError(bodyError, 400);
    const blocksPage = page.content_mode === 'blocks';
    const needsDraft = typeof fields.body_html === 'string' || (typeof fields.html_content === 'string' && fields.html_content.trim() && blocksPage);
    const draft = needsDraft ? overlayWorkingCopy(page, await readWorkingCopy(ctx, target)) : page;
    if (typeof fields.body_html === 'string') {
      if (!blocksPage) {
        throw new WorkingCopyError('This is an existing HTML page, so body_html would not be shown. Edit its HTML with html_content, or switch it to blocks first (set_page_mode to "blocks") and then send body_html.', 409, 'page_in_html_mode');
      }
      const template = await effectiveTemplateBlocks(ctx, { template: ('template' in fields ? fields.template as string | null : draft.template) ?? undefined, content_type: page.content_type }, type);
      const body = bodyHtmlBlocks(fields.body_html, { title: String(fields.title ?? draft.title ?? ''), templateBlocks: template?.blocks ?? null });
      result.warnings.push(...body.warnings);
      fields.blocks = body.blocks;
      delete fields.body_html;
    }
    // Blocks pages never show html_content. Echoing the stored value back (read, then replace) is fine.
    if (!opts.allowHtmlContent && blocksPage && typeof fields.html_content === 'string' && fields.html_content.trim()) {
      const stored = draft.html_content ?? '';
      if (fields.html_content !== stored && rawHtml !== stored) {
        throw new WorkingCopyError(htmlModeRemovedMessage('html_content'), 400, HTML_MODE_REMOVED, { content_mode: page.content_mode ?? 'blocks', accepted_body_fields: ['blocks', 'body_html'] });
      }
    }
    const authority = applyFieldAuthority({ fields: pageAuthorityFields(type), incoming: { ...fields, ...(fields.fields as Record<string, unknown> ?? {}) },
      existing: page, actor: opts.actor ?? 'agent', actorId: opts.updatedBy, overrideReason: opts.overrideReason });
    if (authority.rejected.length) throw new WorkingCopyError(apiConflictMessage(authority.rejected), 409);
    // A new slug or path must not take another page's address (the Pages
    // list and page creation refuse the same): fail at the write, not at the build.
    if ('slug' in fields || 'path' in fields) {
      const current = overlayWorkingCopy(page, await readWorkingCopy(ctx, target));
      const before = contentPagePath(current, type);
      const next = contentPagePath({ ...current, ...fields } as Page, type);
      if (next && next !== before) {
        const owner = await addressOwner(ctx, next, page.id);
        if (owner) throw new WorkingCopyError(`${next} is already used by page ${owner.id} (“${owner.title || owner.id}”). Choose another ${fields.path ? 'path' : 'slug'}, or edit the existing page.`, 409, fields.path ? 'path_in_use' : 'slug_in_use', { page_id: owner.id, path: next });
      }
    }
    // Checked before anything is stored, so a refused publication leaves no half-applied write.
    if (opts.save || 'status' in immediate || 'publish_at' in immediate) {
      const drafted = mergePageDraftFields(overlayWorkingCopy(page, await readWorkingCopy(ctx, target)) as unknown as Record<string, unknown>, routePageExcerpt(type, fields), true) as unknown as Page;
      const next = { ...(opts.save ? drafted : page), ...immediate } as Page;
      const incomplete = requiredFieldsRefusal(type, next, page, { actor: opts.actor ?? 'agent', ...(opts.save ? {} : { unsaved: drafted }) });
      if (incomplete) throw new WorkingCopyError(incomplete.message, 400, incomplete.code, incomplete.details as unknown as Record<string, unknown>);
      goesLive = (isLivePageStatus(next.status) && !isLivePageStatus(page.status)) || (!!next.publish_at && !page.publish_at);
    }
  }

  // Content → working copy (whitelisted per kind).
  const content = await measureRequestStep('content_validation', () => filterWcFields(ctx, target, fields));
  if (Object.keys(content).length > 0) {
    await measureRequestStep('draft_write', () => mergeWorkingCopy(ctx, target, content, opts.updatedBy, opts.answerSources));
    result.staged = Object.keys(content);
  }

  // Publish state → saved doc, right away. A page that goes live with this
  // write gets its content first, so it is never live without it.
  const applyPublishState = async () => {
    if (Object.keys(immediate).length === 0) return;
    await applyImmediate(ctx, target, immediate, result, content);
    result.applied_immediately = Object.keys(immediate);
  };
  if (!goesLive) await applyPublishState();

  if (opts.save) {
    const commit = await measureRequestStep('commit', () => commitWorkingCopy(ctx, target, opts.updatedBy, opts.actor ?? 'agent', opts.overrideReason));
    result.committed = commit.committed;
    result.seo_warnings = commit.seo_warnings;
    if (commit.layout_warnings?.length) result.layout_warnings = commit.layout_warnings;
    result.auto_redirects = [...result.auto_redirects, ...commit.auto_redirects];
    result.retired_redirects = [...result.retired_redirects, ...commit.retired_redirects];
  }
  if (goesLive) await applyPublishState();
  return result;
}

async function applyImmediate(
  ctx: WcCtx,
  target: WcTarget,
  immediate: Record<string, unknown>,
  result: ContentWriteResult,
  content: Record<string, unknown> = {},
): Promise<void> {
  const now = new Date().toISOString();
  if (target.kind === 'page') {
    const existing = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id);
    if (!existing) throw new WorkingCopyError('Page not found', 404);
    // The first publication dates an undated page, as the portal and the scheduler do.
    const dated = immediate.status === 'published' && existing.status !== 'published' && !existing.date_published && !('date_published' in immediate)
      ? { date_published: now } : {};
    await vstore.writePage(ctx.orgId, ctx.siteId, ctx.versionId, target.id, {
      ...immediate,
      ...dated,
      date_updated: now,
    } as Partial<Page>);
    if (dated.date_published) immediate.date_published = dated.date_published;
    // A page flipping live may take over a URL an existing redirect still
    // claims — retire it, or the deploy's `_redirects` shadows the page.
    if ('status' in immediate) {
      const fresh = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, target.id);
      const address = fresh ? await pageAddress(ctx, fresh) : null;
      if (fresh && address && isLivePageStatus(fresh.status)) {
        result.retired_redirects.push(...(
          await retireRedirectsShadowingUrl(ctx.orgId, ctx.siteId, ctx.versionId, address)
        ).map((r) => ({ from_path: r.from_path, to_path: r.to_path })));
      }
    }
    return;
  }
  if (target.kind === 'partial') {
    const existing = await vstore.partial(ctx.orgId, ctx.siteId, ctx.versionId, target.id);
    // Partials are create-on-write: a status write on a not-yet-committed
    // partial creates the shell doc (the content stays in the working copy).
    // Blocks unless the write itself brings HTML, so the shell's mode matches
    // the content that commits into it.
    const html = typeof content.html_content === 'string';
    const defaults: Record<string, unknown> = existing ? {} : {
      name: target.id,
      kind: target.id === 'header' || target.id === 'footer' ? target.id : 'free',
      ...(html ? { content_mode: 'html', html_content: '' } : { content_mode: 'blocks', blocks: [] }),
    };
    await vstore.writePartial(ctx.orgId, ctx.siteId, ctx.versionId, target.id, {
      ...defaults,
      ...immediate,
      date_updated: now,
    });
    return;
  }
  throw new WorkingCopyError('Unknown content kind', 400);
}
