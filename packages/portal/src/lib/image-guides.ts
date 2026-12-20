// Where a content type's image fields are shown and how they are cropped, read
// from the saved templates, pages, global blocks and block types of a version.
//
// Read on request like block-type-usage.ts and never stored: the answer
// follows the blocks, so a stored copy would drift on the first missed write.

import { buildCoreBlockRegistry, contentTypeImageGuides, type Block, type ContentType, type ImageGuide, type ImageUseDocument } from '@typeroll/shared';
import { vstore } from './version-store';

/** Keyed by field name; a field nothing shows is absent. `template` is the one a Page has chosen, else the type's own. */
export async function imageGuidesFor(
  ctx: { orgId: string; siteId: string; versionId: string },
  contentType: ContentType,
  template?: string | null,
): Promise<Record<string, ImageGuide>> {
  if (!contentType.fields?.some(field => field.type === 'image')) return {};
  const scope = [ctx.orgId, ctx.siteId, ctx.versionId] as const;
  const [pages, templates, partials, blockTypes, settings] = await Promise.all([
    vstore.pages(...scope), vstore.pageTemplates(...scope), vstore.partials(...scope), vstore.blockTypes(...scope), vstore.settings(...scope),
  ]);
  const registry = buildCoreBlockRegistry();
  for (const type of blockTypes) registry.set(type.id, type);
  const documents: ImageUseDocument[] = [
    ...pages.filter(page => page.content_mode === 'blocks' && Array.isArray(page.blocks))
      .map(page => ({ kind: 'page' as const, id: page.id, name: page.title || page.slug, blocks: page.blocks, published: page.status === 'published' })),
    ...templates.map(item => ({ kind: 'template' as const, id: item.id, name: (item as { label?: string }).label || item.name || item.id, blocks: item.blocks })),
    ...partials.filter(item => Array.isArray(item.blocks))
      .map(item => ({ kind: 'partial' as const, id: item.id, name: item.name || item.id, blocks: item.blocks, published: item.status !== 'draft' })),
  ];
  // The start page first: it is the list an editor thinks of.
  documents.sort((a, b) => Number(b.id === 'home') - Number(a.id === 'home'));
  const chosen = template || contentType.template;
  return contentTypeImageGuides({
    contentType, registry, documents,
    template: templates.find(item => item.id === chosen)?.blocks,
    partials: new Map(partials.filter(item => Array.isArray(item.blocks)).map(item => [item.id, item.blocks as Block[]])),
    renderVersion: settings?.render_version,
    responsiveBreakpoints: settings?.responsive_breakpoints,
    contentWidths: settings?.content_widths,
  });
}
