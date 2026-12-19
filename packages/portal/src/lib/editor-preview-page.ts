// Which page the header, footer, global block and page-template editors
// preview. None of these render on their own: they show up on a page. The
// editor previews one real page that shows the edited tree, through the same
// editor preview route the page editor uses.

import type { PageRecord } from '@typeroll/shared';
import { getBlockUsage } from './partials-usage';
import { pageAddress, pageContentType } from './page-fields';
import { pagePreviewUrl } from './site-urls';
import { vstore } from './version-store';

export interface EditorPreviewPage {
  /** Editor preview route of the page (embed parameters are added by the editor). */
  url: string;
  title: string;
  /** The page's address on the site, e.g. `/` or `/about`. */
  path: string;
}

type Ctx = { orgId: string; siteId: string; versionId: string };
type Candidate = { page: Pick<PageRecord, 'id' | 'title' | 'status'>; path: string };

/**
 * The page to preview: the home page first, then published pages, then the
 * rest, each in title order, so the choice is stable between visits.
 */
export function pickPreviewCandidate<T extends Candidate>(candidates: T[]): T | null {
  const rank = (candidate: Candidate) => candidate.path === '/' ? 0 : candidate.page.status === 'published' ? 1 : 2;
  return [...candidates].sort((a, b) => rank(a) - rank(b)
    || (a.page.title ?? '').localeCompare(b.page.title ?? '')
    || a.page.id.localeCompare(b.page.id))[0] ?? null;
}

async function previewPageWhere(ctx: Ctx, accepts: (page: PageRecord) => boolean | Promise<boolean>): Promise<EditorPreviewPage | null> {
  const candidates: Array<Candidate & { full: PageRecord }> = [];
  for (const page of await vstore.pageSummaries(ctx.orgId, ctx.siteId, ctx.versionId)) {
    if (!await accepts(page)) continue;
    // Records without their own page have no address to preview.
    const address = await pageAddress(ctx, page);
    if (!address) continue;
    candidates.push({ page, path: address.startsWith('/') ? address : `/${address}`, full: page });
  }
  const chosen = pickPreviewCandidate(candidates);
  if (!chosen) return null;
  return { url: pagePreviewUrl(ctx.siteId, { ...chosen.full, path: chosen.path }), title: chosen.page.title || chosen.path, path: chosen.path };
}

/** A page showing the global block: any page for a header or footer, otherwise one that places it. */
export async function globalBlockPreviewPage(ctx: Ctx, partial: { id: string; kind: 'header' | 'footer' | 'free' }): Promise<EditorPreviewPage | null> {
  if (partial.kind !== 'free') return previewPageWhere(ctx, () => true);
  const usage = await getBlockUsage(ctx.orgId, ctx.siteId, ctx.versionId, partial.id);
  const pageIds = new Set(usage.pages.map(page => page.page_id));
  const templateIds = new Set(usage.templates.map(template => template.template_id));
  if (!pageIds.size && !templateIds.size) return null;
  return previewPageWhere(ctx, async page => pageIds.has(page.id) || (templateIds.size > 0 && templateIds.has(await effectiveTemplate(ctx, page) ?? '')));
}

/** A page that uses the template, set on the page or as its content type's default. */
export async function templatePreviewPage(ctx: Ctx, templateId: string): Promise<EditorPreviewPage | null> {
  return previewPageWhere(ctx, async page => await effectiveTemplate(ctx, page) === templateId);
}

async function effectiveTemplate(ctx: Ctx, page: PageRecord): Promise<string | null> {
  if (page.template) return page.template;
  return (await pageContentType(ctx, page))?.template ?? null;
}
