// How a Page body may be written (incident 2026-12-21).
//
// - `body_html` is the format-free way to send a body: it becomes one Text
//   block (core/prose) inside the template's content area. An H1 the template
//   already shows (the title) is removed and other H1s become H2s, with a
//   `duplicate_h1` warning.
// - A raw HTML block (core/html) is an exception for specially designed pages.
//   A write that adds a new one must carry the editor's approval on the block
//   (`approval: { approved_by, reason }`); a site can turn the block off
//   (`allow_html_block: false`); and in a Page built on a template the
//   template's content area must allow it (`allow_html_block` on its Page
//   content block). Blocks the page already holds are never re-checked, so
//   existing HTML blocks keep rendering and never stop an unrelated edit.
// - `featured_image_not_rendered` warns when the template shows a featured
//   image that this page will not show.
// - `page_looks_empty` warns an agent or API caller that the page it created
//   has only its title (incident 2026-12-21: an abandoned plain page "isac").

import {
  countBlockH1s, htmlHasH1, isRepeatedPageTitle, resolveHtmlH1Conflict, TEMPLATE_CONTENT_SLOT_TYPE_ID,
  type Block, type ContentType, type HtmlBlockApproval, type Page, type SiteSettings,
} from '@typeroll/shared';
import { vstore } from './version-store';
import { pageContentType } from './page-fields';
import { HTML_BLOCK_DISABLED, HTML_BLOCK_NOT_IN_TEMPLATE, HTML_BLOCK_REQUIRES_APPROVAL } from './html-mode';

interface Ctx { orgId: string; siteId: string; versionId: string }

export const HTML_BLOCK_TYPE = 'core/html';
const APPROVED_BY_MAX = 200;
const REASON_MAX = 1000;

/** A body H1 that the template's title would have repeated, fixed in body_html. */
export interface DuplicateH1Warning {
  code: 'duplicate_h1';
  message: string;
  /** H1s that repeated the page title and were removed. */
  removed: number;
  /** Other H1s that became H2. */
  demoted: number;
}

/** The template shows a featured image that this page does not show. */
export interface FeaturedImageNotRenderedWarning {
  code: 'featured_image_not_rendered';
  message: string;
  template_id: string;
  /** The page field the template's featured image reads. */
  field: string;
  /** `html_mode`: the page is an HTML page and skips its template. `other_image_field`: the image is in another field. */
  reason: 'html_mode' | 'other_image_field';
  /** The field that holds an image the template does not show. */
  image_field?: string;
}

export class PageBodyPolicyError extends Error {
  constructor(message: string, public readonly status: number, public readonly code: string, public readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'PageBodyPolicyError';
  }
}

/** The effective template of a page: its own, else its content type's. */
export async function effectiveTemplateBlocks(ctx: Ctx, page: Pick<Page, 'template' | 'content_type'>, type?: ContentType | null): Promise<{ id: string; blocks: Block[] } | null> {
  const resolved = type === undefined ? await pageContentType(ctx, page) : type;
  const id = page.template || resolved?.template;
  if (!id) return null;
  const template = await vstore.pageTemplate(ctx.orgId, ctx.siteId, ctx.versionId, String(id));
  return { id: String(id), blocks: template?.blocks ?? [] };
}

/**
 * The block tree for a `body_html` body. With a template that shows the title
 * as H1, body H1s are fixed (warning `duplicate_h1`). Without a template the
 * page gets the title as its H1 heading unless the HTML has an H1 of its own,
 * as a new page's default body does.
 */
export function bodyHtmlBlocks(html: string, options: { title: string; templateBlocks: Block[] | null }): { blocks: Block[]; warnings: DuplicateH1Warning[] } {
  const warnings: DuplicateH1Warning[] = [];
  let body = html;
  if (options.templateBlocks && countBlockH1s(options.templateBlocks)) {
    const fixed = resolveHtmlH1Conflict(html, options.title);
    body = fixed.html;
    if (fixed.removed || fixed.demoted) warnings.push({
      code: 'duplicate_h1',
      message: `The page template already shows the page title as the H1, so body_html must not have one. ${[
        fixed.removed ? `${fixed.removed} H1 repeating the title was removed` : '',
        fixed.demoted ? `${fixed.demoted} other H1 became H2` : '',
      ].filter(Boolean).join(' and ')}. Send the body without an H1 next time.`,
      removed: fixed.removed, demoted: fixed.demoted,
    });
  }
  const prose: Block = { id: 'body', type: 'core/prose', data: { html: body } };
  const title = !options.templateBlocks && !htmlHasH1(body) && options.title.trim()
    ? [{ id: 'title', type: 'core/heading', data: { text: options.title.trim(), level: 'h1' } } as Block] : [];
  return { blocks: [...title, prose], warnings };
}

/** Validate `body_html` input; null when it is acceptable. */
export function bodyHtmlInputError(input: { body_html?: unknown; blocks?: unknown }): string | null {
  if (input.body_html === undefined) return null;
  if (typeof input.body_html !== 'string') return 'body_html must be a string of HTML';
  if (input.blocks !== undefined && input.blocks !== null) return 'Send either blocks or body_html, not both.';
  return null;
}

function walk(blocks: Block[] | undefined, visit: (block: Block) => void): void {
  for (const block of blocks ?? []) {
    visit(block);
    walk(block.children, visit);
    for (const slot of block.slots ?? []) walk(slot, visit);
  }
}

/** Whether a template's content area lets records add approved HTML blocks. */
export function templateAllowsHtmlBlock(templateBlocks: Block[]): boolean {
  let allowed = false;
  walk(templateBlocks, block => {
    if (block.type === TEMPLATE_CONTENT_SLOT_TYPE_ID && block.data?.allow_html_block === true) allowed = true;
  });
  return allowed;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The core/html blocks a write adds: those whose id is not already a core/html
 * block of the page (saved or draft) and whose HTML is not an existing one's
 * (agents often resend a whole tree without ids). Existing blocks carry their
 * approval over when the write left it out.
 */
export function newHtmlBlocks(incoming: Block[], existingTrees: Array<Block[] | undefined | null>): { tree: Block[]; added: Block[] } {
  const byId = new Map<string, Block>();
  const byHtml = new Map<string, Block>();
  for (const tree of existingTrees) walk(tree ?? [], block => {
    if (block.type !== HTML_BLOCK_TYPE) return;
    if (block.id && !byId.has(block.id)) byId.set(block.id, block);
    const html = typeof block.data?.html === 'string' ? block.data.html : '';
    if (!byHtml.has(html)) byHtml.set(html, block);
  });
  const added: Block[] = [];
  const copy = (list: Block[]): Block[] => list.map(block => {
    const next: Block = { ...block };
    if (block.children) next.children = copy(block.children);
    if (block.slots) next.slots = block.slots.map(copy);
    if (block.type === HTML_BLOCK_TYPE) {
      const html = typeof block.data?.html === 'string' ? block.data.html : '';
      const match = (block.id ? byId.get(block.id) : undefined) ?? byHtml.get(html);
      if (!match) added.push(next);
      else if (!next.approval && match.approval) next.approval = match.approval;
    }
    return next;
  });
  return { tree: copy(incoming), added };
}

export interface HtmlBlockPolicyContext {
  settings: Pick<SiteSettings, 'allow_html_block'> | null | undefined;
  /** The page's effective template, or null when it has none. */
  template: { id: string; blocks: Block[] } | null;
  /** The writer, recorded as `recorded_by`. */
  writer: string;
  /** The signed-in person in the portal editor; approves a block whose approval names nobody. */
  approver?: string;
  now?: string;
}

/**
 * Check the core/html blocks a write adds and stamp their approval. Throws
 * PageBodyPolicyError: `html_block_disabled`, `html_block_not_in_template`
 * or `html_block_requires_approval`.
 */
export function checkNewHtmlBlocks(added: Block[], context: HtmlBlockPolicyContext): void {
  if (!added.length) return;
  const ids = added.map(block => block.id).filter(Boolean);
  if (context.settings?.allow_html_block === false) {
    throw new PageBodyPolicyError('This site has turned the HTML block (core/html) off. Build this part with native blocks, or a custom block type; ask a site administrator if the site needs the HTML block.', 400, HTML_BLOCK_DISABLED, { block_ids: ids });
  }
  if (context.template && !templateAllowsHtmlBlock(context.template.blocks)) {
    throw new PageBodyPolicyError(`This page is built on the template "${context.template.id}", whose content area does not allow HTML blocks (core/html). Build this part with native blocks; to allow approved HTML blocks, a designer turns on "allow_html_block" on the template's Page content block.`, 400, HTML_BLOCK_NOT_IN_TEMPLATE, { block_ids: ids, template_id: context.template.id });
  }
  const now = context.now ?? new Date().toISOString();
  const missing: string[] = [];
  for (const block of added) {
    const given = (block.approval && typeof block.approval === 'object' ? block.approval : {}) as Partial<HtmlBlockApproval>;
    const approvedBy = text(given.approved_by) || text(context.approver);
    const reason = text(given.reason);
    if (!approvedBy || !reason || approvedBy.length > APPROVED_BY_MAX || reason.length > REASON_MAX) {
      missing.push(block.id);
      continue;
    }
    block.approval = { approved_by: approvedBy, reason, approved_at: now, recorded_by: context.writer };
  }
  if (missing.length) {
    throw new PageBodyPolicyError(`A raw HTML block (core/html) is an exception for specially designed pages and needs the editor's approval. Prefer native blocks (list_block_types). If the editor approved it, put approval: { approved_by, reason } on the block (who approved it and why, up to ${APPROVED_BY_MAX} and ${REASON_MAX} characters).`, 400, HTML_BLOCK_REQUIRES_APPROVAL, { block_ids: missing });
  }
}

/**
 * Apply the HTML block rules to a Page block tree that a write sets. Returns
 * the tree to store (approvals stamped, existing approvals carried over).
 */
export async function enforcePageHtmlBlocks(ctx: Ctx, page: Pick<Page, 'template' | 'content_type'>, incoming: Block[], existingTrees: Array<Block[] | undefined | null>, who: { writer: string; approver?: string }): Promise<Block[]> {
  const { tree, added } = newHtmlBlocks(incoming, existingTrees);
  if (!added.length) return tree;
  const [settings, template] = await Promise.all([
    vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId),
    effectiveTemplateBlocks(ctx, page),
  ]);
  checkNewHtmlBlocks(added, { settings, template, writer: who.writer, approver: who.approver });
  return tree;
}

function value(page: Page, field: string): string {
  const direct = (page as unknown as Record<string, unknown>)[field];
  return text(direct) || text(page.fields?.[field]);
}

/**
 * `featured_image_not_rendered`: the page's template has a Page featured image
 * block, and the page will not show the image it holds: it is an HTML page
 * (HTML pages skip their template), or the image is in another image field
 * than the one the template reads.
 */
export async function featuredImageWarnings(ctx: Ctx, page: Page | null | undefined): Promise<FeaturedImageNotRenderedWarning[]> {
  if (!page) return [];
  const type = await pageContentType(ctx, page);
  const template = await effectiveTemplateBlocks(ctx, page, type);
  if (!template) return [];
  const featured: string[] = [];
  walk(template.blocks, block => {
    if (block.type === 'template/page_featured_image') featured.push(text(block.data?.field) || 'og_image');
  });
  if (!featured.length) return [];
  const imageFields = ['og_image', ...(type?.fields ?? []).filter(field => field.type === 'image').map(field => field.name)];
  const warnings: FeaturedImageNotRenderedWarning[] = [];
  for (const field of [...new Set(featured)]) {
    if (page.content_mode === 'html') {
      const holder = [field, ...imageFields].find(name => value(page, name));
      if (holder) warnings.push({
        code: 'featured_image_not_rendered', template_id: template.id, field, reason: 'html_mode', image_field: holder,
        message: `The template "${template.id}" shows the featured image from "${field}", but this is an HTML page, which skips its template: the featured image, date, breadcrumbs and other template parts are not shown. Switch the page to blocks (set_page_mode to "blocks") and rebuild its body with blocks or body_html.`,
      });
      continue;
    }
    if (value(page, field)) continue;
    const holder = imageFields.find(name => name !== field && value(page, name));
    if (holder) warnings.push({
      code: 'featured_image_not_rendered', template_id: template.id, field, reason: 'other_image_field', image_field: holder,
      message: `The template "${template.id}" shows the featured image from "${field}", which is empty on this page; the image in "${holder}" is not shown there. Set "${field}" to show a featured image.`,
    });
  }
  return warnings;
}

/** An agent or API write created a page that has only its title. */
export interface PageLooksEmptyWarning {
  code: 'page_looks_empty';
  message: string;
  page_id: string;
}

const MEDIA_TAG = /<(img|picture|video|audio|iframe|svg|object|embed|form|input|button|canvas|table)\b/i;

function plain(html: unknown): string {
  return String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A block that adds nothing to a title-only page: a heading repeating the title, or an empty Text block. */
function placeholderBlock(block: Block, title: string): boolean {
  if (block.children?.length || block.slots?.some(slot => slot.length)) return false;
  if (['core/heading', 'core/rich_heading'].includes(block.type)) return isRepeatedPageTitle(block, title) || !plain(block.data?.text ?? block.data?.html);
  if (['core/prose', 'core/text'].includes(block.type)) {
    const body = String(block.data?.html ?? block.data?.text ?? '');
    return !plain(body) && !MEDIA_TAG.test(body);
  }
  return false;
}

/**
 * `page_looks_empty`: a blocks page of the plain page content type, without a
 * template, whose body is empty or only repeats its title (the default body a
 * create without one gets). A warning for agent and API writes only; the
 * portal's New page starts this way on purpose.
 */
export async function pageLooksEmptyWarnings(ctx: Ctx, page: Page | null | undefined): Promise<PageLooksEmptyWarning[]> {
  if (!page || page.content_mode !== 'blocks' || (page.content_type ?? 'page') !== 'page' || page.template) return [];
  const type = await pageContentType(ctx, page);
  if (type?.template) return [];
  if (!(page.blocks ?? []).every(block => placeholderBlock(block, page.title ?? ''))) return [];
  return [{
    code: 'page_looks_empty',
    page_id: page.id,
    message: `Page "${page.id}" has only its title: no body, no template, and the plain page content type. Finish it now (update_page with blocks or body_html, save: true), or delete it with delete_page if it is not the page you meant, for example a news item, which you create with its content_type.`,
  }];
}
