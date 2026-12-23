import { FLOW_CONTAINER_GAP_RENDER_VERSION, globalBlockRefs, liveListProblem, touchingButtonRuns, blockTreeError, cookieReopenLinkWarning, CORE_BLOCK_TYPES, findMenu, unknownSiteFieldReferences, unknownSnippetReferences, type SiteFieldGroup, isMenuNavigation, locationConflicts, resolveMenu, resolveRenderVersion, validateMenu, withGlobalBlockContent, globalBlockSourceFromPartials, siteTaxonomies, taxonomyIndex, TERM_BLOCK_FIELDS, type Block, type BlockType, type ContentType, type Menu, type MenuPage } from '@typeroll/shared';
import { projectPublicationBlocks, projectPublicationBlockTypes, projectPublicationSchema } from '../../../../../scripts/lib/publication-blocks.mjs';
import { listBlocksUsedInHtml } from '../block-html-refs';
import { ConnectionError } from './connections';

type Document = { id: string; [key: string]: any };
export interface ExportContent { pages: Document[]; partials: Document[]; menus?: Document[]; pageTemplates: Document[]; blockTypes: Document[]; contentTypes: Document[]; settings?: unknown }

/** Pure export validation: no render, media copy, provider call or publication. */
export function assertContentExportable(content: ExportContent): void {
  const fail = (path: string, message: string): never => { throw new ConnectionError(`${path}: ${message}`, 409, 'content_export_invalid'); };
  let custom: ReturnType<typeof projectPublicationBlockTypes> = [];
  try { custom = projectPublicationBlockTypes(content.blockTypes, CORE_BLOCK_TYPES); }
  catch (error) { fail('block_types', error instanceof Error ? error.message : 'Invalid block definitions'); }
  const definitions = [...CORE_BLOCK_TYPES, ...custom] as BlockType[];
  const registry = new Map(definitions.map(definition => [definition.id, definition]));
  const types = new Map(content.contentTypes.map(type => [type.id, type]));
  const templates = new Map(content.pageTemplates.map(template => [template.id, template]));
  const used = new Set<string>();
  // A reference to a block that does not exist renders as nothing, so content
  // would disappear without a trace. An existing draft may be hidden on
  // purpose: publicationGlobalBlockWarnings reports it instead.
  const globalBlocks = new Set(content.partials.filter(partial => partial.kind === 'free').map(partial => partial.id));
  const missing: string[] = [];
  function globalBlockReferences(doc: Document, path: string, html: boolean) {
    const ids = [...(Array.isArray(doc.blocks) ? globalBlockRefs(doc.blocks) : []), ...(html ? listBlocksUsedInHtml(doc.html_content ?? '') : [])];
    for (const id of new Set(ids)) if (!globalBlocks.has(id)) missing.push(`${path} shows the global block "${id}"`);
  }
  function references(blocks: Block[], path: string) {
    for (const [index, block] of blocks.entries()) {
      const at = `${path}[${index}]`;
      let definition = registry.get(block.type), data = block.data ?? {};
      const seen = new Set<string>();
      while (definition?.expand_to) {
        if (seen.has(definition.id) || seen.size >= 5) fail(at, 'Block alias chain is invalid.');
        seen.add(definition.id);
        data = { ...definition.expand_to.defaults, ...data };
        definition = registry.get(definition.expand_to.target);
      }
      // Without an item block a repeater's own children are the item template,
      // as the renderer and preview use them (render-blocks.ts renderRepeater).
      const childTemplate = definition?.container === 'repeater' && !data.item_block && data.source_type !== 'children_blocks' && (block.children?.length ?? 0) > 0;
      for (const field of definition?.schema ?? []) {
        if (field.type !== 'block_type_ref' && field.type !== 'content_type_ref') continue;
        const value = data[field.name] ?? field.default;
        if (childTemplate && field.name === 'item_block' && !value) continue;
        if (!value && !field.required) continue;
        const exists = field.type === 'block_type_ref' ? registry.has(String(value)) : value === 'page' || types.has(String(value));
        if (!exists) fail(`${at}.data.${field.name}`, `Referenced ${field.type === 'block_type_ref' ? 'block' : 'content'} type is missing.`);
      }
      if (block.children) references(block.children, `${at}.children`);
      for (const [slot, children] of (block.slots ?? []).entries()) references(children, `${at}.slots[${slot}]`);
    }
  }
  function tree(doc: Document, path: string, template = false) {
    const blocks = doc.blocks;
    const error = blockTreeError(blocks, `${path}.blocks`, true);
    if (error) fail(path, error);
    references(blocks, `${path}.blocks`);
    try { projectPublicationBlocks(blocks, template ? [...definitions, { id: 'template_content_slot', schema: [] }] : definitions); }
    catch (error) { fail(path, error instanceof Error ? error.message : 'Invalid blocks'); }
  }
  // A taxonomy term's own blocks (render version 37) are checked as a Page's blocks.
  for (const taxonomy of siteTaxonomies(content.settings as never)) for (const term of taxonomy.terms) for (const key of TERM_BLOCK_FIELDS) {
    if (!term[key]?.length) continue;
    const path = `settings/taxonomies/${taxonomy.id}/terms/${term.id}/${key}`;
    tree({ id: term.id, blocks: term[key] }, path);
    globalBlockReferences({ id: term.id, blocks: term[key] }, path, false);
  }
  for (const type of content.contentTypes) {
    try { projectPublicationSchema(type.fields, definitions); }
    catch (error) { fail(`content_types/${type.id}`, error instanceof Error ? error.message : 'Invalid field schema.'); }
  }
  for (const page of content.pages) {
    if (!['published', 'unlisted'].includes(page.status)) continue;
    const path = `pages/${page.id}`;
    if (!['html', 'blocks'].includes(page.content_mode)) fail(path, 'Content mode must be html or blocks.');
    const type = types.get(page.content_type ?? 'page');
    if (page.content_type && page.content_type !== 'page' && !type) fail(path, 'Content type is missing.');
    if (page.content_mode === 'blocks') tree(page, path);
    globalBlockReferences(page.content_mode === 'blocks' ? { id: page.id, blocks: page.blocks } : { id: page.id, html_content: page.html_content }, path, page.content_mode === 'html');
    const templateId = page.template || type?.template;
    if (templateId) used.add(templateId);
  }
  for (const partial of content.partials) {
    if (!['html', 'blocks'].includes(partial.content_mode)) fail(`partials/${partial.id}`, 'Content mode must be html or blocks.');
    if (partial.content_mode === 'blocks') tree(partial, `partials/${partial.id}`);
    // <x-include> is expanded in header and footer HTML only.
    if (partial.kind !== 'free' || partial.status === 'published') {
      const blocks = partial.content_mode === 'blocks';
      globalBlockReferences(blocks ? { id: partial.id, blocks: partial.blocks } : { id: partial.id, html_content: partial.html_content }, `partials/${partial.id}`, !blocks && partial.kind !== 'free');
    }
  }
  // Menus are saved validated; a menu that no longer validates would publish links nobody checked.
  for (const menu of content.menus ?? []) {
    const { errors } = validateMenu(menu);
    if (errors.length) fail(`menus/${menu.id}${errors[0]!.path ? `.${errors[0]!.path}` : ''}`, errors[0]!.message);
  }
  for (const type of content.contentTypes) for (const facet of type.facets ?? []) if (facet.template) used.add(facet.template);
  for (const id of used) {
    const template = templates.get(id);
    if (!template || template.status !== 'published') fail(`page_templates/${id}`, 'Referenced Page template must exist and be published.');
    tree(template!, `page_templates/${id}`, true);
    globalBlockReferences(template!, `page_templates/${id}`, false);
  }
  if (missing.length) {
    const more = missing.length > 10 ? `, and ${missing.length - 10} more` : '';
    throw new ConnectionError(`Missing global blocks: ${missing.slice(0, 10).join('; ')}${more}. Restore the global block or remove the reference before publishing.`, 409, 'content_export_invalid');
  }
}

/**
 * Non-blocking menu findings for a frozen publication: locations two menus
 * claim, Navigation links blocks that name a menu that does not exist or
 * render before menus do (render version 15), and menu items whose page is
 * missing or unpublished. The publication still runs; the job lists them.
 * `terms` items are checked against the publication's own taxonomies, as the
 * build resolves them. Which taxonomies get archive pages is decided by the
 * build's routes, so that finding is not repeated here.
 */
export function publicationMenuWarnings(publication: { settings?: Record<string, any>; pages?: Document[]; partials?: Document[]; pageTemplates?: Document[]; menus?: Document[]; contentTypes?: Document[] }): string[] {
  const menus = (publication.menus ?? []) as unknown as Menu[];
  const warnings = locationConflicts(menus).map(location => `More than one menu fills the location "${location}"; Navigation links blocks show the first.`);
  const free = (publication.partials ?? []).filter(partial => partial.kind === 'free');
  const references = new Map<string, string>();
  const visit = (blocks: Block[], where: string) => {
    for (const block of withGlobalBlockContent(blocks, globalBlockSourceFromPartials(free as never))) {
      if (isMenuNavigation(block)) references.set(String(block.data?.menu ?? '').trim(), where);
      visit(block.children ?? [], where);
      for (const slot of block.slots ?? []) visit(slot, where);
    }
  };
  for (const page of publication.pages ?? []) if (Array.isArray(page.blocks)) visit(page.blocks, `page ${page.id}`);
  for (const partial of publication.partials ?? []) if (Array.isArray(partial.blocks)) visit(partial.blocks, `partial ${partial.id}`);
  for (const template of publication.pageTemplates ?? []) if (Array.isArray(template.blocks)) visit(template.blocks, `page template ${template.id}`);
  if (!references.size) return warnings;
  if (resolveRenderVersion(publication.settings?.render_version) < 15) {
    warnings.push(`Navigation links blocks that show a site menu render their own links until the site uses render version 15 (first in ${[...references.values()][0]}).`);
    return warnings;
  }
  const pages: MenuPage[] = (publication.pages ?? []).map(page => ({
    id: String(page.id), title: String(page.title ?? ''), path: String(page.path ?? `/${page.slug ?? ''}`),
    parent: page.parent ?? null, sort_order: typeof page.sort_order === 'number' ? page.sort_order : null, status: page.status,
    content_type: page.content_type ?? null,
  }));
  const taxonomies = taxonomyIndex((publication.contentTypes ?? []) as unknown as ContentType[], siteTaxonomies(publication.settings));
  const resolved = new Set<string>();
  for (const [reference, where] of references) {
    const menu = findMenu(menus, reference);
    if (!menu) { warnings.push(reference ? `${where} shows the menu "${reference}", which does not exist; the block renders no links.` : `${where} has a Navigation links block that shows a site menu but names none.`); continue; }
    if (resolved.has(menu.id)) continue;
    resolved.add(menu.id);
    warnings.push(...resolveMenu(menu, pages, '/', { renderVersion: publication.settings?.render_version, taxonomies }).warnings);
  }
  return warnings;
}

/**
 * Non-blocking site field findings for a frozen publication: Site field
 * blocks and `site.fields.*` conditions that name a field the site does not
 * define (or keeps private). Such a block renders nothing and such a
 * condition is false; the job lists them once per field.
 */
export function publicationSiteFieldWarnings(publication: { pages?: Document[]; partials?: Document[]; pageTemplates?: Document[]; siteFields?: { groups?: SiteFieldGroup[] } }): string[] {
  const definitions = publication.siteFields?.groups ?? [];
  const free = (publication.partials ?? []).filter(partial => partial.kind === 'free');
  const seen = new Set<string>();
  const warnings: string[] = [];
  const check = (blocks: unknown, where: string) => {
    if (!Array.isArray(blocks)) return;
    for (const name of unknownSiteFieldReferences(withGlobalBlockContent(blocks as Block[], globalBlockSourceFromPartials(free as never)), definitions)) {
      if (seen.has(name)) continue;
      seen.add(name);
      warnings.push(name
        ? `${where} reads the site field "${name}", which the site does not define or keeps private; a Site field block shows nothing for it and a condition on it is false.`
        : `${where} has a Site field block that names no field.`);
    }
  };
  for (const page of publication.pages ?? []) check(page.blocks, `page ${page.id}`);
  for (const partial of publication.partials ?? []) check(partial.blocks, `partial ${partial.id}`);
  for (const template of publication.pageTemplates ?? []) check(template.blocks, `page template ${template.id}`);
  return warnings;
}

/**
 * Global blocks a published page, partial or template shows that are not
 * published themselves. The place is empty on the site, which may be intended.
 * Ids that do not exist at all stop the publication (assertContentExportable).
 */
export function publicationGlobalBlockWarnings(publication: { pages?: Document[]; partials?: Document[]; pageTemplates?: Document[] }): string[] {
  const published = new Set((publication.partials ?? []).filter(partial => partial.kind === 'free' && partial.status === 'published').map(partial => partial.id));
  const places = new Map<string, string>();
  const check = (doc: Document, where: string, html: boolean) => {
    const ids = [...(Array.isArray(doc.blocks) ? globalBlockRefs(doc.blocks) : []), ...(html ? listBlocksUsedInHtml(String(doc.html_content ?? '')) : [])];
    for (const id of ids) if (!published.has(id) && !places.has(id)) places.set(id, where);
  };
  for (const page of publication.pages ?? []) check(page, `page ${page.id}`, page.content_mode === 'html');
  for (const partial of publication.partials ?? []) if (partial.kind !== 'free' || partial.status === 'published') check(partial, `partial ${partial.id}`, partial.kind !== 'free' && partial.content_mode === 'html');
  for (const template of publication.pageTemplates ?? []) check(template, `page template ${template.id}`, false);
  return [...places].map(([id, where]) => `${where} shows the global block "${id}", which is not published; nothing is shown there.`);
}

/**
 * Non-blocking snippet findings for a frozen publication: Live snippet
 * blocks that name a snippet the site does not have. Such a block shows its
 * empty text (or nothing) until a snippet with that id exists and the page
 * is published again or fetches it.
 */
export function publicationSnippetWarnings(publication: { pages?: Document[]; partials?: Document[]; pageTemplates?: Document[]; snippets?: Array<{ id: string }> }): string[] {
  const known = new Set((publication.snippets ?? []).map(snippet => snippet.id));
  const free = (publication.partials ?? []).filter(partial => partial.kind === 'free');
  const seen = new Set<string>();
  const warnings: string[] = [];
  const check = (blocks: unknown, where: string) => {
    if (!Array.isArray(blocks)) return;
    for (const id of unknownSnippetReferences(withGlobalBlockContent(blocks as Block[], globalBlockSourceFromPartials(free as never)), known)) {
      if (seen.has(id)) continue;
      seen.add(id);
      warnings.push(id
        ? `${where} shows the live snippet "${id}", which the site does not have; the block shows its empty text or nothing.`
        : `${where} has a Live snippet block that names no snippet.`);
    }
  };
  for (const page of publication.pages ?? []) check(page.blocks, `page ${page.id}`);
  for (const partial of publication.partials ?? []) check(partial.blocks, `partial ${partial.id}`);
  for (const template of publication.pageTemplates ?? []) check(template.blocks, `page template ${template.id}`);
  return warnings;
}

/** Places where buttons touch each other because nothing puts them in a row; one line, however many there are. */
export function publicationButtonWarnings(publication: { settings?: Record<string, any>; pages?: Document[]; partials?: Document[]; pageTemplates?: Document[] }): string[] {
  const places: string[] = [];
  const check = (blocks: unknown, where: string) => { if (touchingButtonRuns(blocks, publication.settings?.render_version).length) places.push(where); };
  for (const page of publication.pages ?? []) check(page.blocks, `page ${page.id}`);
  for (const partial of publication.partials ?? []) check(partial.blocks, `partial ${partial.id}`);
  for (const template of publication.pageTemplates ?? []) check(template.blocks, `page template ${template.id}`);
  if (!places.length) return [];
  return [`Buttons touch each other in ${places.slice(0, 5).join(', ')}${places.length > 5 ? ` and ${places.length - 5} more` : ''}: they follow each other in a container with the layout Flow. Put them in a row (a container with the direction Row, wrap and a gap), or upgrade to render version ${FLOW_CONTAINER_GAP_RENDER_VERSION}.`];
}

/**
 * Lists set to update without a publication where they cannot: their own
 * settings rule it out, or the site has nowhere to serve live files.
 */
export function publicationLiveListWarnings(publication: { pages?: Document[]; partials?: Document[]; pageTemplates?: Document[]; site?: { live_base_url?: unknown } }): string[] {
  const warnings = new Set<string>();
  const check = (value: unknown, where: string): void => {
    if (Array.isArray(value)) { for (const entry of value) check(entry, where); return; }
    if (!value || typeof value !== 'object') return;
    const block = value as { type?: unknown; data?: Record<string, unknown>; children?: unknown };
    if (block.data && (block.type === 'core/repeater' || block.type === 'core/page_list') && (block.data.live_updates === true || block.data.live_updates === 'true')) {
      const problem = liveListProblem(block.type === 'core/page_list' ? { ...block.data, source_type: 'pages' } : block.data);
      if (problem) warnings.add(`${where}: ${problem}`);
      else if (!publication.site?.live_base_url) warnings.add(`${where}: a list is set to update without publishing, but the site has no media host. It changes at the next publication.`);
    }
    check(block.children, where);
  };
  for (const page of publication.pages ?? []) check(page.blocks, `page ${page.id}`);
  for (const partial of publication.partials ?? []) check(partial.blocks, `partial ${partial.id}`);
  for (const template of publication.pageTemplates ?? []) check(template.blocks, `page template ${template.id}`);
  return [...warnings];
}

/**
 * A banner set to manage_button "none" (no floating button, no platform
 * footer link) whose published partials and menus hold no link to
 * #cookie-settings: visitors could not reopen it.
 */
export function publicationCookieReopenWarnings(publication: { settings?: Record<string, any>; partials?: Document[]; menus?: Document[] }): string[] {
  const warning = cookieReopenLinkWarning(publication.settings?.cookie_consent, [...(publication.partials ?? []), ...(publication.menus ?? [])]);
  return warning ? [warning] : [];
}
